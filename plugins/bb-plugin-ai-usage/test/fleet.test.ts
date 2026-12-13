// The fleet view: Burn's token counts land in the machine rows (matched by
// name when the id differs, and for machines that are offline), a stale
// snapshot is marked with its time without a second account, and a report
// read on the server adds no logins of its own.
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { createRequire } from "node:module";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import demoTeam from "../demo/team.json" with { type: "json" };
import { cursorUsageByHost, fillMatrixFromBurn } from "../src/burn-matrix";
import { cardWindows, offlineSuffix } from "../src/format";
import { machineInMatrix, mergeMeasured } from "../src/local-providers";
import { readReport, type Quota, type Report, type TeamAccount, type Usage, type Window } from "../src/report";
import { readTaken } from "../src/take";

const require = createRequire(import.meta.url);
const { DatabaseSync } = require("node:sqlite") as {
  DatabaseSync: new (file: string) => { exec(sql: string): void; prepare(sql: string): { run(...params: unknown[]): void }; close(): void };
};

const NOW = Date.parse("2026-11-04T12:00:00Z");
const TODAY = Date.parse("2026-11-04T09:00:00Z");

/** A data folder with BB's host and thread tables and Burn's token records. */
function dataFolder(
  hosts: [string, string][],
  threads: [string, string, string][],
  tokens: [string, number][],
  counted: { threadId: string; record: Record<string, unknown> }[] = [],
): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ai-usage-fleet-"));
  mkdirSync(path.join(dir, "plugins", "burn"), { recursive: true });
  const bb = new DatabaseSync(path.join(dir, "bb.db"));
  bb.exec(`
    CREATE TABLE hosts (id TEXT PRIMARY KEY, name TEXT);
    CREATE TABLE environments (id TEXT PRIMARY KEY, host_id TEXT);
    CREATE TABLE threads (id TEXT PRIMARY KEY, provider_id TEXT, environment_id TEXT);
    CREATE TABLE plugin_kv (plugin_id TEXT, key TEXT, value TEXT);`);
  for (const [id, name] of hosts) bb.prepare("INSERT INTO hosts VALUES (?, ?)").run(id, name);
  for (const [threadId, provider, hostId] of threads) {
    const env = `env-${hostId}`;
    bb.prepare("INSERT OR IGNORE INTO environments VALUES (?, ?)").run(env, hostId);
    bb.prepare("INSERT INTO threads VALUES (?, ?, ?)").run(threadId, provider, env);
  }
  bb.close();
  const burn = new DatabaseSync(path.join(dir, "plugins", "burn", "data.db"));
  burn.exec("CREATE TABLE usage_records (thread_id TEXT, record TEXT);");
  for (const [threadId, input] of tokens) {
    burn.prepare("INSERT INTO usage_records VALUES (?, ?)").run(threadId, JSON.stringify({ kind: "tokens", at: TODAY, tokens: { input } }));
  }
  for (const row of counted) {
    burn.prepare("INSERT INTO usage_records VALUES (?, ?)").run(row.threadId, JSON.stringify(row.record));
  }
  burn.close();
  return dir;
}

function fresh(): Report {
  const report = readReport(structuredClone(demoTeam));
  report.team.matrix.rows = [];
  return report;
}

const columnOf = (report: Report, provider: string) => report.team.matrix.columns.findIndex((c) => c.provider === provider);

describe("burn fill", () => {
  const predator = { id: "host_predator", name: "predator" };
  const cpc = { id: "host_cpc", name: "CPC" };

  test("matches a row to its machine by name when the id differs, then fills its cell", async () => {
    const dir = dataFolder([[predator.id, predator.name]], [["t1", "claude-code", predator.id]], [["t1", 500_000_000]]);
    try {
      const report = fresh();
      machineInMatrix(report, predator.name, "leo", "stale-id");
      await fillMatrixFromBurn(report, dir, NOW, [predator]);
      const row = report.team.matrix.rows.find((r) => r.device.endsWith("@predator"))!;
      expect(row.device_id).toBe(predator.id);
      expect(row.cells[columnOf(report, "claude")]!.usage["7d"]).toBe(500_000_000);
      expect(report.team.matrix.rows.length).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("adds a row for a machine with burn that has no row, offline or not in the host list", async () => {
    const dir = dataFolder(
      [[predator.id, predator.name], [cpc.id, cpc.name]],
      [["t1", "claude-code", predator.id], ["t2", "acp-github-copilot-cli", cpc.id]],
      [["t1", 1_000], ["t2", 104_000_000]],
    );
    try {
      const report = fresh();
      // Only predator is in the list the caller passes; CPC is found in bb.db and has no row yet.
      await fillMatrixFromBurn(report, dir, NOW, [predator]);
      const cpcRow = report.team.matrix.rows.find((r) => r.device_id === cpc.id);
      expect(cpcRow).toBeDefined();
      expect(cpcRow!.cells[columnOf(report, "copilot")]!.usage["7d"]).toBe(104_000_000);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a counted cursor row fills the matrix and a pending row does not", async () => {
    const dir = dataFolder(
      [[predator.id, predator.name]],
      [
        ["t1", "acp-cursor", predator.id],
        ["t2", "acp-cursor", predator.id],
      ],
      [],
      [
        {
          threadId: "t1",
          record: { kind: "counted", at: TODAY, input: 100, output: 40, cacheRead: 5, cacheWrite: 3, reasoning: 2 },
        },
        { threadId: "t1", record: { kind: "counted", pending: true, at: TODAY, input: 9_000_000, output: 1, reasoning: 1 } },
        { threadId: "t2", record: { kind: "counted", at: TODAY, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 } },
      ],
    );
    try {
      const report = fresh();
      machineInMatrix(report, predator.name, "leo", predator.id);
      await fillMatrixFromBurn(report, dir, NOW, [predator]);
      const row = report.team.matrix.rows.find((r) => r.device_id === predator.id)!;
      expect(row.cells[columnOf(report, "cursor")]!.usage["7d"]).toBe(150);
      expect(row.cells[columnOf(report, "cursor")]!.usage["7d"]).not.toBe(9_000_000);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a Cursor thread with billed calls counts only their tokens, not its stored-text estimate", async () => {
    const dir = dataFolder(
      [[predator.id, predator.name]],
      [["t1", "acp-cursor", predator.id]],
      [],
      [
        {
          threadId: "t1",
          record: { kind: "billed", at: TODAY, eventId: "evt-1", conversationId: "conv-1", model: "grok-4.7", tokens: { input: 1000, output: 200, cacheRead: 300, cacheWrite: 0, reasoning: 0 }, usd: 1, chargedCents: 100 },
        },
        { threadId: "t1", record: { kind: "counted", at: TODAY, input: 9000, output: 9, cacheRead: 0, cacheWrite: 0, reasoning: 0 } },
      ],
    );
    try {
      const report = fresh();
      machineInMatrix(report, predator.name, "leo", predator.id);
      await fillMatrixFromBurn(report, dir, NOW, [predator]);
      const row = report.team.matrix.rows.find((r) => r.device_id === predator.id)!;
      expect(row.cells[columnOf(report, "cursor")]!.usage["7d"]).toBe(1500);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("copilot seats from different accounts sum into one column", async () => {
    const dir = dataFolder(
      [[predator.id, predator.name]],
      [
        ["t1", "acp-github-copilot-cli", predator.id],
        ["t2", "acp-github-copilot-ssgia", predator.id],
      ],
      [
        ["t1", 800_000],
        ["t2", 5_000],
      ],
    );
    try {
      const report = fresh();
      machineInMatrix(report, predator.name, "leo", predator.id);
      await fillMatrixFromBurn(report, dir, NOW, [predator]);
      const copilot = report.team.matrix.columns.filter((c) => c.provider === "copilot");
      expect(copilot).toHaveLength(1);
      expect(report.team.matrix.rows[0]!.cells[columnOf(report, "copilot")]!.usage["7d"]).toBe(805_000);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a counted gemini or antigravity row fills that column", async () => {
    const dir = dataFolder(
      [[predator.id, predator.name]],
      [
        ["t1", "gemini", predator.id],
        ["t2", "acp-antigravity", predator.id],
      ],
      [],
      [
        { threadId: "t1", record: { kind: "counted", at: TODAY, input: 80, output: 20, cacheRead: 0, cacheWrite: 0, reasoning: 0 } },
        { threadId: "t2", record: { kind: "counted", at: TODAY, input: 10, output: 5, cacheRead: 1, cacheWrite: 0, reasoning: 4 } },
      ],
    );
    try {
      const report = fresh();
      machineInMatrix(report, predator.name, "leo", predator.id);
      await fillMatrixFromBurn(report, dir, NOW, [predator]);
      const row = report.team.matrix.rows[0]!;
      expect(row.cells[columnOf(report, "gemini")]!.usage["7d"]).toBe(100);
      expect(row.cells[columnOf(report, "antigravity")]!.usage["7d"]).toBe(20);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("running it twice gives the same report", async () => {
    const dir = dataFolder([[predator.id, predator.name]], [["t1", "claude-code", predator.id]], [["t1", 42_000_000]]);
    try {
      const report = fresh();
      machineInMatrix(report, predator.name, "leo", "stale-id");
      await fillMatrixFromBurn(report, dir, NOW, [predator]);
      const once = JSON.stringify(report);
      await fillMatrixFromBurn(report, dir, NOW, [predator]);
      expect(JSON.stringify(report)).toBe(once);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("cursor conversations by host", () => {
  test("acp-cursor identities join to their host, including a host that is not connected", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "ai-usage-cursor-host-"));
    const bb = new DatabaseSync(path.join(dir, "bb.db"));
    bb.exec(`
      CREATE TABLE hosts (id TEXT PRIMARY KEY, name TEXT);
      CREATE TABLE environments (id TEXT PRIMARY KEY, host_id TEXT);
      CREATE TABLE threads (id TEXT PRIMARY KEY, provider_id TEXT, environment_id TEXT);
      CREATE TABLE events (thread_id TEXT, type TEXT, provider_thread_id TEXT);`);
    const host = bb.prepare("INSERT INTO hosts VALUES (?, ?)");
    host.run("host_predator", "predator");
    host.run("host_mac", "MacBook");
    const env = bb.prepare("INSERT INTO environments VALUES (?, ?)");
    env.run("env-predator", "host_predator");
    env.run("env-mac", "host_mac");
    const thread = bb.prepare("INSERT INTO threads VALUES (?, ?, ?)");
    thread.run("t-pred", "acp-cursor", "env-predator");
    thread.run("t-mac", "acp-cursor", "env-mac");
    thread.run("t-claude", "claude-code", "env-predator");
    thread.run("t-sand", "acp-cursor", "env-predator");
    const event = bb.prepare("INSERT INTO events VALUES (?, ?, ?)");
    event.run("t-pred", "thread/identity", "conv-pred-a");
    event.run("t-pred", "thread/identity", "conv-pred-b");
    event.run("t-mac", "thread/identity", "conv-mac");
    event.run("t-claude", "thread/identity", "conv-claude");
    event.run("t-sand", "thread/identity", "sand-subagent-child");
    bb.close();
    const usage = (n: number): Usage => ({ today: n, "7d": n + 1, "30d": n + 2, "90d": n + 3 });
    try {
      const { byHost, hostNames } = await cursorUsageByHost(dir, {
        "conv-pred-a": usage(10),
        "conv-pred-b": usage(1),
        "conv-mac": usage(7),
        "sand-subagent-child": usage(100),
        "11111111-1111-1111-1111-111111111111": usage(50),
        "conv-claude": usage(9),
      });
      expect(byHost.get("host_predator")).toEqual({ today: 11, "7d": 13, "30d": 15, "90d": 17 });
      expect(byHost.get("host_mac")).toEqual(usage(7));
      expect(byHost.size).toBe(2);
      expect(hostNames).toContainEqual({ id: "host_predator", name: "predator" });
      expect(hostNames).toContainEqual({ id: "host_mac", name: "MacBook" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("two machines with one host name", () => {
  test("a destroyed MacBook does not take the live MacBook row", async () => {
    const live = "host_uag4zaytft";
    const destroyed = "host_dbbvr4jxx9";
    const dir = dataFolder(
      [
        [live, "MacBook"],
        [destroyed, "MacBook"],
      ],
      [
        ["t-live", "acp-cursor", live],
        ["t-dead", "acp-cursor", destroyed],
      ],
      [
        ["t-live", 10],
        ["t-dead", 20],
      ],
    );
    try {
      const report = fresh();
      machineInMatrix(report, "MacBook", "bohdan", live);
      await fillMatrixFromBurn(report, dir, NOW, [
        { id: live, name: "MacBook" },
        { id: destroyed, name: "MacBook" },
      ]);
      expect(report.team.matrix.rows.filter((row) => row.device_id === live)).toHaveLength(1);
      expect(report.team.matrix.rows.filter((row) => row.device_id === destroyed)).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("snapshot merge", () => {
  const reading = {
    hostName: "AM-J630L261YG",
    user: "snapshot-user",
    providers: [{ provider: "claude", name: "snapshot-login@am", plan: "Max", windows: [{ name: "7d", percentUsed: 40, resetsAt: null }] }],
  };

  test("an earlier reading is marked old with its time and adds no second account", () => {
    const report = readReport(structuredClone(demoTeam));
    const at = Date.now() - 3 * 3_600_000;
    mergeMeasured(report, reading, { measuredAt: at });
    mergeMeasured(report, reading, { measuredAt: at });
    const device = report.team.devices.find((d) => d.name === "AM-J630L261YG")!;
    expect(device.old).toBe(true);
    expect(device.collected_at).toBe(new Date(at).toISOString());
    expect(device.note).toContain("last seen");
    expect(device.age_seconds).toBeGreaterThan(3 * 3600 - 5);
    const accounts = report.team.providers.find((p) => p.provider === "claude")!.accounts.filter((a) => a.name === "snapshot-login@am");
    expect(accounts.length).toBe(1);
  });

  test("a stale snapshot marks a newer device old so the card names that machine", () => {
    const report = readReport(structuredClone(demoTeam));
    const device = report.team.devices.find((d) => d.name === "mira@mira-mbp")!;
    const newer = Date.parse("2026-11-04T12:00:00.000Z");
    device.collected_at = new Date(newer).toISOString();
    device.old = false;
    device.age_seconds = 1;
    device.note = "mira";
    const at = newer - 5_000;
    mergeMeasured(
      report,
      {
        hostName: "mira-mbp",
        user: "snapshot-user",
        providers: [{ provider: "claude", name: "snapshot-login@mira", plan: "Max", windows: [{ name: "7d", percentUsed: 40, resetsAt: null }] }],
      },
      { measuredAt: at },
    );
    expect(device.old).toBe(true);
    expect(device.collected_at).toBe(new Date(newer).toISOString());
    expect(device.age_seconds).toBe(1);
    expect(device.note).toBe("mira");
    const quota: Quota = { observed_at: new Date(at).toISOString(), age_seconds: 5, stale: true, device: device.name, windows: [] };
    expect(offlineSuffix(report, quota)).toBe(" · mira-mbp offline");
  });

  test("a live reading is not marked old", () => {
    const report = readReport(structuredClone(demoTeam));
    mergeMeasured(report, reading);
    const device = report.team.devices.find((d) => d.name === "AM-J630L261YG")!;
    expect(device.old).toBe(false);
    expect(device.note).toBe("snapshot-user");
  });
});

describe("the report read on the server", () => {
  test("keeps the providers ai-usage printed except Hermes; no local logins are added", () => {
    const raw = structuredClone(demoTeam);
    const providers = (r: Report) => r.team.providers.map((p) => p.provider).sort();
    // Hermes is an agent harness, not a provider, so it is the one group dropped.
    expect(providers(readTaken(raw))).toEqual(providers(readReport(structuredClone(raw))).filter((p) => p !== "hermes"));
  });
});

describe("the freshest reading wins", () => {
  const LOGIN = "fresh-login";
  const reading = (percent: number, hostName = "fresh-host") => ({
    hostName,
    user: "fresh-user",
    providers: [{ provider: "freshplan", name: LOGIN, plan: "Fresh", windows: [{ name: "fresh", percentUsed: percent, resetsAt: null }] }],
  });
  const login = (report: Report): TeamAccount => {
    const accounts = report.team.providers.find((p) => p.provider === "freshplan")!.accounts.filter((a) => a.name === LOGIN);
    expect(accounts.length).toBe(1);
    return accounts[0]!;
  };
  const percent = (report: Report) => login(report).quota!.windows[0]!.percent;

  afterEach(() => setSystemTime());

  test("a stale reading never overwrites a newer one", () => {
    const report = readReport(structuredClone(demoTeam));
    mergeMeasured(report, reading(10));
    mergeMeasured(report, reading(50, "old-host"), { measuredAt: Date.now() - 3 * 3_600_000 });
    expect(percent(report)).toBe(10);
    expect(login(report).quota!.stale).toBe(false);
    expect(login(report).devices).toContain("old-host");
  });

  test("a reading replaces an existing quota whose observed_at is missing", () => {
    const report = readReport(structuredClone(demoTeam));
    mergeMeasured(report, reading(10));
    login(report).quota!.observed_at = "";
    mergeMeasured(report, reading(25));
    expect(percent(report)).toBe(25);
  });

  test("on a tie, a live reading beats a stale one", () => {
    const report = readReport(structuredClone(demoTeam));
    const at = Date.parse("2026-11-04T12:00:00Z");
    mergeMeasured(report, reading(60, "snap-host"), { measuredAt: at });
    expect(login(report).quota!.stale).toBe(true);
    setSystemTime(new Date(at));
    mergeMeasured(report, reading(20));
    expect(percent(report)).toBe(20);
    expect(login(report).quota!.stale).toBe(false);
  });

  test("identical numbers read later clear the stale state of the quota and its windows", () => {
    const report = readReport(structuredClone(demoTeam));
    mergeMeasured(report, reading(10), { measuredAt: Date.now() - 3_600_000 });
    expect(login(report).quota!.stale).toBe(true);
    expect(login(report).quota!.windows[0]!.stale).toBe(true);
    mergeMeasured(report, reading(10));
    expect(login(report).quota!.stale).toBe(false);
    expect(login(report).quota!.windows[0]!.stale).toBe(false);
    expect(percent(report)).toBe(10);
  });

  test("identical numbers from a newer snapshot mark the kept windows stale", () => {
    const report = readReport(structuredClone(demoTeam));
    setSystemTime(new Date(Date.now() - 2 * 3_600_000));
    mergeMeasured(report, reading(10));
    setSystemTime();
    mergeMeasured(report, reading(10, "snap-host"), { measuredAt: Date.now() - 3_600_000 });
    expect(login(report).quota!.stale).toBe(true);
    expect(login(report).quota!.windows[0]!.stale).toBe(true);
  });

  test("two snapshots merged in either order give the newer one", () => {
    const newer = Date.now() - 1 * 3_600_000;
    const older = Date.now() - 3 * 3_600_000;
    const forward = readReport(structuredClone(demoTeam));
    mergeMeasured(forward, reading(30, "snap-a"), { measuredAt: newer });
    mergeMeasured(forward, reading(70, "snap-b"), { measuredAt: older });
    const backward = readReport(structuredClone(demoTeam));
    mergeMeasured(backward, reading(70, "snap-b"), { measuredAt: older });
    mergeMeasured(backward, reading(30, "snap-a"), { measuredAt: newer });
    expect(percent(forward)).toBe(30);
    expect(percent(backward)).toBe(30);
    expect(login(backward).quota!.observed_at).toBe(new Date(newer).toISOString());
  });
});

describe("a claude cache merges into the one account", () => {
  const HOUR = 3_600_000;
  const FUTURE = "2026-11-11T12:00:00Z";
  const PAST = "2026-11-04T09:00:00Z";
  const ago = (ms: number) => new Date(NOW - ms).toISOString();
  const claudeCards = (report: Report) =>
    report.team.providers.find((p) => p.provider === "claude")!.accounts.filter((a) => a.name.includes("krechko.bogdan") || a.label.includes("krechko.bogdan"));
  const forecast = () => ({ percent: 12, elapsed: 0.5, runs_out_at: "2026-11-04T18:00:00Z", basis: "recent", pace: 1, stopped: false });
  const aiWindow = (name: string, percent: number, resetsAt: string, main: boolean): Window => ({
    name,
    percent,
    resets_at: resetsAt,
    minutes: name === "5h" ? 300 : 10080,
    main,
    limits: true,
    stale: true,
    reset: resetsAt === PAST,
    unread: null,
    state: "ok",
    forecast: name === "5h" ? forecast() : null,
  });
  const seed = (report: Report, observedAt: string): TeamAccount => {
    const account: TeamAccount = {
      label: "krechko.bogdan@gmail.com",
      name: "krechko.bogdan",
      alias: null,
      subscription: true,
      current: true,
      devices: ["ai-usage-host"],
      plan: "max 5x",
      state: "ok",
      quota: {
        observed_at: observedAt,
        age_seconds: 23 * 3600,
        stale: true,
        device: "ai-usage-host",
        windows: [aiWindow("5h", 100, PAST, false), aiWindow("7d", 16, FUTURE, true)],
      },
      sessions: 42,
      usage: { today: 1, "7d": 2, "30d": 3, "90d": 4 },
      burn: { today: 5, "7d": 6, "30d": 7, "90d": 8 },
      users: 1,
      busiest: null,
      last_active_at: null,
      no_reading: null,
      extra_usage: { status: "allowed", observed_at: "2026-11-01T00:00:00Z" },
    };
    report.team.providers.find((p) => p.provider === "claude")!.accounts.push(account);
    return account;
  };
  const cache = (hostName: string, observedAt: string, seven: number, session = seven) => ({
    hostName,
    user: "cache-user",
    providers: [
      {
        provider: "claude",
        name: "krechko.bogdan@gmail.com",
        plan: "max 5x" as string | null,
        observedAt,
        windows: [
          { name: "5h", percentUsed: session, resetsAt: FUTURE },
          { name: "7d Fable", percentUsed: 3, resetsAt: FUTURE },
          { name: "7d", percentUsed: seven, resetsAt: FUTURE },
        ],
      },
    ],
  });

  afterEach(() => setSystemTime());

  test("a fresher peer updates the stale ai-usage card and does not add a second one", () => {
    setSystemTime(new Date(NOW));
    const report = readReport(structuredClone(demoTeam));
    const account = seed(report, ago(23 * HOUR));
    mergeMeasured(report, cache("peer-host", ago(2 * 60_000), 22, 11));
    expect(claudeCards(report)).toEqual([account]);
    expect(account.name).toBe("krechko.bogdan");
    expect(account.label).toBe("krechko.bogdan@gmail.com");
    expect(account.sessions).toBe(42);
    expect(account.usage).toEqual({ today: 1, "7d": 2, "30d": 3, "90d": 4 });
    expect(account.burn).toEqual({ today: 5, "7d": 6, "30d": 7, "90d": 8 });
    expect(account.extra_usage).toEqual({ status: "allowed", observed_at: "2026-11-01T00:00:00Z" });
    expect(account.quota!.stale).toBe(false);
    expect(account.quota!.device).toBe("peer-host");
    expect(account.quota!.observed_at).toBe(ago(2 * 60_000));
    expect(account.quota!.age_seconds).toBe(120);
    expect(cardWindows("claude", account).map((w) => [w.name, w.percent])).toEqual([
      ["5h", 11],
      ["7d", 22],
      ["7d Fable", 3],
    ]);
    expect(account.devices).toEqual(expect.arrayContaining(["ai-usage-host", "peer-host"]));
  });

  test("a stale local cache does not overwrite a fresher peer or mark that machine offline", () => {
    setSystemTime(new Date(NOW));
    const report = readReport(structuredClone(demoTeam));
    mergeMeasured(report, cache("peer-host", ago(2 * 60_000), 22, 11));
    mergeMeasured(report, cache("this-host", ago(23 * HOUR), 90, 99));
    const cards = claudeCards(report);
    expect(cards).toHaveLength(1);
    expect(cards[0]!.quota!.stale).toBe(false);
    expect(cards[0]!.quota!.observed_at).toBe(ago(2 * 60_000));
    expect(cards[0]!.quota!.device).toBe("peer-host");
    expect(cardWindows("claude", cards[0]!).map((w) => w.percent)).toEqual([11, 22, 3]);
    const machine = report.team.devices.find((d) => d.name === "this-host")!;
    expect(machine.old).toBe(false);
    expect(machine.note).toBe("cache-user");
  });

  test("the same stale timestamp leaves the ai-usage card, including a session that has reset", () => {
    setSystemTime(new Date(NOW));
    const report = readReport(structuredClone(demoTeam));
    const observedAt = ago(23 * HOUR);
    const account = seed(report, observedAt);
    const before = structuredClone(account.quota);
    mergeMeasured(report, {
      hostName: "cache-host",
      user: "cache-user",
      providers: [
        {
          provider: "claude",
          name: "krechko.bogdan@gmail.com",
          plan: "max 5x",
          observedAt,
          windows: [
            { name: "5h", percentUsed: 4, resetsAt: PAST },
            { name: "7d", percentUsed: 80, resetsAt: FUTURE },
          ],
        },
      ],
    });
    expect(claudeCards(report)).toEqual([account]);
    expect(account.quota).toEqual(before);
    expect(account.quota!.windows.map((w) => [w.name, w.reset, w.forecast === null ? null : w.forecast.basis])).toEqual([
      ["5h", true, "recent"],
      ["7d", false, null],
    ]);
    expect(account.sessions).toBe(42);
  });

  test("the newer of two stale readings wins, and an offline snapshot cannot look newer than when it was taken", () => {
    setSystemTime(new Date(NOW));
    const older = ago(23 * HOUR);
    const newer = ago(2 * HOUR);
    const reading = (hostName: string, observedAt: string, percent: number) => ({
      hostName,
      user: "cache-user",
      providers: [
        {
          provider: "claude",
          name: "krechko.bogdan@gmail.com",
          plan: "max 5x" as string | null,
          observedAt,
          windows: [
            { name: "5h", percentUsed: percent, resetsAt: PAST },
            { name: "7d", percentUsed: percent, resetsAt: FUTURE },
          ],
        },
      ],
    });
    const forward = readReport(structuredClone(demoTeam));
    mergeMeasured(forward, reading("old-peer", older, 80));
    mergeMeasured(forward, reading("new-peer", newer, 20));
    const backward = readReport(structuredClone(demoTeam));
    mergeMeasured(backward, reading("new-peer", newer, 20));
    mergeMeasured(backward, reading("old-peer", older, 80));
    for (const report of [forward, backward]) {
      const cards = claudeCards(report);
      expect(cards).toHaveLength(1);
      expect(cards[0]!.quota!.stale).toBe(true);
      expect(cards[0]!.quota!.observed_at).toBe(newer);
      expect(cards[0]!.quota!.age_seconds).toBe(2 * 3600);
      expect(cards[0]!.quota!.device).toBe("new-peer");
      expect(cards[0]!.quota!.windows.map((w) => [w.name, w.percent])).toEqual([["7d", 20]]);
      expect(report.team.devices.find((d) => d.name === "new-peer")!.old).toBe(false);
    }

    const clamped = readReport(structuredClone(demoTeam));
    mergeMeasured(clamped, reading("new-peer", newer, 20));
    mergeMeasured(clamped, reading("off-host", ago(30 * 60_000), 70), { measuredAt: NOW - 23 * HOUR });
    const kept = claudeCards(clamped);
    expect(kept).toHaveLength(1);
    expect(kept[0]!.quota!.observed_at).toBe(newer);
    expect(kept[0]!.quota!.windows[0]!.percent).toBe(20);
    expect(clamped.team.devices.find((d) => d.name === "off-host")!.old).toBe(true);

    const taken = readReport(structuredClone(demoTeam));
    mergeMeasured(taken, reading("off-host", newer, 15), { measuredAt: NOW - 30 * 60_000 });
    const off = claudeCards(taken)[0]!;
    expect(off.quota!.observed_at).toBe(newer);
    expect(off.quota!.stale).toBe(true);
    expect(taken.team.devices.find((d) => d.name === "off-host")!.old).toBe(true);

    const bounded = readReport(structuredClone(demoTeam));
    mergeMeasured(bounded, reading("off-host", ago(30 * 60_000), 15), { measuredAt: NOW - 23 * HOUR });
    expect(claudeCards(bounded)[0]!.quota!.observed_at).toBe(older);
  });
});
