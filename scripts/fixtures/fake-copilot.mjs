#!/usr/bin/env node
// Stand-in for `copilot --acp`, used by scripts/test_copilot_acp.mjs through COPILOT_BIN.
// Every received line and every written line goes to FAKE_LOG as JSON, so tests can check the exact bytes.
//   FAKE_ALLOW_ALL          initial allow_all value (default "on")
//   FAKE_ALLOW_ALL_VALUES   JSON list of allow_all choices (default off, auto, on)
//   FAKE_AFTER_NEW          JSON list of raw lines written right after the session/new reply
//   FAKE_OFF_MODE           how set_config_option for allow_all is answered: ok (default), error, silent, exit
//   FAKE_OFF_DELAY_MS       delay before answering an allow_all set_config_option
//   FAKE_EXIT_CODE          exit code when stdin closes (default 0)
//   FAKE_OMIT_AGENT         leave the agent option out of configOptions
// fake/emit {line, split?} writes the raw line, so a test can send any notification through the launcher.
// fake/exit {code} exits at once without replying.
import { appendFileSync } from "node:fs";

const env = process.env;
const logFile = env.FAKE_LOG;
const record = (entry) => {
  if (logFile) appendFileSync(logFile, JSON.stringify(entry) + "\n");
};
const write = (line) => {
  record({ out: line });
  process.stdout.write(line + "\n");
};
const reply = (id, result) => write(JSON.stringify({ jsonrpc: "2.0", id, result }));
const replyError = (id, message) => write(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32603, message } }));
const jsonEnv = (name, fallback) => JSON.parse(env[name] ?? JSON.stringify(fallback));

const allowValues = jsonEnv("FAKE_ALLOW_ALL_VALUES", ["off", "auto", "on"]);
const afterNew = jsonEnv("FAKE_AFTER_NEW", []);
const offMode = env.FAKE_OFF_MODE ?? "ok";
const offDelay = Number(env.FAKE_OFF_DELAY_MS ?? 0);
let allowAll = env.FAKE_ALLOW_ALL ?? "on";

const configOptions = () => [
  { id: "model", category: "model", name: "Model", type: "select", currentValue: "claude-opus-5.5", options: [{ value: "claude-opus-5.5", name: "Claude Opus 5.5" }] },
  ...(env.FAKE_OMIT_AGENT ? [] : [{ id: "agent", category: "_agent", name: "Agent", type: "select", currentValue: "worker", options: [{ value: "worker", name: "Worker" }] }]),
  { id: "allow_all", category: "permissions", name: "Allow all", type: "select", currentValue: allowAll, options: allowValues.map((value) => ({ value, name: value })) },
];

function handle(line) {
  record({ in: line });
  const message = JSON.parse(line);
  switch (message.method) {
    case "initialize":
      return reply(message.id, { protocolVersion: 1, agentCapabilities: {}, authMethods: [] });
    case "session/new":
      reply(message.id, { sessionId: "sess-new", configOptions: configOptions() });
      for (const extra of afterNew) write(extra);
      return;
    case "session/load":
    case "session/resume":
    case "session/fork":
      return reply(message.id, { configOptions: configOptions() });
    case "session/set_config_option": {
      if (message.params.configId !== "allow_all") return reply(message.id, { configOptions: configOptions() });
      if (offMode === "silent") return;
      if (offMode === "exit") process.exit(7);
      if (offMode === "error") return replyError(message.id, "refused");
      setTimeout(() => {
        allowAll = message.params.value;
        reply(message.id, { configOptions: configOptions() });
      }, offDelay);
      return;
    }
    case "fake/emit": {
      // With split, the line is written in two chunks 30 ms apart, so a test can cut it anywhere.
      const { line, split } = message.params;
      if (split === undefined) {
        write(line);
        return reply(message.id, null);
      }
      process.stdout.write(line.slice(0, split));
      setTimeout(() => {
        record({ out: line });
        process.stdout.write(line.slice(split) + "\n");
        reply(message.id, null);
      }, 30);
      return;
    }
    case "fake/exit":
      process.exit(Number(message.params?.code ?? 0));
    default:
      if (message.id !== undefined) reply(message.id, null);
  }
}

record({ allowAllVars: Object.keys(env).filter((key) => /^copilot_allow_all$/i.test(key)) });
let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let index;
  while ((index = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, index);
    buffer = buffer.slice(index + 1);
    handle(line);
  }
});
process.stdin.on("end", () => process.exit(Number(env.FAKE_EXIT_CODE ?? 0)));
