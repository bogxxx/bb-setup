// Tests for bb/bin/copilot-acp.mjs: turning Copilot's allow_all off, hiding its agent and permission options and
// the bb-bridge policy warning from bb, and the stdin/stdout handling around it.
// Run with: node --test scripts/test_copilot_acp.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const launcher = join(here, "..", "bb", "bin", "copilot-acp.mjs");
const fake = join(here, "fixtures", "fake-copilot.mjs");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const parse = (line) => {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
};
const rpc = (id, method, params) => JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n";
const allowAllOption = (value) => ({
  id: "allow_all",
  category: "permissions",
  name: "Allow all",
  type: "select",
  currentValue: value,
  options: ["off", "auto", "on"].map((choice) => ({ value: choice, name: choice })),
});
const optionValue = (message, id) => message.result.configOptions.find((option) => option.id === id)?.currentValue;
const optionIds = (options) => options.map((option) => option.id);
const chunk = (text) => JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "sess-new", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } } });

async function until(check, what, ms = 5000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(10);
  }
}

// Starts the launcher with the fake Copilot. fakeEnv is read by the fake; launcherEnv only by the launcher.
function startLauncher(t, fakeEnv = {}, launcherEnv = {}) {
  const dir = mkdtempSync(join(tmpdir(), "copilot-acp-test-"));
  const logFile = join(dir, "copilot.log");
  const child = spawn(process.execPath, [launcher, "--model", "claude-opus-5.5-high"], {
    env: { ...process.env, COPILOT_GH_USER: "bb-test-no-such-user", COPILOT_BIN: fake, FAKE_LOG: logFile, ...fakeEnv, ...launcherEnv },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const out = [];
  const err = [];
  let outBuffer = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    outBuffer += chunk;
    let index;
    while ((index = outBuffer.indexOf("\n")) >= 0) {
      out.push(outBuffer.slice(0, index));
      outBuffer = outBuffer.slice(index + 1);
    }
  });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => err.push(chunk));
  // Writes after the launcher exits must not crash the test runner.
  child.stdin.on("error", () => {});
  const exited = new Promise((resolve) => child.on("close", (code) => resolve(code)));
  t.after(() => {
    child.kill();
    rmSync(dir, { recursive: true, force: true });
  });
  const log = () => (existsSync(logFile) ? readFileSync(logFile, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)) : []);
  return {
    child,
    out,
    err,
    exited,
    write: (text) => child.stdin.write(text),
    log,
    // Lines bb received from the launcher, exactly as sent, without the newline.
    received: () => log().filter((entry) => entry.in !== undefined).map((entry) => entry.in),
    receivedMessages: () => log().filter((entry) => entry.in !== undefined).map((entry) => parse(entry.in)),
    setConfigRequests: () => log().filter((entry) => entry.in !== undefined).map((entry) => parse(entry.in)).filter((message) => message?.method === "session/set_config_option"),
    messages: () => out.map(parse),
    reply: (id) => until(() => out.map(parse).find((message) => message?.id === id), `reply ${id}`),
  };
}

test("session/new with allow_all on: Copilot gets allow_all off, bb never sees the option", async (t) => {
  const run = startLauncher(t, { FAKE_ALLOW_ALL: "on" });
  run.write(rpc(1, "session/new", { cwd: "/", mcpServers: [] }));
  const response = await run.reply(1);
  assert.equal(response.result.sessionId, "sess-new");
  assert.equal(optionValue(response, "allow_all"), undefined);
  const requests = run.setConfigRequests();
  assert.equal(requests.length, 1);
  assert.match(requests[0].id, /^copilot-acp\/allow-all\//);
  assert.deepEqual(requests[0].params, { sessionId: "sess-new", configId: "allow_all", value: "off" });
  assert.ok(run.out.every((line) => !line.includes("copilot-acp/allow-all/")), "the launcher's own reply must not reach bb");
});

for (const value of ["on", "auto", "off"]) {
  test(`session/load with allow_all ${value}: turned off in Copilot, hidden from bb`, async (t) => {
    const run = startLauncher(t, { FAKE_ALLOW_ALL: value });
    run.write(rpc(1, "session/load", { sessionId: "sess-old", cwd: "/", mcpServers: [] }));
    const response = await run.reply(1);
    assert.equal(optionValue(response, "allow_all"), undefined);
    const requests = run.setConfigRequests();
    if (value === "off") {
      assert.equal(requests.length, 0);
    } else {
      assert.equal(requests.length, 1);
      assert.equal(requests[0].params.sessionId, "sess-old");
    }
  });
}

test("allow_all already off: no request, and the option is still hidden from bb", async (t) => {
  const run = startLauncher(t, { FAKE_ALLOW_ALL: "off", FAKE_OMIT_AGENT: "1" });
  run.write(rpc(1, "session/new", { cwd: "/", mcpServers: [] }));
  const response = await run.reply(1);
  assert.equal(run.setConfigRequests().length, 0);
  assert.deepEqual(optionIds(response.result.configOptions), ["model"]);
});

test("a line with nothing to hide reaches bb byte for byte", async (t) => {
  const run = startLauncher(t, { FAKE_ALLOW_ALL: "off" });
  const line = JSON.stringify({ jsonrpc: "2.0", id: 9, result: { sessionId: "sess-new", configOptions: [{ id: "model", category: "model", currentValue: "x" }] } }).replace("{", "{ ");
  run.write(rpc(1, "fake/emit", { line }));
  await run.reply(1);
  assert.equal(run.out[0], line);
});

test("a later config_option_update with allow_all on is turned off and the option removed", async (t) => {
  const run = startLauncher(t, { FAKE_ALLOW_ALL: "off" });
  run.write(rpc(1, "session/new", { cwd: "/", mcpServers: [] }));
  await run.reply(1);
  const update = { jsonrpc: "2.0", method: "session/update", params: { sessionId: "sess-new", update: { sessionUpdate: "config_option_update", configOptions: [allowAllOption("on")] } } };
  run.write(rpc(2, "fake/emit", { line: JSON.stringify(update) }));
  await run.reply(2);
  const messages = run.messages();
  const notification = messages.find((message) => message?.method === "session/update");
  assert.deepEqual(notification.params.update.configOptions, []);
  assert.ok(messages.indexOf(notification) < messages.findIndex((message) => message?.id === 2), "the notification keeps its place before later output");
  const requests = run.setConfigRequests();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].params.sessionId, "sess-new");
  assert.ok(run.out.every((line) => !line.includes("copilot-acp/allow-all/")));
});

test("output queued behind a pending allow_all request keeps its order", async (t) => {
  const queued = { jsonrpc: "2.0", method: "session/update", params: { sessionId: "sess-new", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "queued" } } } };
  const run = startLauncher(t, { FAKE_ALLOW_ALL: "on", FAKE_AFTER_NEW: JSON.stringify([JSON.stringify(queued)]), FAKE_OFF_DELAY_MS: "200" });
  run.write(rpc(1, "session/new", { cwd: "/", mcpServers: [] }));
  await run.reply(1);
  await until(() => run.out.length === 2, "the queued notification");
  assert.equal(parse(run.out[0]).id, 1);
  assert.equal(parse(run.out[1]).params.update.content.text, "queued");
});

test("the off request never lands inside a line from bb", async (t) => {
  const run = startLauncher(t, { FAKE_ALLOW_ALL: "on", FAKE_OFF_DELAY_MS: "300" });
  const second = rpc(2, "fake/emit", { line: "hello" });
  run.write(rpc(1, "session/new", { cwd: "/", mcpServers: [] }));
  await until(() => run.setConfigRequests().length === 1, "the off request");
  run.write(second.slice(0, 20));
  await sleep(50);
  run.write(second.slice(20, 40));
  await sleep(50);
  run.write(second.slice(40));
  await run.reply(2);
  const received = run.received();
  assert.deepEqual(received.map((line) => parse(line)?.method), ["session/new", "session/set_config_option", "fake/emit"]);
  assert.equal(received[2], second.slice(0, -1));
});

test("two lines from bb in one chunk reach Copilot as two lines", async (t) => {
  const run = startLauncher(t, { FAKE_ALLOW_ALL: "off" });
  const first = rpc(1, "session/new", { cwd: "/", mcpServers: [] });
  const second = rpc(2, "fake/emit", { line: "x" });
  run.write(first + second);
  await run.reply(2);
  assert.deepEqual(run.received(), [first.slice(0, -1), second.slice(0, -1)]);
});

test("a refused allow_all request fails the session start with a JSON-RPC error", async (t) => {
  const run = startLauncher(t, { FAKE_ALLOW_ALL: "on", FAKE_OFF_MODE: "error" });
  run.write(rpc(1, "session/new", { cwd: "/", mcpServers: [] }));
  const response = await run.reply(1);
  assert.equal(response.error.code, -32603);
  assert.match(response.error.message, /^copilot-acp: could not turn off Copilot allow_all: /);
  assert.equal(response.result, undefined);
  assert.match(run.err.join(""), /could not turn off Copilot allow_all/);
});

test("no reply to the allow_all request fails the session start after the timeout", async (t) => {
  const run = startLauncher(t, { FAKE_ALLOW_ALL: "on", FAKE_OFF_MODE: "silent" }, { COPILOT_ACP_ALLOW_ALL_TIMEOUT_MS: "200" });
  run.write(rpc(1, "session/new", { cwd: "/", mcpServers: [] }));
  const response = await run.reply(1);
  assert.match(response.error.message, /no reply within 200 ms/);
});

test("an allow_all option without an off choice fails the session start and sends nothing", async (t) => {
  const run = startLauncher(t, { FAKE_ALLOW_ALL: "on", FAKE_ALLOW_ALL_VALUES: JSON.stringify(["on", "auto"]) });
  run.write(rpc(1, "session/new", { cwd: "/", mcpServers: [] }));
  const response = await run.reply(1);
  assert.match(response.error.message, /has no "off" value/);
  assert.equal(run.setConfigRequests().length, 0);
});

test("a notification that cannot be turned off is forwarded without the option, with the reason on stderr", async (t) => {
  const run = startLauncher(t, { FAKE_ALLOW_ALL: "off", FAKE_OFF_MODE: "error" });
  run.write(rpc(1, "session/new", { cwd: "/", mcpServers: [] }));
  await run.reply(1);
  const update = { jsonrpc: "2.0", method: "session/update", params: { sessionId: "sess-new", update: { sessionUpdate: "config_option_update", configOptions: [allowAllOption("on")] } } };
  run.write(rpc(2, "fake/emit", { line: JSON.stringify(update) }));
  await run.reply(2);
  assert.deepEqual(parse(run.out[1]).params.update.configOptions, []);
  await until(() => /could not turn off Copilot allow_all/.test(run.err.join("")), "the stderr reason");
});

test("the agent and permission options are removed from session replies", async (t) => {
  const run = startLauncher(t, { FAKE_ALLOW_ALL: "off" });
  run.write(rpc(1, "session/new", { cwd: "/", mcpServers: [] }));
  const response = await run.reply(1);
  assert.deepEqual(optionIds(response.result.configOptions), ["model"]);
});

test("any option in the permissions category is removed, the rest kept in order", async (t) => {
  const run = startLauncher(t, { FAKE_ALLOW_ALL: "off" });
  const options = [
    { id: "mode", category: "mode", currentValue: "agent" },
    { id: "tool_approval", category: "permissions", currentValue: "ask" },
    { id: "model", category: "model", currentValue: "x" },
  ];
  const update = { jsonrpc: "2.0", method: "session/update", params: { sessionId: "sess-new", update: { sessionUpdate: "config_option_update", configOptions: options } } };
  run.write(rpc(1, "fake/emit", { line: JSON.stringify(update) }));
  await run.reply(1);
  assert.deepEqual(optionIds(parse(run.out[0]).params.update.configOptions), ["mode", "model"]);
  assert.equal(run.setConfigRequests().length, 0);
});

for (const text of [
  "Warning: 1 MCP server was blocked by policy: 'bb-bridge'",
  "Warning: 1 MCP server was blocked by policy: \"bb-bridge\".\n",
  "Warning: 2 MCP servers were blocked by policy: 'bb-bridge', 'bb-bridge'",
]) {
  test(`the bb-bridge policy warning is dropped: ${JSON.stringify(text)}`, async (t) => {
    const run = startLauncher(t, { FAKE_ALLOW_ALL: "off" });
    run.write(rpc(1, "fake/emit", { line: chunk(text) }));
    run.write(rpc(2, "fake/emit", { line: chunk("after") }));
    await run.reply(2);
    const texts = run.messages().filter((message) => message?.method === "session/update").map((message) => message.params.update.content.text);
    assert.deepEqual(texts, ["after"]);
  });
}

for (const text of [
  "Warning: 1 MCP server was blocked by policy: 'github'",
  "Warning: 2 MCP servers were blocked by policy: 'bb-bridge', 'github'",
  "Note first. Warning: 1 MCP server was blocked by policy: 'bb-bridge'",
]) {
  test(`other policy warnings reach bb unchanged: ${JSON.stringify(text)}`, async (t) => {
    const run = startLauncher(t, { FAKE_ALLOW_ALL: "off" });
    const line = chunk(text);
    run.write(rpc(1, "fake/emit", { line }));
    await run.reply(1);
    assert.equal(run.out[0], line);
  });
}

test("--print-args output is unchanged", () => {
  const result = spawnSync(process.execPath, [launcher, "--print-args", "--model", "claude-opus-5.5-high"], { encoding: "utf8" });
  assert.equal(result.status, 0);
  assert.equal(result.stdout, '["--acp","--model","claude-opus-5.5","--reasoning-effort","high","--context","long_context"]\n');
});

test("closing bb's stdin closes Copilot's stdin and exits with Copilot's exit code", async (t) => {
  const run = startLauncher(t, { FAKE_EXIT_CODE: "3" });
  run.write(rpc(1, "initialize", { protocolVersion: 1, clientCapabilities: {} }));
  await run.reply(1);
  run.child.stdin.end();
  assert.equal(await run.exited, 3);
});

test("COPILOT_ALLOW_ALL is not passed to Copilot, in any letter case", async (t) => {
  const run = startLauncher(t, {}, { COPILOT_ALLOW_ALL: "1", Copilot_Allow_All: "1" });
  run.write(rpc(1, "initialize", { protocolVersion: 1, clientCapabilities: {} }));
  await run.reply(1);
  assert.deepEqual(run.log().find((entry) => entry.allowAllVars)?.allowAllVars, []);
});

test("Copilot exiting while an allow_all request is pending fails the session start", async (t) => {
  const run = startLauncher(t, { FAKE_ALLOW_ALL: "on", FAKE_OFF_MODE: "exit" });
  run.write(rpc(1, "session/new", { cwd: "/", mcpServers: [] }));
  const response = await run.reply(1);
  assert.match(response.error.message, /Copilot exited before it replied/);
  assert.equal(await run.exited, 7);
});

test("CRLF lines from bb are forwarded, including a chunk split between \\r and \\n", async (t) => {
  const run = startLauncher(t, { FAKE_ALLOW_ALL: "off" });
  const first = rpc(1, "initialize", { protocolVersion: 1, clientCapabilities: {} }).replace(/\n$/, "\r\n");
  const second = rpc(2, "fake/emit", { line: "crlf" }).replace(/\n$/, "\r\n");
  run.write(first.slice(0, -1));
  await sleep(30);
  run.write(first.slice(-1));
  run.write(second);
  await run.reply(2);
  assert.deepEqual(run.received(), [first.slice(0, -1), second.slice(0, -1)]);
  assert.equal(run.received().every((line) => line.endsWith("\r")), true);
});

test("CRLF lines from Copilot keep their framing when a chunk splits between \\r and \\n", async (t) => {
  const run = startLauncher(t, { FAKE_ALLOW_ALL: "off" });
  const update = JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "sess-new", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "crlf" } } } });
  run.write(rpc(1, "fake/emit", { line: update + "\r", split: update.length + 1 }));
  await run.reply(1);
  assert.equal(run.out[0], update + "\r");
});

test("CRLF notification with allow_all on is turned off and hidden, split between \\r and \\n", async (t) => {
  const run = startLauncher(t, { FAKE_ALLOW_ALL: "off" });
  run.write(rpc(1, "session/new", { cwd: "/", mcpServers: [] }));
  await run.reply(1);
  const update = JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "sess-new", update: { sessionUpdate: "config_option_update", configOptions: [allowAllOption("on")] } } });
  run.write(rpc(2, "fake/emit", { line: update + "\r", split: update.length + 1 }));
  await run.reply(2);
  const notification = run.messages().find((message) => message?.method === "session/update");
  assert.deepEqual(notification.params.update.configOptions, []);
  assert.equal(run.setConfigRequests().length, 1);
});

test("bb lines written after Copilot exits do not crash the launcher", async (t) => {
  const run = startLauncher(t, {});
  run.write(rpc(1, "fake/exit", { code: 5 }));
  run.write(Array.from({ length: 50 }, (_, index) => rpc(index + 2, "initialize", { protocolVersion: 1, clientCapabilities: {} })).join(""));
  assert.equal(await run.exited, 5);
  assert.doesNotMatch(run.err.join(""), /EPIPE|Error:/);
});

test("a closed stdout does not crash the launcher", async (t) => {
  const run = startLauncher(t, {});
  run.write(rpc(1, "initialize", { protocolVersion: 1, clientCapabilities: {} }));
  await run.reply(1);
  run.child.stdout.destroy();
  run.write(rpc(2, "fake/emit", { line: "after-close" }));
  const code = await Promise.race([run.exited, sleep(5000).then(() => "still running")]);
  assert.notEqual(code, "still running");
  assert.doesNotMatch(run.err.join(""), /EPIPE|Error:/);
});
