import { describe, expect, test } from "bun:test";
import plugin from "../server";

// Catalog lists per provider, in the order the live catalog uses.
const OPUS = ["low", "medium", "high", "xhigh", "ultracode", "max"];

function entry(id: string, levels: string[]) {
  return { id, model: id, isDefault: false, supportedReasoningEfforts: levels.map((reasoningEffort) => ({ reasoningEffort })) };
}

// Any call the plugin makes at setup that these tests do not care about returns a stub.
function stub(): any {
  const fn = function () {};
  return new Proxy(fn, {
    get: (_target, prop) => (prop === "then" ? undefined : stub()),
    apply: () => stub(),
  });
}

type Fake = {
  level: string | null | Error;
  catalogs: Record<string, unknown[]>;
  providerId?: string;
  // Status returned by each successive spawn; "starting" once the list runs out.
  statuses?: string[];
};

function fakeBb(fake: Fake) {
  const handlers = new Map<string, (payload: any) => Promise<void>>();
  const tools = new Map<string, any>();
  const kv = new Map<string, unknown>();
  const spawned: any[] = [];
  const archived: string[] = [];
  const catalogCalls: string[] = [];
  const executionCalls = { count: 0 };
  const sdk = {
    threads: {
      get: async () => ({ providerId: fake.providerId ?? "claude-code", projectId: "proj_1", environmentId: null }),
      getPluginMetadata: async () => ({ role: "orchestrator" }),
      defaultExecutionOptions: async () => {
        executionCalls.count++;
        if (fake.level instanceof Error) throw fake.level;
        return fake.level === null ? null : { model: "claude-opus-5-5", permissionMode: "full", reasoningLevel: fake.level, serviceTier: "default", source: "client/thread/start" };
      },
      events: { list: async () => [] },
      archive: async ({ threadId }: { threadId: string }) => {
        archived.push(threadId);
        return {};
      },
      spawn: async (input: any) => {
        spawned.push(input);
        return { id: `thr_next${spawned.length}`, status: fake.statuses?.[spawned.length - 1] ?? "starting" };
      },
      send: async () => ({}),
    },
    environments: { get: async () => ({ hostId: "host_env" }) },
    projects: { get: async () => ({ sources: [{ hostId: "host_default", isDefault: true }] }) },
    system: {
      usageLimits: async () => ({}),
      executionOptions: async ({ providerId }: { providerId: string }) => {
        catalogCalls.push(providerId);
        return { modelLoadError: null, models: fake.catalogs[providerId] ?? [], selectedOnlyModels: [] };
      },
    },
  };
  const named: Record<string, unknown> = {
    sdk,
    agents: { registerTool: (definition: any) => void tools.set(definition.name, definition), configure: () => undefined },
    storage: {
      kv: {
        get: async (k: string) => kv.get(k),
        set: async (k: string, v: unknown) => void kv.set(k, v),
        delete: async (k: string) => void kv.delete(k),
      },
    },
    events: { on: (name: string, handler: (payload: any) => Promise<void>) => void handlers.set(name, handler) },
  };
  const bb = new Proxy(named, { get: (target, prop) => (prop in target ? target[prop as string] : prop === "then" ? undefined : stub()) }) as any;
  const spawn = (name: string, extra: Record<string, unknown> = {}) =>
    tools.get("spawn")!.execute({ name, assignment: "do the work", ...extra }, { threadId: "thr_orch" });
  return { bb, handlers, kv, spawned, archived, catalogCalls, executionCalls, spawn };
}

describe("spawn plan follows the orchestrator's effort", () => {
  test("a plan runs at the orchestrator's level, fitted to the model", async () => {
    const env = fakeBb({ level: "xhigh", catalogs: { "claude-code": [entry("claude-opus-5-5", OPUS)] } });
    await plugin(env.bb);
    await env.spawn("plan");
    expect(env.spawned[0]).toMatchObject({ providerId: "claude-code", model: "claude-opus-5-5", reasoningLevel: "xhigh" });
  });

  test("explore and contribute stay at high and never read the orchestrator's level", async () => {
    const env = fakeBb({ level: "xhigh", catalogs: { "claude-code": [entry("claude-opus-5-5", OPUS)] } });
    await plugin(env.bb);
    await env.spawn("explore");
    await env.spawn("contribute");
    expect(env.spawned.map((input) => input.reasoningLevel)).toEqual(["high", "high"]);
    expect(env.executionCalls.count).toBe(0);
  });

  test("an unreadable orchestrator level keeps the plan pin", async () => {
    const env = fakeBb({ level: new Error("no session"), catalogs: {} });
    await plugin(env.bb);
    await env.spawn("plan");
    expect(env.spawned[0]).toMatchObject({ reasoningLevel: "medium" });
  });
});

describe("spawn review follows the orchestrator's effort", () => {
  const record = (env: ReturnType<typeof fakeBb>) => env.kv.get("review:thr_next1") as any;

  test("the first reviewer gets the level, and the record keeps it for a fallback", async () => {
    const env = fakeBb({ level: "xhigh", catalogs: {} });
    await plugin(env.bb);
    await env.spawn("review", { worker: "thr_worker" });
    expect(env.spawned[0]).toMatchObject({ providerId: "acp-antigravity", model: "gemini-4-neon", reasoningLevel: "xhigh" });
    expect(record(env).orchestratorLevel).toBe("xhigh");
  });

  test("a quota fallback reuses the stored level without reading it again", async () => {
    const env = fakeBb({ level: "xhigh", catalogs: {} });
    await plugin(env.bb);
    await env.spawn("review", { worker: "thr_worker" });
    await env.handlers.get("thread.idle")!({ thread: { id: "thr_next1" }, lastAssistantText: "⚠ Individual quota reached. Resets in 1h." });
    expect(env.spawned[1]).toMatchObject({ providerId: "acp-github-copilot-cli", model: "gpt-6.1-sol-medium", reasoningLevel: "medium" });
    expect(env.executionCalls.count).toBe(1);
  });

  test("a Copilot fallback takes the listed suffixed id for the level", async () => {
    const env = fakeBb({
      level: "xhigh",
      catalogs: { "acp-github-copilot-cli": [entry("gpt-6.1-sol-medium", []), entry("gpt-6.1-sol-xhigh", [])] },
    });
    await plugin(env.bb);
    await env.spawn("review", { worker: "thr_worker" });
    await env.handlers.get("thread.idle")!({ thread: { id: "thr_next1" }, lastAssistantText: "⚠ Individual quota reached. Resets in 1h." });
    expect(env.spawned[1]).toMatchObject({ providerId: "acp-github-copilot-cli", model: "gpt-6.1-sol-xhigh", reasoningLevel: "xhigh" });
  });
});

const NEON_LEVELS = ["low", "medium", "high", "xhigh"];

function cursorParent() {
  return fakeBb({
    providerId: "acp-cursor",
    level: "xhigh",
    catalogs: { "acp-antigravity": [entry("gemini-4-neon", NEON_LEVELS)] },
  });
}

describe("Cursor plan and review fall back through Antigravity Neon to Grok", () => {
  test("a plan hops to Antigravity Neon, then to Cursor Grok, on the upgrade sentence", async () => {
    const env = cursorParent();
    await plugin(env.bb);
    await env.spawn("plan");
    expect(env.spawned[0]).toMatchObject({
      providerId: "acp-cursor",
      model: "gemini-4-neon",
      reasoningLevel: "xhigh",
      serviceTier: "default",
    });
    expect(env.kv.get("plan:thr_next1")).toBeTruthy();

    await env.handlers.get("thread.idle")!({
      thread: { id: "thr_next1" },
      lastAssistantText: "Upgrade your plan to continue",
    });
    expect(env.kv.has("quota-blocked:acp-cursor:gemini-4-neon")).toBe(true);
    expect(env.kv.has("quota-blocked:acp-cursor")).toBe(false);
    expect(env.kv.has("plan:thr_next1")).toBe(false);
    expect(env.spawned[1]).toMatchObject({
      providerId: "acp-antigravity",
      model: "gemini-4-neon",
      reasoningLevel: "medium",
      sessionOptions: { mode: "plan" },
    });
    expect(env.spawned[1].serviceTier).toBeUndefined();
    expect(env.spawned[1].prompt).toContain("# Mode: plan");
    expect(env.spawned[1].prompt).toContain("Plan only.");

    await env.handlers.get("thread.idle")!({
      thread: { id: "thr_next2" },
      lastAssistantText: "Upgrade your plan to continue",
    });
    expect(env.spawned[2]).toMatchObject({
      providerId: "acp-cursor",
      model: "grok-4.7",
      reasoningLevel: "xhigh",
      serviceTier: "default",
      sessionOptions: { context: "500k" },
    });
    expect(env.spawned[2].prompt).toContain("# Mode: plan");
    expect(env.spawned[2].prompt).toContain("Plan only.");
  });

  test("a review hops to Antigravity Neon without plan mode, then to Cursor Grok", async () => {
    const env = cursorParent();
    await plugin(env.bb);
    await env.spawn("review", { worker: "thr_worker" });
    expect(env.spawned[0]).toMatchObject({
      providerId: "acp-cursor",
      model: "gemini-4-neon",
      reasoningLevel: "xhigh",
      serviceTier: "default",
    });
    expect(env.kv.get("review:thr_next1")).toBeTruthy();

    await env.handlers.get("thread.idle")!({
      thread: { id: "thr_next1" },
      lastAssistantText: "Upgrade your plan to continue",
    });
    expect(env.spawned[1]).toMatchObject({
      providerId: "acp-antigravity",
      model: "gemini-4-neon",
      reasoningLevel: "medium",
    });
    expect(env.spawned[1].serviceTier).toBeUndefined();
    expect(env.spawned[1].sessionOptions).toBeUndefined();
    expect(env.spawned[1].prompt).toContain("# Mode: review");
    expect(env.spawned[1].prompt).toContain("Review loop.");

    await env.handlers.get("thread.idle")!({
      thread: { id: "thr_next2" },
      lastAssistantText: "⚠ Individual quota reached. Resets in 1h.",
    });
    expect(env.spawned[2]).toMatchObject({
      providerId: "acp-cursor",
      model: "grok-4.7",
      reasoningLevel: "xhigh",
      serviceTier: "default",
      sessionOptions: { context: "500k" },
    });
    expect(env.spawned[2].prompt).toContain("# Mode: review");
    expect(env.spawned[2].prompt).toContain("Review loop.");
  });

  test("a Neon plan block skips Cursor Neon for the next review", async () => {
    const env = cursorParent();
    await plugin(env.bb);
    await env.spawn("plan");
    await env.handlers.get("thread.idle")!({
      thread: { id: "thr_next1" },
      lastAssistantText: "Upgrade your plan to continue",
    });
    await env.spawn("review", { worker: "thr_worker" });
    expect(env.spawned[2]).toMatchObject({
      providerId: "acp-antigravity",
      model: "gemini-4-neon",
      reasoningLevel: "medium",
    });
    expect(env.spawned).toHaveLength(3);
  });
});

describe("a chain step whose thread starts in error is not a reviewer", () => {
  test("the step is archived, never stored, and the next step is the reviewer", async () => {
    const env = fakeBb({ level: null, catalogs: {}, statuses: ["error", "starting"] });
    await plugin(env.bb);
    const result = await env.spawn("review", { worker: "thr_worker" });
    expect(env.spawned).toHaveLength(2);
    expect(env.spawned[1]).toMatchObject({ providerId: "acp-github-copilot-cli" });
    expect(result.isError).toBeUndefined();
    expect(result.content[0].text).toContain("Spawned review as thr_next2");
    expect(env.kv.has("review:thr_next1")).toBe(false);
    expect(env.kv.has("review:thr_next2")).toBe(true);
    expect(env.archived).toContain("thr_next1");
  });

  test("when every step starts in error, the spawn fails and names no reviewer", async () => {
    const env = fakeBb({ level: null, catalogs: {}, statuses: ["error", "error", "error", "error"] });
    await plugin(env.bb);
    const result = await env.spawn("review", { worker: "thr_worker" });
    expect(env.spawned).toHaveLength(4);
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("No reviewer is available");
    expect(result.content[0].text).not.toContain("Spawned review");
    expect(env.kv.has("review:thr_next1")).toBe(false);
  });
});

describe("a model block is scoped to its model", () => {
  test("a blocked Neon and a blocked Copilot Sol leave the Gemini fallback eligible", async () => {
    const env = fakeBb({ level: null, catalogs: {} });
    await plugin(env.bb);
    const until = Date.now() + 60 * 60 * 1000;
    const block = { until, setAt: Date.now() };
    env.kv.set("quota-blocked:acp-antigravity:gemini-4-neon", block);
    env.kv.set("quota-blocked:acp-github-copilot-cli:gpt-6.1-sol-medium", block);
    await env.spawn("review", { worker: "thr_worker" });
    expect(env.spawned[0]).toMatchObject({ providerId: "acp-antigravity", model: "gemini-3.8-flash" });
    expect(env.kv.has("quota-blocked:acp-antigravity")).toBe(false);
  });
});
