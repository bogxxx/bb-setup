// Grok Build replaced Cursor and signs in with the Cursor account. A Grok login with no limit reading is
// that same Grok Build: its card and notice go, and its matrix column joins the Cursor column, which is
// shown as Grok Build. A Grok login that reports limits stays.
import { describe, expect, test } from "bun:test";
import demoTeam from "../demo/team.json" with { type: "json" };
import { provider } from "../src/format";
import { foldGrokIntoCursor } from "../src/local-providers";
import { readReport, type Attention, type MatrixCell, type Report, type TeamAccount } from "../src/report";

const usage = (n: number) => ({ today: 0, "7d": n, "30d": n, "90d": n });
const cell = (n: number): MatrixCell => ({ usage: usage(n), burn: null, share: { today: null, "7d": null, "30d": null, "90d": null }, burn_share: null });

function account(name: string, over: Partial<TeamAccount> = {}): TeamAccount {
  return {
    label: name,
    name,
    alias: null,
    subscription: true,
    current: true,
    devices: ["mac"],
    plan: null,
    state: "unknown",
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

function notice(name: string): Attention {
  return { kind: "no_reading", subject: `grok ${name}`, text: "no credit usage logged yet", provider: "grok", account: name, name, window: null, devices: null, at: null, resets_at: null, percent: null, message: null };
}

function report(grok: TeamAccount[], columns: { provider: string; name: string; tokens: number }[]): Report {
  const r = readReport(structuredClone(demoTeam));
  r.team.providers = [
    { provider: "cursor", accounts: [account("Pro+", { state: "ok", quota: { windows: [], stale: false } as unknown as TeamAccount["quota"] })] },
    { provider: "grok", accounts: grok },
  ];
  r.attention = grok.map((a) => notice(a.name));
  r.team.matrix.columns = columns.map((c) => ({ provider: c.provider, label: null, name: c.name, no_quota: false, state: "ok", percent: null, usage: usage(c.tokens), burn: null }));
  const total = columns.reduce((sum, c) => sum + c.tokens, 0);
  r.team.matrix.rows = [
    { device: "mac", device_id: "d1", cells: columns.map((c) => cell(c.tokens)), usage: usage(total), burn: null, share: { today: null, "7d": null, "30d": null, "90d": null }, burn_share: null, burn_estimated: false },
  ];
  return r;
}

describe("Grok Build on the Cursor account", () => {
  test("the Cursor provider is shown as Grok Build", () => {
    expect(provider("cursor")).toBe("Grok Build");
  });

  test("Grok logins with no limit reading lose their cards and notices, and their tokens join the Cursor column", () => {
    const r = report([account("df3cfe6b"), account("krechko.bogdan")], [
      { provider: "cursor", name: "Cursor", tokens: 1_000 },
      { provider: "grok", name: "df3cfe6b", tokens: 24_817 },
    ]);
    foldGrokIntoCursor(r);
    expect(r.team.providers.map((p) => p.provider)).toEqual(["cursor"]);
    expect(r.attention.filter((a) => a.provider === "grok")).toEqual([]);
    expect(r.team.matrix.columns.map((c) => c.provider)).toEqual(["cursor"]);
    expect(r.team.matrix.columns[0]!.usage["7d"]).toBe(25_817);
    expect(r.team.matrix.rows[0]!.cells.length).toBe(1);
    expect(r.team.matrix.rows[0]!.cells[0]!.usage["7d"]).toBe(25_817);
  });

  test("with no Cursor column, the Grok column becomes it", () => {
    const r = report([account("df3cfe6b")], [{ provider: "grok", name: "df3cfe6b", tokens: 24_817 }]);
    foldGrokIntoCursor(r);
    expect(r.team.matrix.columns.map((c) => [c.provider, c.name])).toEqual([["cursor", "Cursor"]]);
    expect(r.team.matrix.rows[0]!.cells[0]!.usage["7d"]).toBe(24_817);
  });

  test("a Grok login that reports limits keeps its card, notice and column", () => {
    const quota = { windows: [{ name: "weekly", percent: 10, resets_at: null, main: true }], stale: false } as unknown as TeamAccount["quota"];
    const r = report([account("supergrok", { quota })], [{ provider: "grok", name: "supergrok", tokens: 5 }]);
    foldGrokIntoCursor(r);
    expect(r.team.providers.map((p) => p.provider)).toEqual(["cursor", "grok"]);
    expect(r.attention.length).toBe(1);
    expect(r.team.matrix.columns.map((c) => c.provider)).toEqual(["grok"]);
  });
});
