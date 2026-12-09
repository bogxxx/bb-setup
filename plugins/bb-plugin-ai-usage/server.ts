// The server entry: one view of ai-usage per BB machine, shared by every
// window. It asks the host entry for the machine's ai-usage and its report,
// keeps the last report in memory, and runs the long operations as jobs.
// It never logs the team key or what a report says.
import type { BbPluginApi, ExperimentalPluginRpcHandlerContext } from "@get-bb/plugin-sdk";
import demoTeam from "./demo/team.json" with { type: "json" };
import { allowed } from "./src/args.js";
import { hostContract, hostSignals, type MeasuredUsage, type Probe, type RunOutput } from "./src/contract.js";
import { inviteMessage } from "./src/invite.js";
import { teamSource, type TeamSource } from "./src/team-source.js";
import { BusyError, Jobs } from "./src/jobs.js";
import { withDeadline } from "./src/deadline.js";
import { Refresher, refreshTargets, retryWithBackoff } from "./src/schedule.js";
import { autoInstallable, installRefusal, NOTHING_COLLECTED, phaseOf, shownPhase, type HostFacts } from "./src/phase.js";
import { cursorUsageByHost, fillMatrixFromBurn, mergeCopilotColumns, type HostName } from "./src/burn-matrix.js";
import { applyCursorUsage, coveredCursorPeriods, reusableCursorSplit, setCursorAccountUsage, type CursorPeriod } from "./src/cursor-usage.js";
import { foldAntigravityFallbacks, foldGrokIntoCursor, machineInMatrix } from "./src/local-providers.js";
import { readReport, SchemaError, type Report, type Usage } from "./src/report.js";
import { applyPool, poolStatusSchema, type PoolStatus } from "./src/pool.js";
import { nextShown, reportForClient } from "./src/shown.js";
import { mergeMachine, readTaken } from "./src/take.js";
import { rpcContract, type HostView, type JobKind, type JobView } from "./src/rpc.js";

const REPORT_TTL = 30_000;
const PROBE_TTL = 5 * 60_000;
const HOSTS_TTL = 30_000;
const MINUTE = 60_000;
const TIMEOUT = {
  report: 45_000,
  probe: 90_000,
  short: 60_000,
  collect: 10 * MINUTE,
  join: 4 * MINUTE,
  update: 15 * MINUTE,
  app: 5 * MINUTE,
  uninstall: 5 * MINUTE,
  install: 30 * MINUTE,
};

interface HostRecord {
  id: string;
  name: string;
  status: "connected" | "disconnected";
  type: "persistent" | "ephemeral";
}

interface Cache {
  probe: Probe | null;
  probedAt: number;
  probing: Promise<Probe | null> | null;
  probeError: string | null;
  /** This machine's own report as last read. Merged with the other machines before it is shown. */
  local: Report | null;
  /** The complete report the page shows, and its hash; replaced only by a complete merge. */
  report: Report | null;
  hash: string | null;
  reportAt: number | null;
  reportCheckedAt: number;
  reportState: HostFacts["report"];
  refreshing: Promise<void> | null;
}

interface AutoRecord {
  at: number;
  outcome: "adopted" | "installing" | "installed" | "failed" | "unsupported";
}

export default async function plugin(bb: BbPluginApi) {
  const host = bb.hosts.experimental_client({ contract: hostContract, experimental_signals: hostSignals });
  const caches = new Map<string, Cache>();
  const settings = bb.settings.define({
    showBbCopilotSeats: {
      type: "boolean",
      label: "Show bb's own Copilot seats",
      description: "Show Copilot seats logged in under ~/.config/gh-<key> (bb's acp-github-copilot-<key> agents), each labeled <name> (gh-<key>). On by default; turn off to hide them.",
      default: true,
    },
  });
  settings.onChange(() => {
    for (const [id, c] of caches) if (c.local !== null) void attachMachines(id);
  });
  // Every refresh of a machine after a trigger, one step apart; see src/schedule.ts.
  // A start or connection refresh whose probe could not run (host calls are refused during plugin
  // registration) is tried again after these waits, and no more.
  const PROBE_RETRY_MS = [1_000, 2_000, 4_000, 8_000];
  let disposed = false;
  const refresher = new Refresher((id) => void refreshUntilProbed(id));
  let hostList: { at: number; hosts: HostRecord[]; primaryId: string | null; primaryPlatform: string | null } | null = null;

  const jobs = new Jobs({
    changed: (job) => {
      bb.realtime.publish("job", { id: job.id, hostId: job.hostId, kind: job.kind, status: job.status });
      bb.realtime.publish("changed", { hostId: job.hostId });
    },
    line: (job, line) => bb.realtime.publish("job", { id: job.id, hostId: job.hostId, kind: job.kind, status: job.status, line }),
  });

  host.experimental_onSignal("installLog", ({ payload }) => jobs.append(payload.jobId, payload.line));

  const cache = (hostId: string): Cache => {
    let c = caches.get(hostId);
    if (c === undefined) {
      c = { probe: null, probedAt: 0, probing: null, probeError: null, local: null, report: null, hash: null, reportAt: null, reportCheckedAt: 0, reportState: null, refreshing: null };
      caches.set(hostId, c);
    }
    return c;
  };

  async function hosts(force = false) {
    if (!force && hostList !== null && Date.now() - hostList.at < HOSTS_TTL) return hostList;
    const [config, list] = await Promise.all([bb.sdk.system.config(), bb.sdk.hosts.list()]);
    hostList = {
      at: Date.now(),
      hosts: list.map((h) => ({ id: h.id, name: h.name, status: h.status, type: h.type })),
      primaryId: config.primaryHostId,
      primaryPlatform: config.primaryHostPlatform,
    };
    return hostList;
  }

  async function resolve(hostId: string | null): Promise<{ record: HostRecord | null; id: string | null; bbPlatform: string | null }> {
    const h = await hosts();
    const id = hostId ?? h.primaryId;
    const record = h.hosts.find((x) => x.id === id) ?? null;
    return { record, id, bbPlatform: id === h.primaryId ? h.primaryPlatform : null };
  }

  /** The name BB gives a machine, for messages. */
  function labelOf(hostId: string): string {
    return hostList?.hosts.find((x) => x.id === hostId)?.name ?? hostId;
  }

  /**
   * Calls a machine with a hard limit: the host call's own timeout plus slack. A machine that stops
   * answering rejects here, so the work waiting on it always ends and clears its in-flight flag.
   */
  function callHost(method: Parameters<typeof host.call>[0], input: Parameters<typeof host.call>[1], opts: { hostId: string; timeoutMs: number }): Promise<any> {
    const label = labelOf(opts.hostId);
    const started = Date.now();
    const work = host.call(method, input, opts).then(
      (value) => {
        const took = Date.now() - started;
        if (took > 10_000) bb.log.info(`${method} on ${label} took ${Math.round(took / 1000)} s`);
        return value;
      },
      (error: unknown) => {
        bb.log.warn(`${method} on ${label} failed after ${Math.round((Date.now() - started) / 1000)} s: ${error instanceof Error ? error.message : String(error)}`);
        throw error;
      },
    );
    return withDeadline(work, opts.timeoutMs + 5_000, label);
  }

  /**
   * The machine's extras call that is still out, if any. A refresh that comes meanwhile waits for it, so
   * at most one extras call per machine is queued there; a call that is abandoned at its limit is forgotten.
   */
  const extrasOut = new Map<string, Promise<MeasuredUsage>>();
  function extrasOf(hostId: string): Promise<MeasuredUsage> {
    const out = extrasOut.get(hostId);
    if (out !== undefined) return out;
    const call = callHost("extras", {}, { hostId, timeoutMs: 30_000 })
      .then((measured: MeasuredUsage) => {
        logSlowExtras(labelOf(hostId), measured);
        return measured;
      })
      .finally(() => extrasOut.delete(hostId));
    extrasOut.set(hostId, call);
    return call;
  }

  /**
   * Filtered Cursor events for one machine. A refresh that comes meanwhile waits for the call
   * already out, and the call is not part of extras, which has its own shorter budget.
   */
  const cursorEventsOut = new Map<string, Promise<{ byConversation: Record<string, Usage>; oldest: number | null; complete: boolean } | null>>();
  function cursorEventsOf(hostId: string, now: number): Promise<{ byConversation: Record<string, Usage>; oldest: number | null; complete: boolean } | null> {
    const out = cursorEventsOut.get(hostId);
    if (out !== undefined) return out;
    const call = callHost("cursorEvents", { now }, { hostId, timeoutMs: 60_000 }).finally(() => cursorEventsOut.delete(hostId));
    cursorEventsOut.set(hostId, call);
    return call;
  }

  /** Refreshes a machine, and again after a backoff while it has no probe yet. Stops once the plugin is disposed. */
  function refreshUntilProbed(hostId: string): Promise<void> {
    return retryWithBackoff(
      async () => {
        await refresh(hostId);
        return disposed || cache(hostId).probe !== null;
      },
      PROBE_RETRY_MS,
      (ms) =>
        new Promise((resolve) => {
          bb.log.info(`probe of ${labelOf(hostId)} did not run; trying again in ${ms / 1000} s`);
          setTimeout(resolve, ms);
        }),
    ).then(() => undefined);
  }

  function probeHost(hostId: string, force = false): Promise<Probe | null> {
    const c = cache(hostId);
    if (!force && c.probe !== null && Date.now() - c.probedAt < PROBE_TTL) return Promise.resolve(c.probe);
    if (c.probing !== null) return c.probing;
    c.probing = callHost("probe", {}, { hostId, timeoutMs: TIMEOUT.probe })
      .then((p: Probe) => {
        c.probe = p;
        bb.log.info(`probe of ${labelOf(hostId)} answered: bin ${p.bin === null ? "none" : "found"}, platform ${p.platform}`);
        c.probedAt = Date.now();
        c.probeError = null;
        return p;
      })
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        c.probeError = message;
        bb.log.warn(`probe of ${hostId} failed: ${message}`);
        return c.probe;
      })
      .finally(() => {
        c.probedAt = Date.now();
        c.probing = null;
        bb.realtime.publish("changed", { hostId });
      });
    return c.probing;
  }

  function run(hostId: string, probe: Probe, args: string[], timeoutMs: number, opts: { stdin?: string; json?: boolean } = {}): Promise<RunOutput> {
    if (probe.bin === null) throw new Error("ai-usage is not installed on this machine");
    return callHost(
      "run",
      { bin: probe.bin, aiHome: probe.aiHome, args, stdin: opts.stdin ?? null, json: opts.json ?? false, timeoutMs },
      { hostId, timeoutMs: timeoutMs + 15_000 },
    );
  }

  /**
   * Takes a machine's report from report --json or collect --json. It becomes the local read that
   * attachMachines merges; the page's report is not touched here, so a failed read keeps the last one.
   */
  function take(hostId: string, out: RunOutput): boolean {
    const c = cache(hostId);
    let taken = false;
    if (out.code === 0 && out.json !== null) {
      try {
        c.local = readTaken(out.json);
        c.reportState = { ok: true, schemaMismatch: false, nothingCollected: false, error: null };
        c.probeError = null;
        taken = true;
        // A first load shows this machine's own read at once; the other machines are merged in when they answer.
        if (c.report === null) Object.assign(c, nextShown(c, c.local, Date.now()));
      } catch (error) {
        c.reportState = {
          ok: false,
          schemaMismatch: error instanceof SchemaError,
          nothingCollected: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    } else {
      c.reportState = {
        ok: false,
        schemaMismatch: false,
        nothingCollected: out.message.includes(NOTHING_COLLECTED),
        error: out.message || "ai-usage printed no report",
      };
    }
    bb.realtime.publish("changed", { hostId });
    return taken;
  }

  /** Per-host Cursor tokens from the last successful filtered read, kept when that machine is offline. */
  interface CursorHostSplit {
    at: number;
    byHost: Record<string, Usage>;
    hostNames: HostName[];
    complete: true;
  }

  function hostLabel(device: string): string {
    const label = device.toLowerCase();
    const at = label.lastIndexOf("@");
    return at === -1 ? label : label.slice(at + 1);
  }

  function usagePositive(usage: Usage | undefined): boolean {
    return usage !== undefined && (usage.today > 0 || usage["7d"] > 0 || usage["30d"] > 0 || usage["90d"] > 0);
  }

  function blankUsage(): Usage {
    return { today: 0, "7d": 0, "30d": 0, "90d": 0 };
  }

  /**
   * A billed host with no row yet is added. Two machines can share a name, so a row that
   * already belongs to a different id is left alone and this host gets its own row.
   */
  function ensureHostRow(report: Report, host: HostName): void {
    if (report.team.matrix.rows.some((row) => row.device_id === host.id)) return;
    const nameTaken = report.team.matrix.rows.some((row) => hostLabel(row.device) === host.name.toLowerCase() && row.device_id !== "" && row.device_id !== host.id);
    if (!nameTaken) {
      machineInMatrix(report, host.name, "", host.id);
      return;
    }
    const share = { today: null, "7d": null, "30d": null, "90d": null };
    report.team.matrix.rows.push({
      device: host.name,
      device_id: host.id,
      cells: report.team.matrix.columns.map(() => ({ usage: blankUsage(), burn: null, share: { ...share }, burn_share: null })),
      usage: blankUsage(),
      burn: null,
      share,
      burn_share: null,
      burn_estimated: false,
    });
  }

  /** A machine's logins and row as they were at its last live reading, kept so it still shows when offline. */
  interface Snapshot {
    at: number;
    name: string;
    /** The machine's own OS hostname, which its ai-usage reports rows under. */
    alias: string;
    user: string;
    providers: MeasuredUsage["providers"];
    /** Composer windows from the last reading that had them. Null when that machine has no Cursor database. */
    cursorTokens?: Usage | null;
  }

  /** The account pool's accounts, or none when the pool is absent or does not answer in time. */
  async function poolAccounts(): Promise<PoolStatus["accounts"]> {
    try {
      const status = await withDeadline(
        bb.sdk.plugins.callRpc({ pluginId: "account-pool", method: "status.get", input: null, outputSchema: poolStatusSchema }),
        15_000,
        "the account pool",
      );
      return status.accounts;
    } catch (error) {
      bb.log.warn(`extra usage from the account pool failed: ${error instanceof Error ? error.message : String(error)}`);
      return [];
    }
  }

  /** Logs where a slow extras call spent its time, as the host measured it. */
  function logSlowExtras(name: string, measured: MeasuredUsage): void {
    const timings = measured.timings;
    if (timings === undefined) return;
    const total = timings.queued + timings.steps.reduce((sum, s) => sum + s.ms, 0);
    if (total < 10_000) return;
    const steps = timings.steps.map((s) => `${s.step} ${(s.ms / 1000).toFixed(1)} s`).join(", ");
    bb.log.info(`extras on ${name} took ${(total / 1000).toFixed(1)} s: waited ${(timings.queued / 1000).toFixed(1)} s, ${steps}`);
  }

  /**
   * Adds every persistent machine to the local read: its logins, its matrix row and its burn. The work
   * runs on a copy that replaces the shown report only when it is complete, so the page never sees a
   * half-filled one. A machine that is offline or whose live reading failed shows its last snapshot,
   * marked with when it was seen.
   */
  async function attachMachines(reportHostId: string): Promise<void> {
    const base = cache(reportHostId).local;
    if (base === null) return;
    const list = await hosts(true);
    const persistent = list.hosts.filter((x) => x.type === "persistent");
    const live = await Promise.all(
      persistent
        .filter((machine) => machine.status === "connected")
        .map(async (machine) => {
          try {
            const measured = await extrasOf(machine.id);
            const previous = await bb.storage.kv.get<Snapshot>(`snapshot:${machine.id}`);
            // A skipped composer read leaves the key off. Keep the last windows; an explicit null means no database.
            const cursorTokens = measured.cursorTokens === undefined ? (previous?.cursorTokens ?? null) : measured.cursorTokens;
            await bb.storage.kv.set(`snapshot:${machine.id}`, {
              at: Date.now(),
              name: machine.name,
              alias: measured.hostName,
              user: measured.user,
              providers: measured.providers,
              cursorTokens,
            } satisfies Snapshot);
            return { id: machine.id, measured: { ...measured, cursorTokens } };
          } catch (error) {
            bb.log.warn(`extras on ${machine.name} failed: ${error instanceof Error ? error.message : String(error)}`);
            return { id: machine.id, measured: null };
          }
        }),
    );
    const { showBbCopilotSeats } = await settings.get();
    const next = structuredClone(base);
    const snaps = new Map<string, Snapshot | null>();
    for (const machine of persistent) {
      const reading = live.find((x) => x.id === machine.id)?.measured ?? null;
      const snap = reading === null ? ((await bb.storage.kv.get<Snapshot>(`snapshot:${machine.id}`)) ?? null) : null;
      snaps.set(machine.id, snap);
      // The OS user comes from the live reading or the snapshot; the probe answers only when both lack one.
      const hasUser = (reading?.user ?? snap?.user ?? "") !== "";
      const fallbackUser = !hasUser && machine.status === "connected" ? (cache(machine.id).probe?.user ?? (await probeHost(machine.id))?.user ?? "") : "";
      mergeMachine(next, machine, reading, snap, fallbackUser, { showProfileSeats: showBbCopilotSeats });
    }
    // A machine's Grok sign-in with no limit reading is Grok Build on the Cursor account, not a card of its own.
    foldGrokIntoCursor(next);
    // A fallback-named Antigravity card is the same Google login when the fleet has exactly one real one.
    foldAntigravityFallbacks(next);
    const now = Date.now();
    try {
      await fillMatrixFromBurn(next, bb.server.experimental_dataDir, now, list.hosts.map((h) => ({ id: h.id, name: h.name })));
    } catch (error) {
      bb.log.warn(`burn tokens failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    // Composer windows are added onto Burn's Cursor column, and a second Copilot seat must not stay its own column.
    mergeCopilotColumns(next);
    // One Cursor account's API total replaces the column. It is not added to Burn's text rows or summed across machines.
    let cursorApi: { at: number; deviceId: string; usage: Usage; live: boolean } | null = null;
    for (const machine of persistent) {
      const reading = live.find((x) => x.id === machine.id)?.measured ?? null;
      const snap = snaps.get(machine.id) ?? null;
      const providers = reading?.providers ?? snap?.providers;
      const usage = providers?.find((provider) => provider.provider === "cursor" && provider.usage !== undefined)?.usage;
      const at = reading !== null ? Date.now() : (snap?.at ?? 0);
      if (usage !== undefined && (cursorApi === null || at > cursorApi.at)) cursorApi = { at, deviceId: machine.id, usage, live: reading !== null };
    }
    if (cursorApi !== null) {
      let split: { byHost: Map<string, Usage>; hostNames: HostName[]; covered?: ReadonlySet<CursorPeriod> } | null = null;
      // Pagination runs only on the machine that supplied the aggregate, and only while that reading is live.
      if (cursorApi.live) {
        try {
          const events = await cursorEventsOf(cursorApi.deviceId, now);
          if (events !== null) {
            const covered = coveredCursorPeriods(events.oldest, events.complete, now);
            if (covered.length > 0) {
              const joined = await cursorUsageByHost(bb.server.experimental_dataDir, events.byConversation);
              split = events.complete ? joined : { ...joined, covered: new Set(covered) };
              // A scan that stopped before the 90d start is not stored. The next live read tries again.
              if (events.complete) {
                await bb.storage.kv.set("cursor-host-usage", {
                  at: now,
                  byHost: Object.fromEntries(joined.byHost),
                  hostNames: joined.hostNames,
                  complete: true,
                } satisfies CursorHostSplit);
              }
            }
          }
        } catch (error) {
          bb.log.warn(`cursor events on ${labelOf(cursorApi.deviceId)} failed: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      if (split === null) {
        const cached = await bb.storage.kv.get<CursorHostSplit>("cursor-host-usage");
        if (cached != null && cached.byHost != null && reusableCursorSplit(cached, cursorApi.at)) {
          split = { byHost: new Map(Object.entries(cached.byHost)), hostNames: Array.isArray(cached.hostNames) ? cached.hostNames : [] };
        }
      }
      if (split !== null) {
        for (const host of split.hostNames) {
          if (!usagePositive(split.byHost.get(host.id))) continue;
          if (next.team.matrix.rows.some((row) => row.device_id === host.id)) continue;
          ensureHostRow(next, host);
        }
      }
      setCursorAccountUsage(next, cursorApi.deviceId, cursorApi.usage, split?.byHost, split?.covered);
    }
    else {
      for (const machine of persistent) {
        const reading = live.find((x) => x.id === machine.id)?.measured ?? null;
        const snap = snaps.get(machine.id) ?? null;
        const tokens = reading !== null ? (reading.cursorTokens ?? null) : (snap?.cursorTokens ?? null);
        if (tokens !== null) applyCursorUsage(next, machine.id, tokens);
      }
    }
    const reported = applyPool(next, await poolAccounts(), Date.now());
    const stored = cache(reportHostId);
    // A read taken or cleared while this merge ran supersedes it; its own merge comes next.
    if (stored.local !== base) return;
    const shown = nextShown(stored, reported, Date.now());
    stored.report = shown.report;
    stored.hash = shown.hash;
    stored.reportAt = shown.reportAt;
    bb.realtime.publish("changed", { hostId: reportHostId });
  }

  /** Reads the machine's report again, once at a time; every window shares the answer. */
  function refresh(hostId: string): Promise<void> {
    const c = cache(hostId);
    if (c.refreshing !== null) return c.refreshing;
    bb.log.info(`refresh of ${labelOf(hostId)} started`);
    const started = Date.now();
    c.refreshing = (async () => {
      const probe = await probeHost(hostId);
      if (probe === null || probe.bin === null) {
        bb.log.warn(`no probe of ${labelOf(hostId)} to run the report with: ${c.probeError ?? (probe === null ? "empty answer" : "ai-usage not installed")}`);
        return;
      }
      if (take(hostId, await run(hostId, probe, ["report", "--json"], TIMEOUT.report, { json: true }))) await attachMachines(hostId);
    })()
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        c.reportState = { ok: false, schemaMismatch: false, nothingCollected: false, error: message };
        bb.log.warn(`report of ${hostId} failed: ${message}`);
      })
      .finally(() => {
        c.refreshing = null;
        c.reportCheckedAt = Date.now();
        bb.log.info(`refresh of ${labelOf(hostId)} finished in ${Math.round((Date.now() - started) / 1000)} s`);
        bb.realtime.publish("changed", { hostId });
      });
    return c.refreshing;
  }

  async function facts(hostId: string | null): Promise<{ id: string | null; record: HostRecord | null; f: HostFacts }> {
    const { record, id, bbPlatform } = await resolve(hostId);
    const c = id === null ? null : cache(id);
    return {
      id,
      record,
      f: {
        host: record === null ? null : { status: record.status, type: record.type },
        bbPlatform,
        probe: c?.probe ?? null,
        probeError: c?.probeError ?? null,
        job: id === null ? null : jobs.latest(id),
        report: c?.reportState ?? null,
      },
    };
  }

  async function view(hostId: string | null): Promise<HostView> {
    const { id, record, f } = await facts(hostId);
    const p = f.probe;
    const status = p?.status as { install?: { method?: string; schedule?: { state?: string } } } | null | undefined;
    const report = id === null ? null : cache(id).report;
    const auto = id === null ? null : await bb.storage.kv.get<AutoRecord>(`auto:${id}`);
    return {
      hostId: id,
      hostName: record?.name ?? null,
      phase: shownPhase(phaseOf(f), report !== null),
      platform: p?.platform ?? f.bbPlatform,
      macos: p?.macos ?? null,
      root: p?.uid === 0,
      user: p?.user ?? null,
      version: p?.version ?? null,
      method: status?.install?.method ?? report?.collector.update.method ?? null,
      schedule: status?.install?.schedule?.state ?? null,
      canUninstall: p?.canUninstall ?? false,
      app: p?.app ?? false,
      scheduleEntry: p?.scheduleEntry ?? false,
      auto: auto?.outcome === "installing" || auto?.outcome === "installed" || auto?.outcome === "failed",
      error: f.report?.ok === true ? null : (f.report?.error ?? p?.error ?? f.probeError ?? null),
    };
  }

  /** Throws for another plugin: these methods hand out the key and what the team uses. */
  function guard(context: ExperimentalPluginRpcHandlerContext) {
    const caller = context.experimental_caller;
    if (caller.kind === "plugin" && caller.pluginId !== bb.pluginId) throw new Error("AI Usage answers its own windows only");
  }

  async function target(hostId: string | null): Promise<{ id: string; probe: Probe }> {
    const { id, record } = await resolve(hostId);
    if (id === null || record === null) throw new Error("BB has no such machine");
    const probe = await probeHost(id);
    if (probe === null) throw new Error(`${record.name} did not answer`);
    return { id, probe };
  }

  function startJob(hostId: string, kind: JobKind, work: (job: JobView, log: (line: string) => void) => Promise<string>): string {
    try {
      return jobs.start(hostId, kind, work).id;
    } catch (error) {
      if (error instanceof BusyError) throw new Error(error.message);
      throw error;
    }
  }

  /** A run's answer, or its error thrown. */
  function check(out: RunOutput): string {
    if (out.code !== 0) throw new Error(out.message || "ai-usage failed");
    return out.stdout.trim();
  }

  async function collect(hostId: string, probe: Probe, log: (line: string) => void): Promise<string> {
    log("collecting: reading the tools' logs, asking each tool for its quota, and reading the team");
    const out = await run(hostId, probe, ["collect", "--json"], TIMEOUT.collect, { json: true });
    if (out.code !== 0) throw new Error(out.message || "the run failed");
    const taken = take(hostId, out);
    await probeHost(hostId, true);
    if (taken) await attachMachines(hostId);
    return "collected";
  }

  async function record(hostId: string, outcome: AutoRecord["outcome"]) {
    await bb.storage.kv.set(`auto:${hostId}`, { at: Date.now(), outcome } satisfies AutoRecord);
  }

  function install(hostId: string, teamKey: string | null, relay: string | null, auto: boolean): string {
    return startJob(hostId, "install", async (job, log) => {
      if (auto) await record(hostId, "installing");
      try {
        const out = await callHost("install", { jobId: job.id, teamKey, relay }, { hostId, timeoutMs: TIMEOUT.install });
        if (!out.ok) throw new Error(out.message);
        await record(hostId, "installed");
        bb.log.info(`installed ai-usage ${out.tag ?? ""} on ${hostId}`);
        log(out.message);
        return out.message;
      } catch (error) {
        await record(hostId, "failed");
        throw error;
      } finally {
        await probeHost(hostId, true);
        void refresh(hostId);
      }
    });
  }

  /** The team key and relay of the first machine that runs ai-usage, read into memory only. */
  async function sourceTeam(except: string): Promise<TeamSource | null> {
    const h = await hosts();
    const connected = new Set(h.hosts.filter((x) => x.status === "connected").map((x) => x.id));
    const order = [...new Set([h.primaryId, ...h.hosts.map((x) => x.id)])].filter((x): x is string => x !== null && x !== except && connected.has(x));
    return teamSource(order, {
      hasAiUsage: async (id) => (await probeHost(id))?.bin != null,
      collected: async (id) => {
        if (cache(id).reportState?.ok !== true) await refresh(id);
        return cache(id).reportState?.ok === true;
      },
      key: async (id) => check(await run(id, (await probeHost(id))!, ["team", "key"], TIMEOUT.short)),
      relay: async (id) => {
        const p = (await probeHost(id))!;
        return callHost("relay", { bin: p.bin!, aiHome: p.aiHome }, { hostId: id, timeoutMs: TIMEOUT.short });
      },
    });
  }

  // Installs ai-usage on the primary machine when the plugin starts and the
  // machine has none, once per machine. A machine that already has it is
  // recorded too, so removing ai-usage from it later does not bring it back.
  async function autoInstall(signal: AbortSignal): Promise<boolean> {
    const h = await hosts(true);
    if (h.primaryId === null) return false;
    const id = h.primaryId;
    const recorded = (await bb.storage.kv.get<AutoRecord>(`auto:${id}`)) !== undefined;
    if (recorded) return true;
    const probe = await probeHost(id, true);
    if (signal.aborted || probe === null) return false;
    const { f } = await facts(id);
    if (autoInstallable(f, false)) {
      bb.log.info(`no ai-usage on ${id}: installing it`);
      install(id, null, null, true);
      return true;
    }
    if (probe.bin !== null) {
      await record(id, "adopted");
      void refresh(id);
      return true;
    }
    if (f.host?.status === "connected") {
      await record(id, "unsupported");
      return true;
    }
    return false;
  }

  /** Refreshes every connected machine that has no refresh in flight, staggered. */
  async function refreshConnected(reason: string): Promise<void> {
    const h = await hosts(true);
    const ids = refreshTargets(
      h.hosts.map((x) => ({ id: x.id, connected: x.status === "connected", persistent: x.type === "persistent", refreshing: cache(x.id).refreshing !== null })),
    );
    bb.log.info(`refreshing ${ids.length} machine(s) after ${reason}`);
    refresher.schedule(ids);
  }

  // A plugin start or a machine's connection refreshes that machine without waiting for a poll.
  // Host calls are refused during factory registration, so the start refresh waits for the plugin to run.
  const startRefresh = setTimeout(() => {
    void refreshConnected("start").catch((error: unknown) => {
      bb.log.warn(`refresh after start failed: ${error instanceof Error ? error.message : String(error)}`);
    });
  }, 2_000);
  const unsubscribeHosts = bb.sdk.subscribe({
    event: "host:changed",
    callback: (event) => {
      if (event.changes.includes("host-connected")) {
        void refreshConnected("a machine connected").catch((error: unknown) => {
          bb.log.warn(`refresh after a connection failed: ${error instanceof Error ? error.message : String(error)}`);
        });
      }
    },
  });

  bb.background.service("auto-install", {
    async start(signal) {
      // The primary machine may connect after the server starts.
      for (let attempt = 0; attempt < 30 && !signal.aborted; attempt++) {
        try {
          if (await autoInstall(signal)) return;
        } catch (error) {
          bb.log.warn(`auto-install check failed: ${error instanceof Error ? error.message : String(error)}`);
        }
        await new Promise<void>((done) => {
          const timer = setTimeout(done, 2 * MINUTE);
          signal.addEventListener("abort", () => {
            clearTimeout(timer);
            done();
          }, { once: true });
        });
      }
    },
  });

  const demo = readReport(demoTeam);

  bb.rpc.register(rpcContract, {
    state: async ({ hostId, hash }, context) => {
      guard(context);
      const { id } = await resolve(hostId);
      if (id !== null) {
        const c = cache(id);
        if (Date.now() - c.probedAt > PROBE_TTL) void probeHost(id);
        if (Date.now() - c.reportCheckedAt > REPORT_TTL && jobs.latest(id)?.status !== "running") void refresh(id);
      }
      const c = id === null ? null : cache(id);
      return {
        view: await view(hostId),
        job: id === null ? null : jobs.latest(id),
        report: c !== null ? reportForClient(c, hash) : null,
        hash: c?.hash ?? null,
        reportAt: c?.reportAt ?? null,
        refreshing: c?.refreshing != null || c?.probing != null,
      };
    },
    machines: async (_input, context) => {
      guard(context);
      const h = await hosts(true);
      const persistent = h.hosts.filter((x) => x.type === "persistent");
      await Promise.all(persistent.filter((x) => x.status === "connected").map((x) => probeHost(x.id)));
      const machines = [];
      for (const x of persistent) {
        const v = await view(x.id);
        machines.push({
          id: x.id,
          name: x.name,
          primary: x.id === h.primaryId,
          connected: x.status === "connected",
          phase: v.phase,
          platform: v.platform,
          user: v.user,
          root: v.root,
          version: v.version,
          scheduleEntry: v.scheduleEntry,
          job: jobs.latest(x.id),
        });
      }
      // A machine still loading with nothing in flight gets a refresh now; the answer does not wait for it.
      refresher.schedule(machines.filter((m) => m.connected && m.phase === "loading" && cache(m.id).refreshing === null).map((m) => m.id));
      return { machines };
    },
    demo: async (_input, context) => {
      guard(context);
      return { report: demo };
    },
    job: async ({ id }, context) => {
      guard(context);
      return { job: jobs.get(id) };
    },
    collect: async ({ hostId }, context) => {
      guard(context);
      const t = await target(hostId);
      return { jobId: startJob(t.id, "collect", (_job, log) => collect(t.id, t.probe, log)) };
    },
    install: async ({ hostId, teamKey, relay, copyTeam }, context) => {
      guard(context);
      const t = await target(hostId);
      const refusal = installRefusal(t.probe);
      if (refusal !== null) throw new Error(refusal);
      let key = teamKey;
      let url = relay;
      if (copyTeam && (key === null || key.trim() === "")) {
        const source = await sourceTeam(t.id);
        key = source?.key ?? null;
        url = url ?? source?.relay ?? null;
      }
      return { jobId: install(t.id, key, url, false) };
    },
    join: async ({ hostId, key, relay }, context) => {
      guard(context);
      const t = await target(hostId);
      return {
        jobId: startJob(t.id, "join", async (_job, log) => {
          if (relay !== null && relay.trim() !== "") {
            check(await run(t.id, t.probe, ["relay", "set", relay.trim()], TIMEOUT.short));
            log("relay set");
          }
          const said = check(await run(t.id, t.probe, ["team", "join"], TIMEOUT.join, { stdin: `${key.trim()}\n` }));
          log(said.split("\n")[0] ?? "joined");
          await collect(t.id, t.probe, log);
          return said.startsWith("already in team") ? "This machine is already in that team." : "Joined the team.";
        }),
      };
    },
    invite: async ({ hostId }, context) => {
      guard(context);
      const t = await target(hostId);
      if (t.probe.bin === null) throw new Error("ai-usage is not installed on this machine");
      // team key on a machine that never collected makes a new team, so ask only once it has.
      if (cache(t.id).reportState?.ok !== true) throw new Error("Invite works once this machine has collected");
      const key = check(await run(t.id, t.probe, ["team", "key"], TIMEOUT.short));
      const relay = await callHost("relay", { bin: t.probe.bin, aiHome: t.probe.aiHome }, { hostId: t.id, timeoutMs: TIMEOUT.short });
      return { message: inviteMessage(key, relay) };
    },
    update: async ({ hostId }, context) => {
      guard(context);
      const t = await target(hostId);
      return {
        jobId: startJob(t.id, "update", async (_job, log) => {
          log("ai-usage update");
          const said = check(await run(t.id, t.probe, ["update"], TIMEOUT.update));
          const p = await probeHost(t.id, true);
          if (p !== null) {
            if (take(t.id, await run(t.id, p, ["report", "--json"], TIMEOUT.report, { json: true }))) await attachMachines(t.id);
          }
          return said.split("\n").at(-1) ?? "updated";
        }),
      };
    },
    schedule: async ({ hostId, on }, context) => {
      guard(context);
      const t = await target(hostId);
      return {
        jobId: startJob(t.id, on ? "schedule-on" : "schedule-off", async () => {
          const said = check(await run(t.id, t.probe, ["schedule", on ? "install" : "remove"], TIMEOUT.short));
          await probeHost(t.id, true);
          void refresh(t.id);
          return said.split("\n")[0] ?? "";
        }),
      };
    },
    appInstall: async ({ hostId }, context) => {
      guard(context);
      const t = await target(hostId);
      return {
        jobId: startJob(t.id, "app", async () => {
          const said = check(await run(t.id, t.probe, ["app", "install"], TIMEOUT.app));
          await probeHost(t.id, true);
          return said.split("\n").at(-1) ?? "installed the menu bar app";
        }),
      };
    },
    uninstall: async ({ hostId, forget, purge }, context) => {
      guard(context);
      const t = await target(hostId);
      if (!t.probe.canUninstall) throw new Error("This ai-usage has no uninstall: update it first");
      const args = ["uninstall", ...(forget ? ["--forget"] : []), ...(purge ? ["--purge"] : [])];
      return {
        jobId: startJob(t.id, "uninstall", async (_job, log) => {
          const out = await run(t.id, t.probe, args, TIMEOUT.uninstall);
          for (const line of out.stdout.trim().split("\n")) if (line !== "") log(line);
          const c = cache(t.id);
          c.local = null;
          c.report = null;
          c.hash = null;
          c.reportAt = null;
          c.reportState = null;
          await probeHost(t.id, true);
          if (out.code !== 0) throw new Error(out.message || "some steps failed");
          return out.stdout.trim().split("\n").at(-1) ?? "removed";
        }),
      };
    },
    cost: async ({ hostId, args }, context) => {
      guard(context);
      if (args[0] !== "cost" || !allowed(args)) throw new Error("not a cost answer");
      const t = await target(hostId);
      const out = await run(t.id, t.probe, args, TIMEOUT.short);
      if (out.code === 0) void refresh(t.id);
      return { ok: out.code === 0, message: out.code === 0 ? out.stdout.trim() : out.message };
    },
  });

  bb.onDispose(() => {
    disposed = true;
    clearTimeout(startRefresh);
    unsubscribeHosts();
    refresher.dispose();
    caches.clear();
  });
}
