// Wispr Flow MCP client for the bb server: one OAuth sign-in, stored in the plugin's own directory.
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { auth, type OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import type {
  OAuthClientInformationMixed,
  OAuthClientMetadata,
  OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";

export const WISPR_MCP_URL = "https://api.wisprflow.ai/connect/mcp";
export const WISPR_SCOPE = "openid offline_access";
// Upper bound for one tool result handed to an agent. Transcripts can be long.
export const MAX_RESULT_CHARS = 200_000;

export type WisprTool = {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
};

type AuthState = {
  clientInformation?: OAuthClientInformationMixed;
  tokens?: OAuthTokens;
  codeVerifier?: string;
  state?: string;
  redirectUrl?: string;
  signedInAt?: string;
};

/** Thrown when Wispr needs a browser sign-in. */
export class NeedsLoginError extends Error {
  constructor() {
    super("Wispr Flow is not signed in on the bb server. Ask the user to run `bb wispr login`.");
  }
}

/** JSON files in the plugin directory, written atomically with mode 0600. */
export class Store {
  constructor(private readonly dir: string) {}

  private read<T>(name: string): T | undefined {
    const file = path.join(this.dir, name);
    if (!existsSync(file)) return undefined;
    try {
      return JSON.parse(readFileSync(file, "utf8")) as T;
    } catch {
      return undefined;
    }
  }

  private write(name: string, value: unknown): void {
    const file = path.join(this.dir, name);
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600 });
    renameSync(tmp, file);
  }

  auth(): AuthState {
    return this.read<AuthState>("auth.json") ?? {};
  }

  updateAuth(patch: Partial<AuthState>): void {
    this.write("auth.json", { ...this.auth(), ...patch });
  }

  tools(): WisprTool[] {
    return this.read<WisprTool[]>("tools.json") ?? [];
  }

  saveTools(tools: WisprTool[]): void {
    this.write("tools.json", tools);
  }
}

/**
 * The SDK's OAuth hooks, backed by Store. interactive: a login flow that captures the
 * authorization URL; otherwise a redirect means the sign-in is gone and calls fail with NeedsLoginError.
 */
export class StoreAuthProvider implements OAuthClientProvider {
  authorizationUrl: URL | null = null;

  constructor(
    private readonly store: Store,
    private readonly redirect: string,
    private readonly interactive: boolean,
  ) {}

  get redirectUrl(): string {
    return this.redirect;
  }

  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: "bb Wispr Flow",
      redirect_uris: [this.redirect],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      scope: WISPR_SCOPE,
    };
  }

  state(): string {
    const state = randomBytes(16).toString("base64url");
    this.store.updateAuth({ state });
    return state;
  }

  clientInformation(): OAuthClientInformationMixed | undefined {
    const { clientInformation, redirectUrl } = this.store.auth();
    // A client registered for another redirect URL cannot finish this flow: register again.
    return redirectUrl === this.redirect ? clientInformation : undefined;
  }

  saveClientInformation(clientInformation: OAuthClientInformationMixed): void {
    this.store.updateAuth({ clientInformation, redirectUrl: this.redirect });
  }

  tokens(): OAuthTokens | undefined {
    return this.store.auth().tokens;
  }

  saveTokens(tokens: OAuthTokens): void {
    this.store.updateAuth({ tokens, signedInAt: new Date().toISOString() });
  }

  redirectToAuthorization(url: URL): void {
    if (!this.interactive) throw new NeedsLoginError();
    this.authorizationUrl = url;
  }

  saveCodeVerifier(codeVerifier: string): void {
    this.store.updateAuth({ codeVerifier });
  }

  codeVerifier(): string {
    const { codeVerifier } = this.store.auth();
    if (!codeVerifier) throw new Error("No sign-in is in progress. Run `bb wispr login` first.");
    return codeVerifier;
  }

  invalidateCredentials(scope: "all" | "client" | "tokens" | "verifier" | "discovery"): void {
    if (scope === "all") this.store.updateAuth({ clientInformation: undefined, tokens: undefined, codeVerifier: undefined });
    else if (scope === "client") this.store.updateAuth({ clientInformation: undefined });
    else if (scope === "tokens") this.store.updateAuth({ tokens: undefined });
    else if (scope === "verifier") this.store.updateAuth({ codeVerifier: undefined });
  }
}

/** Starts a sign-in. Returns the URL the user opens, or null when the stored sign-in still works. */
export async function startLogin(store: Store, redirect: string, force: boolean): Promise<string | null> {
  if (force) store.updateAuth({ tokens: undefined, codeVerifier: undefined, state: undefined });
  const provider = new StoreAuthProvider(store, redirect, true);
  const result = await auth(provider, { serverUrl: WISPR_MCP_URL, scope: WISPR_SCOPE });
  if (result === "AUTHORIZED") return null;
  if (!provider.authorizationUrl) throw new Error("Wispr did not return an authorization URL.");
  return provider.authorizationUrl.toString();
}

/** Parses the code and state from a callback URL or query string. */
export function parseCallback(input: string): { code: string; state: string | null } {
  const trimmed = input.trim();
  const query = trimmed.includes("?") ? trimmed.slice(trimmed.indexOf("?") + 1) : trimmed;
  const params = new URLSearchParams(query);
  const error = params.get("error");
  if (error) throw new Error(`Wispr refused the sign-in: ${params.get("error_description") ?? error}`);
  const code = params.get("code");
  if (!code) throw new Error("The callback URL has no code parameter.");
  return { code, state: params.get("state") };
}

/** Finishes a sign-in with the code from the redirect. The state must match the one login sent. */
export async function finishLogin(store: Store, redirect: string, code: string, state: string | null): Promise<void> {
  const expected = store.auth().state;
  if (!expected || state !== expected) {
    throw new Error("The sign-in state does not match the last `bb wispr login`. Run it again and use the new link.");
  }
  const provider = new StoreAuthProvider(store, redirect, true);
  const result = await auth(provider, { serverUrl: WISPR_MCP_URL, authorizationCode: code, scope: WISPR_SCOPE });
  if (result !== "AUTHORIZED") throw new Error("Wispr did not issue tokens.");
  store.updateAuth({ state: undefined, codeVerifier: undefined });
}

/** One connected MCP client, reused across calls and rebuilt after a failure. */
export class WisprClient {
  private client: Promise<Client> | null = null;

  constructor(
    private readonly store: Store,
    private readonly redirect: () => string,
  ) {}

  private connect(): Promise<Client> {
    if (!this.store.auth().tokens) return Promise.reject(new NeedsLoginError());
    const client = new Client({ name: "bb-wispr-flow", version: "0.1.0" });
    const transport = new StreamableHTTPClientTransport(new URL(WISPR_MCP_URL), {
      authProvider: new StoreAuthProvider(this.store, this.redirect(), false),
    });
    return client.connect(transport).then(() => client);
  }

  private async run<T>(fn: (client: Client) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      this.client ??= this.connect();
      try {
        return await fn(await this.client);
      } catch (error) {
        const stale = this.client;
        this.client = null;
        await stale?.then((c) => c.close()).catch(() => {});
        if (attempt > 0 || isLoginError(error)) throw normalizeError(error);
      }
    }
  }

  async listTools(): Promise<WisprTool[]> {
    return this.run(async (client) => {
      const tools: WisprTool[] = [];
      let cursor: string | undefined;
      do {
        const page = await client.listTools(cursor ? { cursor } : undefined);
        for (const tool of page.tools) {
          tools.push({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema as Record<string, unknown> });
        }
        cursor = page.nextCursor;
      } while (cursor);
      return tools;
    });
  }

  async callTool(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<{ text: string; isError: boolean }> {
    return this.run(async (client) => {
      const result = await client.callTool({ name, arguments: args }, undefined, { signal, timeout: 300_000 });
      return { text: resultText(result), isError: result.isError === true };
    });
  }

  async close(): Promise<void> {
    const client = this.client;
    this.client = null;
    await client?.then((c) => c.close()).catch(() => {});
  }
}

function isLoginError(error: unknown): boolean {
  if (error instanceof NeedsLoginError) return true;
  const name = (error as { name?: string } | null)?.name ?? "";
  return name === "UnauthorizedError" || /unauthorized|invalid_grant/i.test(String((error as Error)?.message ?? ""));
}

function normalizeError(error: unknown): Error {
  if (isLoginError(error)) return new NeedsLoginError();
  return error instanceof Error ? error : new Error(String(error));
}

/** Flattens an MCP tool result to text, capped at MAX_RESULT_CHARS. */
export function resultText(result: { content?: unknown; structuredContent?: unknown; toolResult?: unknown }): string {
  const parts: string[] = [];
  for (const item of (Array.isArray(result.content) ? result.content : []) as Array<Record<string, unknown>>) {
    if (item.type === "text" && typeof item.text === "string") parts.push(item.text);
    else if (item.type === "resource" && item.resource && typeof (item.resource as { text?: unknown }).text === "string") {
      parts.push((item.resource as { text: string }).text);
    } else parts.push(JSON.stringify(item));
  }
  if (parts.length === 0 && result.structuredContent !== undefined) parts.push(JSON.stringify(result.structuredContent));
  if (parts.length === 0 && result.toolResult !== undefined) parts.push(JSON.stringify(result.toolResult));
  return truncate(parts.join("\n"));
}

export function truncate(text: string, max = MAX_RESULT_CHARS): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}\n\n[truncated: ${text.length - max} more characters. Narrow the request, for example with a smaller limit or a chunk index.]`;
}

/** The bb-bridge name for a Wispr tool. */
export function bridgeToolName(name: string): string {
  return `wispr_${name.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
}
