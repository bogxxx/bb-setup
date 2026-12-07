import { readFileSync } from "node:fs";
import { describe, expect, test } from "bun:test";
import { SHIPPED_AGENTS } from "../agents.generated";

// The explorer and worker run inside a BB thread, where the role-picker text may allow one level of spawn.
// Their in-process ban was lifted for that case. The planner and the reviewers keep theirs.
describe("shipped agent bodies", () => {
  const LIFTED = [".claude/agents/explorer.md", ".claude/agents/worker.md", ".cursor/agents/cantrip-explore.md", ".cursor/agents/cantrip-implement.md"];
  const KEPT = [".claude/agents/planner.md", ".cursor/agents/cantrip-plan.md", ".cursor/agents/cantrip-review.md"];

  test("the explorer, worker, and Cursor explore and implement no longer ban spawning outright", () => {
    for (const file of LIFTED) {
      const body = SHIPPED_AGENTS[file];
      expect(body, file).toBeString();
      expect(body, file).not.toContain("Do not spawn agents.");
      expect(body, file).not.toContain("Do not launch other subagents.");
      expect(body, file).toContain("In a BB thread, spawn only as the role-picker text at the end of your assignment allows.");
    }
  });

  test("the planner and the Cursor plan and review keep their ban", () => {
    for (const file of KEPT) {
      const body = SHIPPED_AGENTS[file];
      expect(body, file).toBeString();
      expect(body.includes("Do not spawn agents.") || body.includes("Do not launch other subagents."), file).toBe(true);
    }
  });
});

// The Copilot agent files are not shipped in agents.generated.ts, so read them from the repo.
const repoFile = (rel: string) => readFileSync(new URL(`../../../${rel}`, import.meta.url), "utf8");

describe("worker bodies: the review-rounds section does not apply without a reviewer", () => {
  const WORKERS = ["claude/agents/worker.md", "cursor/agents/cantrip-implement.md", "copilot/agents/worker.agent.md"];
  for (const file of WORKERS) {
    test(`${file} says the section applies only when a reviewer messages it`, () => {
      const body = repoFile(file);
      expect(body).toContain("This section applies only when a reviewer messages you.");
      expect(body).toContain("A sub-worker that a spawned contribute started has no reviewer");
    });
  }
});

describe("reviewer bodies: a self-edit review may message the orchestrator", () => {
  const REVIEWERS = ["copilot/agents/reviewer.agent.md", "cursor/agents/cantrip-review.md"];
  for (const file of REVIEWERS) {
    test(`${file} keeps the ban except REVIEW round messages to an assigned worker that is the orchestrator`, () => {
      const body = repoFile(file);
      expect(body).toContain("except to send `REVIEW round` messages to it when it is your assigned worker (a self-edit review)");
    });
  }
  test("the shipped Cursor reviewer carries the same exception", () => {
    expect(SHIPPED_AGENTS[".cursor/agents/cantrip-review.md"]).toContain("(a self-edit review)");
  });
});

describe("orchestrator bodies: no unqualified 'do it yourself' or 'never edits' left", () => {
  const ORCHESTRATORS = ["claude/agents/orchestrator.md", "cursor/agents/cantrip-goal.md", "copilot/agents/orchestrator.agent.md"];
  const BANNED = ["This holds even for a one-line edit.", "This holds even for one-line edits.", "Do not do the work yourself.", "Do not do those roles yourself.", "Never edits files."];
  for (const file of ORCHESTRATORS) {
    test(`${file} has no banned unqualified line`, () => {
      const body = repoFile(file);
      for (const line of BANNED) expect(body.includes(line), `${file}: ${line}`).toBe(false);
    });
  }
  test("the Copilot orchestrator qualifies its one-line rule by bb and names the vendor pick", () => {
    const body = repoFile("copilot/agents/orchestrator.agent.md");
    expect(body).toContain("Inside bb, for a skipped plan that is a simple change");
    expect(body).toContain("GPT 6.1 Sol when you run Claude, Opus 5.5 when you run GPT");
  });
});
