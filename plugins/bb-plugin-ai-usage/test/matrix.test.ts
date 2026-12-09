// The matrix header names the provider and adds the account only when two
// columns share one; Cursor gets a column from its extras reading; and Gemini is
// not a subscription of its own, so its sign-in files add no tile.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import demoTeam from "../demo/team.json" with { type: "json" };
import { mergeCopilotColumns } from "../src/burn-matrix";
import { applyCursorUsage, composerCharge, composerUsage, coveredCursorPeriods, periodStartMs, reusableCursorSplit, setCursorAccountUsage } from "../src/cursor-usage";
import { NONE, matrixView, percentLeft, tokensM } from "../src/format";
import { gravityWindows, machineInMatrix, mergeMeasured } from "../src/local-providers";
import type { MatrixCell, MatrixColumn, Usage } from "../src/report";
import { otherLogins } from "../src/measure";
import { readReport, type Report } from "../src/report";

function fresh(): Report {
  const report = readReport(structuredClone(demoTeam));
  report.team.matrix.rows = [];
  return report;
}

describe("matrix header", () => {
  test("names the provider, and adds the account only where two columns share a provider", () => {
    const m = matrixView(readReport(structuredClone(demoTeam)), "7d");
    const codex = m.columns.filter((c) => c.provider === "codex");
    expect(codex.length).toBeGreaterThan(1);
    for (const column of codex) {
      expect(column.title).toBe("Codex");
      expect(column.account).not.toBeNull();
    }
    const grok = m.columns.find((c) => c.provider === "grok")!;
    expect(grok.title).toBe("Grok");
    expect(grok.account).toBeNull();
  });
});

describe("cursor column", () => {
  test("a Cursor login from extras gets its own column, and its cells show the en dash", () => {
    const report = fresh();
    machineInMatrix(report, "CPC-bohda-22UVG", "bohdkrec", "host_cpc");
    mergeMeasured(report, {
      hostName: "CPC-bohda-22UVG",
      user: "bohdkrec",
      providers: [{ provider: "cursor", name: "Pro+", plan: "Pro+", windows: [{ name: "Auto", percentUsed: 30, resetsAt: null }] }],
    });
    const m = matrixView(report, "7d");
    const column = m.columns.findIndex((c) => c.provider === "cursor");
    expect(column).toBeGreaterThan(-1);
    expect(m.columns[column]!.title).toBe("Grok Build");
    expect(m.columns[column]!.account).toBeNull();
    const row = m.rows.find((r) => r.id === "host_cpc")!;
    expect(row.cells[column]!.text).toBe(tokensM(0));
  });
});

describe("argon quota", () => {
  const now = Date.parse("2026-11-05T12:00:00Z");
  const reset = "2026-11-06T00:00:00Z";
  const healthy = [
    { modelId: "gemini-2.5-pro", remainingFraction: 1, resetTime: reset },
    { modelId: "claude-sonnet-5-5", remainingFraction: 1, resetTime: reset },
    { modelId: "gpt-oss-120b-medium", remainingFraction: 1, resetTime: reset },
  ];

  test("an argon bucket with remainingFraction 0 is its own meter at 0% left, and the models keep theirs", () => {
    for (const modelId of ["gemini-4-argon", "argon"]) {
      const windows = gravityWindows([...healthy, { modelId, remainingFraction: 0, resetTime: "2026-11-01T00:00:00Z" }], now);
      const argon = windows.find((window) => window.name.endsWith("Argon"));
      expect(argon).toBeDefined();
      expect(percentLeft(argon!)).toBe(0);
      // Argon is Gemini's frontier model, so Pro is hidden; the GPT model is the other frontier row.
      expect(windows.filter((window) => window.name !== argon!.name).map((window) => percentLeft(window))).toEqual([100]);
      expect(windows.find((window) => window.name === "Gemini, Claude, GPT")).toBeUndefined();
      expect(windows[0]).toEqual(argon!);
    }
  });

  test("a past reset or an exhausted mark is its own Argon window at 0% left", () => {
    const past = gravityWindows([...healthy, { modelId: "gemini-4-argon", remainingFraction: 1, resetTime: "2026-11-01T00:00:00Z" }], now);
    const marked = gravityWindows([...healthy, { modelId: "gemini-4-argon", remainingFraction: 1, resetTime: reset, exhausted: true }], now);
    for (const windows of [past, marked]) {
      expect(percentLeft(windows.find((window) => window.name.endsWith("Argon"))!)).toBe(0);
      expect(windows).toHaveLength(2);
    }
  });
});

describe("gemini", () => {
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  let home: string;

  beforeAll(() => {
    home = mkdtempSync(path.join(os.tmpdir(), "ai-usage-home-"));
    mkdirSync(path.join(home, ".gemini"), { recursive: true });
    writeFileSync(path.join(home, ".gemini", "oauth_creds.json"), JSON.stringify({ access_token: "made-up", refresh_token: "made-up" }));
    writeFileSync(path.join(home, ".gemini", "gemini-credentials.json"), "{}");
    process.env.HOME = home;
    process.env.USERPROFILE = home;
  });

  afterAll(() => {
    process.env.HOME = saved.HOME;
    process.env.USERPROFILE = saved.USERPROFILE;
    if (saved.HOME === undefined) delete process.env.HOME;
    if (saved.USERPROFILE === undefined) delete process.env.USERPROFILE;
    rmSync(home, { recursive: true, force: true });
  });

  test("Gemini sign-in files add no Gemini subscription", () => {
    expect(otherLogins([]).some((item) => item.provider === "gemini")).toBe(false);
  });
});

function zeroUsage(): Usage {
  return { today: 0, "7d": 0, "30d": 0, "90d": 0 };
}

function zeroCell(): MatrixCell {
  return { usage: zeroUsage(), burn: null, share: { today: null, "7d": null, "30d": null, "90d": null }, burn_share: null };
}

function copilotColumn(name: string): MatrixColumn {
  return { provider: "copilot", label: null, name, no_quota: false, state: "ok", percent: null, usage: zeroUsage(), burn: null };
}

describe("copilot columns", () => {
  test("two seats become one column, and a dash plus a number is that number", () => {
    const report = fresh();
    report.team.matrix.columns.push(copilotColumn("bohdan-krechko-akerbp"), copilotColumn("bohdan-krechko_ssgia"));
    const cells = report.team.matrix.columns.map(() => zeroCell());
    const first = report.team.matrix.columns.findIndex((c) => c.name === "bohdan-krechko-akerbp");
    const second = report.team.matrix.columns.findIndex((c) => c.name === "bohdan-krechko_ssgia");
    cells[first] = { ...zeroCell(), usage: { today: 0, "7d": 805_000, "30d": 21_000_000, "90d": 169_000_000 } };
    cells[second] = { ...zeroCell(), usage: { today: 1_000, "7d": 0, "30d": 5, "90d": 5 } };
    report.team.matrix.rows.push({
      device: "krech@predator",
      device_id: "host_predator",
      cells,
      usage: zeroUsage(),
      burn: null,
      share: { today: null, "7d": null, "30d": null, "90d": null },
      burn_share: null,
      burn_estimated: false,
    });
    mergeCopilotColumns(report);
    expect(report.team.matrix.columns.filter((c) => c.provider === "copilot")).toHaveLength(1);
    const view = matrixView(report, "7d");
    const shown = view.columns.filter((c) => c.provider === "copilot");
    expect(shown).toHaveLength(1);
    expect(shown[0]!.title).toBe("Copilot");
    expect(shown[0]!.account).toBeNull();
    const index = view.columns.findIndex((c) => c.provider === "copilot");
    expect(view.rows[0]!.cells[index]!.text).toBe("805K");
    expect(view.rows[0]!.cells[index]!.tokens).toBe(805_000);
    expect(report.team.matrix.rows[0]!.cells[index]!.usage).toEqual({
      today: 1_000,
      "7d": 805_000,
      "30d": 21_000_005,
      "90d": 169_000_005,
    });
  });
});

describe("cursor composer usage", () => {
  const now = Date.parse("2026-11-05T12:00:00Z");
  const conversation = 25;

  test("a 1000-token stable prefix and 3 turns is cache read 2000 and fresh input 1000 plus conversation", () => {
    const input = {
      categories: [
        { id: "system_prompt", estimatedTokens: 1000 },
        { id: "conversation", estimatedTokens: conversation },
      ],
      headers: [{}, {}, {}],
    };
    const charge = composerCharge(input);
    expect(charge.cacheRead).toBe(2000);
    expect(charge.fresh).toBe(1000 + conversation);
    expect(charge.output).toBe(0);
    // No timestamp: the whole total stays in every window instead of being dropped.
    const total = charge.fresh + charge.cacheRead;
    expect(composerUsage(input, now)).toEqual({ today: total, "7d": total, "30d": total, "90d": total });
  });

  test("a composer timestamp outside the window stays out of that window", () => {
    const usage = composerUsage(
      {
        categories: [
          { id: "system_prompt", estimatedTokens: 1000 },
          { id: "conversation", estimatedTokens: 0 },
        ],
        headers: [
          { createdAt: "2026-08-15T00:00:00Z" },
          { createdAt: "2026-08-15T01:00:00Z" },
          { createdAt: "2026-08-15T02:00:00Z" },
        ],
        createdAt: "2026-08-15T00:00:00Z",
      },
      now,
    );
    expect(usage.today).toBe(0);
    expect(usage["7d"]).toBe(0);
    expect(usage["30d"]).toBe(0);
    expect(usage["90d"]).toBe(3000);
  });

  test("composer usage adds to the cursor cell burn had counted", () => {
    const report = fresh();
    machineInMatrix(report, "predator", "krech", "host_predator");
    const burned = { today: 40_275, "7d": 1_435_134, "30d": 1_435_134, "90d": 1_435_134 };
    report.team.matrix.columns.push({
      provider: "cursor",
      label: null,
      name: "Pro+",
      no_quota: false,
      state: "ok",
      percent: null,
      usage: { ...burned },
      burn: null,
    });
    const row = report.team.matrix.rows[0]!;
    row.cells.push({ ...zeroCell(), usage: { ...burned } });
    row.usage = { ...burned };
    const composer = { today: 0, "7d": 255_094, "30d": 401_924, "90d": 107_686_883 };
    const added = {
      today: burned.today + composer.today,
      "7d": burned["7d"] + composer["7d"],
      "30d": burned["30d"] + composer["30d"],
      "90d": burned["90d"] + composer["90d"],
    };
    applyCursorUsage(report, "host_predator", composer);
    const index = report.team.matrix.columns.findIndex((c) => c.provider === "cursor");
    expect(report.team.matrix.columns.filter((c) => c.provider === "cursor")).toHaveLength(1);
    expect(row.cells[index]!.usage).toEqual(added);
    expect(row.cells[index]!.burn).toBeNull();
    expect(row.usage).toEqual(added);
    expect(report.team.matrix.columns[index]!.usage).toEqual(added);
    expect(report.team.matrix.columns[index]!.burn).toBeNull();
  });

  test("composer usage folds a weighted burn into the shown total and clears it", () => {
    const report = fresh();
    machineInMatrix(report, "predator", "krech", "host_predator");
    const weighted = { today: 1, "7d": 2, "30d": 3, "90d": 4 };
    const plain = { today: 10, "7d": 20, "30d": 30, "90d": 40 };
    report.team.matrix.columns.push({
      provider: "cursor",
      label: null,
      name: "Pro+",
      no_quota: false,
      state: "ok",
      percent: null,
      usage: { ...plain },
      burn: { ...weighted },
    });
    const row = report.team.matrix.rows[0]!;
    row.cells.push({ ...zeroCell(), usage: { ...plain }, burn: { ...weighted } });
    row.usage = { ...plain };
    row.burn = { ...weighted };
    const composer = { today: 5, "7d": 6, "30d": 7, "90d": 8 };
    const added = {
      today: weighted.today + composer.today,
      "7d": weighted["7d"] + composer["7d"],
      "30d": weighted["30d"] + composer["30d"],
      "90d": weighted["90d"] + composer["90d"],
    };
    applyCursorUsage(report, "host_predator", composer);
    const index = report.team.matrix.columns.findIndex((c) => c.provider === "cursor");
    expect(row.cells[index]!.usage).toEqual(added);
    expect(row.cells[index]!.burn).toBeNull();
    expect(row.cells[index]!.burn_share).toBeNull();
    expect(row.cells[index]!.share).toEqual({ today: null, "7d": null, "30d": null, "90d": null });
    expect(row.usage).toEqual(added);
    expect(row.burn).toBeNull();
    expect(row.burn_share).toBeNull();
    expect(report.team.matrix.columns[index]!.usage).toEqual(added);
    expect(report.team.matrix.columns[index]!.burn).toBeNull();
  });

  test("a missing machine row does not create a cursor column", () => {
    const report = fresh();
    const before = report.team.matrix.columns.length;
    applyCursorUsage(report, "host_missing", { today: 1, "7d": 1, "30d": 1, "90d": 1 });
    expect(report.team.matrix.columns).toHaveLength(before);
  });

  test("an empty composer scan does not create a cursor column", () => {
    const report = fresh();
    machineInMatrix(report, "predator", "krech", "host_predator");
    const before = report.team.matrix.columns.length;
    applyCursorUsage(report, "host_predator", { today: 0, "7d": 0, "30d": 0, "90d": 0 });
    expect(report.team.matrix.columns).toHaveLength(before);
    expect(report.team.matrix.columns.some((c) => c.provider === "cursor")).toBe(false);
  });
});

describe("cursor API aggregate", () => {
  const text = { today: 10, "7d": 20, "30d": 3_300_000, "90d": 40 };
  const claude = { today: 5, "7d": 6, "30d": 7, "90d": 8 };
  const api = { today: 1, "7d": 2, "30d": 1_520_358_825, "90d": 4 };

  function withCursor(report: Report, deviceId: string, device: string) {
    machineInMatrix(report, device, "user", deviceId);
    if (!report.team.matrix.columns.some((column) => column.provider === "cursor")) {
      report.team.matrix.columns.push({ provider: "cursor", label: null, name: "Cursor", no_quota: false, state: "ok", percent: null, usage: zeroUsage(), burn: null });
    }
    if (!report.team.matrix.columns.some((column) => column.provider === "claude")) {
      report.team.matrix.columns.push({ provider: "claude", label: null, name: "Claude", no_quota: false, state: "ok", percent: null, usage: zeroUsage(), burn: null });
    }
    const row = report.team.matrix.rows.find((item) => item.device_id === deviceId)!;
    while (row.cells.length < report.team.matrix.columns.length) row.cells.push(zeroCell());
    const cursor = report.team.matrix.columns.findIndex((column) => column.provider === "cursor");
    const other = report.team.matrix.columns.findIndex((column) => column.provider === "claude");
    row.cells[cursor] = { ...zeroCell(), usage: { ...text } };
    row.cells[other] = { ...zeroCell(), usage: { ...claude } };
    row.usage = { today: text.today + claude.today, "7d": text["7d"] + claude["7d"], "30d": text["30d"] + claude["30d"], "90d": text["90d"] + claude["90d"] };
    row.burn = { ...text };
  }

  test("replaces a 3.3M text estimate instead of adding to it", () => {
    const report = fresh();
    withCursor(report, "host_oracle", "oracle");
    setCursorAccountUsage(report, "host_oracle", api);
    const cursor = report.team.matrix.columns.findIndex((column) => column.provider === "cursor");
    const row = report.team.matrix.rows[0]!;
    expect(row.cells[cursor]!.usage["30d"]).toBe(1_520_358_825);
    expect(row.cells[cursor]!.usage["30d"]).not.toBe(1_520_358_825 + 3_300_000);
    expect(row.usage["30d"]).toBe(1_520_358_825 + claude["30d"]);
    expect(row.burn).toBeNull();
    expect(row.burn_share).toBeNull();
    expect(report.team.matrix.columns[cursor]!.usage["30d"]).toBe(1_520_358_825);
    expect(report.team.matrix.columns[cursor]!.burn).toBeNull();
    expect(matrixView(report, "30d").columns.find((column) => column.provider === "cursor")!.total).toBe("1,520M");
  });

  test("two machines on one Cursor account apply the 30d total once", () => {
    const report = fresh();
    withCursor(report, "host_a", "a");
    withCursor(report, "host_b", "b");
    setCursorAccountUsage(report, "host_a", api);
    setCursorAccountUsage(report, "host_b", api);
    const cursor = report.team.matrix.columns.findIndex((column) => column.provider === "cursor");
    const cells = report.team.matrix.rows.map((row) => row.cells[cursor]!.usage["30d"]);
    expect(cells.reduce((sum, n) => sum + n, 0)).toBe(1_520_358_825);
    expect(report.team.matrix.columns[cursor]!.usage["30d"]).toBe(1_520_358_825);
    expect(matrixView(report, "30d").columns.find((column) => column.provider === "cursor")!.total).toBe("1,520M");
  });

  test("an empty host map still puts the account total on one row", () => {
    const report = fresh();
    withCursor(report, "host_a", "a");
    withCursor(report, "host_b", "b");
    setCursorAccountUsage(report, "host_a", api, new Map());
    const cursor = report.team.matrix.columns.findIndex((column) => column.provider === "cursor");
    expect(report.team.matrix.rows.map((row) => row.cells[cursor]!.usage["30d"])).toEqual([api["30d"], 0]);
    expect(report.team.matrix.columns[cursor]!.usage["30d"]).toBe(api["30d"]);
  });

  test("each host gets its own windows and the remainder stays on the aggregate source", () => {
    const hosts: [string, string, Usage][] = [
      ["host_g2wrim4y6k", "predator", { today: 100, "7d": 1_000, "30d": 909_523_941, "90d": 1_000_000_000 }],
      ["host_dbbvr4jxx9", "MacBook-destroyed", { today: 80, "7d": 800, "30d": 414_881_123, "90d": 800_000_000 }],
      ["host_gr66cmhrbd", "oracle", { today: 30, "7d": 300, "30d": 171_169_596, "90d": 300_000_000 }],
      ["host_uag4zaytft", "MacBook-live", { today: 20, "7d": 200, "30d": 53_241_719, "90d": 200_000_000 }],
      ["host_kyqzh83p22", "Old AkerBP VM", { today: 10, "7d": 100, "30d": 52_856_595, "90d": 100_000_000 }],
      ["host_nafcm8n5fa", "IAV-P-STD02-1", { today: 0, "7d": 0, "30d": 0, "90d": 0 }],
    ];
    const remainder: Usage = { today: 4, "7d": 40, "30d": 57_188_324, "90d": 40_000 };
    const account = zeroUsage();
    for (const [, , usage] of hosts) {
      account.today += usage.today;
      account["7d"] += usage["7d"];
      account["30d"] += usage["30d"];
      account["90d"] += usage["90d"];
    }
    account.today += remainder.today;
    account["7d"] += remainder["7d"];
    account["30d"] += remainder["30d"];
    account["90d"] += remainder["90d"];
    expect(account["30d"]).toBe(1_658_861_298);
    const byHost = new Map(hosts.map(([id, , usage]) => [id, { ...usage }]));
    const oracleOwn = { ...byHost.get("host_gr66cmhrbd")! };
    const report = fresh();
    for (const [id, name] of hosts) {
      withCursor(report, id, name);
      const row = report.team.matrix.rows.find((item) => item.device_id === id)!;
      const cursorIndex = report.team.matrix.columns.findIndex((column) => column.provider === "cursor");
      row.cells[cursorIndex]!.burn = { ...text };
      row.cells[cursorIndex]!.share = { today: 9, "7d": 9, "30d": 9, "90d": 9 };
    }
    setCursorAccountUsage(report, "host_gr66cmhrbd", account, byHost);
    const cursor = report.team.matrix.columns.findIndex((column) => column.provider === "cursor");
    for (const [id, , usage] of hosts) {
      const row = report.team.matrix.rows.find((item) => item.device_id === id)!;
      const expected = id === "host_gr66cmhrbd"
        ? { today: usage.today + remainder.today, "7d": usage["7d"] + remainder["7d"], "30d": usage["30d"] + remainder["30d"], "90d": usage["90d"] + remainder["90d"] }
        : usage;
      expect(row.cells[cursor]!.usage).toEqual(expected);
      expect(row.cells[cursor]!.burn).toBeNull();
      expect(row.cells[cursor]!.burn_share).toBeNull();
      expect(row.cells[cursor]!.share).toEqual({ today: null, "7d": null, "30d": null, "90d": null });
      expect(row.burn).toBeNull();
      expect(row.usage["30d"]).toBe(expected["30d"] + claude["30d"]);
      expect(row.cells[cursor]!.usage["30d"]).not.toBe(expected["30d"] + text["30d"]);
    }
    expect(report.team.matrix.rows.find((row) => row.device_id === "host_nafcm8n5fa")!.cells[cursor]!.usage["30d"]).toBe(0);
    expect(tokensM(0)).toBe(NONE);
    expect(tokensM(report.team.matrix.rows.find((row) => row.device_id === "host_nafcm8n5fa")!.cells[cursor]!.usage["30d"])).toBe(NONE);
    const summed = zeroUsage();
    for (const row of report.team.matrix.rows) {
      const cell = row.cells[cursor]!.usage;
      summed.today += cell.today;
      summed["7d"] += cell["7d"];
      summed["30d"] += cell["30d"];
      summed["90d"] += cell["90d"];
    }
    expect(summed).toEqual(account);
    expect(report.team.matrix.columns[cursor]!.usage).toEqual(account);
    expect(report.team.matrix.columns[cursor]!.burn).toBeNull();
    expect(byHost.get("host_gr66cmhrbd")).toEqual(oracleOwn);
  });

  test("a host sum past the account total does not make a negative cell", () => {
    const report = fresh();
    withCursor(report, "host_a", "a");
    withCursor(report, "host_b", "b");
    const byHost = new Map<string, Usage>([
      ["host_a", { today: 5, "7d": 5, "30d": 50, "90d": 5 }],
      ["host_b", { today: 4, "7d": 4, "30d": 40, "90d": 4 }],
    ]);
    setCursorAccountUsage(report, "host_a", { today: 3, "7d": 3, "30d": 30, "90d": 3 }, byHost);
    const cursor = report.team.matrix.columns.findIndex((column) => column.provider === "cursor");
    const cells = report.team.matrix.rows.map((row) => row.cells[cursor]!.usage);
    expect(cells[0]).toEqual({ today: 5, "7d": 5, "30d": 50, "90d": 5 });
    expect(cells[1]).toEqual({ today: 4, "7d": 4, "30d": 40, "90d": 4 });
    for (const cell of cells) for (const period of ["today", "7d", "30d", "90d"] as const) expect(cell[period]).toBeGreaterThanOrEqual(0);
    expect(report.team.matrix.columns[cursor]!.usage).toEqual({ today: 9, "7d": 9, "30d": 90, "90d": 9 });
  });

  test("a window the scan did not reach stays zero instead of landing on the aggregate source", () => {
    const report = fresh();
    withCursor(report, "host_a", "a");
    withCursor(report, "host_b", "b");
    const byHost = new Map<string, Usage>([
      ["host_a", { today: 1, "7d": 2, "30d": 10, "90d": 100 }],
      ["host_b", { today: 3, "7d": 4, "30d": 20, "90d": 200 }],
    ]);
    const account: Usage = { today: 5, "7d": 8, "30d": 40, "90d": 900 };
    setCursorAccountUsage(report, "host_a", account, byHost, new Set(["today", "7d", "30d"]));
    const cursor = report.team.matrix.columns.findIndex((column) => column.provider === "cursor");
    const cells = report.team.matrix.rows.map((row) => row.cells[cursor]!.usage);
    expect(cells[0]).toEqual({ today: 2, "7d": 4, "30d": 20, "90d": 0 });
    expect(cells[1]).toEqual({ today: 3, "7d": 4, "30d": 20, "90d": 0 });
    expect(report.team.matrix.columns[cursor]!.usage["90d"]).toBe(0);
    expect(report.team.matrix.columns[cursor]!.usage["30d"]).toBe(40);
  });

  test("a saved split is reused only when it finished on the same UTC day", () => {
    const now = Date.parse("2026-11-25T13:03:00.000Z");
    const yesterday = now - 86_400_000;
    expect(reusableCursorSplit({ at: now - 1_000, complete: true }, now)).toBe(true);
    expect(reusableCursorSplit({ at: yesterday, complete: true }, now)).toBe(false);
    expect(reusableCursorSplit({ at: now, complete: false }, now)).toBe(false);
    expect(reusableCursorSplit(null, now)).toBe(false);
    const starts = periodStartMs(now);
    expect(coveredCursorPeriods(starts["30d"] - 1, false, now)).toEqual(["today", "7d", "30d"]);
    expect(coveredCursorPeriods(starts["90d"] - 1, false, now)).toEqual(["today", "7d", "30d", "90d"]);
    expect(coveredCursorPeriods(null, true, now)).toEqual(["today", "7d", "30d", "90d"]);
    expect(coveredCursorPeriods(null, false, now)).toEqual([]);
  });
});
