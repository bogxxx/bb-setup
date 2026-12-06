// Extra usage and limit windows come from bb's account pool, not from
// ai-usage. The pool knows which Claude sign-in carries extra usage and how
// full each limit is. This reads that answer onto the Claude card it belongs to.
import { z } from "zod";
import { distinctEmailLogins, expired, sameLoginName, stateOfWindows } from "./local-providers.js";
import type { Report, TeamAccount, Window } from "./report.js";

const poolTime = z.union([z.string(), z.number()]).nullish();

const poolLimitWindowSchema = z
  .object({
    slot: z.string().nullish(),
    windowMinutes: z.number().nullish(),
    utilization: z.number().nullish(),
    resetAt: poolTime,
    status: z.string().nullish(),
    observedAt: poolTime,
  })
  .passthrough();

const poolFamilySchema = z
  .object({
    utilization: z.number().nullish(),
    resetAt: poolTime,
    status: z.string().nullish(),
    observedAt: poolTime,
  })
  .passthrough();

/** The pool's status, read leniently: a field the pool leaves out reads as absent. */
export const poolStatusSchema = z
  .object({
    accounts: z.array(
      z
        .object({
          provider: z.string(),
          email: z.string().nullish(),
          extraUsage: z.object({ status: z.string(), observedAt: poolTime }).passthrough().nullish(),
          observedAt: poolTime,
          limitWindows: z.array(poolLimitWindowSchema).nullish(),
          familyWeekly: z.record(z.string(), poolFamilySchema.nullish()).nullish(),
        })
        .passthrough(),
    ),
  })
  .passthrough();

export type PoolStatus = z.infer<typeof poolStatusSchema>;

/** The pool's time as the report writes times: ISO 8601. The pool gives epoch milliseconds. */
function isoTime(v: string | number | null | undefined): string | null {
  if (typeof v === "string") return v;
  if (typeof v !== "number" || !Number.isFinite(v)) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/**
 * Sets `extra_usage` on each Claude account whose label, or name when it has
 * none, is the email of exactly one pool account for Claude. An account with
 * no single match keeps what it had; the match ignores case.
 */
export function applyPoolExtraUsage(report: Report, pool: PoolStatus["accounts"]): Report {
  const claude = pool.filter((a) => a.provider === "claude" && (a.email ?? "") !== "");
  const matches = (key: string) => claude.filter((a) => (a.email ?? "").toLowerCase() === key);
  return {
    ...report,
    team: {
      ...report.team,
      providers: report.team.providers.map((p) =>
        p.provider !== "claude"
          ? p
          : {
              ...p,
              accounts: p.accounts.map((a) => {
                const key = (a.label !== "" ? a.label : a.name).toLowerCase();
                const found = matches(key);
                const only = found.length === 1 ? found[0] : undefined;
                if (only === undefined || only.extraUsage === null || only.extraUsage === undefined) return a;
                return { ...a, extra_usage: { status: only.extraUsage.status, observed_at: isoTime(only.extraUsage.observedAt) } };
              }),
            },
      ),
    },
  };
}

type PoolAccount = PoolStatus["accounts"][number];

function epochMs(v: string | number | null | undefined): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v !== "string") return null;
  const parsed = Date.parse(v);
  return Number.isFinite(parsed) ? parsed : null;
}

/** The account's observedAt, or the latest time on its windows when that is missing. */
function poolAtOf(account: PoolAccount): number | null {
  const direct = epochMs(account.observedAt);
  if (direct !== null) return direct;
  let latest = Number.NEGATIVE_INFINITY;
  const take = (v: string | number | null | undefined) => {
    const t = epochMs(v);
    if (t !== null && t > latest) latest = t;
  };
  for (const w of account.limitWindows ?? []) take(w.observedAt);
  for (const fam of Object.values(account.familyWeekly ?? {})) {
    if (fam != null) take(fam.observedAt);
  }
  return Number.isFinite(latest) ? latest : null;
}

function claudePoolAccounts(pool: PoolStatus["accounts"]): PoolAccount[] {
  return pool.filter((a) => a.provider === "claude" && (a.email ?? "").trim() !== "");
}

/** No name or label is a different email, and one of them is this login. */
function samePoolLogin(account: TeamAccount, email: string): boolean {
  const names = [account.name, account.label];
  if (names.some((name) => distinctEmailLogins(email, name))) return false;
  return names.some((name) => sameLoginName(email, name));
}

function onePoolAccount(account: TeamAccount, pool: PoolStatus["accounts"]): PoolAccount | undefined {
  const found = claudePoolAccounts(pool).filter((a) => samePoolLogin(account, (a.email ?? "").trim()));
  return found.length === 1 ? found[0] : undefined;
}

/** A five-hour or weekly limit. Other lengths are not a card window. Null minutes follow the slot. */
function windowIdentity(slot: string | null | undefined, windowMinutes: number | null | undefined): { name: string; minutes: number } | null {
  if (typeof windowMinutes === "number") {
    if (!Number.isFinite(windowMinutes)) return null;
    if (windowMinutes >= 6 * 1440) return { name: "7d", minutes: windowMinutes };
    if (windowMinutes >= 240 && windowMinutes < 1440) return { name: "5h", minutes: windowMinutes };
    return null;
  }
  const kind = (slot ?? "").trim().toLowerCase();
  if (kind === "secondary") return { name: "7d", minutes: 7 * 1440 };
  if (kind === "primary") return { name: "5h", minutes: 300 };
  return null;
}

function familyName(key: string): string | null {
  const label = key.trim();
  if (label === "") return null;
  return `7d ${label.charAt(0).toUpperCase()}${label.slice(1)}`;
}

function windowState(reset: boolean, status: string | null | undefined, percent: number): string {
  if (reset) return "unknown";
  if (status === "rejected" || percent >= 100) return "out";
  if (percent >= 80) return "tight";
  return "ok";
}

function poolWindow(
  name: string,
  minutes: number,
  utilization: number,
  resetAt: string | number | null | undefined,
  status: string | null | undefined,
  stale: boolean,
  now: number,
): Window {
  const percent = Math.max(0, Math.round(utilization * 100));
  const resets_at = isoTime(resetAt);
  const reset = expired(resets_at, now);
  return {
    name,
    percent,
    resets_at,
    minutes,
    main: false,
    limits: true,
    stale,
    reset,
    unread: false,
    state: windowState(reset, status, percent),
    forecast: null,
  };
}

/** Limit windows first, then each family. The first of a name is the one kept. "7d" is the main window. */
function poolWindows(account: PoolAccount, stale: boolean, now: number): Window[] {
  const windows: Window[] = [];
  const seen = new Set<string>();
  const add = (w: Window) => {
    if (seen.has(w.name)) return;
    seen.add(w.name);
    windows.push(w);
  };
  for (const raw of account.limitWindows ?? []) {
    if (typeof raw.utilization !== "number" || !Number.isFinite(raw.utilization)) continue;
    const named = windowIdentity(raw.slot, raw.windowMinutes);
    if (named === null) continue;
    add(poolWindow(named.name, named.minutes, raw.utilization, raw.resetAt, raw.status, stale, now));
  }
  for (const [key, fam] of Object.entries(account.familyWeekly ?? {})) {
    if (fam == null || typeof fam.utilization !== "number" || !Number.isFinite(fam.utilization)) continue;
    const name = familyName(key);
    if (name === null) continue;
    add(poolWindow(name, 7 * 1440, fam.utilization, fam.resetAt, fam.status, stale, now));
  }
  if (windows.length === 0) return windows;
  const mainAt = windows.findIndex((w) => w.name === "7d");
  const index = mainAt === -1 ? 0 : mainAt;
  return windows.map((w, i) => ({ ...w, main: i === index }));
}

function quotaFromPool(account: TeamAccount, pool: PoolStatus["accounts"], now: number): TeamAccount {
  const match = onePoolAccount(account, pool);
  if (match === undefined) return account;
  const poolAt = poolAtOf(match);
  if (poolAt === null) return account;
  const poolStale = now - poolAt >= 10 * 60_000;
  const windows = poolWindows(match, poolStale, now);
  const parsed = Date.parse(account.quota?.observed_at ?? "");
  const existingAt = Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
  const wins = windows.length > 0 && (poolAt > existingAt || (poolAt === existingAt && !poolStale && account.quota?.stale === true));
  if (!wins) return account;
  return {
    ...account,
    state: stateOfWindows(windows.filter((w) => !w.reset), "unknown"),
    no_reading: null,
    quota: {
      observed_at: new Date(poolAt).toISOString(),
      age_seconds: Math.max(0, Math.round((now - poolAt) / 1000)),
      stale: poolStale,
      device: null,
      windows,
    },
  };
}

/**
 * Sets a Claude card's quota from the one pool account that is the same login.
 * A card with no single match, or a reading that is not newer, keeps its quota.
 * The pool never adds a card, and it never changes Codex.
 */
export function applyPoolQuota(report: Report, pool: PoolStatus["accounts"], now = Date.now()): Report {
  return {
    ...report,
    team: {
      ...report.team,
      providers: report.team.providers.map((p) =>
        p.provider !== "claude" ? p : { ...p, accounts: p.accounts.map((a) => quotaFromPool(a, pool, now)) },
      ),
    },
  };
}

/** Extra usage, then the pool's limit windows. */
export function applyPool(report: Report, pool: PoolStatus["accounts"], now = Date.now()): Report {
  return applyPoolQuota(applyPoolExtraUsage(report, pool), pool, now);
}
