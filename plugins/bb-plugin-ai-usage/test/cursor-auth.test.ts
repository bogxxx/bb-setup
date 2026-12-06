import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { cursorAccessToken, parseCursorAggregatedUsage, parseCursorPeriodUsage } from "../src/local-providers";

const require = createRequire(import.meta.url);
const { DatabaseSync } = require("node:sqlite") as {
  DatabaseSync: new (file: string) => {
    exec(sql: string): void;
    prepare(sql: string): { run(...params: unknown[]): void };
    close(): void;
  };
};

const saved = {
  HOME: process.env.HOME,
  USERPROFILE: process.env.USERPROFILE,
  APPDATA: process.env.APPDATA,
  XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
};
const dirs: string[] = [];

function useHome(home: string): void {
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  delete process.env.APPDATA;
  delete process.env.XDG_CONFIG_HOME;
}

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

describe("cursorAccessToken", () => {
  test("reads accessToken from lowercase ~/.config/cursor/auth.json", () => {
    const home = mkdtempSync(path.join(os.tmpdir(), "cursor-auth-"));
    dirs.push(home);
    useHome(home);
    const file = path.join(home, ".config", "cursor", "auth.json");
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ accessToken: "from-lower-auth" }));
    expect(cursorAccessToken()).toBe("from-lower-auth");
  });

  test("reads cursorAuth/accessToken from state.vscdb when auth.json is absent", () => {
    const home = mkdtempSync(path.join(os.tmpdir(), "cursor-auth-"));
    dirs.push(home);
    useHome(home);
    const file = path.join(home, ".config", "Cursor", "User", "globalStorage", "state.vscdb");
    mkdirSync(path.dirname(file), { recursive: true });
    const db = new DatabaseSync(file);
    db.exec("CREATE TABLE ItemTable (key TEXT UNIQUE, value TEXT)");
    db.prepare("INSERT INTO ItemTable (key, value) VALUES (?, ?)").run("cursorAuth/accessToken", "from-state");
    db.close();
    expect(cursorAccessToken()).toBe("from-state");
  });

  test("is null when neither auth.json nor state.vscdb exists", () => {
    const home = mkdtempSync(path.join(os.tmpdir(), "cursor-auth-"));
    dirs.push(home);
    useHome(home);
    expect(cursorAccessToken()).toBeNull();
  });
});

describe("cursor usage parsers", () => {
  test("period spend is included cents, separate from bonus and totalSpend", () => {
    expect(parseCursorPeriodUsage({ planUsage: { includedSpend: 7000, limit: 7000, bonusSpend: 28950, totalSpend: 35950 } })).toEqual({
      cycleSpendUsd: 70,
      cycleLimitUsd: 70,
      cycleBonusUsd: 289.5,
    });
    expect(parseCursorPeriodUsage({ planUsage: { totalSpend: 35950, limit: 7000 } })).toEqual({ cycleSpendUsd: null, cycleLimitUsd: 70, cycleBonusUsd: null });
    expect(parseCursorPeriodUsage({})).toEqual({ cycleSpendUsd: null, cycleLimitUsd: null, cycleBonusUsd: null });
  });

  test("aggregated tokens are all four fields, and 30d cost stays in cents", () => {
    const parsed = parseCursorAggregatedUsage({
      totalInputTokens: "50385149",
      totalOutputTokens: "9821447",
      totalCacheWriteTokens: "5352373",
      totalCacheReadTokens: "1454799856",
      totalCostCents: 108399.58398499999,
    });
    expect(parsed?.tokens).toBe(1_520_358_825);
    expect(parsed?.tokens).not.toBe(50_385_149);
    expect(parsed?.costCents).toBeCloseTo(108399.58, 1);
    expect(parseCursorAggregatedUsage({ message: "no" })).toBeNull();
    expect(parseCursorAggregatedUsage({ code: "unauthenticated" })).toBeNull();
    expect(parseCursorAggregatedUsage({})).toEqual({ tokens: 0, costCents: 0 });
    expect(parseCursorAggregatedUsage({ aggregations: [] })).toEqual({ tokens: 0, costCents: 0 });
  });

  test("a day with no calls is the start date alone, and an unknown key is still not a usage page", () => {
    expect(parseCursorAggregatedUsage({ startDate: "1795000000000" })).toEqual({ tokens: 0, costCents: 0 });
    expect(parseCursorAggregatedUsage({ startDate: "1795000000000", aggregations: [] })).toEqual({ tokens: 0, costCents: 0 });
    expect(parseCursorAggregatedUsage({ startDate: "1795000000000", totalCostCents: 12.5 })).toEqual({ tokens: 0, costCents: 12.5 });
    expect(parseCursorAggregatedUsage({ foo: 1 })).toBeNull();
    expect(parseCursorAggregatedUsage({ startDate: "1795000000000", foo: 1 })).toBeNull();
  });
});
