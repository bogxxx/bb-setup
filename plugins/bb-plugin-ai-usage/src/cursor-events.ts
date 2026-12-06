// Billed Cursor calls from GetFilteredUsageEvents, summed per conversation.
// One machine holds the token. The server joins each conversation to its host.
import { emptyUsage, periodStartMs } from "./cursor-usage.js";
import { cursorAccessToken } from "./local-providers.js";
import type { Usage } from "./report.js";

const FILTERED_URL = "https://api2.cursor.sh/aiserver.v1.DashboardService/GetFilteredUsageEvents";
/** Confirmed against the live account: 1,000 rows per page, filtered from the 90d start, finishes in a handful of pages. */
export const PAGE_SIZE = 1000;
const MAX_PAGES = 40;
/** Pages are requested together and still applied in order, so a short or old page ends the scan. */
const CONCURRENCY = 8;
const CACHE_TTL_MS = 60_000;
const OVERALL_MS = 45_000;
const REQUEST_MS = 8_000;
const DAY_MS = 86_400_000;

export interface CursorFilteredEvent {
  usageEventId?: string;
  conversationId: string;
  timestamp: number;
  tokens: number;
}

export interface CursorFilteredPage {
  events: CursorFilteredEvent[];
  /** `usageEventsDisplay.length` before events without a conversation or a time are dropped. */
  rawCount: number;
}

interface FetchInit {
  method: string;
  headers: Record<string, string>;
  body: string;
  signal: AbortSignal;
}

type FetchLike = (url: string, init: FetchInit) => Promise<{ ok: boolean; json(): Promise<unknown> }>;

export interface CursorConversationOptions {
  /** Tests pass a token. Omitted reads Cursor's saved sign-in. Null is signed out. */
  token?: string | null;
  fetchImpl?: FetchLike;
  /** Tests stop the scan early. The live call uses `MAX_PAGES`. */
  maxPages?: number;
}

/** One filtered read. `complete` is false when the page cap or the time budget stopped it before the 90d start. */
export interface CursorConversationUsage {
  byConversation: Record<string, Usage>;
  /** Oldest event timestamp seen. Null when the scan kept none. */
  oldest: number | null;
  complete: boolean;
}

interface CacheEntry {
  key: string;
  at: number;
  scan: CursorConversationUsage;
}

let cache: CacheEntry | null = null;
let inflight: { key: string; run: Promise<CursorConversationUsage | null> } | null = null;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function tokenCount(value: unknown): number {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : NaN;
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** Epoch milliseconds. Values under 1e12 are seconds. */
function epochMs(value: unknown): number | null {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : NaN;
  if (!Number.isFinite(n) || n <= 0) return null;
  return n < 1e12 ? n * 1000 : n;
}

/**
 * One GetFilteredUsageEvents page. Null when the body is not that response.
 * `rawCount` keeps dropped rows, so a page full of them still paginates.
 */
export function parseCursorFilteredPage(raw: unknown): CursorFilteredPage | null {
  if (!isRecord(raw) || !Array.isArray(raw.usageEventsDisplay)) return null;
  const events: CursorFilteredEvent[] = [];
  for (const item of raw.usageEventsDisplay) {
    if (!isRecord(item)) continue;
    const conversationId = typeof item.conversationId === "string" ? item.conversationId : "";
    const timestamp = epochMs(item.timestamp);
    if (conversationId === "" || timestamp === null) continue;
    const usage = isRecord(item.tokenUsage) ? item.tokenUsage : {};
    const event: CursorFilteredEvent = {
      conversationId,
      timestamp,
      tokens: tokenCount(usage.inputTokens) + tokenCount(usage.outputTokens) + tokenCount(usage.cacheWriteTokens) + tokenCount(usage.cacheReadTokens),
    };
    if (typeof item.usageEventId === "string" && item.usageEventId !== "") event.usageEventId = item.usageEventId;
    events.push(event);
  }
  return { events, rawCount: raw.usageEventsDisplay.length };
}

/**
 * Sums tokens per conversation into today, 7d, 30d, and 90d.
 * The same non-empty `usageEventId` counts once. Windows match `periodStartMs`.
 */
export function aggregateCursorConversations(events: readonly CursorFilteredEvent[], now: number): Record<string, Usage> {
  const seen = new Set<string>();
  const starts = periodStartMs(now);
  const tomorrow = starts.today + DAY_MS;
  const out: Record<string, Usage> = {};
  for (const event of events) {
    const id = event.usageEventId;
    if (id !== undefined && id !== "") {
      if (seen.has(id)) continue;
      seen.add(id);
    }
    if (event.timestamp < starts["90d"] || event.timestamp >= tomorrow) continue;
    let usage = out[event.conversationId];
    if (usage === undefined) {
      usage = emptyUsage();
      out[event.conversationId] = usage;
    }
    if (event.timestamp >= starts.today) usage.today += event.tokens;
    if (event.timestamp >= starts["7d"]) usage["7d"] += event.tokens;
    if (event.timestamp >= starts["30d"]) usage["30d"] += event.tokens;
    usage["90d"] += event.tokens;
  }
  return out;
}

async function fetchPage(fetchImpl: FetchLike, token: string, page: number, start90: number): Promise<CursorFilteredPage | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_MS);
  try {
    const res = await fetchImpl(FILTERED_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        "Connect-Protocol-Version": "1",
      },
      body: JSON.stringify({ page, pageSize: PAGE_SIZE, startDate: String(start90) }),
      signal: controller.signal,
    });
    if (!res.ok) return null;
    return parseCursorFilteredPage(await res.json());
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function pageEnded(batch: CursorFilteredPage, start90: number): boolean {
  if (batch.rawCount < PAGE_SIZE) return true;
  if (batch.events.length === 0) return false;
  let oldest = Number.POSITIVE_INFINITY;
  for (const event of batch.events) if (event.timestamp < oldest) oldest = event.timestamp;
  return oldest < start90;
}

async function fetchConversations(token: string, now: number, fetchImpl: FetchLike, maxPages: number): Promise<CursorConversationUsage | null> {
  const deadline = Date.now() + OVERALL_MS;
  const start90 = periodStartMs(now)["90d"];
  const events: CursorFilteredEvent[] = [];
  let oldest: number | null = null;
  let complete = false;
  for (let start = 1; start <= maxPages; start += CONCURRENCY) {
    if (Date.now() >= deadline) break;
    const pages: number[] = [];
    for (let page = start; page < start + CONCURRENCY && page <= maxPages; page++) pages.push(page);
    const batches = await Promise.all(pages.map((page) => fetchPage(fetchImpl, token, page, start90)));
    let stop = false;
    for (const batch of batches) {
      if (batch === null) return null;
      events.push(...batch.events);
      for (const event of batch.events) if (oldest === null || event.timestamp < oldest) oldest = event.timestamp;
      if (pageEnded(batch, start90)) {
        complete = true;
        stop = true;
        break;
      }
    }
    if (stop) break;
  }
  return { byConversation: aggregateCursorConversations(events, now), oldest, complete };
}

/**
 * Billed tokens per Cursor conversation. Null when Cursor is signed out or a page fails.
 * A scan cut off by the page cap or the time budget is not cached: only a scan that reached
 * the end of the 90d window, or a short page, is reused.
 */
export async function readCursorConversationUsage(now: number, opts: CursorConversationOptions = {}): Promise<CursorConversationUsage | null> {
  const token = opts.token === undefined ? cursorAccessToken() : opts.token;
  if (token === null || token === "") return null;
  const today = new Date(now).toISOString().slice(0, 10);
  const key = `${token}\0${today}`;
  if (opts.maxPages === undefined && cache !== null && cache.key === key && now - cache.at < CACHE_TTL_MS) return cache.scan;
  if (opts.maxPages === undefined && inflight?.key === key) {
    const scan = await inflight.run;
    return scan;
  }
  const run = fetchConversations(token, now, opts.fetchImpl ?? fetch, opts.maxPages ?? MAX_PAGES);
  if (opts.maxPages === undefined) inflight = { key, run };
  try {
    const scan = await run;
    if (scan !== null && scan.complete && opts.maxPages === undefined) cache = { key, at: now, scan };
    return scan;
  } finally {
    if (inflight?.run === run) inflight = null;
  }
}
