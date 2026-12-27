// Google Workspace OAuth2 store and REST API client for the bb server.
// Zero external dependencies: uses Node 22+ built-in fetch and fs, storing tokens atomically (mode 0600).
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export const MAX_RESULT_CHARS = 200_000;
export const MAX_ATTACHMENT_BYTES = 12 * 1024 * 1024; // 12 MB raw (~16 MB base64)

const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GOOGLE_USERINFO_URL = "https://www.googleapis.com/oauth2/v2/userinfo";
const GMAIL_API = "https://gmail.googleapis.com/gmail/v1/users/me";
const CALENDAR_API = "https://www.googleapis.com/calendar/v3";
const DRIVE_API = "https://www.googleapis.com/drive/v3";

export const FULL_SCOPES = [
  "openid",
  "email",
  "profile",
  "https://www.googleapis.com/auth/gmail.modify",
  "https://www.googleapis.com/auth/gmail.send",
  "https://www.googleapis.com/auth/calendar",
  "https://www.googleapis.com/auth/drive",
];

export const READONLY_SCOPES = [
  "openid",
  "email",
  "profile",
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/calendar.readonly",
  "https://www.googleapis.com/auth/drive.readonly",
];

export type OAuthClientConfig = {
  clientId: string;
  clientSecret: string;
  projectId?: string;
};

export type AccountTokens = {
  email: string;
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  scope: string;
  signedInAt: string;
};

type PendingLogin = {
  state: string;
  redirectUri: string;
  scopes: string[];
  createdAt: number;
  loginHint?: string;
};

export type AuthState = {
  client?: OAuthClientConfig;
  defaultAccount?: string;
  accounts: Record<string, AccountTokens>;
  pending?: PendingLogin;
};

export class NeedsClientError extends Error {
  constructor() {
    super(
      "Google OAuth client is not configured on the bb server. Run `bb google set-client --from-gog` or `bb google set-client --file <path>`.",
    );
  }
}

export class NeedsLoginError extends Error {
  constructor(account?: string) {
    const suffix = account ? ` for ${account}` : "";
    super(`Google Workspace is not signed in${suffix} on the bb server. Ask the user to run \`bb google login\`.`);
  }
}

/** Parse either Google's Desktop/Web JSON ({installed/web}) or flat {client_id, client_secret}. */
export function parseOAuthClientJson(raw: string): OAuthClientConfig {
  const parsed = JSON.parse(raw) as Record<string, unknown>;
  const inner = (parsed.installed ?? parsed.web ?? parsed) as Record<string, unknown>;
  const clientId = typeof inner.client_id === "string" ? inner.client_id.trim() : "";
  const clientSecret = typeof inner.client_secret === "string" ? inner.client_secret.trim() : "";
  const projectId = typeof inner.project_id === "string" ? inner.project_id.trim() : undefined;
  if (!clientId || !clientSecret) {
    throw new Error("OAuth client JSON must contain client_id and client_secret");
  }
  return { clientId, clientSecret, projectId };
}

/** Atomic mode-0600 JSON store in the plugin's bb storage directory. */
export class Store {
  private readonly dir: string;
  constructor(dir: string) {
    this.dir = dir;
  }

  private ensureDir(): void {
    if (!existsSync(this.dir)) mkdirSync(this.dir, { recursive: true, mode: 0o700 });
  }

  auth(): AuthState {
    const file = path.join(this.dir, "auth.json");
    if (!existsSync(file)) return { accounts: {} };
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<AuthState>;
      return {
        client: parsed.client,
        defaultAccount: parsed.defaultAccount,
        accounts: parsed.accounts ?? {},
        pending: parsed.pending,
      };
    } catch {
      return { accounts: {} };
    }
  }

  saveAuth(state: AuthState): void {
    this.ensureDir();
    const file = path.join(this.dir, "auth.json");
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
    renameSync(tmp, file);
  }

  updateAuth(mutator: (state: AuthState) => void): AuthState {
    const state = this.auth();
    mutator(state);
    this.saveAuth(state);
    return state;
  }

  /** Try loading client credentials from store, or bootstrap once from ~/.config/gogcli/credentials.json if present. */
  getOrBootstrapClient(): OAuthClientConfig | undefined {
    const state = this.auth();
    if (state.client) return state.client;
    const candidates = [
      path.join(os.homedir(), ".config", "gogcli", "credentials.json"),
      path.join(os.homedir(), "Library", "Application Support", "gogcli", "credentials.json"),
    ];
    for (const candidate of candidates) {
      if (!existsSync(candidate)) continue;
      try {
        const client = parseOAuthClientJson(readFileSync(candidate, "utf8"));
        this.updateAuth((s) => {
          s.client = client;
        });
        return client;
      } catch {
        // ignore unreadable candidate
      }
    }
    return undefined;
  }
}

export function startLogin(
  store: Store,
  redirectUri: string,
  options: { readonly?: boolean; loginHint?: string } = {},
): string {
  const client = store.getOrBootstrapClient();
  if (!client) throw new NeedsClientError();

  const state = randomBytes(18).toString("base64url");
  const scopes = options.readonly ? READONLY_SCOPES : FULL_SCOPES;

  store.updateAuth((s) => {
    s.pending = {
      state,
      redirectUri,
      scopes,
      createdAt: Date.now(),
      loginHint: options.loginHint,
    };
  });

  const url = new URL(GOOGLE_AUTH_URL);
  url.searchParams.set("client_id", client.clientId);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", scopes.join(" "));
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("prompt", "consent");
  url.searchParams.set("include_granted_scopes", "true");
  url.searchParams.set("state", state);
  if (options.loginHint) url.searchParams.set("login_hint", options.loginHint);
  return url.toString();
}

export function parseCallback(input: string): { code: string; state?: string } {
  const trimmed = input.trim();
  let params: URLSearchParams;
  if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
    params = new URL(trimmed).searchParams;
  } else {
    params = new URLSearchParams(trimmed.startsWith("?") ? trimmed.slice(1) : trimmed);
  }
  const error = params.get("error");
  if (error) {
    const desc = params.get("error_description");
    throw new Error(`Google OAuth error: ${error}${desc ? ` (${desc})` : ""}`);
  }
  const code = params.get("code");
  if (!code) throw new Error("Callback URL does not contain an OAuth `code` parameter.");
  return { code, state: params.get("state") ?? undefined };
}

export async function finishLogin(store: Store, callbackInput: string): Promise<AccountTokens> {
  const state = store.auth();
  const client = state.client ?? store.getOrBootstrapClient();
  if (!client) throw new NeedsClientError();
  const pending = state.pending;
  if (!pending) {
    throw new Error("No pending Google sign-in found. Run `bb google login` first.");
  }
  const { code, state: returnedState } = parseCallback(callbackInput);
  if (returnedState && returnedState !== pending.state) {
    throw new Error("OAuth state mismatch. Run `bb google login` again and use the newest URL.");
  }

  const body = new URLSearchParams({
    code,
    client_id: client.clientId,
    client_secret: client.clientSecret,
    redirect_uri: pending.redirectUri,
    grant_type: "authorization_code",
  });

  const tokenRes = await fetch(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  const tokenJson = (await tokenRes.json()) as Record<string, unknown>;
  if (!tokenRes.ok || typeof tokenJson.access_token !== "string") {
    throw new Error(`Token exchange failed (${tokenRes.status}): ${JSON.stringify(tokenJson)}`);
  }

  const accessToken = tokenJson.access_token;
  const refreshToken = typeof tokenJson.refresh_token === "string" ? tokenJson.refresh_token : "";
  const expiresIn = typeof tokenJson.expires_in === "number" ? tokenJson.expires_in : 3600;
  const scope = typeof tokenJson.scope === "string" ? tokenJson.scope : pending.scopes.join(" ");

  const userRes = await fetch(GOOGLE_USERINFO_URL, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const userJson = (await userRes.json()) as Record<string, unknown>;
  const email = typeof userJson.email === "string" ? userJson.email.toLowerCase() : "";
  if (!email) {
    throw new Error(`Could not determine Google account email from userinfo (${userRes.status}).`);
  }

  const existing = state.accounts[email];
  const finalRefresh = refreshToken || existing?.refreshToken || "";
  if (!finalRefresh) {
    throw new Error(
      "Google did not return a refresh_token. Revoke previous access or retry `bb google login` with consent.",
    );
  }

  const accountTokens: AccountTokens = {
    email,
    accessToken,
    refreshToken: finalRefresh,
    expiresAt: Date.now() + expiresIn * 1000,
    scope,
    signedInAt: new Date().toISOString(),
  };

  store.updateAuth((s) => {
    s.accounts[email] = accountTokens;
    if (!s.defaultAccount) s.defaultAccount = email;
    delete s.pending;
  });

  return accountTokens;
}

export class GoogleClient {
  private refreshLocks = new Map<string, Promise<string>>();
  private readonly store: Store;

  constructor(store: Store) {
    this.store = store;
  }

  resolveAccount(account?: string): string {
    const state = this.store.auth();
    const accounts = Object.keys(state.accounts);
    if (accounts.length === 0) throw new NeedsLoginError(account);
    if (account) {
      const normalized = account.trim().toLowerCase();
      if (state.accounts[normalized]) return normalized;
      throw new NeedsLoginError(normalized);
    }
    if (state.defaultAccount && state.accounts[state.defaultAccount]) {
      return state.defaultAccount;
    }
    return accounts[0];
  }

  async getAccessToken(account?: string): Promise<{ email: string; token: string }> {
    const email = this.resolveAccount(account);
    const state = this.store.auth();
    const record = state.accounts[email];
    if (!record) throw new NeedsLoginError(email);

    if (record.accessToken && record.expiresAt > Date.now() + 60_000) {
      return { email, token: record.accessToken };
    }

    let pending = this.refreshLocks.get(email);
    if (!pending) {
      pending = this.refreshToken(email).finally(() => {
        this.refreshLocks.delete(email);
      });
      this.refreshLocks.set(email, pending);
    }
    const token = await pending;
    return { email, token };
  }

  private async refreshToken(email: string): Promise<string> {
    const state = this.store.auth();
    const client = state.client ?? this.store.getOrBootstrapClient();
    const record = state.accounts[email];
    if (!client) throw new NeedsClientError();
    if (!record?.refreshToken) throw new NeedsLoginError(email);

    const body = new URLSearchParams({
      client_id: client.clientId,
      client_secret: client.clientSecret,
      refresh_token: record.refreshToken,
      grant_type: "refresh_token",
    });

    const res = await fetch(GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    });
    const json = (await res.json()) as Record<string, unknown>;
    if (!res.ok || typeof json.access_token !== "string") {
      if (json.error === "invalid_grant") {
        throw new NeedsLoginError(email);
      }
      throw new Error(`Google token refresh failed (${res.status}): ${JSON.stringify(json)}`);
    }

    const accessToken = json.access_token;
    const expiresIn = typeof json.expires_in === "number" ? json.expires_in : 3600;
    const rotatedRefresh = typeof json.refresh_token === "string" ? json.refresh_token : undefined;

    this.store.updateAuth((s) => {
      const cur = s.accounts[email];
      if (!cur) return;
      cur.accessToken = accessToken;
      cur.expiresAt = Date.now() + expiresIn * 1000;
      if (rotatedRefresh) cur.refreshToken = rotatedRefresh;
    });

    return accessToken;
  }

  async requestJson<T = unknown>(
    url: string,
    options: {
      account?: string;
      method?: string;
      body?: unknown;
      headers?: Record<string, string>;
      signal?: AbortSignal;
    } = {},
  ): Promise<T> {
    const { token } = await this.getAccessToken(options.account);
    const headers: Record<string, string> = {
      Authorization: `Bearer ${token}`,
      ...(options.body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(options.headers ?? {}),
    };
    const res = await fetch(url, {
      method: options.method ?? "GET",
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: options.signal,
    });
    const text = await res.text();
    if (!res.ok) {
      throw new Error(`Google API ${res.status} (${options.method ?? "GET"} ${url}): ${text.slice(0, 1000)}`);
    }
    return text ? (JSON.parse(text) as T) : ({} as T);
  }

  async requestBuffer(
    url: string,
    options: { account?: string; signal?: AbortSignal } = {},
  ): Promise<{ buffer: Buffer; contentType: string }> {
    const { token } = await this.getAccessToken(options.account);
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
      signal: options.signal,
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Google API ${res.status} (GET ${url}): ${text.slice(0, 1000)}`);
    }
    const buf = Buffer.from(await res.arrayBuffer());
    return { buffer: buf, contentType: res.headers.get("content-type") ?? "application/octet-stream" };
  }

  // -------------------- GMAIL --------------------

  async gmailSearch(
    params: { query?: string; maxResults?: number; pageToken?: string; includeSpamTrash?: boolean; account?: string },
    signal?: AbortSignal,
  ) {
    const maxResults = clampInt(params.maxResults, 15, 1, 50);
    const listUrl = new URL(`${GMAIL_API}/messages`);
    if (params.query) listUrl.searchParams.set("q", params.query);
    listUrl.searchParams.set("maxResults", String(maxResults));
    if (params.pageToken) listUrl.searchParams.set("pageToken", params.pageToken);
    if (params.includeSpamTrash) listUrl.searchParams.set("includeSpamTrash", "true");

    const list = await this.requestJson<{
      messages?: Array<{ id: string; threadId: string }>;
      nextPageToken?: string;
      resultSizeEstimate?: number;
    }>(listUrl.toString(), { account: params.account, signal });

    const ids = list.messages ?? [];
    const items = await mapLimit(ids, 8, async (m) => {
      const msgUrl = new URL(`${GMAIL_API}/messages/${encodeURIComponent(m.id)}`);
      msgUrl.searchParams.set("format", "metadata");
      for (const h of ["From", "To", "Cc", "Subject", "Date"]) {
        msgUrl.searchParams.append("metadataHeaders", h);
      }
      const meta = await this.requestJson<GmailMessageRaw>(msgUrl.toString(), { account: params.account, signal });
      return summarizeMessage(meta);
    });

    return {
      account: this.resolveAccount(params.account),
      resultSizeEstimate: list.resultSizeEstimate ?? items.length,
      nextPageToken: list.nextPageToken ?? null,
      messages: items,
    };
  }

  async gmailGetThread(params: { threadId: string; account?: string }, signal?: AbortSignal) {
    const url = `${GMAIL_API}/threads/${encodeURIComponent(params.threadId)}?format=full`;
    const thread = await this.requestJson<{ id: string; messages?: GmailMessageRaw[] }>(url, {
      account: params.account,
      signal,
    });
    return {
      account: this.resolveAccount(params.account),
      threadId: thread.id,
      messageCount: thread.messages?.length ?? 0,
      messages: (thread.messages ?? []).map(decodeFullMessage),
    };
  }

  async gmailGetMessage(params: { messageId: string; account?: string }, signal?: AbortSignal) {
    const url = `${GMAIL_API}/messages/${encodeURIComponent(params.messageId)}?format=full`;
    const msg = await this.requestJson<GmailMessageRaw>(url, { account: params.account, signal });
    return {
      account: this.resolveAccount(params.account),
      ...decodeFullMessage(msg),
    };
  }

  async gmailGetAttachment(
    params: { messageId: string; attachmentId: string; asBase64?: boolean; account?: string },
    signal?: AbortSignal,
  ) {
    const msgMeta = await this.gmailGetMessage({ messageId: params.messageId, account: params.account }, signal);
    const meta = msgMeta.attachments.find((a) => a.attachmentId === params.attachmentId);
    const url = `${GMAIL_API}/messages/${encodeURIComponent(params.messageId)}/attachments/${encodeURIComponent(params.attachmentId)}`;
    const res = await this.requestJson<{ size?: number; data?: string }>(url, { account: params.account, signal });
    const rawBuf = res.data ? decodeBase64Url(res.data) : Buffer.alloc(0);
    if (rawBuf.length > MAX_ATTACHMENT_BYTES) {
      throw new Error(`Attachment is ${(rawBuf.length / (1024 * 1024)).toFixed(1)} MB, exceeding the 12 MB limit.`);
    }
    const mimeType = meta?.mimeType ?? "application/octet-stream";
    const isText = !params.asBase64 && isTextMime(mimeType);
    return {
      account: this.resolveAccount(params.account),
      messageId: params.messageId,
      attachmentId: params.attachmentId,
      filename: meta?.filename ?? "attachment",
      mimeType,
      size: rawBuf.length,
      encoding: isText ? "utf8" : "base64",
      content: isText ? rawBuf.toString("utf8") : rawBuf.toString("base64"),
    };
  }

  async gmailCreateDraft(
    params: {
      to: string;
      subject: string;
      body: string;
      cc?: string;
      bcc?: string;
      threadId?: string;
      inReplyTo?: string;
      account?: string;
    },
    signal?: AbortSignal,
  ) {
    const raw = buildRawEmail(params);
    const payload: Record<string, unknown> = { message: { raw, ...(params.threadId ? { threadId: params.threadId } : {}) } };
    const created = await this.requestJson<{ id: string; message?: { id: string; threadId: string } }>(
      `${GMAIL_API}/drafts`,
      { method: "POST", body: payload, account: params.account, signal },
    );
    return {
      account: this.resolveAccount(params.account),
      draftId: created.id,
      messageId: created.message?.id ?? null,
      threadId: created.message?.threadId ?? null,
    };
  }

  async gmailSend(
    params: {
      to: string;
      subject: string;
      body: string;
      cc?: string;
      bcc?: string;
      threadId?: string;
      inReplyTo?: string;
      account?: string;
    },
    signal?: AbortSignal,
  ) {
    const raw = buildRawEmail(params);
    const payload: Record<string, unknown> = { raw, ...(params.threadId ? { threadId: params.threadId } : {}) };
    const sent = await this.requestJson<{ id: string; threadId: string; labelIds?: string[] }>(
      `${GMAIL_API}/messages/send`,
      { method: "POST", body: payload, account: params.account, signal },
    );
    return {
      account: this.resolveAccount(params.account),
      messageId: sent.id,
      threadId: sent.threadId,
      labelIds: sent.labelIds ?? [],
    };
  }

  async gmailModifyLabels(
    params: {
      messageId?: string;
      threadId?: string;
      addLabelIds?: string[];
      removeLabelIds?: string[];
      account?: string;
    },
    signal?: AbortSignal,
  ) {
    if (!params.messageId && !params.threadId) {
      throw new Error("Provide either messageId or threadId.");
    }
    const url = params.threadId
      ? `${GMAIL_API}/threads/${encodeURIComponent(params.threadId)}/modify`
      : `${GMAIL_API}/messages/${encodeURIComponent(params.messageId!)}/modify`;
    const res = await this.requestJson<Record<string, unknown>>(url, {
      method: "POST",
      body: {
        addLabelIds: params.addLabelIds ?? [],
        removeLabelIds: params.removeLabelIds ?? [],
      },
      account: params.account,
      signal,
    });
    return { account: this.resolveAccount(params.account), result: res };
  }

  // -------------------- CALENDAR --------------------

  async calendarListEvents(
    params: {
      calendarId?: string;
      timeMin?: string;
      timeMax?: string;
      query?: string;
      maxResults?: number;
      account?: string;
    },
    signal?: AbortSignal,
  ) {
    const calId = params.calendarId || "primary";
    const url = new URL(`${CALENDAR_API}/calendars/${encodeURIComponent(calId)}/events`);
    url.searchParams.set("singleEvents", "true");
    url.searchParams.set("orderBy", "startTime");
    url.searchParams.set("maxResults", String(clampInt(params.maxResults, 25, 1, 100)));
    url.searchParams.set("timeMin", params.timeMin || new Date().toISOString());
    if (params.timeMax) url.searchParams.set("timeMax", params.timeMax);
    if (params.query) url.searchParams.set("q", params.query);

    const data = await this.requestJson<{
      summary?: string;
      timeZone?: string;
      items?: Array<Record<string, unknown>>;
    }>(url.toString(), { account: params.account, signal });

    return {
      account: this.resolveAccount(params.account),
      calendar: data.summary ?? calId,
      timeZone: data.timeZone ?? null,
      events: (data.items ?? []).map((e) => ({
        id: e.id,
        summary: e.summary ?? "(No title)",
        status: e.status,
        start: e.start,
        end: e.end,
        location: e.location ?? null,
        description: typeof e.description === "string" ? e.description.slice(0, 1500) : null,
        htmlLink: e.htmlLink ?? null,
        hangoutLink: e.hangoutLink ?? null,
        attendees: Array.isArray(e.attendees)
          ? (e.attendees as Array<Record<string, unknown>>).map((a) => ({
              email: a.email,
              displayName: a.displayName ?? null,
              responseStatus: a.responseStatus ?? null,
            }))
          : [],
      })),
    };
  }

  async calendarCreateEvent(
    params: {
      calendarId?: string;
      summary: string;
      start: string;
      end: string;
      timeZone?: string;
      description?: string;
      location?: string;
      attendees?: string[];
      account?: string;
    },
    signal?: AbortSignal,
  ) {
    const calId = params.calendarId || "primary";
    const body = {
      summary: params.summary,
      description: params.description,
      location: params.location,
      start: toCalendarTime(params.start, params.timeZone),
      end: toCalendarTime(params.end, params.timeZone),
      ...(params.attendees?.length ? { attendees: params.attendees.map((email) => ({ email })) } : {}),
    };
    const created = await this.requestJson<Record<string, unknown>>(
      `${CALENDAR_API}/calendars/${encodeURIComponent(calId)}/events`,
      { method: "POST", body, account: params.account, signal },
    );
    return {
      account: this.resolveAccount(params.account),
      id: created.id,
      summary: created.summary,
      start: created.start,
      end: created.end,
      htmlLink: created.htmlLink ?? null,
    };
  }

  async calendarUpdateEvent(
    params: {
      calendarId?: string;
      eventId: string;
      summary?: string;
      start?: string;
      end?: string;
      timeZone?: string;
      description?: string;
      location?: string;
      attendees?: string[];
      account?: string;
    },
    signal?: AbortSignal,
  ) {
    const calId = params.calendarId || "primary";
    const patch: Record<string, unknown> = {};
    if (params.summary !== undefined) patch.summary = params.summary;
    if (params.description !== undefined) patch.description = params.description;
    if (params.location !== undefined) patch.location = params.location;
    if (params.start !== undefined) patch.start = toCalendarTime(params.start, params.timeZone);
    if (params.end !== undefined) patch.end = toCalendarTime(params.end, params.timeZone);
    if (params.attendees !== undefined) patch.attendees = params.attendees.map((email) => ({ email }));

    const updated = await this.requestJson<Record<string, unknown>>(
      `${CALENDAR_API}/calendars/${encodeURIComponent(calId)}/events/${encodeURIComponent(params.eventId)}`,
      { method: "PATCH", body: patch, account: params.account, signal },
    );
    return {
      account: this.resolveAccount(params.account),
      id: updated.id,
      summary: updated.summary,
      start: updated.start,
      end: updated.end,
      htmlLink: updated.htmlLink ?? null,
    };
  }

  async calendarDeleteEvent(params: { calendarId?: string; eventId: string; account?: string }, signal?: AbortSignal) {
    const calId = params.calendarId || "primary";
    await this.requestJson(
      `${CALENDAR_API}/calendars/${encodeURIComponent(calId)}/events/${encodeURIComponent(params.eventId)}`,
      { method: "DELETE", account: params.account, signal },
    );
    return { account: this.resolveAccount(params.account), deleted: true, eventId: params.eventId };
  }

  // -------------------- DRIVE / DOCS / SHEETS --------------------

  async driveSearch(
    params: { query?: string; rawQuery?: string; maxResults?: number; pageToken?: string; account?: string },
    signal?: AbortSignal,
  ) {
    const url = new URL(`${DRIVE_API}/files`);
    url.searchParams.set("pageSize", String(clampInt(params.maxResults, 20, 1, 100)));
    url.searchParams.set(
      "fields",
      "nextPageToken,files(id,name,mimeType,modifiedTime,size,webViewLink,owners(displayName,emailAddress))",
    );
    url.searchParams.set("orderBy", "modifiedTime desc");
    if (params.pageToken) url.searchParams.set("pageToken", params.pageToken);

    let q = "trashed = false";
    if (params.rawQuery) {
      q = params.rawQuery;
    } else if (params.query) {
      const escaped = params.query.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
      q = `trashed = false and (name contains '${escaped}' or fullText contains '${escaped}')`;
    }
    url.searchParams.set("q", q);

    const data = await this.requestJson<{ nextPageToken?: string; files?: Array<Record<string, unknown>> }>(
      url.toString(),
      { account: params.account, signal },
    );
    return {
      account: this.resolveAccount(params.account),
      nextPageToken: data.nextPageToken ?? null,
      files: data.files ?? [],
    };
  }

  async driveGetFile(
    params: { fileId: string; includeContent?: boolean; asBase64?: boolean; account?: string },
    signal?: AbortSignal,
  ) {
    const metaUrl = new URL(`${DRIVE_API}/files/${encodeURIComponent(params.fileId)}`);
    metaUrl.searchParams.set("fields", "id,name,mimeType,modifiedTime,size,webViewLink,description");
    const meta = await this.requestJson<{
      id: string;
      name: string;
      mimeType: string;
      modifiedTime?: string;
      size?: string;
      webViewLink?: string;
      description?: string;
    }>(metaUrl.toString(), { account: params.account, signal });

    if (params.includeContent === false) {
      return { account: this.resolveAccount(params.account), file: meta };
    }

    const exportMime = googleWorkspaceExportMime(meta.mimeType);
    if (exportMime) {
      const exportUrl = `${DRIVE_API}/files/${encodeURIComponent(params.fileId)}/export?mimeType=${encodeURIComponent(exportMime)}`;
      const { buffer } = await this.requestBuffer(exportUrl, { account: params.account, signal });
      return {
        account: this.resolveAccount(params.account),
        file: meta,
        exportedMimeType: exportMime,
        encoding: "utf8",
        content: buffer.toString("utf8"),
      };
    }

    const sizeNum = meta.size ? Number(meta.size) : 0;
    if (sizeNum > MAX_ATTACHMENT_BYTES) {
      return {
        account: this.resolveAccount(params.account),
        file: meta,
        note: `File is ${(sizeNum / (1024 * 1024)).toFixed(1)} MB (>12 MB limit); metadata only.`,
      };
    }

    if (!params.asBase64 && !isTextMime(meta.mimeType)) {
      return {
        account: this.resolveAccount(params.account),
        file: meta,
        note: "Binary file; pass asBase64=true (or use `bb google download-file`) to download bytes.",
      };
    }

    const mediaUrl = `${DRIVE_API}/files/${encodeURIComponent(params.fileId)}?alt=media`;
    const { buffer } = await this.requestBuffer(mediaUrl, { account: params.account, signal });
    const isText = !params.asBase64 && isTextMime(meta.mimeType);
    return {
      account: this.resolveAccount(params.account),
      file: meta,
      size: buffer.length,
      encoding: isText ? "utf8" : "base64",
      content: isText ? buffer.toString("utf8") : buffer.toString("base64"),
    };
  }
}

// -------------------- HELPERS --------------------

type GmailHeader = { name: string; value: string };
type GmailPart = {
  partId?: string;
  mimeType?: string;
  filename?: string;
  headers?: GmailHeader[];
  body?: { attachmentId?: string; size?: number; data?: string };
  parts?: GmailPart[];
};
type GmailMessageRaw = {
  id: string;
  threadId: string;
  labelIds?: string[];
  snippet?: string;
  internalDate?: string;
  payload?: GmailPart;
};

function getHeader(headers: GmailHeader[] | undefined, name: string): string {
  if (!headers) return "";
  const lower = name.toLowerCase();
  return headers.find((h) => h.name.toLowerCase() === lower)?.value ?? "";
}

function summarizeMessage(msg: GmailMessageRaw) {
  const headers = msg.payload?.headers;
  return {
    id: msg.id,
    threadId: msg.threadId,
    date: getHeader(headers, "Date"),
    from: getHeader(headers, "From"),
    to: getHeader(headers, "To"),
    subject: getHeader(headers, "Subject"),
    snippet: msg.snippet ?? "",
    labelIds: msg.labelIds ?? [],
  };
}

export function decodeBase64Url(data: string): Buffer {
  const norm = data.replace(/-/g, "+").replace(/_/g, "/");
  const pad = norm.length % 4 === 0 ? "" : "=".repeat(4 - (norm.length % 4));
  return Buffer.from(norm + pad, "base64");
}

function stripHtml(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function decodeFullMessage(msg: GmailMessageRaw) {
  const headers = msg.payload?.headers;
  const plainParts: string[] = [];
  const htmlParts: string[] = [];
  const attachments: Array<{ filename: string; mimeType: string; size: number; attachmentId: string }> = [];

  const walk = (part: GmailPart | undefined) => {
    if (!part) return;
    const mime = (part.mimeType ?? "").toLowerCase();
    if (part.body?.attachmentId) {
      attachments.push({
        filename: part.filename || "attachment",
        mimeType: part.mimeType || "application/octet-stream",
        size: part.body.size ?? 0,
        attachmentId: part.body.attachmentId,
      });
    } else if (part.body?.data) {
      const text = decodeBase64Url(part.body.data).toString("utf8");
      if (mime === "text/plain") plainParts.push(text);
      else if (mime === "text/html") htmlParts.push(text);
    }
    if (part.parts) {
      for (const child of part.parts) walk(child);
    }
  };
  walk(msg.payload);

  const body = plainParts.length > 0 ? plainParts.join("\n\n").trim() : stripHtml(htmlParts.join("\n\n"));

  return {
    id: msg.id,
    threadId: msg.threadId,
    date: getHeader(headers, "Date"),
    from: getHeader(headers, "From"),
    to: getHeader(headers, "To"),
    cc: getHeader(headers, "Cc") || undefined,
    subject: getHeader(headers, "Subject"),
    messageIdHeader: getHeader(headers, "Message-ID") || undefined,
    labelIds: msg.labelIds ?? [],
    body,
    attachments,
  };
}

function buildRawEmail(params: {
  to: string;
  subject: string;
  body: string;
  cc?: string;
  bcc?: string;
  inReplyTo?: string;
}): string {
  const encodedSubject = /[^\x20-\x7E]/.test(params.subject)
    ? `=?UTF-8?B?${Buffer.from(params.subject, "utf8").toString("base64")}?=`
    : params.subject;
  const lines = [
    `To: ${params.to}`,
    ...(params.cc ? [`Cc: ${params.cc}`] : []),
    ...(params.bcc ? [`Bcc: ${params.bcc}`] : []),
    `Subject: ${encodedSubject}`,
    ...(params.inReplyTo ? [`In-Reply-To: ${params.inReplyTo}`, `References: ${params.inReplyTo}`] : []),
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=UTF-8",
    "",
    params.body,
  ];
  return Buffer.from(lines.join("\r\n"), "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function toCalendarTime(isoOrDate: string, timeZone?: string): Record<string, string> {
  if (/^\d{4}-\d{2}-\d{2}$/.test(isoOrDate.trim())) {
    return { date: isoOrDate.trim() };
  }
  return { dateTime: isoOrDate.trim(), ...(timeZone ? { timeZone } : {}) };
}

function googleWorkspaceExportMime(mimeType: string): string | null {
  switch (mimeType) {
    case "application/vnd.google-apps.document":
      return "text/plain";
    case "application/vnd.google-apps.spreadsheet":
      return "text/csv";
    case "application/vnd.google-apps.presentation":
      return "text/plain";
    default:
      return null;
  }
}

function isTextMime(mimeType: string): boolean {
  const m = mimeType.toLowerCase();
  return (
    m.startsWith("text/") ||
    m.includes("json") ||
    m.includes("xml") ||
    m.includes("csv") ||
    m.includes("yaml") ||
    m.includes("markdown")
  );
}

function clampInt(val: unknown, fallback: number, min: number, max: number): number {
  const n = typeof val === "number" && Number.isFinite(val) ? Math.floor(val) : fallback;
  return Math.max(min, Math.min(max, n));
}

async function mapLimit<T, R>(items: T[], concurrency: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (next < items.length) {
      const idx = next++;
      results[idx] = await fn(items[idx]);
    }
  });
  await Promise.all(workers);
  return results;
}

export function truncate(text: string, max = MAX_RESULT_CHARS): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}\n\n[Truncated at ${max} chars of ${text.length}]`;
}
