// Wispr Flow for every bb thread: one MCP sign-in on the bb server, offered through bb-bridge.
import { PluginCliError, cliCommand, defineCli, type BbPluginApi } from "@get-bb/plugin-sdk";
import {
  NeedsLoginError,
  Store,
  WisprClient,
  bridgeToolName,
  finishLogin,
  parseCallback,
  startLogin,
  truncate,
  type WisprTool,
} from "./lib/wispr";

const CALLBACK_PATH = "/oauth/callback";
// Used when the server has no public URL: the browser fails to load it, and the user pastes it into `bb wispr finish`.
const FALLBACK_REDIRECT = "http://127.0.0.1:8787/callback";
const LIVE_LIST_TIMEOUT_MS = 10_000;

export default async function plugin(bb: BbPluginApi) {
  const settings = bb.settings.define({
    publicUrl: {
      type: "string",
      label: "Public bb URL",
      description: "Base URL of this bb server as the browser sees it, for the sign-in callback. Empty uses BB_APP_URL.",
      default: "",
    },
  });
  const store = new Store(bb.storage.experimental_directory());
  let redirect = FALLBACK_REDIRECT;
  const computeRedirect = async () => {
    const base = ((await settings.get()).publicUrl || bb.server.experimental_appUrl || "").replace(/\/+$/, "");
    redirect = base ? `${base}/api/v1/plugins/${bb.pluginId}/http${CALLBACK_PATH}` : FALLBACK_REDIRECT;
  };
  await computeRedirect();
  settings.onChange(() => void computeRedirect());
  const wispr = new WisprClient(store, () => redirect, (message) => bb.log.warn(message));

  // Tools are registered once per load from the snapshot that login and `bb wispr refresh` write.
  // The load itself makes no network call.
  const tools = store.tools();
  registerTools(bb, wispr, tools);

  bb.agents.contributeInstructions(() =>
    tools.length === 0
      ? null
      : "Wispr Flow (meetings, transcripts, notes) is available as the bb-bridge tools named wispr_<tool>, for example wispr_search_meetings. They share one sign-in on the bb server; do not configure a separate wispr-flow MCP server. Where bb-bridge tools are missing (GitHub Copilot), run `bb wispr call <tool> --args '<json>'`. If a call says Wispr is not signed in, ask the user to run `bb wispr login`.",
  );

  const finish = async (callback: string) => {
    const { code, state } = parseCallback(callback);
    await finishLogin(store, redirect, code, state);
    const live = await wispr.listTools();
    store.saveTools(live);
    return live.length;
  };

  bb.http.route(
    "GET",
    CALLBACK_PATH,
    async (c) => {
      try {
        const count = await finish(c.req.url);
        return c.html(page("Wispr Flow is signed in", `${count} tools are available. Run <code>bb plugin reload ${bb.pluginId}</code> if the tool list changed, then start a new thread.`));
      } catch (error) {
        return c.html(page("Wispr Flow sign-in failed", escapeHtml(String((error as Error).message ?? error))), 400);
      }
    },
    // The browser arrives from Wispr's redirect with no bb token. finishLogin accepts only the state of the pending login.
    { auth: "none" },
  );

  bb.cli.register(
    defineCli({
      name: "wispr",
      summary: "Wispr Flow MCP on the bb server: sign in, list tools, call a tool",
      commands: {
        status: cliCommand({
          summary: "Show the sign-in and the tools offered to threads",
          options: { json: { type: "boolean", description: "Emit JSON" } },
          async run(input) {
            const a = store.auth();
            const info = {
              signedIn: Boolean(a.tokens),
              signedInAt: a.signedInAt ?? null,
              redirect,
              registeredTools: tools.length,
              snapshotTools: store.tools().length,
            };
            if (input.options.json) return { exitCode: 0, stdout: JSON.stringify(info) };
            return {
              exitCode: 0,
              stdout: [
                `Signed in: ${info.signedIn ? `yes (${info.signedInAt ?? "unknown time"})` : "no; run bb wispr login"}`,
                `Callback: ${redirect}`,
                `Tools offered to threads: ${info.registeredTools} (snapshot ${info.snapshotTools}; reload the plugin after a change)`,
              ].join("\n"),
            };
          },
        }),
        login: cliCommand({
          summary: "Start a browser sign-in; prints the link to open",
          options: { force: { type: "boolean", description: "Sign in again even if the stored sign-in works" } },
          async run(input) {
            const url = await startLogin(store, redirect, Boolean(input.options.force));
            if (!url) return { exitCode: 0, stdout: "Already signed in. Use --force to sign in again." };
            const manual =
              redirect === FALLBACK_REDIRECT
                ? `After signing in, the browser fails to load ${FALLBACK_REDIRECT}?code=... Copy that whole URL and run: bb wispr finish '<url>'`
                : `After signing in, the browser lands on ${redirect} and the sign-in finishes there. If that page does not load, copy its URL and run: bb wispr finish '<url>'`;
            return { exitCode: 0, stdout: `Open this link and sign in to Wispr Flow:\n${url}\n\n${manual}` };
          },
        }),
        finish: cliCommand({
          summary: "Finish a sign-in with the callback URL from the browser",
          positionals: [{ name: "url", description: "The callback URL (or its query string)", required: true }],
          async run(input) {
            const count = await finish(String(input.positionals.url));
            return { exitCode: 0, stdout: `Signed in. ${count} tools. Run bb plugin reload ${bb.pluginId} if this is the first sign-in or the list changed.` };
          },
        }),
        refresh: cliCommand({
          summary: "Fetch Wispr's tool list into the snapshot threads get after a plugin reload",
          async run() {
            const live = await cliCall(() => withTimeout(wispr.listTools(), LIVE_LIST_TIMEOUT_MS * 3));
            store.saveTools(live);
            return { exitCode: 0, stdout: `${live.length} tools saved. Run bb plugin reload ${bb.pluginId} to offer them to new threads.` };
          },
        }),
        tools: cliCommand({
          summary: "List Wispr's tools live, with their arguments",
          options: { json: { type: "boolean", description: "Emit JSON" } },
          async run(input) {
            const live = await cliCall(() => wispr.listTools());
            if (input.options.json) return { exitCode: 0, stdout: truncate(JSON.stringify(live)) };
            return { exitCode: 0, stdout: live.map((t) => `${t.name}(${Object.keys((t.inputSchema.properties ?? {}) as object).join(", ")})`).join("\n") };
          },
        }),
        call: cliCommand({
          summary: "Call one Wispr tool, for agents without bb-bridge tools",
          positionals: [{ name: "tool", description: "Tool name, with or without the wispr_ prefix", required: true }],
          options: { args: { type: "string", description: "Arguments as a JSON object" } },
          async run(input, ctx) {
            const name = String(input.positionals.tool).replace(/^wispr_/, "");
            let args: Record<string, unknown> = {};
            if (input.options.args) {
              try {
                args = JSON.parse(String(input.options.args));
              } catch {
                throw new PluginCliError("--args is not valid JSON", { code: "invalid_args" });
              }
            }
            const result = await cliCall(() => wispr.callTool(name, args, ctx.signal));
            return { exitCode: result.isError ? 1 : 0, stdout: result.text };
          },
        }),
      },
    }),
  );
}

function registerTools(bb: BbPluginApi, wispr: WisprClient, tools: WisprTool[]) {
  for (const tool of tools) {
    bb.agents.registerTool({
      name: bridgeToolName(tool.name),
      description: `Wispr Flow: ${tool.description ?? tool.name}`.slice(0, 4000),
      parameters: { type: "object", ...tool.inputSchema },
      presentation: { label: { pending: `Wispr: ${tool.name}`, completed: `Wispr: ${tool.name}` } },
      async execute(params, ctx) {
        try {
          const result = await wispr.callTool(tool.name, (params ?? {}) as Record<string, unknown>, ctx.signal);
          return { ...(result.isError ? { isError: true } : {}), content: [{ type: "text" as const, text: result.text }] };
        } catch (error) {
          const text = error instanceof NeedsLoginError ? error.message : `Wispr Flow call failed: ${String((error as Error).message ?? error)}`;
          return { isError: true, content: [{ type: "text" as const, text }] };
        }
      },
    });
  }
}

async function cliCall<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof NeedsLoginError) throw new PluginCliError(error.message, { code: "not_signed_in", hint: "bb wispr login" });
    throw error;
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms);
    promise.then(
      (value) => (clearTimeout(timer), resolve(value)),
      (error) => (clearTimeout(timer), reject(error)),
    );
  });
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
}

function page(title: string, body: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title></head><body style="font-family:sans-serif;max-width:40em;margin:4em auto"><h1>${escapeHtml(title)}</h1><p>${body}</p></body></html>`;
}
