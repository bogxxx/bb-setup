import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { cardWindows, left, windowLabel } from "../src/format";
import { mergeMeasured } from "../src/local-providers";
import { applyPool, applyPoolExtraUsage, applyPoolQuota, poolStatusSchema, type PoolStatus } from "../src/pool";
import { readReport, type Report } from "../src/report";

const report = (): Report => readReport(JSON.parse(readFileSync(path.join(import.meta.dir, "../demo/team.json"), "utf8")));
const pool = (accounts: unknown[]): PoolStatus["accounts"] => poolStatusSchema.parse({ accounts }).accounts;
const allowed = { status: "allowed", observedAt: "2026-11-07T10:00:00Z" };

function claudeAccounts(r: Report) {
  return r.team.providers.find((p) => p.provider === "claude")!.accounts;
}

describe("applyPoolExtraUsage", () => {
  test("a Claude account takes the extra usage of the pool account with its email", () => {
    const r = applyPoolExtraUsage(report(), pool([{ provider: "claude", email: "mira@studio.dev", extraUsage: allowed }]));
    const [mira, leo, unknown] = claudeAccounts(r);
    expect(mira!.extra_usage).toEqual({ status: "allowed", observed_at: "2026-11-07T10:00:00Z" });
    expect(leo!.extra_usage).toBeNull();
    expect(unknown!.extra_usage).toBeNull();
  });

  test("the match ignores case", () => {
    const r = applyPoolExtraUsage(report(), pool([{ provider: "claude", email: "Mira@Studio.DEV", extraUsage: { status: "rejected", observedAt: null } }]));
    expect(claudeAccounts(r)[0]!.extra_usage).toEqual({ status: "rejected", observed_at: null });
  });

  test("an account with no pool account of its email keeps null", () => {
    const r = applyPoolExtraUsage(report(), pool([{ provider: "claude", email: "someone@else.dev", extraUsage: allowed }]));
    expect(claudeAccounts(r).every((a) => a.extra_usage === null)).toBe(true);
  });

  test("two pool accounts with the same email are ambiguous and skipped", () => {
    const r = applyPoolExtraUsage(report(), pool([
      { provider: "claude", email: "mira@studio.dev", extraUsage: allowed },
      { provider: "claude", email: "mira@studio.dev", extraUsage: { status: "rejected", observedAt: null } },
    ]));
    expect(claudeAccounts(r)[0]!.extra_usage).toBeNull();
  });

  test("a pool account with no extra usage reading sets nothing", () => {
    const r = applyPoolExtraUsage(report(), pool([{ provider: "claude", email: "mira@studio.dev", extraUsage: null }]));
    expect(claudeAccounts(r)[0]!.extra_usage).toBeNull();
  });

  test("pool accounts of another provider are ignored", () => {
    const r = applyPoolExtraUsage(report(), pool([{ provider: "codex", email: "mira@studio.dev", extraUsage: allowed }]));
    expect(claudeAccounts(r)[0]!.extra_usage).toBeNull();
    const codex = r.team.providers.find((p) => p.provider === "codex")!.accounts;
    expect(codex.every((a) => a.extra_usage === null)).toBe(true);
  });

  test("the report it is given is not changed", () => {
    const before = report();
    applyPoolExtraUsage(before, pool([{ provider: "claude", email: "mira@studio.dev", extraUsage: allowed }]));
    expect(claudeAccounts(before)[0]!.extra_usage).toBeNull();
  });

  test("the pool's epoch milliseconds read as the report's ISO time", () => {
    const r = applyPoolExtraUsage(report(), pool([{ provider: "claude", email: "mira@studio.dev", extraUsage: { status: "rejected", observedAt: 1794076422930, source: "header" } }]));
    expect(claudeAccounts(r)[0]!.extra_usage).toEqual({ status: "rejected", observed_at: "2026-11-07T18:33:42.930Z" });
  });

  test("a pool account without an email or with extra fields still reads", () => {
    const accounts = pool([{ provider: "claude", extraUsage: allowed, plan: "max" }, { provider: "claude", email: "leo@studio.dev", extraUsage: { status: "allowed" } }]);
    const r = applyPoolExtraUsage(report(), accounts);
    expect(claudeAccounts(r)[1]!.extra_usage).toEqual({ status: "allowed", observed_at: null });
  });
});

const OBSERVED = 1795646856068;
const FIVE_RESET = "2026-11-26T01:10:00.108Z";
const WEEK_RESET = "2026-11-27T15:00:00.108Z";

function reportOf(providers: { provider: string; accounts: unknown[] }[]): Report {
  return readReport({ schema_version: 4, team: { providers } });
}

function login(name: string, label: string, observedAt: string, percent: number) {
  return {
    label,
    name,
    devices: ["host-a"],
    plan: "max 5x",
    state: "ok",
    no_reading: "old reading",
    usage: { today: 1, "7d": 2, "30d": 3, "90d": 4 },
    burn: { today: 5, "7d": 6, "30d": 7, "90d": 8 },
    extra_usage: { status: "allowed", observed_at: "2026-11-01T00:00:00Z" },
    quota: {
      observed_at: observedAt,
      age_seconds: 99,
      stale: false,
      device: "host-a",
      windows: [
        { name: "5h", percent, resets_at: FIVE_RESET, minutes: 300, main: false, limits: true, stale: false, reset: false, unread: false, state: "ok" },
        { name: "7d", percent: percent + 1, resets_at: WEEK_RESET, minutes: 10080, main: true, limits: true, stale: false, reset: false, unread: false, state: "ok" },
      ],
    },
  };
}

function liveClaude(observedAt = OBSERVED) {
  return {
    provider: "claude",
    email: "krechko.bogdan@gmail.com",
    observedAt,
    extraUsage: { status: "rejected", observedAt, source: "usage" },
    limitWindows: [
      { slot: "primary", windowMinutes: 300, utilization: 1, resetAt: Date.parse(FIVE_RESET), status: "rejected", observedAt, source: "usage" },
      { slot: "secondary", windowMinutes: 10080, utilization: 0.47, resetAt: Date.parse(WEEK_RESET), status: "allowed", observedAt, source: "usage" },
    ],
    familyWeekly: {
      fable: { utilization: 0.16, resetAt: Date.parse(WEEK_RESET), status: "allowed", observedAt, source: "usage" },
      sonnet: null,
      opus: null,
      haiku: null,
      other: null,
    },
  };
}

function liveCodex(observedAt: number) {
  return {
    provider: "codex",
    email: "krechko.bogdan@gmail.com",
    observedAt,
    extraUsage: { status: "rejected", observedAt, source: "usage" },
    limitWindows: [
      { slot: "primary", windowMinutes: 43200, utilization: 1, resetAt: observedAt + 86_400_000, status: "rejected", observedAt, source: "usage" },
    ],
    familyWeekly: { fable: null, sonnet: null, opus: null, haiku: null, other: null },
  };
}

function claudeCache(observedAt: string, five: number, week: number, fable: number) {
  return {
    hostName: "cache-host",
    user: "u",
    providers: [
      {
        provider: "claude",
        name: "krechko.bogdan@gmail.com",
        plan: "max 5x",
        observedAt,
        windows: [
          { name: "5h", percentUsed: five, resetsAt: FIVE_RESET },
          { name: "7d", percentUsed: week, resetsAt: WEEK_RESET },
          { name: "7d Fable", percentUsed: fable, resetsAt: WEEK_RESET },
        ],
      },
    ],
  };
}

describe("applyPoolQuota", () => {
  test("maps the live pool shape onto the one Claude card", () => {
    const now = OBSERVED + 60_000;
    const before = reportOf([{ provider: "claude", accounts: [login("krechko.bogdan", "krechko.bogdan@gmail.com", "2026-11-24T22:00:09.861Z", 10)] }]);
    const r = applyPool(before, pool([liveClaude(), liveCodex(OBSERVED + 1)]), now);
    const accounts = claudeAccounts(r);
    expect(accounts).toHaveLength(1);
    const card = accounts[0]!;
    expect(card.quota!.observed_at).toBe(new Date(OBSERVED).toISOString());
    expect(card.quota!.stale).toBe(false);
    expect(card.quota!.device).toBeNull();
    expect(card.quota!.age_seconds).toBe(60);
    const windows = card.quota!.windows;
    expect(windows[0]).toMatchObject({ name: "5h", percent: 100, minutes: 300, main: false, reset: false, unread: false, state: "out" });
    expect(windows[1]).toMatchObject({ name: "7d", percent: 47, minutes: 10080, main: true, state: "ok" });
    expect(windows[2]).toMatchObject({ name: "7d Fable", percent: 16, minutes: 10080, main: false, state: "ok" });
    const shown = cardWindows("claude", card);
    expect(shown.map(windowLabel)).toEqual(["5-hour", "Weekly · all models", "Weekly · Fable"]);
    expect(left(shown[0])).toBe("0%");
    expect(card.extra_usage!.status).toBe("rejected");
    expect(card.state).toBe("out");
    expect(card.no_reading).toBeNull();
    expect(card.devices).toEqual(["host-a"]);
    expect(card.plan).toBe("max 5x");
    expect(card.usage).toEqual({ today: 1, "7d": 2, "30d": 3, "90d": 4 });
    expect(card.burn).toEqual({ today: 5, "7d": 6, "30d": 7, "90d": 8 });
    expect(claudeAccounts(before)[0]!.quota!.windows[0]!.percent).toBe(10);
  });

  test("sameLoginName matches a bare name with the gmail label or an empty label, and not another email", () => {
    const old = "2026-11-20T00:00:00.000Z";
    const r = applyPoolQuota(
      reportOf([{
        provider: "claude",
        accounts: [
          login("krechko.bogdan", "krechko.bogdan@gmail.com", old, 1),
          login("krechko.bogdan", "", old, 2),
          login("krechko.bogdan", "krechko.bogdan@other.com", old, 3),
        ],
      }]),
      pool([liveClaude()]),
      OBSERVED + 60_000,
    );
    const [gmail, bare, other] = claudeAccounts(r);
    const iso = new Date(OBSERVED).toISOString();
    expect(gmail!.quota!.observed_at).toBe(iso);
    expect(gmail!.name).toBe("krechko.bogdan");
    expect(gmail!.label).toBe("krechko.bogdan@gmail.com");
    expect(bare!.quota!.observed_at).toBe(iso);
    expect(bare!.name).toBe("krechko.bogdan");
    expect(bare!.label).toBe("");
    expect(other!.quota!.observed_at).toBe(old);
    expect(other!.quota!.windows[0]!.percent).toBe(3);
    expect(other!.label).toBe("krechko.bogdan@other.com");
  });

  test("a pool Claude email with no card does not add an account", () => {
    const r = applyPool(
      reportOf([{ provider: "claude", accounts: [login("mira", "mira@studio.dev", "2026-11-20T00:00:00.000Z", 10)] }]),
      pool([liveClaude()]),
      OBSERVED + 60_000,
    );
    expect(claudeAccounts(r).map((a) => [a.name, a.label])).toEqual([["mira", "mira@studio.dev"]]);
    expect(claudeAccounts(r)[0]!.quota!.windows[0]!.percent).toBe(10);
  });

  test("a newer pool replaces the card and an older claude.json leaves those windows", () => {
    const now = Date.now();
    const poolAt = now - 2 * 60_000;
    const r = applyPool(
      reportOf([{ provider: "claude", accounts: [login("krechko.bogdan", "krechko.bogdan@gmail.com", new Date(poolAt - 3_600_000).toISOString(), 10)] }]),
      pool([liveClaude(poolAt)]),
      now,
    );
    expect(claudeAccounts(r)[0]!.quota!.windows.map((w) => [w.name, w.percent])).toEqual([
      ["5h", 100],
      ["7d", 47],
      ["7d Fable", 16],
    ]);
    expect(claudeAccounts(r)[0]!.quota!.device).toBeNull();
    mergeMeasured(r, claudeCache(new Date(poolAt - 3_600_000).toISOString(), 5, 6, 7));
    expect(claudeAccounts(r)).toHaveLength(1);
    const card = claudeAccounts(r)[0]!;
    expect(card.quota!.observed_at).toBe(new Date(poolAt).toISOString());
    expect(card.quota!.device).toBeNull();
    expect(card.quota!.windows.map((w) => [w.name, w.percent])).toEqual([
      ["5h", 100],
      ["7d", 47],
      ["7d Fable", 16],
    ]);
    expect(card.plan).toBe("max 5x");
    expect(card.usage).toEqual({ today: 1, "7d": 2, "30d": 3, "90d": 4 });
    expect(card.burn).toEqual({ today: 5, "7d": 6, "30d": 7, "90d": 8 });
  });

  test("a card already newer than the pool stays, and a later mergeMeasured with a newer claude.json replaces the pool windows", () => {
    const now = Date.now();
    const poolAt = now - 5 * 60_000;
    const cardAt = new Date(now - 60_000).toISOString();
    const stayed = applyPool(
      reportOf([{ provider: "claude", accounts: [login("krechko.bogdan", "krechko.bogdan@gmail.com", cardAt, 12)] }]),
      pool([liveClaude(poolAt)]),
      now,
    );
    const stayedCard = claudeAccounts(stayed)[0]!;
    expect(stayedCard.quota!.observed_at).toBe(cardAt);
    expect(stayedCard.quota!.windows.map((w) => w.percent)).toEqual([12, 13]);
    expect(stayedCard.quota!.device).toBe("host-a");

    const pooled = applyPool(
      reportOf([{ provider: "claude", accounts: [login("krechko.bogdan", "krechko.bogdan@gmail.com", new Date(poolAt - 3_600_000).toISOString(), 10)] }]),
      pool([liveClaude(poolAt)]),
      now,
    );
    expect(claudeAccounts(pooled)[0]!.quota!.windows.map((w) => w.percent)).toEqual([100, 47, 16]);
    const machineAt = new Date(now - 10_000).toISOString();
    mergeMeasured(pooled, claudeCache(machineAt, 55, 66, 8));
    expect(claudeAccounts(pooled)).toHaveLength(1);
    const card = claudeAccounts(pooled)[0]!;
    expect(card.quota!.observed_at).toBe(machineAt);
    expect(card.quota!.device).toBe("cache-host");
    expect(card.quota!.windows.map((w) => [w.name, w.percent])).toEqual([
      ["5h", 55],
      ["7d", 66],
      ["7d Fable", 8],
    ]);
  });

  test("a pool codex account with fresher limitWindows does not change any Codex card", () => {
    const now = Date.now();
    const old = "2026-11-20T00:00:00.000Z";
    const before = reportOf([
      { provider: "codex", accounts: [login("krechko.bogdan", "krechko.bogdan@gmail.com", old, 40)] },
      { provider: "claude", accounts: [login("krechko.bogdan", "krechko.bogdan@gmail.com", old, 11)] },
    ]);
    const codexBefore = structuredClone(before.team.providers.find((p) => p.provider === "codex"));
    const r = applyPool(before, pool([liveCodex(now)]), now);
    expect(r.team.providers.find((p) => p.provider === "codex")).toEqual(codexBefore);
    expect(r.team.providers.find((p) => p.provider === "codex")!.accounts).toHaveLength(1);
    expect(claudeAccounts(r)).toHaveLength(1);
    expect(claudeAccounts(r)[0]!.quota!.windows.map((w) => w.percent)).toEqual([11, 12]);
  });
});
