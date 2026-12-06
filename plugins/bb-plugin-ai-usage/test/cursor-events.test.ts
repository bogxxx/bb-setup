import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PAGE_SIZE, aggregateCursorConversations, parseCursorFilteredPage, readCursorConversationUsage, type CursorFilteredEvent } from "../src/cursor-events";
import { periodStartMs } from "../src/cursor-usage";

const NOW = Date.parse("2026-11-25T13:03:00.000Z");
const dirs: string[] = [];
const saved = {
  HOME: process.env.HOME,
  USERPROFILE: process.env.USERPROFILE,
  APPDATA: process.env.APPDATA,
  XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
};

afterEach(() => {
  if (saved.HOME === undefined) delete process.env.HOME;
  else process.env.HOME = saved.HOME;
  if (saved.USERPROFILE === undefined) delete process.env.USERPROFILE;
  else process.env.USERPROFILE = saved.USERPROFILE;
  if (saved.APPDATA === undefined) delete process.env.APPDATA;
  else process.env.APPDATA = saved.APPDATA;
  if (saved.XDG_CONFIG_HOME === undefined) delete process.env.XDG_CONFIG_HOME;
  else process.env.XDG_CONFIG_HOME = saved.XDG_CONFIG_HOME;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tokens(input: number, output: number, cacheWrite: number, cacheRead: number) {
  return { inputTokens: input, outputTokens: output, cacheWriteTokens: cacheWrite, cacheReadTokens: cacheRead };
}

describe("parseCursorFilteredPage", () => {
  test("sums the four token fields and scales a seconds timestamp", () => {
    const page = parseCursorFilteredPage({
      usageEventsDisplay: [
        { usageEventId: "e1", conversationId: "c1", timestamp: String(Math.floor(NOW / 1000)), tokenUsage: tokens(10, 20, 30, 40) },
        { timestamp: NOW, tokenUsage: { inputTokens: "1" } },
        { conversationId: "", timestamp: NOW, tokenUsage: tokens(9, 9, 9, 9) },
        { conversationId: "c2" },
      ],
    });
    expect(page).not.toBeNull();
    expect(page!.rawCount).toBe(4);
    expect(page!.events).toEqual([{ usageEventId: "e1", conversationId: "c1", timestamp: Math.floor(NOW / 1000) * 1000, tokens: 100 }]);
    expect(parseCursorFilteredPage({ message: "unauthenticated" })).toBeNull();
    expect(parseCursorFilteredPage(null)).toBeNull();
  });
});

describe("aggregateCursorConversations", () => {
  test("counts a usageEventId once and buckets on the UTC windows", () => {
    const starts = periodStartMs(NOW);
    const day = 86_400_000;
    const events: CursorFilteredEvent[] = [
      { usageEventId: "same", conversationId: "today", timestamp: starts.today + 1_000, tokens: 10 },
      { usageEventId: "same", conversationId: "today", timestamp: starts.today + 2_000, tokens: 10 },
      { usageEventId: "", conversationId: "today", timestamp: starts.today + 3_000, tokens: 5 },
      { conversationId: "today", timestamp: starts.today + 4_000, tokens: 7 },
      { usageEventId: "week", conversationId: "week", timestamp: starts.today - 3 * day, tokens: 3 },
      { usageEventId: "month", conversationId: "month", timestamp: starts.today - 10 * day, tokens: 4 },
      { usageEventId: "quarter", conversationId: "quarter", timestamp: starts["90d"], tokens: 8 },
      { usageEventId: "old", conversationId: "old", timestamp: starts["90d"] - 1, tokens: 99 },
    ];
    const summed = aggregateCursorConversations(events, NOW);
    expect(summed.today).toEqual({ today: 22, "7d": 22, "30d": 22, "90d": 22 });
    expect(summed.week).toEqual({ today: 0, "7d": 3, "30d": 3, "90d": 3 });
    expect(summed.month).toEqual({ today: 0, "7d": 0, "30d": 4, "90d": 4 });
    expect(summed.quarter).toEqual({ today: 0, "7d": 0, "30d": 0, "90d": 8 });
    expect(summed.old).toBeUndefined();
  });
});

interface Sent {
  url: string;
  init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal };
}

function item(conversationId: string, timestamp: number, amount: number, usageEventId?: string) {
  return { usageEventId, conversationId, timestamp: String(timestamp), tokenUsage: tokens(amount, 0, 0, 0) };
}

describe("readCursorConversationUsage", () => {
  test("stops when a page is short or its oldest event is before 90d", async () => {
    const starts = periodStartMs(NOW);
    const short: Sent[] = [];
    const shortFetch = async (url: string, init: Sent["init"]) => {
      short.push({ url, init });
      const page = (JSON.parse(init.body) as { page: number }).page;
      const usageEventsDisplay = page === 1 ? Array.from({ length: PAGE_SIZE }, (_, i) => item("keep", NOW - i, 1, `p1-${i}`)) : page === 2 ? [item("last", NOW, 5, "last")] : [item("beyond", NOW, 999, `beyond-${page}`)];
      return { ok: true, json: async () => ({ usageEventsDisplay }) };
    };
    const shortResult = await readCursorConversationUsage(NOW, { token: "token-short-page", fetchImpl: shortFetch });
    const shortPages = short.map((sent) => (JSON.parse(sent.init.body) as { page: number }).page);
    const first = short.find((sent) => (JSON.parse(sent.init.body) as { page: number }).page === 1)!;
    expect(shortPages).toContain(1);
    expect(shortPages).toContain(2);
    expect(shortPages).not.toContain(9);
    expect(first.url).toBe("https://api2.cursor.sh/aiserver.v1.DashboardService/GetFilteredUsageEvents");
    expect(first.init.headers.Authorization).toBe("Bearer token-short-page");
    expect(first.init.headers["Content-Type"]).toBe("application/json");
    expect(first.init.headers["Connect-Protocol-Version"]).toBe("1");
    expect(JSON.parse(first.init.body)).toEqual({ page: 1, pageSize: PAGE_SIZE, startDate: String(periodStartMs(NOW)["90d"]) });
    expect(shortResult?.complete).toBe(true);
    expect(shortResult?.byConversation.keep).toEqual({ today: PAGE_SIZE, "7d": PAGE_SIZE, "30d": PAGE_SIZE, "90d": PAGE_SIZE });
    expect(shortResult?.byConversation.last).toEqual({ today: 5, "7d": 5, "30d": 5, "90d": 5 });
    expect(shortResult?.byConversation.beyond).toBeUndefined();

    const old: Sent[] = [];
    const oldFetch = async (url: string, init: Sent["init"]) => {
      old.push({ url, init });
      const page = (JSON.parse(init.body) as { page: number }).page;
      const recent = Array.from({ length: PAGE_SIZE - 1 }, (_, i) => item("recent", NOW, 1, `p${page}-${i}`));
      const usageEventsDisplay = page === 1 ? [...recent, item("recent", NOW, 1, "p1-tail")] : page === 2 ? [...recent, item("ancient", starts["90d"] - 1, 50, "ancient")] : [item("beyond", NOW, 999, `beyond-${page}`)];
      return { ok: true, json: async () => ({ usageEventsDisplay }) };
    };
    const oldResult = await readCursorConversationUsage(NOW, { token: "token-old-page", fetchImpl: oldFetch });
    const oldPages = old.map((sent) => (JSON.parse(sent.init.body) as { page: number }).page);
    expect(oldPages).toContain(2);
    expect(oldPages).not.toContain(9);
    expect(oldResult?.complete).toBe(true);
    expect(oldResult?.byConversation.recent["90d"]).toBe(PAGE_SIZE * 2 - 1);
    expect(oldResult?.byConversation.ancient).toBeUndefined();
    expect(oldResult?.byConversation.beyond).toBeUndefined();

    const dropped: Sent[] = [];
    const droppedFetch = async (url: string, init: Sent["init"]) => {
      dropped.push({ url, init });
      const page = (JSON.parse(init.body) as { page: number }).page;
      const usageEventsDisplay = page === 1 ? Array.from({ length: PAGE_SIZE }, () => ({ timestamp: String(NOW), tokenUsage: tokens(1, 0, 0, 0) })) : page === 2 ? [item("kept", NOW, 4, "kept")] : [item("beyond", NOW, 999, `beyond-${page}`)];
      return { ok: true, json: async () => ({ usageEventsDisplay }) };
    };
    const droppedResult = await readCursorConversationUsage(NOW, { token: "token-dropped-page", fetchImpl: droppedFetch });
    const droppedPages = dropped.map((sent) => (JSON.parse(sent.init.body) as { page: number }).page);
    expect(droppedPages).toContain(2);
    expect(droppedPages).not.toContain(9);
    expect(droppedResult?.complete).toBe(true);
    expect(droppedResult?.byConversation.kept).toEqual({ today: 4, "7d": 4, "30d": 4, "90d": 4 });
    expect(droppedResult?.byConversation.beyond).toBeUndefined();
  });

  test("is null when Cursor is signed out or the request fails", async () => {
    const home = mkdtempSync(path.join(os.tmpdir(), "cursor-events-"));
    dirs.push(home);
    process.env.HOME = home;
    process.env.USERPROFILE = home;
    delete process.env.APPDATA;
    delete process.env.XDG_CONFIG_HOME;
    let calls = 0;
    const signedOut = await readCursorConversationUsage(NOW, {
      fetchImpl: async () => {
        calls += 1;
        return { ok: true, json: async () => ({ usageEventsDisplay: [] }) };
      },
    });
    expect(signedOut).toBeNull();
    expect(calls).toBe(0);
    const failed = await readCursorConversationUsage(NOW, {
      token: "token-http-error",
      fetchImpl: async () => {
        throw new Error("down");
      },
    });
    expect(failed).toBeNull();
    const status = await readCursorConversationUsage(NOW, {
      token: "token-http-status",
      fetchImpl: async () => ({ ok: false, json: async () => ({}) }),
    });
    expect(status).toBeNull();
  });

  test("shares one fetch across callers and then the minute cache", async () => {
    let calls = 0;
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fetchImpl = async () => {
      calls += 1;
      await gate;
      return { ok: true, json: async () => ({ usageEventsDisplay: [item("c", NOW, 2, "once")] }) };
    };
    const opts = { token: "token-shared-fetch", fetchImpl };
    const first = readCursorConversationUsage(NOW, opts);
    const second = readCursorConversationUsage(NOW, opts);
    release();
    const [a, b] = await Promise.all([first, second]);
    expect(calls).toBe(8);
    expect(a?.byConversation.c.today).toBe(2);
    expect(b?.byConversation.c.today).toBe(2);
    await readCursorConversationUsage(NOW, opts);
    expect(calls).toBe(8);
    expect(a?.complete).toBe(true);
  });

  test("a scan cut off before the 90d start is not cached", async () => {
    let calls = 0;
    const fetchImpl = async () => {
      calls += 1;
      return { ok: true, json: async () => ({ usageEventsDisplay: Array.from({ length: PAGE_SIZE }, (_, i) => item("recent", NOW, 1, `cut-${calls}-${i}`)) }) };
    };
    const first = await readCursorConversationUsage(NOW, { token: "token-truncated-scan", fetchImpl, maxPages: 1 });
    expect(first?.complete).toBe(false);
    expect(first?.oldest).toBeGreaterThan(periodStartMs(NOW)["90d"]);
    const after = calls;
    await readCursorConversationUsage(NOW, { token: "token-truncated-scan", fetchImpl, maxPages: 1 });
    expect(calls).toBe(after * 2);
  });
});
