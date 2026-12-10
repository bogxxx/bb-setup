import { describe, expect, test } from "bun:test";
import { procedure, type SpawnedRecord } from "../server";

const explore1: SpawnedRecord = { name: "explore", depth: 1, parent: "thr_orch" };
const contribute1: SpawnedRecord = { name: "contribute", depth: 1, parent: "thr_orch" };
const explore2: SpawnedRecord = { name: "explore", depth: 2, parent: "thr_c" };
const contribute2: SpawnedRecord = { name: "contribute", depth: 2, parent: "thr_c" };
const plan1: SpawnedRecord = { name: "plan", depth: 1, parent: "thr_orch" };
const CLAUDE = "claude-code";
const COPILOT = "acp-github-copilot-cli";

describe("procedure: the orchestrator may make a simple change itself", () => {
  test("the orchestrator text allows a simple change and drops 'You spawn only'", () => {
    for (const providerId of [CLAUDE, COPILOT, "acp-cursor"]) {
      const text = procedure(providerId, "orchestrator");
      expect(text).toContain("a simple change that meets the skip-plan bar below");
      expect(text).toContain("spawn review with worker set to your own thread id");
      expect(text).toContain("REVIEW round N/2");
      expect(text).not.toContain("You spawn only");
      expect(text).not.toContain("contribute is the only one that edits");
    }
  });

  test("a spawned record overrides the orchestrator role", () => {
    const text = procedure(CLAUDE, "orchestrator", explore1);
    expect(text).not.toContain("simple change");
    expect(text).toContain("Role: spawned explore.");
  });
});

describe("procedure: the regular role", () => {
  test("regular places no restrictions and does not limit spawning", () => {
    const text = procedure(CLAUDE, "regular");
    expect(text).toContain("no restrictions");
    expect(text).toContain("spawn any agents");
    expect(text).not.toContain("explore, contribute, plan, review");
    expect(text).not.toContain("refuses a regular thread");
  });
});

describe("procedure: spawned threads", () => {
  test("a spawned explore may spawn explore only, blocks, and does not edit", () => {
    const text = procedure(CLAUDE, "regular", explore1);
    expect(text).toContain("You may spawn explore, and only explore");
    expect(text).toContain("do not edit files");
    expect(text).toContain("bb thread wait <id> --timeout 4m");
    expect(text).toContain("Do not spawn contribute, plan, or review.");
  });

  test("a spawned contribute may spawn explore or contribute, and blocks", () => {
    const text = procedure(CLAUDE, "regular", contribute1);
    expect(text).toContain("You may spawn explore for a fact you need, or contribute");
    expect(text).toContain("never plan or review");
    expect(text).toContain("bb thread wait <id> --timeout 4m");
  });

  test("a depth-2 thread and a spawned plan or review may not spawn", () => {
    for (const record of [explore2, contribute2, plan1, { name: "review" as const, depth: 1 as const, parent: "thr_orch" }]) {
      const text = procedure(CLAUDE, "regular", record);
      expect(text).toContain(`Role: spawned ${record.name}.`);
      expect(text).toContain("Do not spawn: spawn and bb plugin run role-picker spawn refuse it for this thread.");
      expect(text).not.toContain("bb thread wait");
    }
  });

  test("the Copilot explore and contribute texts carry the terminal spawn fallback", () => {
    expect(procedure(COPILOT, "regular", explore1)).toContain("--assignment-file");
    expect(procedure(COPILOT, "regular", contribute1)).toContain("--assignment-file");
    expect(procedure("acp-github-copilot-sopra", "regular", contribute1)).toContain("--assignment-file");
    expect(procedure(CLAUDE, "regular", contribute1)).not.toContain("--assignment-file");
  });
});
