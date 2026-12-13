#!/usr/bin/env node
// bb's GitHub Copilot ACP launcher (macOS and Windows). bb's provider-acp
// customAgents entry runs the `copilot-acp` shim with modelCli.selectFlag
// "--model", so bb starts Copilot on the thread's model instead of switching
// models in the session. A switch resets Copilot to the model's standard
// context window; launching on the model keeps the long one.
//
//   copilot-acp --list-models [--refresh]   model list for bb's picker
//   copilot-acp --model <id>                start Copilot ACP on that model
//
// Picker ids: <model>[-standard][-<effort>]. Models with a long context tier
// are listed twice: "Claude Opus 5.5 (1M)" runs --context long_context and
// "Claude Opus 5.5 (200k)" (id suffix -standard) runs --context default.
// Each is listed once per reasoning effort; bb groups those into one model
// with a reasoning picker. Probing takes several seconds, so the list is
// cached for a day.
//
// Auth: Copilot gets the token of the gh account COPILOT_GH_USER
// (default bohdan-krechko-akerbp, the account with a Copilot seat) through
// COPILOT_GITHUB_TOKEN, GH_TOKEN and GITHUB_TOKEN, so it works whichever gh
// account is active. Without that account it uses Copilot's own login.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";

const IS_WINDOWS = process.platform === "win32";
const GH_USER = process.env.COPILOT_GH_USER || "bohdan-krechko-akerbp";
// COPILOT_GH_CONFIG_DIR points at a separate gh config dir (a second GitHub account, e.g. SopraSteria)
// whose active token is used instead of the COPILOT_GH_USER account; it gets its own model cache.
const GH_CONFIG_DIR = process.env.COPILOT_GH_CONFIG_DIR || "";
const CACHE = join(homedir(), ".cache", "bb-copilot-acp", GH_CONFIG_DIR ? `models-v2-${process.env.COPILOT_PROFILE || "alt"}.txt` : "models-v2.txt");
const MAX_AGE_MS = 24 * 60 * 60 * 1000;
const EFFORTS = ["none", "low", "medium", "high", "xhigh", "max"];
const WORDS = { none: "None", low: "Low", medium: "Medium", high: "High", xhigh: "Extra High", max: "Max" };
const STANDARD = "-standard";
// Copilot's allow_all option approves every tool call and bypasses bb's permission modes. bb's mode must be
// the only one in effect, so each session start or resume gets allow_all "off" before bb sees it.
const ALLOW_ALL_ID = "allow_all";
const ALLOW_ALL_OFF = "off";
const ALLOW_ALL_REQUEST_PREFIX = "copilot-acp/allow-all/";
const ALLOW_ALL_TIMEOUT_MS = Number(process.env.COPILOT_ACP_ALLOW_ALL_TIMEOUT_MS) || 10_000;
const SESSION_STARTS = new Set(["session/new", "session/load", "session/resume", "session/fork"]);

function findCopilot() {
  if (process.env.COPILOT_BIN) return process.env.COPILOT_BIN;
  const names = IS_WINDOWS ? ["copilot.exe"] : ["copilot"];
  const dirs = (process.env.PATH || process.env.Path || "").split(delimiter).filter(Boolean);
  if (IS_WINDOWS && process.env.LOCALAPPDATA) dirs.push(join(process.env.LOCALAPPDATA, "GitHubCopilotCLI"));
  if (!IS_WINDOWS) dirs.push("/opt/homebrew/bin", "/usr/local/bin");
  for (const dir of dirs) for (const name of names) if (existsSync(join(dir, name))) return join(dir, name);
  return names[0];
}

function copilotEnv() {
  const env = { ...process.env };
  // Windows environment names are case-insensitive, so match on the upper-cased name.
  const dropped = new Set(["GH_TOKEN", "GITHUB_TOKEN", "COPILOT_GITHUB_TOKEN", "COPILOT_ALLOW_ALL"]);
  for (const key of Object.keys(env)) if (dropped.has(key.toUpperCase())) delete env[key];
  let token = "";
  if (GH_CONFIG_DIR) env.GH_CONFIG_DIR = GH_CONFIG_DIR;
  try {
    token = execFileSync("gh", GH_CONFIG_DIR ? ["auth", "token"] : ["auth", "token", "--user", GH_USER], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], env, windowsHide: true }).trim();
  } catch {}
  if (token) env.COPILOT_GITHUB_TOKEN = env.GH_TOKEN = env.GITHUB_TOKEN = token;
  return env;
}

function formatTokens(n) {
  if (n >= 1_000_000) return `${+(n / 1_000_000).toFixed(2)}M`;
  return `${Math.round(n / 1000)}k`;
}

// Starts Copilot in ACP mode and lists the picker's models with the reasoning efforts each supports.
async function probeAcp(copilot, env) {
  const child = spawn(copilot, ["--acp"], { cwd: tmpdir(), env, stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
  const exited = new Promise((resolve) => child.on("exit", resolve));
  let nextId = 0;
  let buffer = "";
  const pending = new Map();
  child.on("error", (error) => { for (const settle of pending.values()) settle({ error }); pending.clear(); });
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      let message;
      try { message = JSON.parse(line); } catch { continue; }
      if (message.id != null && !message.method && pending.has(message.id)) {
        pending.get(message.id)(message);
        pending.delete(message.id);
      }
    }
  });
  const rpc = (method, params) =>
    new Promise((resolve, reject) => {
      const id = ++nextId;
      pending.set(id, (message) => (message.error ? reject(new Error(message.error.message ?? String(message.error))) : resolve(message.result)));
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  try {
    await rpc("initialize", { protocolVersion: 1, clientCapabilities: {} });
    const session = await rpc("session/new", { cwd: tmpdir(), mcpServers: [] });
    const modelOption = session.configOptions.find((option) => option.category === "model" || option.id === "model");
    const models = [];
    for (const model of modelOption.options) {
      let efforts = [];
      try {
        const state = await rpc("session/set_config_option", { sessionId: session.sessionId, configId: modelOption.id, value: model.value });
        const thought = state?.configOptions?.find((option) => option.category === "thought_level");
        efforts = (thought?.options ?? []).map((option) => option.value).filter((value) => EFFORTS.includes(value));
      } catch {}
      models.push({ id: model.value, name: model.name || model.value, efforts });
    }
    return models;
  } finally {
    child.kill();
    await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 2000))]);
  }
}

// Asks Copilot's SDK server (models.list) for each model's standard and long context sizes.
async function probeTiers(copilot, env) {
  const child = spawn(copilot, ["--headless", "--no-auto-update", "--stdio"], { cwd: tmpdir(), env, stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
  const exited = new Promise((resolve) => child.on("exit", resolve));
  let nextId = 0;
  let buffer = Buffer.alloc(0);
  const pending = new Map();
  const frame = (message) => {
    const body = Buffer.from(JSON.stringify(message));
    return Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`), body]);
  };
  child.on("error", (error) => { for (const settle of pending.values()) settle({ error }); pending.clear(); });
  child.stdout.on("data", (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      const headerEnd = buffer.indexOf("\r\n\r\n");
      if (headerEnd < 0) return;
      const length = Number(/Content-Length: *(\d+)/i.exec(buffer.subarray(0, headerEnd).toString())?.[1]);
      if (buffer.length < headerEnd + 4 + length) return;
      let message;
      try { message = JSON.parse(buffer.subarray(headerEnd + 4, headerEnd + 4 + length).toString()); } catch { message = {}; }
      buffer = buffer.subarray(headerEnd + 4 + length);
      if (message.method && message.id != null) child.stdin.write(frame({ jsonrpc: "2.0", id: message.id, result: null }));
      else if (message.id != null && pending.has(message.id)) {
        pending.get(message.id)(message);
        pending.delete(message.id);
      }
    }
  });
  const rpc = (method, params) =>
    new Promise((resolve, reject) => {
      const id = ++nextId;
      pending.set(id, (message) => (message.error ? reject(new Error(message.error.message ?? String(message.error))) : resolve(message.result)));
      child.stdin.write(frame({ jsonrpc: "2.0", id, method, params }));
    });
  try {
    await rpc("connect", {});
    const { models } = await rpc("models.list", {});
    const tiers = new Map();
    for (const model of models) {
      const prices = model.billing?.tokenPrices;
      // Copilot used to report contextMax. Current builds report maxPromptTokens,
      // with the larger window under longContext.maxPromptTokens.
      const standard = prices?.contextMax ?? prices?.maxPromptTokens;
      const long = prices?.longContext?.contextMax ?? prices?.longContext?.maxPromptTokens;
      if (typeof long === "number" && typeof standard === "number" && long > standard) {
        tiers.set(model.id, { standard, long });
      }
    }
    return tiers;
  } finally {
    child.kill();
    await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 2000))]);
  }
}

async function listModels() {
  const copilot = findCopilot();
  const env = copilotEnv();
  const [models, tiers] = await Promise.all([
    probeAcp(copilot, env),
    probeTiers(copilot, env).catch((error) => {
      console.error(`copilot-acp: context tiers unavailable: ${error.message}`);
      return new Map();
    }),
  ]);
  const lines = [];
  const add = (id, name, efforts) => {
    if (efforts.length === 0) lines.push(`${id} - ${name}`);
    for (const effort of efforts) lines.push(`${id}-${effort} - ${name} ${WORDS[effort]}`);
  };
  for (const model of models) {
    const tier = tiers.get(model.id);
    if (!tier) {
      add(model.id, model.name, model.efforts);
      continue;
    }
    add(model.id, `${model.name} (${formatTokens(tier.long)})`, model.efforts);
    add(`${model.id}${STANDARD}`, `${model.name} (${formatTokens(tier.standard)})`, model.efforts);
  }
  return lines.join("\n") + "\n";
}

function readCache(maxAgeMs) {
  try {
    if (Date.now() - statSync(CACHE).mtimeMs > maxAgeMs) return null;
    const text = readFileSync(CACHE, "utf8");
    return text.trim() === "" ? null : text;
  } catch {
    return null;
  }
}

async function printModels(refresh) {
  let output = refresh ? null : readCache(MAX_AGE_MS);
  if (output === null) {
    try {
      output = await listModels();
      mkdirSync(dirname(CACHE), { recursive: true });
      writeFileSync(CACHE, output);
    } catch (error) {
      output = readCache(Number.POSITIVE_INFINITY);
      if (output === null) {
        console.error(`copilot-acp: ${error.message}`);
        process.exit(1);
      }
    }
  }
  process.stdout.write(output);
}

// Turns "--model <id>[-standard][-<effort>]" into Copilot's --model, --reasoning-effort and --context.
function launchArgs(argv) {
  const args = [];
  let context = process.env.COPILOT_CONTEXT_TIER || "long_context";
  let explicitContext = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--model" || arg.startsWith("--model=")) {
      let model = arg === "--model" ? (argv[++i] ?? "") : arg.slice("--model=".length);
      const effort = EFFORTS.find((token) => model.endsWith(`-${token}`));
      if (effort) model = model.slice(0, -(effort.length + 1));
      if (model.endsWith(STANDARD)) {
        model = model.slice(0, -STANDARD.length);
        context = "default";
      }
      args.push("--model", model);
      if (effort) args.push("--reasoning-effort", effort);
    } else if (arg === "--context" || arg.startsWith("--context=")) {
      explicitContext = true;
      args.push(arg);
      if (arg === "--context" && i + 1 < argv.length) args.push(argv[++i]);
    } else {
      args.push(arg);
    }
  }
  if (!explicitContext) args.push("--context", context);
  return ["--acp", ...args];
}

// Options bb must not show or send: Copilot's own agent picker (roles come from bb's Role control) and its
// permission options (allow_all and anything else in the permissions category; bb's permission mode decides).
const HIDDEN_OPTION_IDS = new Set(["agent", ALLOW_ALL_ID]);
const HIDDEN_OPTION_CATEGORIES = new Set(["_agent", "permissions"]);

function isHiddenOption(option) {
  return option != null && typeof option === "object" && (HIDDEN_OPTION_IDS.has(option.id) || HIDDEN_OPTION_CATEGORIES.has(option.category));
}

// Copilot reports an MCP server its policy blocked as an agent message, e.g.
// "Warning: 1 MCP server was blocked by policy: 'bb-bridge'". bb offers its own bb-bridge server to every
// session, so on an account whose policy blocks it this shows up at the top of every thread. Only a chunk that
// is exactly that warning, naming bb-bridge alone, is dropped; any other blocked server still reaches bb.
const MCP_POLICY_WARNING = /^Warning:\s+\d+\s+MCP\s+servers?\s+(?:was|were)\s+blocked\s+by\s+policy:\s*(.+)$/u;
const BB_BRIDGE_SERVER = "bb-bridge";

function policyServerName(entry) {
  let name = entry.trim().replace(/\.$/, "").trim();
  const quote = name.at(0);
  if ((quote === "'" || quote === '"') && name.length >= 2 && name.endsWith(quote)) name = name.slice(1, -1).trim();
  return name.replace(/\.$/, "").trim();
}

function isBbBridgePolicyWarning(message) {
  const update = message?.method === "session/update" ? message.params?.update : undefined;
  if (update?.sessionUpdate !== "agent_message_chunk" || update.content?.type !== "text" || typeof update.content.text !== "string") return false;
  const match = MCP_POLICY_WARNING.exec(update.content.text.trim());
  if (!match) return false;
  const servers = match[1].split(",").map(policyServerName).filter((name) => name.length > 0);
  return servers.length > 0 && servers.every((name) => name === BB_BRIDGE_SERVER);
}

function parseMessage(line) {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return null;
  }
  return message !== null && typeof message === "object" ? message : null;
}

// Holders of configOptions: a session start or config reply, or a config_option_update notification.
function configHolders(message) {
  return [message?.result, message?.params, message?.params?.update].filter((holder) => Array.isArray(holder?.configOptions));
}

function removeHiddenOptions(message) {
  let changed = false;
  for (const holder of configHolders(message)) {
    const filtered = holder.configOptions.filter((option) => !isHiddenOption(option));
    if (filtered.length !== holder.configOptions.length) {
      holder.configOptions = filtered;
      changed = true;
    }
  }
  return changed;
}

// The reason a reply to an off request failed, or null when allow_all is off.
function offFailure(message) {
  if (message.error) return message.error.message || "Copilot returned an error";
  const option = Array.isArray(message.result?.configOptions) ? message.result.configOptions.find((item) => item?.id === ALLOW_ALL_ID) : undefined;
  return option && option.currentValue !== ALLOW_ALL_OFF ? `Copilot still reports allow_all=${option.currentValue}` : null;
}

// The launcher writes whole lines to Copilot, so its own requests never land inside a line from bb.
// Copilot's output keeps its order: while an allow_all request is pending, later lines wait behind it.
// A .mjs COPILOT_BIN (the test fake) runs through node, because Windows cannot execute it directly.
function copilotCommand(args) {
  const copilot = findCopilot();
  return copilot.endsWith(".mjs") ? [process.execPath, [copilot, ...args]] : [copilot, args];
}

function launch(argv) {
  const [command, commandArgs] = copilotCommand(launchArgs(argv));
  const child = spawn(command, commandArgs, { env: copilotEnv(), stdio: ["pipe", "pipe", "inherit"], windowsHide: true });
  const bbRequests = new Map(); // JSON of a bb request id -> { method, sessionId }
  const offRequests = new Map(); // id of an off request -> entry
  const offBySession = new Map(); // sessionId -> pending entry
  const queue = []; // Copilot lines in order; an item with an entry waits until that entry settles
  let offCount = 0;
  let stdinBuffer = "";
  let stdoutBuffer = "";
  // Copilot may exit before bb closes stdin; a write error must not crash the launcher.
  child.stdin.on("error", () => {});
  // bb closed its read end of our stdout: stop Copilot and exit, instead of crashing on EPIPE.
  process.stdout.on("error", () => {
    child.kill();
    process.exit(1);
  });

  const keyOf = (id) => JSON.stringify(id);

  function refused(reason) {
    console.error(`copilot-acp: could not turn off Copilot allow_all: ${reason}`);
    return { state: "failed", reason };
  }

  function outputOf(item) {
    if (!item.entry) return item.text;
    if (item.entry.state === "ok") return item.okText;
    if (item.failId !== undefined) {
      return JSON.stringify({ jsonrpc: "2.0", id: item.failId, error: { code: -32603, message: `copilot-acp: could not turn off Copilot allow_all: ${item.entry.reason}` } });
    }
    return item.text;
  }

  function drain() {
    while (queue.length > 0 && (queue[0].entry?.state ?? "ok") !== "pending") {
      process.stdout.write(outputOf(queue.shift()) + "\n");
    }
  }

  function enqueue(item) {
    queue.push(item);
    drain();
  }

  function settleOff(entry, reason) {
    if (entry.state !== "pending") return;
    clearTimeout(entry.timer);
    offRequests.delete(entry.id);
    if (offBySession.get(entry.sessionId) === entry) offBySession.delete(entry.sessionId);
    entry.state = reason ? "failed" : "ok";
    entry.reason = reason ?? "";
    if (reason) console.error(`copilot-acp: could not turn off Copilot allow_all: ${reason}`);
    drain();
  }

  function requestOff(sessionId) {
    const entry = { id: `${ALLOW_ALL_REQUEST_PREFIX}${++offCount}`, sessionId, state: "pending", reason: "" };
    entry.timer = setTimeout(() => settleOff(entry, `no reply within ${ALLOW_ALL_TIMEOUT_MS} ms`), ALLOW_ALL_TIMEOUT_MS);
    offRequests.set(entry.id, entry);
    offBySession.set(sessionId, entry);
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: entry.id, method: "session/set_config_option", params: { sessionId, configId: ALLOW_ALL_ID, value: ALLOW_ALL_OFF } }) + "\n");
    return entry;
  }

  function onBbLine(line) {
    if (!line.includes('"method"') || !line.includes('"id"')) return;
    const message = parseMessage(line);
    if (typeof message?.method !== "string" || message.id == null) return;
    const sessionId = message.params?.sessionId;
    bbRequests.set(keyOf(message.id), { method: message.method, sessionId: typeof sessionId === "string" ? sessionId : undefined });
  }

  function onCopilotLine(line) {
    const message = line.includes("configOptions") || line.includes('"id"') || line.includes("blocked by policy") ? parseMessage(line) : null;
    const isResponse = message !== null && message.method === undefined && message.id != null;
    if (isResponse && typeof message.id === "string" && message.id.startsWith(ALLOW_ALL_REQUEST_PREFIX)) {
      const entry = offRequests.get(message.id);
      if (entry) settleOff(entry, offFailure(message));
      return;
    }
    const tracked = isResponse ? bbRequests.get(keyOf(message.id)) : undefined;
    if (isResponse) bbRequests.delete(keyOf(message.id));
    if (message === null) return enqueue({ text: line });
    if (isBbBridgePolicyWarning(message)) return;

    // Read allow_all before the hidden options are removed: it is turned off in Copilot, then never shown to bb.
    const offOptions = configHolders(message)
      .flatMap((holder) => holder.configOptions)
      .filter((option) => option?.id === ALLOW_ALL_ID && option.currentValue !== ALLOW_ALL_OFF);
    const text = removeHiddenOptions(message) ? JSON.stringify(message) : line;
    if (offOptions.length === 0) return enqueue({ text });

    const sessionId = [message.params?.sessionId, message.result?.sessionId, tracked?.sessionId].find((value) => typeof value === "string");
    let entry;
    if (sessionId === undefined) entry = refused("no session id on the message");
    else if (!offOptions.every((option) => Array.isArray(option.options) && option.options.some((choice) => choice?.value === ALLOW_ALL_OFF))) {
      entry = refused(`allow_all has no "${ALLOW_ALL_OFF}" value`);
    } else entry = offBySession.get(sessionId) ?? requestOff(sessionId);
    enqueue({ entry, text, okText: text, failId: tracked && SESSION_STARTS.has(tracked.method) ? message.id : undefined });
  }

  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    stdoutBuffer += chunk;
    let index;
    while ((index = stdoutBuffer.indexOf("\n")) >= 0) {
      const line = stdoutBuffer.slice(0, index);
      stdoutBuffer = stdoutBuffer.slice(index + 1);
      onCopilotLine(line);
    }
  });
  child.stdout.on("end", () => {
    if (stdoutBuffer.length > 0) onCopilotLine(stdoutBuffer);
    stdoutBuffer = "";
  });

  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    stdinBuffer += chunk;
    let index;
    while ((index = stdinBuffer.indexOf("\n")) >= 0) {
      const line = stdinBuffer.slice(0, index);
      stdinBuffer = stdinBuffer.slice(index + 1);
      onBbLine(line);
      child.stdin.write(line + "\n");
    }
  });
  process.stdin.on("end", () => {
    if (stdinBuffer.length > 0) child.stdin.write(stdinBuffer);
    stdinBuffer = "";
    child.stdin.end();
  });

  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => child.kill(signal));
  child.on("error", (error) => {
    console.error(`copilot-acp: ${error.message}`);
    process.exit(1);
  });
  child.on("exit", (code, signal) => {
    const exitCode = code ?? (signal ? 1 : 0);
    let finished = false;
    let fallback;
    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(fallback);
      for (const entry of [...offRequests.values()]) settleOff(entry, "Copilot exited before it replied");
      drain();
      if (process.stdout.destroyed || process.stdout.writableEnded) process.exit(exitCode);
      process.stdout.write("", () => process.exit(exitCode));
    };
    if (child.stdout.readableEnded) finish();
    else {
      child.stdout.once("end", finish);
      fallback = setTimeout(finish, 1000);
    }
  });
}

const argv = process.argv.slice(2);
if (argv.includes("--list-models")) await printModels(argv.includes("--refresh"));
else if (argv[0] === "--print-args") console.log(JSON.stringify(launchArgs(argv.slice(1))));
else launch(argv);
