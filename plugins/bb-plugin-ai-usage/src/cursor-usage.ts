// Cursor's matrix cells. The stable prefix is fresh input once, then a cache
// read on every later turn. Composer usage is added on top of Burn's count.
import type { MatrixCell, MatrixColumn, Report, Usage } from "./report.js";

const DAY_MS = 86_400_000;
const PERIODS = ["today", "7d", "30d", "90d"] as const;
export type CursorPeriod = (typeof PERIODS)[number];

/** Periods whose start the scan actually reached. A finished scan covers every window. */
export function coveredCursorPeriods(oldest: number | null, complete: boolean, now: number): CursorPeriod[] {
  if (complete) return [...PERIODS];
  if (oldest === null) return [];
  const starts = periodStartMs(now);
  return PERIODS.filter((period) => oldest <= starts[period]);
}

/** A saved per-host split is only reused on the UTC day it was read, and only when that read finished. */
export function reusableCursorSplit(cached: { at?: number; complete?: boolean } | null | undefined, cursorAt: number): boolean {
  if (cached == null || cached.complete !== true) return false;
  const at = cached.at;
  if (typeof at !== "number" || !Number.isFinite(at) || at <= 0 || !Number.isFinite(cursorAt) || cursorAt <= 0) return false;
  return new Date(at).toISOString().slice(0, 10) === new Date(cursorAt).toISOString().slice(0, 10);
}
const STABLE = ["system_prompt", "tools", "rules", "skills", "mcp", "subagents"] as const;

export interface ComposerHeader {
  createdAt?: unknown;
  startedAtMs?: unknown;
  completedAtMs?: unknown;
}

export interface ComposerCategory {
  id?: unknown;
  estimatedTokens?: unknown;
}

/** One composer row: category token estimates and the turn headers. */
export interface ComposerInput {
  categories: ComposerCategory[];
  headers?: ComposerHeader[];
  createdAt?: unknown;
  lastUpdatedAt?: unknown;
  /** A real output total, when the row has one. Per-message token counts are not this. */
  output?: unknown;
}

export interface ComposerCharge {
  fresh: number;
  cacheRead: number;
  output: number;
  /** The stable prefix, once. Cache read is this times turns after the first. */
  stable: number;
}

export function emptyUsage(): Usage {
  return { today: 0, "7d": 0, "30d": 0, "90d": 0 };
}

function num(value: unknown): number {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : NaN;
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** Epoch milliseconds, or null. Values below 1e12 are seconds. */
function msOf(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return value < 1e12 ? value * 1000 : value;
  if (typeof value !== "string" || value.trim() === "") return null;
  const n = Number(value);
  if (Number.isFinite(n) && n > 0) return n < 1e12 ? n * 1000 : n;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function categoryTokens(categories: ComposerCategory[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const category of categories) {
    if (typeof category.id !== "string" || category.id === "") continue;
    out.set(category.id, (out.get(category.id) ?? 0) + num(category.estimatedTokens));
  }
  return out;
}

/**
 * Fresh input is the stable prefix plus the conversation, once.
 * Cache read is that prefix again for every turn after the first.
 */
export function composerCharge(input: ComposerInput): ComposerCharge {
  const tokens = categoryTokens(input.categories);
  let stable = 0;
  for (const id of STABLE) stable += tokens.get(id) ?? 0;
  const conversation = (tokens.get("conversation") ?? 0) + (tokens.get("summarized_conversation") ?? 0);
  const turns = Math.max(1, input.headers?.length ?? 0);
  return {
    fresh: stable + conversation,
    cacheRead: stable * (turns - 1),
    output: num(input.output) + (tokens.get("output") ?? 0),
    stable,
  };
}

function windowOf(now: number): { today: string; starts: Record<"7d" | "30d" | "90d", string> } {
  const today = new Date(now).toISOString().slice(0, 10);
  const start = (days: number) => new Date(Date.parse(`${today}T00:00:00Z`) - (days - 1) * DAY_MS).toISOString().slice(0, 10);
  return { today, starts: { "7d": start(7), "30d": start(30), "90d": start(90) } };
}

/** Epoch milliseconds at the start of each matrix window, on the same UTC days as `windowOf`. */
export function periodStartMs(now: number): Record<"today" | "7d" | "30d" | "90d", number> {
  const windows = windowOf(now);
  const ms = (day: string) => Date.parse(`${day}T00:00:00Z`);
  return { today: ms(windows.today), "7d": ms(windows.starts["7d"]), "30d": ms(windows.starts["30d"]), "90d": ms(windows.starts["90d"]) };
}

/** Adds `tokens` to the windows that contain `at`. No timestamp counts in every window. */
function addAt(usage: Usage, now: { today: string; starts: Record<"7d" | "30d" | "90d", string> }, at: number | null, tokens: number): void {
  if (tokens === 0) return;
  if (at === null) {
    usage.today += tokens;
    usage["7d"] += tokens;
    usage["30d"] += tokens;
    usage["90d"] += tokens;
    return;
  }
  const day = new Date(at).toISOString().slice(0, 10);
  if (day > now.today) return;
  if (day === now.today) usage.today += tokens;
  if (day >= now.starts["7d"]) usage["7d"] += tokens;
  if (day >= now.starts["30d"]) usage["30d"] += tokens;
  if (day >= now.starts["90d"]) usage["90d"] += tokens;
}

function headerAt(header: ComposerHeader | undefined): number | null {
  if (header === undefined) return null;
  return msOf(header.createdAt) ?? msOf(header.startedAtMs) ?? msOf(header.completedAtMs);
}

/** Header time when that turn has one, otherwise the composer's own time. */
function stamp(header: ComposerHeader | undefined, composerAt: number | null): number | null {
  return headerAt(header) ?? composerAt;
}

/** Adds one composer's fresh input, cache reads, and output into `usage`. */
export function addComposer(usage: Usage, input: ComposerInput, now: number): void {
  const charge = composerCharge(input);
  const windows = windowOf(now);
  const headers = input.headers ?? [];
  const composerAt = msOf(input.createdAt) ?? msOf(input.lastUpdatedAt);
  const turns = Math.max(1, headers.length);
  addAt(usage, windows, stamp(headers[0], composerAt), charge.fresh + charge.output);
  for (let i = 1; i < turns; i++) addAt(usage, windows, stamp(headers[i], composerAt), charge.stable);
}

export function composerUsage(input: ComposerInput, now: number): Usage {
  const usage = emptyUsage();
  addComposer(usage, input, now);
  return usage;
}

function blankCell(): MatrixCell {
  return {
    usage: emptyUsage(),
    burn: null,
    share: { today: null, "7d": null, "30d": null, "90d": null },
    burn_share: null,
  };
}

function cursorColumn(): MatrixColumn {
  return {
    provider: "cursor",
    label: null,
    name: "Cursor",
    no_quota: false,
    state: "unknown",
    percent: null,
    usage: emptyUsage(),
    burn: null,
  };
}

function sumUsage(list: Usage[]): Usage {
  const out = emptyUsage();
  for (const usage of list) {
    out.today += usage.today;
    out["7d"] += usage["7d"];
    out["30d"] += usage["30d"];
    out["90d"] += usage["90d"];
  }
  return out;
}

function shownUsage(cell: MatrixCell | undefined): Usage {
  return cell === undefined ? emptyUsage() : (cell.burn ?? cell.usage);
}

function addUsage(into: Usage, extra: Usage): void {
  for (const period of PERIODS) into[period] += extra[period];
}

/**
 * Writes one Cursor account's API totals into the Cursor column.
 * Every Cursor cell is cleared first, so a text estimate or a second machine cannot add to it.
 * When `byHost` names a machine's own billed tokens, that cell gets a copy, and whatever the
 * account total still has left is added once, on the machine that supplied the aggregate.
 * An omitted or empty map keeps the whole total on that one machine.
 */
export function setCursorAccountUsage(
  report: Report,
  deviceId: string,
  usage: Usage,
  byHost?: ReadonlyMap<string, Usage>,
  covered?: ReadonlySet<CursorPeriod>,
): void {
  const columns = report.team.matrix.columns;
  let index = columns.findIndex((column) => column.provider === "cursor");
  if (index === -1) {
    columns.push(cursorColumn());
    index = columns.length - 1;
    for (const item of report.team.matrix.rows) item.cells.push(blankCell());
  }
  const column = columns[index];
  if (column === undefined) return;
  const clearShare = { today: null, "7d": null, "30d": null, "90d": null };
  const split = byHost !== undefined && byHost.size > 0;
  // An omitted set means every window. A set from a short scan leaves the windows it never reached at zero.
  const active: readonly CursorPeriod[] = !split || covered === undefined ? PERIODS : PERIODS.filter((period) => covered.has(period));
  const attributed = emptyUsage();
  for (const row of report.team.matrix.rows) {
    while (row.cells.length <= index) row.cells.push(blankCell());
    const cell = row.cells[index];
    if (cell === undefined) continue;
    const own = emptyUsage();
    if (split) {
      const fromHost = byHost.get(row.device_id);
      for (const period of active) own[period] = fromHost?.[period] ?? 0;
    } else if (row.device_id === deviceId) {
      for (const period of PERIODS) own[period] = usage[period];
    }
    cell.usage = own;
    cell.burn = null;
    cell.burn_share = null;
    cell.share = { ...clearShare };
    if (split) addUsage(attributed, own);
  }
  if (split) {
    const remainder = emptyUsage();
    for (const period of active) remainder[period] = Math.max(0, usage[period] - attributed[period]);
    for (const row of report.team.matrix.rows) {
      if (row.device_id !== deviceId) continue;
      const cell = row.cells[index];
      if (cell === undefined) continue;
      addUsage(cell.usage, remainder);
      break;
    }
  }
  for (const row of report.team.matrix.rows) {
    row.usage = sumUsage(row.cells.map((item) => shownUsage(item)));
    row.burn = null;
    row.burn_share = null;
  }
  column.usage = sumUsage(report.team.matrix.rows.map((row) => shownUsage(row.cells[index])));
  column.burn = null;
}

function countedUsage(usage: Usage): boolean {
  return PERIODS.some((period) => usage[period] !== 0);
}

/**
 * Adds composer usage onto one machine's Cursor cell and that row and column.
 * Weighted burn is the base when it is set, then cleared so the matrix shows the sum.
 * An all-zero scan does not create a Cursor column, and a missing machine row does not either.
 */
export function applyCursorUsage(report: Report, deviceId: string, usage: Usage): void {
  if (!countedUsage(usage)) return;
  const row = report.team.matrix.rows.find((item) => item.device_id === deviceId);
  if (row === undefined) return;
  const columns = report.team.matrix.columns;
  let index = columns.findIndex((column) => column.provider === "cursor");
  if (index === -1) {
    columns.push(cursorColumn());
    index = columns.length - 1;
    for (const item of report.team.matrix.rows) item.cells.push(blankCell());
  }
  while (row.cells.length <= index) row.cells.push(blankCell());
  const cell = row.cells[index];
  const column = columns[index];
  if (cell === undefined || column === undefined) return;
  const add = (base: Usage): Usage => ({
    today: base.today + usage.today,
    "7d": base["7d"] + usage["7d"],
    "30d": base["30d"] + usage["30d"],
    "90d": base["90d"] + usage["90d"],
  });
  cell.usage = add(cell.burn ?? cell.usage);
  cell.burn = null;
  cell.burn_share = null;
  cell.share = { today: null, "7d": null, "30d": null, "90d": null };
  row.usage = add(row.burn ?? row.usage);
  row.burn = null;
  row.burn_share = null;
  column.usage = add(column.burn ?? column.usage);
  column.burn = null;
}
