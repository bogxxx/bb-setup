import { describe, expect, test } from "bun:test";
import plugin, { planChain, reviewChain } from "../server";
import { blockKey, isAccountFailureText, isModelRefusalText } from "../lib/quota-block";

// The text a Copilot reviewer's thread.start refusal carries (thr_vpvx7acjn9).
const REFUSAL =
  '403 "unauthorized: not authorized to use this Copilot feature\\n": {"category":"permission_denied","status":403}';

describe("isAccountFailureText", () => {
  test("a Copilot 403 permission_denied refusal is an account failure", () => {
    expect(isAccountFailureText(REFUSAL)).toBe(true);
  });

  test("a rate limit or an empty text is not", () => {
    expect(isAccountFailureText("429 rate limit exceeded")).toBe(false);
    expect(isAccountFailureText("")).toBe(false);
  });
});

describe("isModelRefusalText", () => {
  test("an unknown or unsupported model at thread start is a model refusal", () => {
    expect(isModelRefusalText("Unknown model ID: gemini-4-neon")).toBe(true);
    expect(isModelRefusalText(JSON.stringify({ code: "thread_command_failed", message: "Command thread.start failed", detail: "Unknown model ID: gemini-4-neon" }))).toBe(true);
    expect(isModelRefusalText("model gemini-3.8-flash is not supported")).toBe(true);
    expect(isModelRefusalText("model gemini-4-neon not found")).toBe(true);
  });

  test("a bare model refusal with no id, or a colon-delimited one, is a model refusal", () => {
    expect(isModelRefusalText("model not found")).toBe(true);
    expect(isModelRefusalText("model not supported")).toBe(true);
    expect(isModelRefusalText("model not available")).toBe(true);
    expect(isModelRefusalText("model is not supported")).toBe(true);
    expect(isModelRefusalText("model: gemini-3.8-flash is not supported")).toBe(true);
    expect(isModelRefusalText("model id: gemini-4-neon is not supported")).toBe(true);
    expect(isModelRefusalText("model gemini-3.8-flash is not supported")).toBe(true);
  });

  test("a quoted model id, plain or JSON-escaped, is a model refusal", () => {
    expect(isModelRefusalText('model "gemini-4-neon" is not supported')).toBe(true);
    expect(isModelRefusalText(JSON.stringify({ detail: 'model "gemini-4-neon" is not supported' }))).toBe(true);
  });

  test("a connection error, a rate limit, an empty text and the Copilot refusal are not", () => {
    expect(isModelRefusalText("connection reset")).toBe(false);
    expect(isModelRefusalText("429 rate limit exceeded")).toBe(false);
    expect(isModelRefusalText("")).toBe(false);
    expect(isModelRefusalText(REFUSAL)).toBe(false);
  });

  test("a JSON row whose model field is followed by an unrelated not-found is not a refusal", () => {
    const row = JSON.stringify({ code: "thread_command_failed", message: "Failed to start model session", detail: "binary not found" });
    expect(isModelRefusalText(row)).toBe(false);
  });

  test("a sentence that mentions a model and an unrelated not-available is not a refusal", () => {
    expect(isModelRefusalText("Failed to reach model server. Service is not available")).toBe(false);
    expect(isModelRefusalText("Request to model failed: endpoint not available")).toBe(false);
    expect(isModelRefusalText("The model timed out; service is not available")).toBe(false);
    expect(isModelRefusalText("model API key is not found")).toBe(false);
    expect(isModelRefusalText("model binary not found")).toBe(false);
    expect(isModelRefusalText("model response is not available")).toBe(false);
  });
});

// Any call the plugin makes at setup that these tests do not care about returns a stub.
function stub(): any {
  const fn = function () {};
  return new Proxy(fn, {
    get: (_target, prop) => (prop === "then" ? undefined : stub()),
    apply: () => stub(),
  });
}

function fakeBb(eventRows: unknown[]) {
  const handlers = new Map<string, (payload: any) => Promise<void>>();
  const kv = new Map<string, unknown>();
  const spawned: any[] = [];
  const archived: string[] = [];
  const sent: any[] = [];
  const sdk = {
    threads: {
      events: { list: async () => eventRows },
      archive: async ({ threadId }: { threadId: string }) => {
        archived.push(threadId);
        return {};
      },
      spawn: async (input: any) => {
        spawned.push(input);
        return { id: `thr_next${spawned.length}`, status: "starting" };
      },
      send: async (input: any) => {
        sent.push(input);
        return {};
      },
    },
    environments: { get: async () => ({ hostId: "host_env" }) },
    projects: { get: async () => ({ sources: [{ hostId: "host_default", isDefault: true }] }) },
    system: { usageLimits: async () => ({}) },
  };
  const named: Record<string, unknown> = {
    sdk,
    storage: { kv: { get: async (k: string) => kv.get(k), set: async (k: string, v: unknown) => void kv.set(k, v), delete: async (k: string) => void kv.delete(k) } },
    events: { on: (name: string, handler: (payload: any) => Promise<void>) => void handlers.set(name, handler) },
  };
  const bb = new Proxy(named, { get: (target, prop) => (prop in target ? target[prop as string] : prop === "then" ? undefined : stub()) }) as any;
  return { bb, handlers, kv, spawned, archived, sent };
}

describe("a reviewer refused at thread.start", () => {
  test("permission_denied blocks the provider and moves the review to the next provider", async () => {
    const env = fakeBb([{ data: { detail: REFUSAL } }]);
    await plugin(env.bb);
    const chain = reviewChain("claude-code");
    env.kv.set("review:thr_refused", {
      orchestratorId: "thr_orch",
      worker: "thr_worker",
      body: "review it",
      chain,
      index: 0,
      projectId: "proj_1",
      environmentId: null,
    });

    await env.handlers.get("thread.failed")!({ thread: { id: "thr_refused" }, error: null });

    const failed = chain[0].providerId;
    const block = env.kv.get(blockKey(failed)) as { until: number; setAt: number };
    expect(block).toBeDefined();
    expect(block.until).toBeGreaterThan(Date.now());
    expect(env.kv.has("review:thr_refused")).toBe(false);
    expect(env.archived).toEqual(["thr_refused"]);
    expect(env.spawned).toHaveLength(1);
    expect(env.spawned[0].providerId).not.toBe(failed);
    expect(env.kv.has("review:thr_next1")).toBe(true);
    expect(env.sent[0].threadId).toBe("thr_orch");
  });

  test("a thread failure that is not a refusal leaves the review where it is", async () => {
    const env = fakeBb([{ data: { detail: "connection reset" } }]);
    await plugin(env.bb);
    env.kv.set("review:thr_flaky", {
      orchestratorId: "thr_orch",
      worker: "thr_worker",
      body: "review it",
      chain: reviewChain("claude-code"),
      index: 0,
      projectId: "proj_1",
      environmentId: null,
    });

    await env.handlers.get("thread.failed")!({ thread: { id: "thr_flaky" }, error: "connection reset" });

    expect(env.kv.has("review:thr_flaky")).toBe(true);
    expect(env.spawned).toHaveLength(0);
    expect(env.archived).toHaveLength(0);
  });
});

const UNKNOWN_NEON_ROW = {
  code: "thread_command_failed",
  message: "Command thread.start failed",
  detail: "Unknown model ID: gemini-4-neon",
};

describe("a review whose model the provider refuses at start", () => {
  test("an unknown-model start failure moves the review on with a model-scoped block", async () => {
    const env = fakeBb([{ data: UNKNOWN_NEON_ROW }]);
    await plugin(env.bb);
    env.kv.set("review:thr_refused", {
      orchestratorId: "thr_orch",
      worker: "thr_worker",
      body: "review it",
      chain: reviewChain("claude-code"),
      index: 0,
      projectId: "proj_1",
      environmentId: null,
    });

    await env.handlers.get("thread.failed")!({ thread: { id: "thr_refused" }, error: null });

    expect(env.kv.get(blockKey("acp-antigravity", "gemini-4-neon"))).toBeDefined();
    expect(env.kv.has(blockKey("acp-antigravity"))).toBe(false);
    expect(env.kv.has("review:thr_refused")).toBe(false);
    expect(env.archived).toEqual(["thr_refused"]);
    expect(env.spawned[0]).toMatchObject({ providerId: "acp-github-copilot-cli", model: "gpt-6.1-sol-medium" });
    expect(env.kv.has("review:thr_next1")).toBe(true);
    expect(env.sent[0].threadId).toBe("thr_orch");
    expect(env.sent[0].input[0].text).toContain("thr_next1");
    expect(env.sent[0].input[0].text).toContain("refused");
  });

  test("a refusal in the thread's error text is read the same way", async () => {
    const env = fakeBb([]);
    await plugin(env.bb);
    env.kv.set("review:thr_refused", {
      orchestratorId: "thr_orch",
      worker: "thr_worker",
      body: "review it",
      chain: reviewChain("claude-code"),
      index: 0,
      projectId: "proj_1",
      environmentId: null,
    });

    await env.handlers.get("thread.failed")!({ thread: { id: "thr_refused" }, error: "Unknown model ID: gemini-4-neon" });

    expect(env.kv.get(blockKey("acp-antigravity", "gemini-4-neon"))).toBeDefined();
    expect(env.kv.has("review:thr_next1")).toBe(true);
  });

  test("an unrelated start failure that mentions a model does not block it or move the review", async () => {
    const env = fakeBb([{ data: { code: "thread_command_failed", message: "Failed to start model session", detail: "binary not found" } }]);
    await plugin(env.bb);
    env.kv.set("review:thr_flaky", {
      orchestratorId: "thr_orch",
      worker: "thr_worker",
      body: "review it",
      chain: reviewChain("claude-code"),
      index: 0,
      projectId: "proj_1",
      environmentId: null,
    });

    await env.handlers.get("thread.failed")!({ thread: { id: "thr_flaky" }, error: null });

    expect(env.kv.has("review:thr_flaky")).toBe(true);
    expect(env.kv.has(blockKey("acp-antigravity", "gemini-4-neon"))).toBe(false);
    expect(env.spawned).toHaveLength(0);
    expect(env.archived).toHaveLength(0);
  });
});

describe("a plan whose model the provider refuses at start", () => {
  test("an unknown-model start failure moves the plan on with a model-scoped block", async () => {
    const env = fakeBb([{ data: UNKNOWN_NEON_ROW }]);
    await plugin(env.bb);
    env.kv.set("plan:thr_refused", {
      kind: "plan",
      orchestratorId: "thr_orch",
      body: "plan it",
      chain: planChain("acp-grok"),
      index: 0,
      projectId: "proj_1",
      environmentId: null,
    });

    await env.handlers.get("thread.failed")!({ thread: { id: "thr_refused" }, error: null });

    expect(env.kv.get(blockKey("acp-antigravity", "gemini-4-neon"))).toBeDefined();
    expect(env.kv.has(blockKey("acp-antigravity"))).toBe(false);
    expect(env.spawned[0]).toMatchObject({
      providerId: "acp-grok",
      model: "grok-4.7[context=500k]",
      reasoningLevel: "xhigh",
    });
    expect(env.kv.has("plan:thr_next1")).toBe(true);
    expect(env.sent[0].input[0].text).toContain("The plan moved to thr_next1");
  });
});
