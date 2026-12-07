import { describe, expect, test } from "bun:test";
import plugin, { readSpawned, spawnPermission, type Role, type SpawnedRecord } from "../server";

// Any call the plugin makes at setup that these tests do not care about returns a stub.
function stub(): any {
  const fn = function () {};
  return new Proxy(fn, {
    get: (_target, prop) => (prop === "then" ? undefined : stub()),
    apply: () => stub(),
  });
}

// model: the thread's model for defaultExecutionOptions; "error" makes that read fail (unreadable).
type Thread = { providerId?: string; metadata?: Record<string, unknown>; model?: string | "error" };

// Threads not listed still resolve (default provider, no metadata), so spawn can look up a caller or a worker.
function fakeBb(threads: Record<string, Thread> = {}) {
  const tools = new Map<string, any>();
  const clis = new Map<string, any>();
  const kv = new Map<string, unknown>();
  const spawned: any[] = [];
  const sent: any[] = [];
  const executionCalls = { count: 0 };
  const sdk = {
    threads: {
      get: async ({ threadId }: { threadId: string }) => ({
        providerId: threads[threadId]?.providerId ?? "claude-code",
        projectId: "proj_1",
        environmentId: null,
      }),
      getPluginMetadata: async ({ threadId }: { threadId: string }) => threads[threadId]?.metadata ?? {},
      defaultExecutionOptions: async ({ threadId }: { threadId: string }) => {
        executionCalls.count++;
        const model = threads[threadId]?.model;
        if (model === "error") throw new Error("no session");
        if (!model) return null;
        return { model, permissionMode: "full", reasoningLevel: "medium", serviceTier: "default", source: "client/thread/start" };
      },
      events: { list: async () => [] },
      archive: async () => ({}),
      spawn: async (input: any) => {
        spawned.push(input);
        return { id: `thr_child${spawned.length}`, status: "starting" };
      },
      send: async (input: any) => {
        sent.push(input);
        return {};
      },
    },
    environments: { get: async () => ({ hostId: "host_env" }) },
    projects: { get: async () => ({ sources: [] }) },
    system: {
      usageLimits: async () => ({}),
      executionOptions: async () => ({ modelLoadError: null, models: [], selectedOnlyModels: [] }),
    },
  };
  const named: Record<string, unknown> = {
    sdk,
    agents: {
      registerTool: (definition: any) => void tools.set(definition.name, definition),
      configure: () => undefined,
    },
    cli: { register: (definition: any) => void clis.set(definition.name, definition) },
    storage: {
      kv: {
        get: async (k: string) => kv.get(k),
        set: async (k: string, v: unknown) => void kv.set(k, v),
        delete: async (k: string) => void kv.delete(k),
      },
    },
    events: { on: () => undefined },
  };
  const bb = new Proxy(named, { get: (target, prop) => (prop in target ? target[prop as string] : prop === "then" ? undefined : stub()) }) as any;
  return {
    bb,
    kv,
    spawned,
    sent,
    executionCalls,
    spawn: (threadId: string, name: string, extra: Record<string, unknown> = {}) =>
      tools.get("spawn")!.execute({ name, assignment: "do the work", ...extra }, { threadId }),
    cli: (threadId: string, argv: string[]) =>
      clis.get("roles")!.run(argv, { threadId, cwd: undefined, signal: new AbortController().signal }),
  };
}

const ORCH = { role: "orchestrator" };
const NAMES = ["explore", "contribute", "plan", "review"] as const;

describe("spawnPermission", () => {
  const explore1: SpawnedRecord = { name: "explore", depth: 1, parent: "thr_orch" };
  const contribute1: SpawnedRecord = { name: "contribute", depth: 1, parent: "thr_orch" };
  const plan1: SpawnedRecord = { name: "plan", depth: 1, parent: "thr_orch" };
  const review1: SpawnedRecord = { name: "review", depth: 1, parent: "thr_orch" };
  const explore2: SpawnedRecord = { name: "explore", depth: 2, parent: "thr_c" };
  const contribute2: SpawnedRecord = { name: "contribute", depth: 2, parent: "thr_c" };

  // caller -> the names it may spawn, and the depth of each child it may start
  const matrix: [string, Role, SpawnedRecord | null, string[], 1 | 2][] = [
    ["orchestrator", "orchestrator", null, [...NAMES], 1],
    ["prompt generator", "interviewer", null, ["explore"], 1],
    ["regular", "regular", null, [], 1],
    ["spawned explore", "regular", explore1, ["explore"], 2],
    ["spawned contribute", "regular", contribute1, ["explore", "contribute"], 2],
    ["spawned plan", "regular", plan1, [], 2],
    ["spawned review", "regular", review1, [], 2],
    ["depth-2 explore", "regular", explore2, [], 2],
    ["depth-2 contribute", "regular", contribute2, [], 2],
    // The role a thread reports never widens a spawned record.
    ["spawned explore that reports orchestrator", "orchestrator", explore1, ["explore"], 2],
    ["spawned contribute that reports orchestrator", "orchestrator", contribute1, ["explore", "contribute"], 2],
  ];

  for (const [caller, role, record, allowed, depth] of matrix) {
    test(`${caller}: allowed ${allowed.join(", ") || "nothing"}`, () => {
      for (const name of NAMES) {
        const result = spawnPermission(role, record, name);
        if (allowed.includes(name)) expect(result).toEqual({ ok: true, depth });
        else expect(result.ok).toBe(false);
      }
    });
  }

  test("refusal texts name the rule that refused", () => {
    expect(spawnPermission("regular", null, "explore")).toEqual({
      ok: false,
      text: "spawn is for the orchestrator role, the prompt generator (explore only), and spawned explore and contribute threads.",
    });
    expect(spawnPermission("regular", explore1, "contribute")).toEqual({ ok: false, text: "A spawned explore may spawn explore only." });
    expect(spawnPermission("regular", contribute1, "plan")).toEqual({
      ok: false,
      text: "A spawned contribute may spawn explore or contribute only.",
    });
    expect(spawnPermission("regular", review1, "explore")).toEqual({ ok: false, text: "A spawned plan or review may not spawn." });
    expect(spawnPermission("regular", explore2, "explore")).toEqual({
      ok: false,
      text: "This thread was spawned by a spawned thread; it may not spawn.",
    });
  });
});

describe("readSpawned", () => {
  test("accepts a record with a known name and depth 1 or 2", () => {
    expect(readSpawned({ name: "explore", depth: 1, parent: "thr_a" })).toEqual({ name: "explore", depth: 1, parent: "thr_a" });
    expect(readSpawned({ name: "contribute", depth: 2, parent: "thr_a" })).not.toBeNull();
  });

  test("rejects an unknown name, a depth past 2, a missing parent, and non-objects", () => {
    expect(readSpawned({ name: "orchestrator", depth: 1, parent: "thr_a" })).toBeNull();
    expect(readSpawned({ name: "explore", depth: 3, parent: "thr_a" })).toBeNull();
    expect(readSpawned({ name: "explore", depth: 1 })).toBeNull();
    expect(readSpawned(undefined)).toBeNull();
    expect(readSpawned("explore")).toBeNull();
  });
});

describe("spawn in the plugin: the KV record grants and limits spawn", () => {
  test("an orchestrator's explore child gets the display metadata and the KV record", async () => {
    const env = fakeBb({ thr_orch: { metadata: ORCH } });
    await plugin(env.bb);
    const result = await env.spawn("thr_orch", "explore");
    expect(result.isError).toBeUndefined();
    expect(env.spawned[0].pluginMetadata).toEqual({ role: "regular", spawnedAs: "explore", spawnDepth: 1, spawnedBy: "thr_orch" });
    expect(env.kv.get("spawned:thr_child1")).toEqual({ name: "explore", depth: 1, parent: "thr_orch" });
  });

  test("an explore child may spawn explore, and that grandchild may not spawn", async () => {
    const env = fakeBb({ thr_orch: { metadata: ORCH } });
    await plugin(env.bb);
    await env.spawn("thr_orch", "explore");
    const child = await env.spawn("thr_child1", "explore");
    expect(child.isError).toBeUndefined();
    expect(env.spawned[1].pluginMetadata).toMatchObject({ spawnedAs: "explore", spawnDepth: 2, spawnedBy: "thr_child1" });
    expect(env.kv.get("spawned:thr_child2")).toEqual({ name: "explore", depth: 2, parent: "thr_child1" });

    const grandchild = await env.spawn("thr_child2", "explore");
    expect(grandchild.isError).toBe(true);
    expect(grandchild.content[0].text).toBe("This thread was spawned by a spawned thread; it may not spawn.");
    expect(env.spawned).toHaveLength(2);
  });

  test("a spawned explore may not spawn contribute", async () => {
    const env = fakeBb({ thr_orch: { metadata: ORCH } });
    await plugin(env.bb);
    await env.spawn("thr_orch", "explore");
    const result = await env.spawn("thr_child1", "contribute");
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toBe("A spawned explore may spawn explore only.");
  });

  test("a spawned contribute may spawn explore and contribute, one level down", async () => {
    const env = fakeBb({ thr_orch: { metadata: ORCH } });
    await plugin(env.bb);
    await env.spawn("thr_orch", "contribute");
    expect(env.kv.get("spawned:thr_child1")).toEqual({ name: "contribute", depth: 1, parent: "thr_orch" });
    expect((await env.spawn("thr_child1", "contribute")).isError).toBeUndefined();
    expect(env.spawned[1].pluginMetadata).toMatchObject({ spawnedAs: "contribute", spawnDepth: 2 });
    expect((await env.spawn("thr_child1", "plan")).isError).toBe(true);
    expect((await env.spawn("thr_child1", "review", { worker: "thr_w" })).isError).toBe(true);
  });

  test("a depth-2 contribute spawns nothing, and its worker protocol reports to its parent", async () => {
    const env = fakeBb({ thr_orch: { metadata: ORCH } });
    await plugin(env.bb);
    await env.spawn("thr_orch", "contribute");
    await env.spawn("thr_child1", "contribute");
    expect(env.spawned[1].prompt).toContain("Your parent is a contribute thread.");
    // The agent body (worker.md) has its own review-rounds section; the plugin's workerProtocol opener must be absent.
    expect(env.spawned[1].prompt).not.toContain("Review loop. A reviewer may send you");
    expect((await env.spawn("thr_child2", "explore")).isError).toBe(true);
  });

  test("a forged role on a spawned thread does not widen its permission", async () => {
    const env = fakeBb({ thr_forged: { metadata: ORCH } });
    await plugin(env.bb);
    env.kv.set("spawned:thr_forged", { name: "contribute", depth: 2, parent: "thr_orch" });
    const result = await env.spawn("thr_forged", "explore");
    expect(result.isError).toBe(true);
    expect(env.spawned).toHaveLength(0);
  });

  test("metadata that says it was spawned is not a spawn record: the thread is refused", async () => {
    const env = fakeBb({
      thr_fake: { metadata: { role: "regular", spawnedAs: "explore", spawnDepth: 1, spawnedBy: "thr_orch" } },
    });
    await plugin(env.bb);
    const result = await env.spawn("thr_fake", "explore");
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toBe("spawn is for the orchestrator role, the prompt generator (explore only), and spawned explore and contribute threads.");
    expect(env.spawned).toHaveLength(0);
  });

  test("the terminal path refuses a depth-2 thread with the same text and exit 1", async () => {
    const env = fakeBb({ thr_d2: { metadata: { role: "regular" } } });
    await plugin(env.bb);
    env.kv.set("spawned:thr_d2", { name: "explore", depth: 2, parent: "thr_child1" });
    const result = await env.cli("thr_d2", ["spawn", "explore", "--assignment", "look"]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toBe("This thread was spawned by a spawned thread; it may not spawn.\n");
    expect(env.spawned).toHaveLength(0);
  });

  test("the terminal path spawns for an orchestrator exactly as the tool does", async () => {
    const env = fakeBb({ thr_orch: { metadata: ORCH } });
    await plugin(env.bb);
    const result = await env.cli("thr_orch", ["spawn", "explore", "--assignment", "look"]);
    expect(result.exitCode).toBe(0);
    expect(env.spawned[0].pluginMetadata.spawnedAs).toBe("explore");
  });

  test("a child that is still waiting blocks with bb thread wait; an orchestrator ends its turn", async () => {
    const env = fakeBb({ thr_orch: { metadata: ORCH } });
    await plugin(env.bb);
    const orchestrator = await env.spawn("thr_orch", "explore");
    expect(orchestrator.content[0].text).toContain("end your turn");
    expect(orchestrator.content[0].text).not.toContain("bb thread wait");
    await env.spawn("thr_orch", "contribute");
    const child = await env.spawn("thr_child1", "explore");
    expect(env.spawned[2].pluginMetadata.spawnedBy).toBe("thr_child1");
    expect(child.content[0].text).toContain("bb thread wait thr_child3 --timeout 4m");
    expect(child.content[0].text).not.toContain("end your turn");
  });
});

describe("review and plan children", () => {
  test("a review child is tagged as a depth-1 review and may not spawn", async () => {
    const env = fakeBb({ thr_orch: { metadata: ORCH } });
    await plugin(env.bb);
    await env.spawn("thr_orch", "review", { worker: "thr_worker" });
    expect(env.spawned[0].pluginMetadata).toEqual({ role: "regular", spawnedAs: "review", spawnDepth: 1, spawnedBy: "thr_orch" });
    expect(env.kv.get("spawned:thr_child1")).toEqual({ name: "review", depth: 1, parent: "thr_orch" });
    expect((await env.spawn("thr_child1", "explore")).isError).toBe(true);
  });

  test("a Cursor plan child is tagged as a depth-1 plan", async () => {
    const env = fakeBb({ thr_orch: { metadata: ORCH, providerId: "acp-cursor" } });
    await plugin(env.bb);
    await env.spawn("thr_orch", "plan");
    expect(env.spawned[0].pluginMetadata).toEqual({ role: "regular", spawnedAs: "plan", spawnDepth: 1, spawnedBy: "thr_orch" });
    expect(env.kv.get("spawned:thr_child1")).toEqual({ name: "plan", depth: 1, parent: "thr_orch" });
  });
});

describe("orchestrator self-edit review", () => {
  test("an orchestrator may review its own thread as the worker", async () => {
    const env = fakeBb({ thr_orch: { metadata: ORCH } });
    await plugin(env.bb);
    const result = await env.spawn("thr_orch", "review", { worker: "thr_orch" });
    expect(result.isError).toBeUndefined();
    const prompt: string = env.spawned[0].prompt;
    expect(prompt).toContain("The orchestrator made this change itself.");
    expect(prompt).toContain("REVIEW round N/2 from thread");
    expect(prompt).not.toContain("Do not bb thread tell the orchestrator");
    expect(env.kv.get("review:thr_child1")).toMatchObject({ worker: "thr_orch", orchestratorId: "thr_orch" });
  });

  test("a review of another thread keeps the orchestrator message rule", async () => {
    const env = fakeBb({ thr_orch: { metadata: ORCH } });
    await plugin(env.bb);
    await env.spawn("thr_orch", "review", { worker: "thr_worker" });
    const prompt: string = env.spawned[0].prompt;
    expect(prompt).not.toContain("The orchestrator made this change itself.");
    expect(prompt).toContain("Do not bb thread tell the orchestrator");
  });

  test("a spawned contribute may not start a review, even of its own thread", async () => {
    const env = fakeBb({ thr_orch: { metadata: ORCH } });
    await plugin(env.bb);
    await env.spawn("thr_orch", "contribute");
    const result = await env.spawn("thr_child1", "review", { worker: "thr_child1" });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toBe("A spawned contribute may spawn explore or contribute only.");
  });
});

describe("self-edit review picks a reviewer on another vendor than the orchestrator's model", () => {
  const selfReview = async (providerId: string, model: string | "error") => {
    const env = fakeBb({ thr_orch: { metadata: ORCH, providerId, model } });
    await plugin(env.bb);
    const result = await env.spawn("thr_orch", "review", { worker: "thr_orch" });
    return { env, result };
  };

  test("a Copilot orchestrator on Claude is reviewed by GPT 6.1 Sol, with the reviewer agent", async () => {
    const { env, result } = await selfReview("acp-github-copilot-cli", "claude-opus-5.5-medium");
    expect(result.isError).toBeUndefined();
    expect(env.executionCalls.count).toBe(1);
    expect(env.spawned[0]).toMatchObject({
      providerId: "acp-github-copilot-cli",
      model: "gpt-6.1-sol-medium",
      sessionOptions: { agent: "reviewer" },
    });
  });

  test("a Sopra Copilot orchestrator on GPT is reviewed by Claude Opus 5.5, with the reviewer agent", async () => {
    const { env } = await selfReview("acp-github-copilot-sopra", "gpt-6.1-terra-medium");
    expect(env.spawned[0]).toMatchObject({
      providerId: "acp-github-copilot-sopra",
      model: "claude-opus-5.5-medium",
      sessionOptions: { agent: "reviewer" },
    });
  });

  test("a Cursor orchestrator on Gemini skips Neon and is reviewed by Cursor Grok", async () => {
    const { env } = await selfReview("acp-cursor", "gemini-4-neon");
    expect(env.spawned[0]).toMatchObject({ providerId: "acp-cursor", model: "grok-4.7" });
    expect((env.kv.get("review:thr_child1") as any).chain.map((step: any) => step.model ?? step.blockModel)).toEqual(["grok-4.7"]);
  });

  test("a Cursor orchestrator on Grok keeps the two Neon steps", async () => {
    const { env } = await selfReview("acp-cursor", "grok-4.7");
    const chain = (env.kv.get("review:thr_child1") as any).chain;
    expect(chain.map((step: any) => step.providerId)).toEqual(["acp-cursor", "acp-antigravity"]);
    expect(env.spawned[0].providerId).toBe("acp-cursor");
  });

  test("an Antigravity orchestrator on Claude is reviewed by Codex", async () => {
    const { env } = await selfReview("acp-antigravity", "claude-opus-5-5");
    expect(env.spawned[0]).toMatchObject({ providerId: "codex", model: "gpt-6.1-sol" });
  });

  test("a Codex orchestrator on GPT is not reviewed by a GPT Copilot step", async () => {
    const { env } = await selfReview("codex", "gpt-6.1-sol");
    const chain = (env.kv.get("review:thr_child1") as any).chain;
    expect(chain.map((step: any) => step.providerId)).toEqual(["acp-antigravity", "claude-code"]);
  });

  test("a Claude orchestrator on Claude keeps the Gemini first step", async () => {
    const { env } = await selfReview("claude-code", "claude-opus-5-5");
    expect(env.spawned[0]).toMatchObject({ providerId: "acp-antigravity", model: "gemini-4-neon" });
  });

  test("an unreadable orchestrator model filters nothing: the Copilot order stays Sol first", async () => {
    const { env, result } = await selfReview("acp-github-copilot-cli", "error");
    expect(result.isError).toBeUndefined();
    expect(env.spawned[0]).toMatchObject({ providerId: "acp-github-copilot-cli", model: "gpt-6.1-sol-medium" });
    expect((env.kv.get("review:thr_child1") as any).chain).toHaveLength(2);
  });

  test("a review of another thread reads no vendor filter: the Copilot worker keeps Opus", async () => {
    const env = fakeBb({ thr_orch: { metadata: ORCH, providerId: "acp-github-copilot-cli", model: "claude-opus-5.5-medium" } });
    await plugin(env.bb);
    await env.spawn("thr_orch", "review", { worker: "thr_worker" });
    expect(env.spawned[0]).toMatchObject({ providerId: "acp-github-copilot-cli", model: "claude-opus-5.5-medium" });
  });
});
