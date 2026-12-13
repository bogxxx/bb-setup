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
  test("a Grok login whose limit resets with the Grok Build card is that account and folds into it", () => {
    const reset = "2027-01-09T11:14:46Z";
    const r = report(
      [account("df3cfe6b", { plan: "Pro+", users: 3, devices: ["mac", "oracle", "predator"], quota: { windows: [{ name: "month credits", percent: 19, resets_at: reset, main: true }], stale: false } as unknown as TeamAccount["quota"] })],
      [
        { provider: "cursor", name: "Cursor", tokens: 1_000 },
        { provider: "grok", name: "df3cfe6b", tokens: 500 },
      ],
    );
    const cursorCard = r.team.providers[0]!.accounts[0]!;
    cursorCard.quota = { windows: [{ name: "auto", percent: 19, resets_at: "2027-01-09T11:14:00.000Z", main: true }], stale: false } as unknown as TeamAccount["quota"];
    r.cost = r.cost ?? null;
    if (r.cost !== null) {
      r.cost.subscriptions.push({ provider: "grok", account: "df3cfe6b", name: "df3cfe6b", alias: null, plan_name: "Pro+", price_usd: null, state: "active", renews_at: null });
      r.cost.without_price += 1;
    }
    const withoutPrice = r.cost?.without_price ?? 0;
    foldGrokIntoCursor(r);
    expect(r.team.providers.map((p) => p.provider)).toEqual(["cursor"]);
    const card = r.team.providers[0]!.accounts[0]!;
    expect(card.devices).toEqual(["mac", "oracle", "predator"]);
    expect(card.users).toBe(3);
    expect(r.team.matrix.columns.map((c) => c.provider)).toEqual(["cursor"]);
    expect(r.team.matrix.columns[0]!.usage["7d"]).toBe(1_500);
    if (r.cost !== null) {
      expect(r.cost.subscriptions.some((s) => s.provider === "grok" && s.name === "df3cfe6b")).toBe(false);
      expect(r.cost.without_price).toBe(withoutPrice - 1);
    }
  });
});
