import { describe, expect, test } from "bun:test";
import {
  AGENT_CONTEXT_ROWS,
  contextSuffixTokens,
  formatContextTokens,
  resolveContextTokens,
  type AgentContextRow,
} from "../lib/agent-context";
import { GROK_MODEL, GROK_PROVIDER, planChain, REVIEWERS, spawnSpec } from "../server";

function find(id: string): AgentContextRow {
  const row = AGENT_CONTEXT_ROWS.find((item) => item.id === id);
  if (!row) throw new Error(`missing row ${id}`);
  return row;
}

describe("context suffix", () => {
  test("500k and 1m parse to tokens and win over the catalog", () => {
    expect(contextSuffixTokens("grok-4.7[context=500k]")).toBe(500_000);
    expect(contextSuffixTokens("claude-opus-5-5[context=1m]")).toBe(1_000_000);
    expect(resolveContextTokens("grok-4.7[context=500k]", "acp-grok")).toBe(500_000);
    expect(resolveContextTokens("grok-4.7[context=500k]", "cursor")).toBe(500_000);
    expect(resolveContextTokens("claude-opus-5-5[context=1m]", "claude-code")).toBe(1_000_000);
    expect(resolveContextTokens("gemini-4-neon[context=1m]", "acp-antigravity")).toBe(1_000_000);
  });
});

describe("provider rules", () => {
  test("cursor pins use the standard window", () => {
    expect(resolveContextTokens("grok-4.7[reasoning_effort=xhigh,fast=false]", "cursor")).toBe(256_000);
    expect(resolveContextTokens("claude-opus-5-5[effort=medium,fast=false]", "cursor")).toBe(300_000);
    expect(resolveContextTokens("gemini-4-neon[effort=medium,fast=false]", "cursor")).toBe(300_000);
    expect(resolveContextTokens("composer-2.5", "acp-grok")).toBe(200_000);
    expect(resolveContextTokens("grok-4.6", "acp-grok")).toBe(256_000);
  });

  test("claude-code and antigravity do not inherit the grok catalog size", () => {
    expect(resolveContextTokens("claude-opus-5-5", "claude-code")).toBeNull();
    expect(resolveContextTokens("claude-haiku-5-5", "claude-code")).toBeNull();
    expect(resolveContextTokens("gemini-4-neon", "acp-antigravity")).toBeNull();
    expect(formatContextTokens(null)).toBe("not reported");
  });

  test("copilot ids without -standard are 1000000 and -standard is 200000", () => {
    expect(resolveContextTokens("claude-opus-5.5-medium", "acp-github-copilot-cli")).toBe(1_000_000);
    expect(resolveContextTokens("gpt-6.1-sol-medium", "acp-github-copilot-sopra")).toBe(1_000_000);
    expect(resolveContextTokens("claude-opus-5.5-standard-medium", "acp-github-copilot-cli")).toBe(200_000);
  });
});

describe("agent context rows", () => {
  test("in-process pins", () => {
    expect(find("cursor-goal")).toMatchObject({ model: "claude-opus-5-5[effort=medium,fast=false]", tokens: 300_000 });
    expect(find("cursor-explore").tokens).toBe(256_000);
    expect(find("cursor-implement").tokens).toBe(256_000);
    expect(find("cursor-interview").tokens).toBe(256_000);
    expect(find("cursor-explore").model).toBe("grok-4.7[reasoning_effort=xhigh,fast=false]");
    expect(find("cursor-plan")).toMatchObject({ model: "gemini-4-neon[effort=medium,fast=false]", tokens: 300_000 });
    expect(find("cursor-review").tokens).toBe(300_000);
  });

  test("grok spawns use grok-4.7[context=500k]", () => {
    expect(GROK_MODEL).toBe("grok-4.7[context=500k]");
    for (const id of ["grok-explore", "grok-contribute", "grok-plan-fallback", "grok-review-fallback"]) {
      expect(find(id)).toMatchObject({ providerId: GROK_PROVIDER, model: GROK_MODEL, tokens: 500_000 });
    }
    expect(find("grok-explore").model).toBe(spawnSpec(GROK_PROVIDER, "explore").model);
    expect(find("grok-contribute").model).toBe(spawnSpec(GROK_PROVIDER, "contribute").model);
    const plan = planChain(GROK_PROVIDER);
    expect(find("grok-plan-fallback").model).toBe(plan[1]?.model);
    expect(find("grok-review-fallback").model).toBe(REVIEWERS.grok.model);
  });

  test("antigravity plan and review are not reported", () => {
    const plan = planChain(GROK_PROVIDER);
    expect(find("plan-antigravity")).toMatchObject({
      providerId: plan[0]?.providerId,
      model: plan[0]?.model,
      tokens: null,
    });
    expect(find("review-antigravity")).toMatchObject({
      providerId: REVIEWERS["antigravity-neon"].providerId,
      model: REVIEWERS["antigravity-neon"].model,
      tokens: null,
    });
    expect(find("plan-antigravity").tokens).not.toBe(300_000);
    expect(find("review-antigravity").tokens).not.toBe(1_000_000);
  });

  test("claude code spawn and agent files are not reported", () => {
    expect(find("claude-explore")).toMatchObject({
      model: spawnSpec("claude-code", "explore").model,
      providerId: "claude-code",
      tokens: null,
    });
    expect(find("claude-contribute")).toMatchObject({ model: spawnSpec("claude-code", "contribute").model, tokens: null });
    expect(find("claude-plan")).toMatchObject({ model: spawnSpec("claude-code", "plan").model, tokens: null });
    expect(find("claude-orchestrator")).toMatchObject({ model: "claude-opus-5-5", tokens: null });
    expect(find("claude-explore").model).toBe("claude-haiku-5-5");
    expect(find("claude-plan").model).toBe("claude-opus-5-5");
  });

  test("copilot spawns are the 1M tier ids", () => {
    const provider = "acp-github-copilot-cli";
    expect(find("copilot-explore")).toMatchObject({
      model: spawnSpec(provider, "explore").model,
      tokens: 1_000_000,
    });
    expect(find("copilot-contribute").model).toBe(spawnSpec(provider, "contribute").model);
    expect(find("copilot-plan").model).toBe(spawnSpec(provider, "plan").model);
    expect(find("copilot-review-opus")).toMatchObject({
      model: REVIEWERS["copilot-opus"].model,
      tokens: 1_000_000,
    });
    expect(find("copilot-review-sol")).toMatchObject({
      model: REVIEWERS["copilot-sol"].model,
      tokens: 1_000_000,
    });
    expect(find("copilot-explore").model).toBe("claude-haiku-5.5-medium");
    expect(find("copilot-contribute").model).toBe("gemini-4-neon-medium");
    expect(find("copilot-plan").model).toBe("claude-opus-5.5-medium");
    expect(find("copilot-review-sol").model).toBe("gpt-6.1-sol-medium");
    for (const id of ["copilot-explore", "copilot-contribute", "copilot-plan", "copilot-review-opus", "copilot-review-sol"]) {
      const listed = find(id);
      expect(listed.model.includes("-standard")).toBe(false);
      expect(listed.tokens).toBe(1_000_000);
    }
  });

  test("row text does not call a window max", () => {
    for (const row of AGENT_CONTEXT_ROWS) {
      expect(row.label.toLowerCase()).not.toContain("max");
      expect(row.label.toLowerCase()).not.toContain("larger window");
    }
  });
});
