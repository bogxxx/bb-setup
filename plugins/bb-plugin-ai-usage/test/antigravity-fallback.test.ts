// A card named Gravity or Antigravity is the one Antigravity login when the fleet has exactly one real
// login. Percent drift is not a second card. An email stays a real login, and two real logins keep the fallback.
import { describe, expect, test } from "bun:test";
import demoTeam from "../demo/team.json" with { type: "json" };
import { foldAntigravityFallbacks } from "../src/local-providers";
import { readReport, type Quota, type Report, type TeamAccount, type Window } from "../src/report";

const RESET = "2027-01-15T00:00:00.000Z";
const GEMINI_5H = "Gemini · 5-hour";
const GEMINI_WEEK = "Gemini · weekly";
const CLAUDE_5H = "Claude & GPT · 5-hour";
const CLAUDE_WEEK = "Claude & GPT · weekly";
const ARGON = "Gemini 4 Argon";
const OPUS = "Claude Opus 5.5";
const GPT_OSS = "GPT-OSS 120B";

const usage = (sevenDay: number) => ({ today: 0, "7d": sevenDay, "30d": sevenDay, "90d": sevenDay });

function account(name: string, over: Partial<TeamAccount> = {}): TeamAccount {
  return {
    label: name,
    name,
    alias: null,
    subscription: true,
    current: true,
    devices: ["device-a"],
    plan: null,
    state: "ok",
    quota: null,
    sessions: 0,
    usage: usage(0),
    burn: null,
    users: 1,
    busiest: null,
    last_active_at: null,
    no_reading: null,
    extra_usage: null,
    ...over,
  };
}

function win(name: string, percent: number): Window {
  return {
    name,
    percent,
    resets_at: RESET,
    minutes: null,
    main: false,
    limits: true,
    stale: false,
    reset: false,
    unread: false,
    state: "ok",
    forecast: null,
  };
}

function quota(device: string, observedAt: string, stale: boolean, windows: Window[]): Quota {
  return { observed_at: observedAt, age_seconds: 0, stale, device, windows };
}

function reportOf(groups: { provider: string; accounts: TeamAccount[] }[]): Report {
  const report = readReport(structuredClone(demoTeam));
  report.team.providers = groups;
  return report;
}

function antigravity(accounts: TeamAccount[]): Report {
  return reportOf([{ provider: "antigravity", accounts }]);
}

function screenshotAccounts(): [TeamAccount, TeamAccount] {
  const real = account("krechko.bogdan", {
    plan: "Google AI Pro",
    devices: ["oracle", "second-host", "predator"],
    sessions: 4,
    usage: { today: 1, "7d": 2, "30d": 3, "90d": 4 },
    burn: { today: 5, "7d": 6, "30d": 7, "90d": 8 },
    quota: quota("oracle", "2026-12-09T18:00:00.000Z", false, [
      win(GEMINI_5H, 11),
      win(GEMINI_WEEK, 22),
      win(CLAUDE_5H, 33),
      win(CLAUDE_WEEK, 44),
      win(ARGON, 55),
      win(OPUS, 66),
    ]),
  });
  const fallback = account("Gravity", {
    plan: null,
    devices: ["grok-box"],
    sessions: 9,
    usage: { today: 0, "7d": 100, "30d": 0, "90d": 0 },
    burn: { today: 0, "7d": 200, "30d": 0, "90d": 0 },
    quota: quota("grok-box", "2026-12-08T12:00:00.000Z", true, [win(GEMINI_5H, 90), win(GEMINI_WEEK, 90), win(CLAUDE_5H, 90), win(CLAUDE_WEEK, 90)]),
  });
  return [real, fallback];
}

function expectScreenshot(report: Report, devicesBefore: number): void {
  expect(report.team.devices.length).toBe(devicesBefore);
  const accounts = report.team.providers.find((p) => p.provider === "antigravity")!.accounts;
  expect(accounts).toHaveLength(1);
  const login = accounts[0]!;
  expect(login.name).toBe("krechko.bogdan");
  expect(login.label).toBe("krechko.bogdan");
  expect(login.plan).toBe("Google AI Pro");
  expect(login.devices).toEqual(["oracle", "second-host", "predator", "grok-box"]);
  expect(login.users).toBe(1);
  expect(login.sessions).toBe(4);
  expect(login.usage["7d"]).toBe(2);
  expect(login.burn!["7d"]).toBe(6);
  expect(login.quota!.windows.map((w) => w.name)).toEqual([GEMINI_5H, GEMINI_WEEK, CLAUDE_5H, CLAUDE_WEEK, ARGON, OPUS]);
  expect(login.quota!.windows.find((w) => w.name === GEMINI_WEEK)!.percent).toBe(22);
  expect(login.quota!.observed_at).toBe("2026-12-09T18:00:00.000Z");
  expect(login.quota!.device).toBe("oracle");
  expect(login.quota!.stale).toBe(false);
  expect(accounts.some((a) => a.name === "Gravity")).toBe(false);
}

describe("Antigravity fallback cards", () => {
  test("a Gravity card folds into the one real login", () => {
    const [real, fallback] = screenshotAccounts();
    const report = antigravity([real, fallback]);
    const devicesBefore = report.team.devices.length;
    foldAntigravityFallbacks(report);
    expectScreenshot(report, devicesBefore);
  });

  test("the same fold with Gravity listed first keeps the real machines in front", () => {
    const [real, fallback] = screenshotAccounts();
    const report = antigravity([fallback, real]);
    const devicesBefore = report.team.devices.length;
    foldAntigravityFallbacks(report);
    expectScreenshot(report, devicesBefore);
  });

  test("a new machine's antigravity card folds into the real login", () => {
    const real = account("krechko.bogdan", { devices: ["oracle", "second-host"], plan: "Google AI Pro" });
    // This is the shape mergeMachine leaves for an offline snapshot.
    const offline = account("antigravity", { devices: ["new-host"] });
    const report = antigravity([real, offline]);
    foldAntigravityFallbacks(report);
    const accounts = report.team.providers.find((p) => p.provider === "antigravity")!.accounts;
    expect(accounts).toHaveLength(1);
    expect(accounts[0]!.name).toBe("krechko.bogdan");
    expect(accounts[0]!.devices).toEqual(["oracle", "second-host", "new-host"]);
  });

  test("a Gravity card with no real login stays", () => {
    const report = antigravity([account("Gravity", { devices: ["grok-box"] })]);
    foldAntigravityFallbacks(report);
    const group = report.team.providers.find((p) => p.provider === "antigravity");
    expect(group).toBeDefined();
    expect(group!.accounts.map((a) => a.name)).toEqual(["Gravity"]);
    expect(group!.accounts[0]!.devices).toEqual(["grok-box"]);
  });

  test("two real emails keep the Gravity card", () => {
    const report = antigravity([
      account("first@example.com", { devices: ["oracle"] }),
      account("second@example.com", { devices: ["second-host"] }),
      account("Gravity", { devices: ["grok-box"] }),
    ]);
    foldAntigravityFallbacks(report);
    const accounts = report.team.providers.find((p) => p.provider === "antigravity")!.accounts;
    expect(accounts.map((a) => a.name)).toEqual(["first@example.com", "second@example.com", "Gravity"]);
    expect(accounts[0]!.devices).toEqual(["oracle"]);
    expect(accounts[1]!.devices).toEqual(["second-host"]);
  });

  test("a different plan keeps the fallback card off the real login", () => {
    const report = antigravity([
      account("krechko.bogdan", { plan: "Google AI Pro", devices: ["oracle"] }),
      account("Gravity", { plan: "Google AI Ultra", devices: ["grok-box"] }),
    ]);
    foldAntigravityFallbacks(report);
    const accounts = report.team.providers.find((p) => p.provider === "antigravity")!.accounts;
    expect(accounts.map((a) => [a.name, a.plan])).toEqual([
      ["krechko.bogdan", "Google AI Pro"],
      ["Gravity", "Google AI Ultra"],
    ]);
    expect(accounts[0]!.devices).toEqual(["oracle"]);
  });

  test("the same plan folds and the real plan is kept", () => {
    const report = antigravity([
      account("krechko.bogdan", { plan: "Google AI Pro", devices: ["oracle"] }),
      account("Gravity", { plan: "Google AI Pro", devices: ["grok-box"] }),
    ]);
    foldAntigravityFallbacks(report);
    const accounts = report.team.providers.find((p) => p.provider === "antigravity")!.accounts;
    expect(accounts).toHaveLength(1);
    expect(accounts[0]!.plan).toBe("Google AI Pro");
    expect(accounts[0]!.devices).toEqual(["oracle", "grok-box"]);
  });

  test("a null plan folds and a conflicting plan stays", () => {
    const report = antigravity([
      account("krechko.bogdan", { plan: "Google AI Pro", devices: ["oracle"] }),
      account("Gravity", { plan: null, devices: ["grok-box"] }),
      account("Antigravity", { plan: "Google AI Ultra", devices: ["ultra-host"] }),
    ]);
    foldAntigravityFallbacks(report);
    const accounts = report.team.providers.find((p) => p.provider === "antigravity")!.accounts;
    expect(accounts.map((a) => a.name)).toEqual(["krechko.bogdan", "Antigravity"]);
    expect(accounts[0]!.devices).toEqual(["oracle", "grok-box"]);
    expect(accounts[1]!.plan).toBe("Google AI Ultra");
    expect(accounts[1]!.devices).toEqual(["ultra-host"]);
  });

  test("a signed-out Antigravity card appends its device and leaves the real quota", () => {
    const realQuota = quota("oracle", "2026-12-09T18:00:00.000Z", false, [win(GEMINI_WEEK, 22)]);
    const real = account("krechko.bogdan", { devices: ["oracle"], quota: realQuota });
    const report = antigravity([real, account("Antigravity", { quota: null, devices: ["signed-out-host"] })]);
    foldAntigravityFallbacks(report);
    const accounts = report.team.providers.find((p) => p.provider === "antigravity")!.accounts;
    expect(accounts).toHaveLength(1);
    expect(accounts[0]!.devices).toEqual(["oracle", "signed-out-host"]);
    expect(accounts[0]!.quota).toBe(realQuota);
    expect(accounts[0]!.quota!.observed_at).toBe("2026-12-09T18:00:00.000Z");
    expect(accounts[0]!.quota!.windows[0]!.percent).toBe(22);
  });

  test("a signed-out Antigravity card alone stays", () => {
    const report = antigravity([account("Antigravity", { quota: null, devices: ["signed-out-host"] })]);
    foldAntigravityFallbacks(report);
    const group = report.team.providers.find((p) => p.provider === "antigravity");
    expect(group).toBeDefined();
    expect(group!.accounts.map((a) => a.name)).toEqual(["Antigravity"]);
  });

  test("a newer percent replaces the shared window and the real device stays on the quota", () => {
    const real = account("krechko.bogdan", {
      devices: ["oracle"],
      quota: quota("oracle", "2026-12-09T12:00:00.000Z", false, [win(GEMINI_WEEK, 10), win(OPUS, 20)]),
    });
    const fallback = account("Gravity", {
      devices: ["grok-box"],
      quota: quota("grok-box", "2026-12-09T18:00:00.000Z", false, [win(GEMINI_WEEK, 55), win(GPT_OSS, 30)]),
    });
    const report = antigravity([real, fallback]);
    foldAntigravityFallbacks(report);
    const accounts = report.team.providers.find((p) => p.provider === "antigravity")!.accounts;
    expect(accounts).toHaveLength(1);
    const login = accounts[0]!;
    const windows = Object.fromEntries(login.quota!.windows.map((w) => [w.name, w.percent]));
    expect(login.quota!.observed_at).toBe("2026-12-09T18:00:00.000Z");
    expect(windows[GEMINI_WEEK]).toBe(55);
    expect(windows[OPUS]).toBe(20);
    expect(windows[GPT_OSS]).toBe(30);
    expect(login.quota!.device).toBe("oracle");
  });

  test("a Gravity card on another provider stays while the Antigravity one folds", () => {
    const report = reportOf([
      { provider: "claude", accounts: [account("Gravity", { devices: ["claude-host"] })] },
      { provider: "antigravity", accounts: [account("krechko.bogdan", { devices: ["oracle"] }), account("Gravity", { devices: ["grok-box"] })] },
    ]);
    foldAntigravityFallbacks(report);
    const claude = report.team.providers.find((p) => p.provider === "claude")!;
    expect(claude.accounts.map((a) => a.name)).toEqual(["Gravity"]);
    expect(claude.accounts[0]!.devices).toEqual(["claude-host"]);
    const agy = report.team.providers.find((p) => p.provider === "antigravity")!.accounts;
    expect(agy).toHaveLength(1);
    expect(agy[0]!.name).toBe("krechko.bogdan");
    expect(agy[0]!.devices).toEqual(["oracle", "grok-box"]);
  });

  test("gravity@example.com stays, and a separate Gravity card folds into it", () => {
    const only = antigravity([account("gravity@example.com", { devices: ["oracle"] })]);
    foldAntigravityFallbacks(only);
    expect(only.team.providers.find((p) => p.provider === "antigravity")!.accounts.map((a) => a.name)).toEqual(["gravity@example.com"]);

    const both = antigravity([account("gravity@example.com", { devices: ["oracle"] }), account("Gravity", { devices: ["grok-box"] })]);
    foldAntigravityFallbacks(both);
    const accounts = both.team.providers.find((p) => p.provider === "antigravity")!.accounts;
    expect(accounts.map((a) => a.name)).toEqual(["gravity@example.com"]);
    expect(accounts[0]!.devices).toEqual(["oracle", "grok-box"]);
  });

  test("Gravity and Antigravity with no real login stay on their own devices", () => {
    const report = antigravity([account("Gravity", { devices: ["a"] }), account("Antigravity", { devices: ["b"] })]);
    foldAntigravityFallbacks(report);
    const accounts = report.team.providers.find((p) => p.provider === "antigravity")!.accounts;
    expect(accounts.map((a) => [a.name, a.devices])).toEqual([
      ["Gravity", ["a"]],
      ["Antigravity", ["b"]],
    ]);
  });
  test("unknown cards from three machines with the same resets become one card", () => {
    const at = (h: number) => `2026-12-12T${String(h).padStart(2, "0")}:00:00.000Z`;
    const report = antigravity([
      account("unknown", { devices: ["bohdan.krechko@mac"], users: 1, last_active_at: at(23), quota: quota("mac", at(22), false, [win(GEMINI_WEEK, 10), win(GEMINI_5H, 38)]) }),
      account("unknown on opc", { label: "unknown on opc@oracle", devices: ["opc@oracle"], users: 0, quota: quota("oracle", at(23), false, [win(GEMINI_WEEK, 9), win(GEMINI_5H, 37)]) }),
      account("unknown on krech", { label: "unknown on krech@predator", devices: ["krech@predator"], users: 0, quota: quota("predator", at(21), true, [win(GEMINI_WEEK, 5), win(GEMINI_5H, 17)]) }),
    ]);
    foldAntigravityFallbacks(report);
    const accounts = report.team.providers.find((p) => p.provider === "antigravity")!.accounts;
    expect(accounts).toHaveLength(1);
    const card = accounts[0]!;
    expect(card.name).toBe("unknown");
    expect(card.label).toBe("unknown");
    expect([...card.devices].sort()).toEqual(["bohdan.krechko@mac", "krech@predator", "opc@oracle"]);
    expect(card.users).toBe(1);
    expect(card.last_active_at).toBe(at(23));
    // The freshest reading (oracle, 23:00) leads.
    expect(card.quota!.observed_at).toBe(at(23));
    expect(card.quota!.windows.find((w) => w.name === GEMINI_5H)!.percent).toBe(37);
  });

  test("unknown cards with different resets stay apart", () => {
    const other = { ...win(GEMINI_5H, 50), resets_at: "2027-02-01T00:00:00.000Z" };
    const report = antigravity([
      account("unknown", { devices: ["a"], quota: quota("a", "2026-12-12T22:00:00.000Z", false, [win(GEMINI_5H, 10)]) }),
      account("unknown on b", { devices: ["b"], quota: quota("b", "2026-12-12T22:00:00.000Z", false, [other]) }),
    ]);
    foldAntigravityFallbacks(report);
    expect(report.team.providers.find((p) => p.provider === "antigravity")!.accounts.map((a) => a.name)).toEqual(["unknown", "unknown on b"]);
  });

  test("an unknown on <user> card folds into the one real login", () => {
    const report = antigravity([
      account("krechko.bogdan", { devices: ["oracle"], quota: quota("oracle", "2026-12-12T22:00:00.000Z", false, [win(GEMINI_5H, 10)]) }),
      account("unknown on krech", { devices: ["krech@predator"], quota: quota("predator", "2026-12-12T21:00:00.000Z", false, [win(GEMINI_5H, 20)]) }),
    ]);
    foldAntigravityFallbacks(report);
    const accounts = report.team.providers.find((p) => p.provider === "antigravity")!.accounts;
    expect(accounts.map((a) => a.name)).toEqual(["krechko.bogdan"]);
    expect(accounts[0]!.devices).toEqual(["oracle", "krech@predator"]);
  });
});
