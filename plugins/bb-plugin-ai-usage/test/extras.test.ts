// The extras call settles inside its budget even when a provider stalls, and
// Copilot is read on every system: Windows from its credential store, macOS and
// Linux through gh.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { claudeFromConfig, copilotFromReading, copilotReader, GH_COPILOT_JQ, measureUsage } from "../src/measure";

describe("measureUsage budget", () => {
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, fetch: globalThis.fetch };
  let home: string;

  beforeAll(() => {
    // A Codex login, so the Codex request runs; its fetch never answers unless the budget ends it.
    home = mkdtempSync(path.join(os.tmpdir(), "ai-usage-budget-"));
    mkdirSync(path.join(home, ".codex"), { recursive: true });
    writeFileSync(
      path.join(home, ".codex", "auth.json"),
      JSON.stringify({ tokens: { access_token: "made-up", account_id: "made-up", id_token: "" } }),
    );
    process.env.HOME = home;
    process.env.USERPROFILE = home;
    globalThis.fetch = ((_url: unknown, init?: { signal?: AbortSignal }) =>
      new Promise((_, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      })) as typeof fetch;
  });

  afterAll(() => {
    globalThis.fetch = saved.fetch;
    process.env.HOME = saved.HOME;
    process.env.USERPROFILE = saved.USERPROFILE;
    if (saved.HOME === undefined) delete process.env.HOME;
    if (saved.USERPROFILE === undefined) delete process.env.USERPROFILE;
    rmSync(home, { recursive: true, force: true });
  });

  test("a stalled provider does not hold the call past its budget", async () => {
    const started = Date.now();
    const usage = await measureUsage(6000);
    const took = Date.now() - started;
    expect(took).toBeLessThan(8000);
    expect(usage.providers.some((p) => p.provider === "codex")).toBe(false);
  }, 20_000);

  test("a call with too little budget is refused, not answered with an empty reading", async () => {
    const started = Date.now();
    await expect(measureUsage(0)).rejects.toThrow("extras refused");
    expect(Date.now() - started).toBeLessThan(1000);
  });

  test("time spent waiting behind an earlier call counts against the budget", async () => {
    const first = measureUsage(6000);
    const second = measureUsage(6000).then(() => "answered", (error: Error) => error.message);
    await first;
    expect(await second).toContain("waited");
  }, 20_000);
});

describe("Copilot on every system", () => {
  test("Windows reads its credential store; macOS and Linux ask gh", () => {
    expect(copilotReader("win32")).toBe("windows");
    expect(copilotReader("darwin")).toBe("gh");
    expect(copilotReader("linux")).toBe("gh");
  });

  test("a gh reading becomes the Copilot login with its windows", () => {
    const reading = JSON.stringify({
      plan: "business",
      login: "example-login",
      windows: [{ name: "premium_interactions", percentUsed: 20, resetsAt: "2026-12-01T00:00:00Z" }],
    });
    expect(copilotFromReading(reading)).toEqual({
      provider: "copilot",
      name: "example-login",
      plan: "business",
      windows: [{ name: "premium_interactions", percentUsed: 20, resetsAt: "2026-12-01T00:00:00Z" }],
    });
  });

  test("a gh reading without a login or a window is no reading", () => {
    expect(copilotFromReading(JSON.stringify({ plan: "business", login: "", windows: [{ name: "x", percentUsed: 1, resetsAt: null }] }))).toBeNull();
    expect(copilotFromReading(JSON.stringify({ plan: "business", login: "someone", windows: [] }))).toBeNull();
    expect(copilotFromReading("not json")).toBeNull();
  });

  test("the gh filter names the fields the reader needs", () => {
    for (const field of ["copilot_plan", "login", "quota_snapshots", "percent_remaining", "quota_reset_date_utc"]) {
      expect(GH_COPILOT_JQ).toContain(field);
    }
  });
});

describe("Claude config cache", () => {
  const fetchedAtMs = 1_795_557_609_861;
  const observedAt = new Date(fetchedAtMs).toISOString();
  const config = (utilization: Record<string, unknown>, oauth: Record<string, unknown> = {}, cache: Record<string, unknown> = {}) => ({
    oauthAccount: { emailAddress: "krechko.bogdan@gmail.com", accountUuid: "acct-1", organizationRateLimitTier: "default_claude_max_5x", ...oauth },
    cachedUsageUtilization: { fetchedAtMs, accountUuid: "acct-1", utilization, ...cache },
  });

  test("reads the weekly limit, the session, a family, when it was fetched, and the plan", () => {
    const reading = claudeFromConfig(
      config({
        seven_day: { utilization: 16, resets_at: "2026-11-27T14:59:59.764Z" },
        five_hour: { utilization: 40, resets_at: "2026-11-24T23:59:59.764Z" },
        limits: [
          { kind: "weekly_all", percent: 99, resets_at: "2026-11-27T00:00:00Z" },
          { kind: "session", percent: 98, resets_at: "2026-11-24T00:00:00Z" },
          { kind: "weekly_scoped", percent: 3, resets_at: "2026-11-27T15:00:00Z", scope: { model: { display_name: "Fable" } } },
        ],
      }),
    );
    expect(reading).toEqual({
      provider: "claude",
      name: "krechko.bogdan@gmail.com",
      plan: "max 5x",
      observedAt,
      windows: [
        { name: "7d", percentUsed: 16, resetsAt: "2026-11-27T14:59:59.764Z" },
        { name: "5h", percentUsed: 40, resetsAt: "2026-11-24T23:59:59.764Z" },
        { name: "7d Fable", percentUsed: 3, resetsAt: "2026-11-27T15:00:00Z" },
      ],
    });
  });

  test("limits entries supply the weekly and session windows when the named blocks are absent", () => {
    const reading = claudeFromConfig(
      config({
        limits: [
          { kind: "session", percent: 40, resets_at: "2026-11-24T23:59:59Z" },
          { kind: "weekly_all", percent: 16, resets_at: "2026-11-27T14:59:59Z" },
          { kind: "weekly_scoped", percent: 3, resets_at: "2026-11-27T15:00:00Z", scope: { model: { display_name: " Fable " } } },
        ],
      }),
    );
    expect(reading?.windows.map((w) => [w.name, w.percentUsed])).toEqual([
      ["7d", 16],
      ["5h", 40],
      ["7d Fable", 3],
    ]);
    expect(claudeFromConfig(config({ five_hour: { utilization: 1, resets_at: null } }, { organizationRateLimitTier: null, userRateLimitTier: "default_claude_pro" }))?.plan).toBe("pro");
    expect(claudeFromConfig(config({ five_hour: { utilization: 1, resets_at: null } }, { organizationRateLimitTier: "default_claude_max_20x" }))?.plan).toBe("max 20x");
    expect(claudeFromConfig(config({ five_hour: { utilization: 1, resets_at: null } }, { organizationRateLimitTier: "team" }))?.plan).toBeNull();
  });

  test("a cache for a different account is not this login", () => {
    const utilization = { seven_day: { utilization: 16, resets_at: "2026-11-27T00:00:00Z" } };
    expect(claudeFromConfig(config(utilization, {}, { accountUuid: "acct-2" }))).toBeNull();
    expect(claudeFromConfig(config(utilization, { accountUuid: "" }, { accountUuid: "acct-2" }))?.name).toBe("krechko.bogdan@gmail.com");
    expect(claudeFromConfig(config(utilization, {}, { accountUuid: "" }))?.name).toBe("krechko.bogdan@gmail.com");
  });

  test("a missing fetch time or no windows is no reading", () => {
    expect(claudeFromConfig(config({ seven_day: { utilization: 16, resets_at: null } }, {}, { fetchedAtMs: undefined }))).toBeNull();
    expect(claudeFromConfig(config({ seven_day: { utilization: 16, resets_at: null } }, {}, { fetchedAtMs: 0 }))).toBeNull();
    expect(claudeFromConfig(config({}))).toBeNull();
    expect(claudeFromConfig(config({ five_hour: null, seven_day: { utilization: "16" }, limits: [] }))).toBeNull();
    expect(claudeFromConfig(config({ seven_day: { utilization: 1, resets_at: null } }, { emailAddress: "  " }))).toBeNull();
  });

  test("opus and sonnet blocks fill family windows that limits do not already name", () => {
    const reading = claudeFromConfig(
      config({
        seven_day: { utilization: 10, resets_at: "2026-11-27T00:00:00Z" },
        seven_day_opus: { utilization: 4, resets_at: "2026-11-27T01:00:00Z" },
        seven_day_sonnet: { utilization: 6, resets_at: "2026-11-27T02:00:00Z" },
      }),
    );
    expect(reading?.windows).toEqual([
      { name: "7d", percentUsed: 10, resetsAt: "2026-11-27T00:00:00Z" },
      { name: "7d Opus", percentUsed: 4, resetsAt: "2026-11-27T01:00:00Z" },
      { name: "7d Sonnet", percentUsed: 6, resetsAt: "2026-11-27T02:00:00Z" },
    ]);
    const named = claudeFromConfig(
      config({
        seven_day: { utilization: 10, resets_at: "2026-11-27T00:00:00Z" },
        seven_day_opus: { utilization: 4, resets_at: "2026-11-27T01:00:00Z" },
        seven_day_sonnet: { utilization: 6, resets_at: "2026-11-27T02:00:00Z" },
        limits: [{ kind: "weekly_scoped", percent: 9, resets_at: "2026-11-27T03:00:00Z", scope: { model: { display_name: "Opus" } } }],
      }),
    );
    expect(named?.windows).toEqual([
      { name: "7d", percentUsed: 10, resetsAt: "2026-11-27T00:00:00Z" },
      { name: "7d Opus", percentUsed: 9, resetsAt: "2026-11-27T03:00:00Z" },
      { name: "7d Sonnet", percentUsed: 6, resetsAt: "2026-11-27T02:00:00Z" },
    ]);
  });
});
