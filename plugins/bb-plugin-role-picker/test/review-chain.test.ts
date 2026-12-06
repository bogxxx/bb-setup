import { describe, expect, test } from "bun:test";
import { ANTIGRAVITY_GEMINI_FALLBACK, reviewChain } from "../server";
import { reviewerModelKey } from "../lib/quota-block";

const pairs = (parent: string) =>
  reviewChain(parent).map((spec) => [spec.providerId, reviewerModelKey(spec)]);

describe("reviewChain", () => {
  test("a Claude worker tries Neon, Copilot Sol, the Gemini fallback, then Cursor", () => {
    expect(pairs("claude-code")).toEqual([
      ["acp-antigravity", "gemini-4-neon"],
      ["acp-github-copilot-cli", "gpt-6.1-sol-medium"],
      ["acp-antigravity", ANTIGRAVITY_GEMINI_FALLBACK],
      ["acp-cursor", "cantrip-review.md"],
    ]);
    expect(reviewChain("claude-code")[0]).toMatchObject({
      providerId: "acp-antigravity",
      model: "gemini-4-neon",
      reasoningLevel: "medium",
    });
    expect(reviewChain("claude-code")[0].fitEffort).toBeUndefined();
  });

  test("the Gemini fallback is not the Neon model, so the dedup keeps all four steps", () => {
    expect(ANTIGRAVITY_GEMINI_FALLBACK).not.toBe("gemini-4-neon");
    expect(reviewChain("claude-code")).toHaveLength(4);
  });

  test("an Antigravity worker gets no Antigravity reviewer", () => {
    expect(pairs("acp-antigravity").map(([provider]) => provider)).not.toContain("acp-antigravity");
  });

  test("a Cursor orchestrator tries Neon, Antigravity Neon, then Grok", () => {
    expect(pairs("acp-cursor")).toEqual([
      ["acp-cursor", "cantrip-review.md"],
      ["acp-antigravity", "gemini-4-neon"],
      ["acp-cursor", "grok-4.7"],
    ]);
    const chain = reviewChain("acp-cursor");
    expect(chain[0].model).toBeUndefined();
    expect(chain[0].blockModel).toBe("gemini-4-neon");
    expect(chain[1]).toMatchObject({
      providerId: "acp-antigravity",
      model: "gemini-4-neon",
      reasoningLevel: "medium",
      fitEffort: false,
      agent: { dir: ".cursor", name: "cantrip-review.md" },
    });
    expect(chain[1].serviceTier).toBeUndefined();
    expect(chain[1].sessionOptions).toBeUndefined();
    expect(chain[2]).toMatchObject({
      providerId: "acp-cursor",
      model: "grok-4.7",
      reasoningLevel: "xhigh",
      serviceTier: "default",
      sessionOptions: { context: "500k" },
      fitEffort: false,
      agent: { dir: ".cursor", name: "cantrip-review.md" },
    });
  });

  test("Copilot CLI, Copilot Sopra and Codex chains are unchanged", () => {
    expect(pairs("acp-github-copilot-cli")).toEqual([["acp-github-copilot-cli", "claude-opus-5.5-medium"]]);
    expect(pairs("acp-github-copilot-sopra")).toEqual([["acp-github-copilot-sopra", "claude-opus-5.5-medium"]]);
    expect(pairs("codex")).toEqual([
      ["acp-antigravity", "gemini-4-neon"],
      ["claude-code", "claude-opus-5-5"],
      ["acp-github-copilot-cli", "gpt-6.1-sol-medium"],
    ]);
  });
});
