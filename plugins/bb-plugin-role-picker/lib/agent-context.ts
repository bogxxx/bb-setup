// Context sizes shown next to the Role control. A [context=] suffix is the size that id
// launches. Otherwise the provider's own rule applies. Cursor catalog numbers are this host's
// grok agent stdio totalContextTokens. Claude Code and Antigravity do not report a token count.

export type AgentContextRow = {
  id: string;
  label: string;
  providerId: string;
  model: string;
  tokens: number | null;
};

const CURSOR_CATALOG = new Set(["cursor", "acp-grok"]);

// Standard window (totalContextTokens) for ids with no [context=] on the Cursor catalog.
const CURSOR_STANDARD_TOKENS: Record<string, number> = {
  "grok-4.7": 256_000,
  "grok-4.6": 256_000,
  "grok-4.5": 256_000,
  "claude-opus-5-5": 300_000,
  "claude-haiku-5-5": 300_000,
  "gemini-4-neon": 300_000,
  "gpt-6.1-sol": 272_000,
  "gpt-5.6-sol": 272_000,
  "composer-2.5": 200_000,
};

const COPILOT_PROVIDERS = new Set(["acp-github-copilot-cli", "acp-github-copilot-sopra"]);
const UNREPORTED_PROVIDERS = new Set(["claude-code", "acp-antigravity"]);

const CONTEXT_SUFFIX = /\[context=(\d+(?:\.\d+)?)([km])\]/i;

/** Tokens named by [context=500k] or [context=1m], or null when the id has no such suffix. */
export function contextSuffixTokens(modelId: string): number | null {
  const match = CONTEXT_SUFFIX.exec(modelId);
  if (!match) return null;
  const amount = Number(match[1]);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const tokens = match[2].toLowerCase() === "m" ? amount * 1_000_000 : amount * 1_000;
  return Number.isInteger(tokens) ? tokens : Math.round(tokens);
}

function catalogBase(modelId: string): string {
  return modelId.replace(/\[[^\]]*\]/g, "");
}

/**
 * Tokens this id runs with. A [context=] suffix wins over every provider rule.
 * Copilot ids with no -standard are the 1M tier when that model has one; -standard is 200k.
 * Claude Code and Antigravity stay unreported. Cursor and acp-grok use the standard window.
 */
export function resolveContextTokens(modelId: string, providerId: string): number | null {
  const fromSuffix = contextSuffixTokens(modelId);
  if (fromSuffix !== null) return fromSuffix;
  if (COPILOT_PROVIDERS.has(providerId)) {
    return modelId.includes("-standard") ? 200_000 : 1_000_000;
  }
  if (UNREPORTED_PROVIDERS.has(providerId)) return null;
  if (CURSOR_CATALOG.has(providerId)) {
    return CURSOR_STANDARD_TOKENS[catalogBase(modelId)] ?? null;
  }
  return null;
}

export function formatContextTokens(tokens: number | null): string {
  return tokens === null ? "not reported" : String(tokens);
}

const CURSOR_PIN = "cursor";
const GROK_PIN = "grok-4.7[reasoning_effort=xhigh,fast=false]";
const NEON_PIN = "gemini-4-neon[effort=medium,fast=false]";
const OPUS_PIN = "claude-opus-5-5[effort=medium,fast=false]";
const GROK_SPAWN = "grok-4.7[context=500k]";

function row(id: string, label: string, providerId: string, model: string): AgentContextRow {
  return { id, label, providerId, model, tokens: resolveContextTokens(model, providerId) };
}

export const AGENT_CONTEXT_ROWS: readonly AgentContextRow[] = [
  row("cursor-goal", "In-process cantrip-goal", CURSOR_PIN, OPUS_PIN),
  row("cursor-explore", "In-process cantrip-explore", CURSOR_PIN, GROK_PIN),
  row("cursor-implement", "In-process cantrip-implement", CURSOR_PIN, GROK_PIN),
  row("cursor-interview", "In-process cantrip-interview", CURSOR_PIN, GROK_PIN),
  row("cursor-plan", "In-process cantrip-plan", CURSOR_PIN, NEON_PIN),
  row("cursor-review", "In-process cantrip-review", CURSOR_PIN, NEON_PIN),

  row("grok-explore", "BB spawn explore (cantrip-explore)", "acp-grok", GROK_SPAWN),
  row("grok-contribute", "BB spawn contribute (cantrip-implement)", "acp-grok", GROK_SPAWN),
  row("grok-plan-fallback", "BB spawn plan fallback (cantrip-plan)", "acp-grok", GROK_SPAWN),
  row("grok-review-fallback", "BB spawn review fallback (cantrip-review)", "acp-grok", GROK_SPAWN),

  row("plan-antigravity", "BB spawn plan first step (cantrip-plan, Antigravity)", "acp-antigravity", "gemini-4-neon"),
  row("review-antigravity", "BB spawn review, Antigravity (cantrip-review)", "acp-antigravity", "gemini-4-neon"),

  row("claude-explore", "Claude Code spawn explore (explorer)", "claude-code", "claude-haiku-5-5"),
  row("claude-contribute", "Claude Code spawn contribute (worker)", "claude-code", "claude-haiku-5-5"),
  row("claude-plan", "Claude Code spawn plan (planner)", "claude-code", "claude-opus-5-5"),
  row("claude-orchestrator", "Claude Code orchestrator", "claude-code", "claude-opus-5-5"),

  row("copilot-explore", "Copilot spawn explore", "acp-github-copilot-cli", "claude-haiku-5.5-medium"),
  row("copilot-contribute", "Copilot spawn contribute", "acp-github-copilot-cli", "gemini-4-neon-medium"),
  row("copilot-plan", "Copilot spawn plan", "acp-github-copilot-cli", "claude-opus-5.5-medium"),
  row("copilot-review-opus", "Copilot spawn review (copilot-opus)", "acp-github-copilot-cli", "claude-opus-5.5-medium"),
  row("copilot-review-sol", "Copilot spawn review (copilot-sol)", "acp-github-copilot-cli", "gpt-6.1-sol-medium"),
];
