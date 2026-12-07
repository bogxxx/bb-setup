import { describe, expect, test } from "bun:test";
import { modelVendor, reviewChain } from "../server";
import { reviewerModelKey } from "../lib/quota-block";

const pairs = (parent: string, self?: { model: string | null }) =>
  reviewChain(parent, self).map((spec) => [spec.providerId, reviewerModelKey(spec)]);

describe("modelVendor", () => {
  test("names the vendor behind each model id", () => {
    expect(modelVendor("claude-opus-5.5-medium")).toBe("anthropic");
    expect(modelVendor("claude-haiku-5-5")).toBe("anthropic");
    expect(modelVendor("gpt-6.1-sol-medium")).toBe("openai");
    expect(modelVendor("codex")).toBe("openai");
    expect(modelVendor("o3-mini")).toBe("openai");
    expect(modelVendor("gemini-4-neon")).toBe("google");
    expect(modelVendor("grok-4.7")).toBe("xai");
  });

  test("an id that names no vendor, or none at all, is null", () => {
    expect(modelVendor("muse-wonder-1.0")).toBeNull();
    expect(modelVendor(null)).toBeNull();
    expect(modelVendor(undefined)).toBeNull();
  });
});

describe("reviewChain for a self-edit", () => {
  test("a Copilot CLI orchestrator on Claude starts at GPT 6.1 Sol, and Opus is dropped", () => {
    const chain = reviewChain("acp-github-copilot-cli", { model: "claude-opus-5.5-medium" });
    expect(chain.map((spec) => [spec.providerId, spec.model])).toEqual([["acp-github-copilot-cli", "gpt-6.1-sol-medium"]]);
    expect(chain[0].agent).toBeUndefined();
    expect(chain[0].sessionOptions).toEqual({ agent: "reviewer" });
  });

  test("a Copilot Sopra orchestrator on Claude keeps its own account for Sol", () => {
    expect(pairs("acp-github-copilot-sopra", { model: "claude-opus-5.5-medium" })).toEqual([
      ["acp-github-copilot-sopra", "gpt-6.1-sol-medium"],
    ]);
  });

  test("a Copilot orchestrator on GPT is reviewed by Opus, and Sol is dropped", () => {
    expect(pairs("acp-github-copilot-cli", { model: "gpt-6.1-terra-medium" })).toEqual([
      ["acp-github-copilot-cli", "claude-opus-5.5-medium"],
    ]);
  });

  test("a Copilot orchestrator on a model that names no vendor keeps both, Sol first", () => {
    expect(pairs("acp-github-copilot-cli", { model: "muse-wonder-1.0" })).toEqual([
      ["acp-github-copilot-cli", "gpt-6.1-sol-medium"],
      ["acp-github-copilot-cli", "claude-opus-5.5-medium"],
    ]);
  });

  test("a Cursor orchestrator on Gemini is reviewed by Cursor Grok only", () => {
    const chain = reviewChain("acp-cursor", { model: "gemini-4-neon" });
    expect(chain.map((spec) => spec.model)).toEqual(["grok-4.7"]);
    expect(chain[0]).toMatchObject({ providerId: "acp-cursor", fitEffort: false });
  });

  test("a Cursor orchestrator on Grok is reviewed by the two Neon steps only", () => {
    expect(pairs("acp-cursor", { model: "grok-4.7" })).toEqual([
      ["acp-cursor", "cantrip-review.md"],
      ["acp-antigravity", "gemini-4-neon"],
    ]);
  });

  test("an Antigravity orchestrator on Claude is reviewed by Codex only", () => {
    expect(pairs("acp-antigravity", { model: "claude-opus-5-5" })).toEqual([["codex", "gpt-6.1-sol"]]);
  });

  test("a Codex orchestrator on GPT skips the Copilot Sol step", () => {
    expect(pairs("codex", { model: "gpt-6.1-sol" })).toEqual([
      ["acp-antigravity", "gemini-4-neon"],
      ["claude-code", "claude-opus-5-5"],
    ]);
  });

  test("a Claude orchestrator on Claude keeps the chain it had before", () => {
    expect(pairs("claude-code", { model: "claude-opus-5-5" })).toEqual(pairs("claude-code"));
  });

  test("an unreadable model filters nothing, so the chain is the full one for that provider", () => {
    expect(pairs("claude-code", { model: null })).toEqual(pairs("claude-code"));
    expect(pairs("acp-cursor", { model: null })).toEqual(pairs("acp-cursor"));
    expect(pairs("acp-github-copilot-cli", { model: null })).toEqual([
      ["acp-github-copilot-cli", "gpt-6.1-sol-medium"],
      ["acp-github-copilot-cli", "claude-opus-5.5-medium"],
    ]);
  });

  test("a non-self review is unchanged: Copilot still reviews on Opus", () => {
    expect(pairs("acp-github-copilot-cli")).toEqual([["acp-github-copilot-cli", "claude-opus-5.5-medium"]]);
    expect(pairs("acp-github-copilot-sopra")).toEqual([["acp-github-copilot-sopra", "claude-opus-5.5-medium"]]);
  });
});
