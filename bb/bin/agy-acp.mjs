#!/usr/bin/env node
// bb's Antigravity ACP launcher (Linux, macOS, and Windows).
// Wraps `agy acp` and strips Antigravity's built-in Orchestrator pseudo-models
// (gemini-pro-orchestrator*, "Orchestrator (...)") from ACP model catalogs so
// only actual models appear in bb's model picker. Role selection (Orchestrator)
// is handled by bb's role-picker plugin instead.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

const IS_WINDOWS = process.platform === "win32";

function findAgy() {
  if (process.env.AGY_BIN) return process.env.AGY_BIN;
  const names = IS_WINDOWS ? ["agy.exe", "agy.cmd"] : ["agy"];
  const dirs = (process.env.PATH || process.env.Path || "").split(delimiter).filter(Boolean);
  dirs.push(join(homedir(), ".local", "bin"));
  if (!IS_WINDOWS) dirs.push("/opt/homebrew/bin", "/usr/local/bin");
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = join(dir, name);
      if (existsSync(candidate)) return candidate;
    }
  }
  return names[0];
}

function isOrchestratorModel(id, name) {
  if (typeof id === "string" && /^gemini-pro-orchestrator(?:$|-)/.test(id)) return true;
  if (typeof name === "string" && /^Orchestrator\s*\(/.test(name)) return true;
  return false;
}

function filterModelOptions(options) {
  if (!Array.isArray(options)) return options;
  const out = [];
  for (const item of options) {
    if (!item || typeof item !== "object") {
      out.push(item);
      continue;
    }
    if (Array.isArray(item.options)) {
      const nested = filterModelOptions(item.options);
      if (nested.length > 0) out.push({ ...item, options: nested });
      continue;
    }
    if (isOrchestratorModel(item.value, item.name)) continue;
    out.push(item);
  }
  return out;
}

function filterConfigOptions(configOptions) {
  if (!Array.isArray(configOptions)) return false;
  let changed = false;
  for (const opt of configOptions) {
    if (!opt || typeof opt !== "object") continue;
    if (opt.category !== "model" && opt.id !== "model") continue;
    if (!Array.isArray(opt.options)) continue;
    const filtered = filterModelOptions(opt.options);
    if (filtered.length !== opt.options.length) {
      opt.options = filtered;
      changed = true;
    }
  }
  return changed;
}

function filterAvailableModels(models) {
  if (!models || typeof models !== "object" || !Array.isArray(models.availableModels)) return false;
  const before = models.availableModels.length;
  models.availableModels = models.availableModels.filter(
    (m) => !m || typeof m !== "object" || !isOrchestratorModel(m.modelId, m.name),
  );
  return models.availableModels.length !== before;
}

function filterLine(line) {
  if (!line.includes("gemini-pro-orchestrator") && !line.includes("Orchestrator (")) {
    return line;
  }
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return line;
  }
  if (!msg || typeof msg !== "object") return line;

  let changed = false;
  if (msg.result && typeof msg.result === "object") {
    if (filterAvailableModels(msg.result.models)) changed = true;
    if (filterConfigOptions(msg.result.configOptions)) changed = true;
  }
  if (
    msg.method === "session/update" &&
    msg.params &&
    typeof msg.params === "object" &&
    msg.params.update &&
    typeof msg.params.update === "object"
  ) {
    if (filterConfigOptions(msg.params.update.configOptions)) changed = true;
  }
  return changed ? JSON.stringify(msg) : line;
}

const args = process.argv.slice(2);
const agyArgs = args.length > 0 ? args : ["acp"];
const agy = findAgy();
const isAcpStdio = agyArgs[0] === "acp" && !agyArgs.includes("--login");

if (!isAcpStdio) {
  const child = spawn(agy, agyArgs, { stdio: "inherit", windowsHide: true });
  child.on("error", (err) => {
    process.stderr.write(`agy-acp: failed to spawn ${agy}: ${err.message}\n`);
    process.exit(127);
  });
  child.on("exit", (code, signal) => {
    if (signal) process.kill(process.pid, signal);
    process.exit(code ?? 1);
  });
} else {
  const child = spawn(agy, agyArgs, { stdio: ["pipe", "pipe", "inherit"], windowsHide: true });

  child.on("error", (err) => {
    process.stderr.write(`agy-acp: failed to spawn ${agy}: ${err.message}\n`);
    process.exit(127);
  });

  process.stdin.pipe(child.stdin);
  child.stdin.on("error", () => {});

  for (const sig of ["SIGINT", "SIGTERM"]) {
    process.on(sig, () => {
      try {
        child.kill(sig);
      } catch {}
    });
  }

  let buffer = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    let idx;
    while ((idx = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 1);
      const out = filterLine(line) + "\n";
      if (!process.stdout.write(out)) {
        child.stdout.pause();
        process.stdout.once("drain", () => child.stdout.resume());
      }
    }
  });

  child.stdout.on("end", () => {
    if (buffer.length > 0) {
      process.stdout.write(filterLine(buffer));
      buffer = "";
    }
  });

  child.on("exit", (code, signal) => {
    if (signal) {
      process.kill(process.pid, signal);
      return;
    }
    process.exit(code ?? 0);
  });
}
