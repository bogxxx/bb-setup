// Google Workspace (Gmail, Calendar, Drive) for every bb thread and provider:
// one OAuth sign-in on the bb server, offered through bb-bridge tools and `bb google`.
import { readFileSync } from "node:fs";
import { PluginCliError, cliCommand, defineCli, type BbPluginApi } from "@get-bb/plugin-sdk";
import {
  GoogleClient,
  NeedsClientError,
  NeedsLoginError,
  Store,
  finishLogin,
  parseOAuthClientJson,
  startLogin,
  truncate,
} from "./lib/google";

const CALLBACK_PATH = "/oauth/callback";
// Default redirect URI for Google Desktop OAuth clients (accepted by Google without console changes).
const DESKTOP_REDIRECT = "http://127.0.0.1:8788/callback";

type ToolDef = {
  name: string;
  label: string;
  description: string;
  parameters: Record<string, unknown>;
  run: (client: GoogleClient, params: Record<string, unknown>, signal?: AbortSignal) => Promise<unknown>;
};

const ACCOUNT_PROP = {
  type: "string",
  description: "Google account email to use. Omit to use the default signed-in account.",
};

const TOOLS: ToolDef[] = [
  {
    name: "google_accounts",
    label: "Google accounts",
    description: "List signed-in Google accounts on the bb server and show which account is the default.",
    parameters: { type: "object", properties: {} },
    run: async (_client, _params) => null, // handled directly with store
  },
  {
    name: "google_gmail_search",
    label: "Gmail search",
    description:
      "Search Gmail messages using standard Gmail search syntax (e.g. `from:runar pitch`, `has:attachment`, `is:unread`, `newer_than:7d`). Returns message IDs, thread IDs, subjects, senders, dates, and snippets.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Gmail search query. Omit to list the most recent messages." },
        maxResults: { type: "integer", description: "Max messages to return (1-50, default 15)." },
        pageToken: { type: "string", description: "Pagination token from a previous search." },
        includeSpamTrash: { type: "boolean", description: "Include spam and trash (default false)." },
        account: ACCOUNT_PROP,
      },
    },
    run: (c, p, s) =>
      c.gmailSearch(
        {
          query: str(p.query),
          maxResults: num(p.maxResults),
          pageToken: str(p.pageToken),
          includeSpamTrash: bool(p.includeSpamTrash),
          account: str(p.account),
        },
        s,
      ),
  },
  {
    name: "google_gmail_get_thread",
    label: "Gmail thread",
    description:
      "Read a full Gmail conversation thread by threadId, including all messages, decoded text bodies, headers, and attachment metadata (filename, mimeType, size, attachmentId).",
    parameters: {
      type: "object",
      required: ["threadId"],
      properties: {
        threadId: { type: "string", description: "Gmail threadId from google_gmail_search." },
        account: ACCOUNT_PROP,
      },
    },
    run: (c, p, s) => c.gmailGetThread({ threadId: reqStr(p.threadId, "threadId"), account: str(p.account) }, s),
  },
  {
    name: "google_gmail_get_message",
    label: "Gmail message",
    description: "Read a single Gmail message by messageId with decoded body and attachment metadata.",
    parameters: {
      type: "object",
      required: ["messageId"],
      properties: {
        messageId: { type: "string", description: "Gmail messageId from google_gmail_search." },
        account: ACCOUNT_PROP,
      },
    },
    run: (c, p, s) => c.gmailGetMessage({ messageId: reqStr(p.messageId, "messageId"), account: str(p.account) }, s),
  },
  {
    name: "google_gmail_get_attachment",
    label: "Gmail attachment",
    description:
      "Download a Gmail attachment by messageId and attachmentId. Returns UTF-8 text for text files or base64 for binaries (PDF, images, Office docs). For large binary files, prefer CLI `bb google call google_gmail_get_attachment --args '...'` and pipe base64 to disk so raw base64 stays out of chat context.",
    parameters: {
      type: "object",
      required: ["messageId", "attachmentId"],
      properties: {
        messageId: { type: "string", description: "Gmail messageId containing the attachment." },
        attachmentId: { type: "string", description: "attachmentId from google_gmail_get_thread or google_gmail_get_message." },
        asBase64: { type: "boolean", description: "Force base64 output even for text files." },
        account: ACCOUNT_PROP,
      },
    },
    run: (c, p, s) =>
      c.gmailGetAttachment(
        {
          messageId: reqStr(p.messageId, "messageId"),
          attachmentId: reqStr(p.attachmentId, "attachmentId"),
          asBase64: bool(p.asBase64),
          account: str(p.account),
        },
        s,
      ),
  },
  {
    name: "google_gmail_create_draft",
    label: "Gmail draft",
    description: "Create a Gmail draft (does not send).",
    parameters: {
      type: "object",
      required: ["to", "subject", "body"],
      properties: {
        to: { type: "string", description: "Recipient email address(es), comma-separated." },
        subject: { type: "string", description: "Email subject." },
        body: { type: "string", description: "Plain-text email body." },
        cc: { type: "string", description: "Optional CC email address(es)." },
        bcc: { type: "string", description: "Optional BCC email address(es)." },
        threadId: { type: "string", description: "Optional Gmail threadId to attach this draft as a reply." },
        inReplyTo: { type: "string", description: "Optional Message-ID header of the message being replied to." },
        account: ACCOUNT_PROP,
      },
    },
    run: (c, p, s) =>
      c.gmailCreateDraft(
        {
          to: reqStr(p.to, "to"),
          subject: reqStr(p.subject, "subject"),
          body: reqStr(p.body, "body"),
          cc: str(p.cc),
          bcc: str(p.bcc),
          threadId: str(p.threadId),
          inReplyTo: str(p.inReplyTo),
          account: str(p.account),
        },
        s,
      ),
  },
  {
    name: "google_gmail_send",
    label: "Gmail send",
    description: "Send an email via Gmail. Always confirm recipients and content with the user before sending unless explicitly instructed to send directly.",
    parameters: {
      type: "object",
      required: ["to", "subject", "body"],
      properties: {
        to: { type: "string", description: "Recipient email address(es), comma-separated." },
        subject: { type: "string", description: "Email subject." },
        body: { type: "string", description: "Plain-text email body." },
        cc: { type: "string", description: "Optional CC email address(es)." },
        bcc: { type: "string", description: "Optional BCC email address(es)." },
        threadId: { type: "string", description: "Optional Gmail threadId when replying." },
        inReplyTo: { type: "string", description: "Optional Message-ID header of the message being replied to." },
        account: ACCOUNT_PROP,
      },
    },
    run: (c, p, s) =>
      c.gmailSend(
        {
          to: reqStr(p.to, "to"),
          subject: reqStr(p.subject, "subject"),
          body: reqStr(p.body, "body"),
          cc: str(p.cc),
          bcc: str(p.bcc),
          threadId: str(p.threadId),
          inReplyTo: str(p.inReplyTo),
          account: str(p.account),
        },
        s,
      ),
  },
  {
    name: "google_gmail_modify_labels",
    label: "Gmail labels",
    description: "Add or remove Gmail labels on a message or thread (e.g. remove UNREAD or INBOX to mark read/archive, add STARRED).",
    parameters: {
      type: "object",
      properties: {
        messageId: { type: "string", description: "Target messageId (mutually exclusive with threadId)." },
        threadId: { type: "string", description: "Target threadId (mutually exclusive with messageId)." },
        addLabelIds: { type: "array", items: { type: "string" }, description: "Label IDs to add." },
        removeLabelIds: { type: "array", items: { type: "string" }, description: "Label IDs to remove." },
        account: ACCOUNT_PROP,
      },
    },
    run: (c, p, s) =>
      c.gmailModifyLabels(
        {
          messageId: str(p.messageId),
          threadId: str(p.threadId),
          addLabelIds: strArr(p.addLabelIds),
          removeLabelIds: strArr(p.removeLabelIds),
          account: str(p.account),
        },
        s,
      ),
  },
  {
    name: "google_calendar_list_events",
    label: "Calendar events",
    description: "List or search Google Calendar events. Defaults to upcoming events from now on the primary calendar.",
    parameters: {
      type: "object",
      properties: {
        calendarId: { type: "string", description: "Calendar ID (default 'primary')." },
        timeMin: { type: "string", description: "Start of window in ISO 8601 (default now)." },
        timeMax: { type: "string", description: "End of window in ISO 8601." },
        query: { type: "string", description: "Free-text search query." },
        maxResults: { type: "integer", description: "Max events (1-100, default 25)." },
        account: ACCOUNT_PROP,
      },
    },
    run: (c, p, s) =>
      c.calendarListEvents(
        {
          calendarId: str(p.calendarId),
          timeMin: str(p.timeMin),
          timeMax: str(p.timeMax),
          query: str(p.query),
          maxResults: num(p.maxResults),
          account: str(p.account),
        },
        s,
      ),
  },
  {
    name: "google_calendar_create_event",
    label: "Calendar create",
    description: "Create a Google Calendar event.",
    parameters: {
      type: "object",
      required: ["summary", "start", "end"],
      properties: {
        calendarId: { type: "string", description: "Calendar ID (default 'primary')." },
        summary: { type: "string", description: "Event title." },
        start: { type: "string", description: "Start ISO datetime (e.g. 2026-12-30T10:00:00+01:00) or YYYY-MM-DD for all-day." },
        end: { type: "string", description: "End ISO datetime or YYYY-MM-DD." },
        timeZone: { type: "string", description: "Optional IANA timezone (e.g. Europe/Oslo)." },
        description: { type: "string", description: "Event description." },
        location: { type: "string", description: "Event location." },
        attendees: { type: "array", items: { type: "string" }, description: "Attendee email addresses." },
        account: ACCOUNT_PROP,
      },
    },
    run: (c, p, s) =>
      c.calendarCreateEvent(
        {
          calendarId: str(p.calendarId),
          summary: reqStr(p.summary, "summary"),
          start: reqStr(p.start, "start"),
          end: reqStr(p.end, "end"),
          timeZone: str(p.timeZone),
          description: str(p.description),
          location: str(p.location),
          attendees: strArr(p.attendees),
          account: str(p.account),
        },
        s,
      ),
  },
  {
    name: "google_calendar_update_event",
    label: "Calendar update",
    description: "Update fields on an existing Google Calendar event.",
    parameters: {
      type: "object",
      required: ["eventId"],
      properties: {
        calendarId: { type: "string", description: "Calendar ID (default 'primary')." },
        eventId: { type: "string", description: "Event ID to update." },
        summary: { type: "string" },
        start: { type: "string" },
        end: { type: "string" },
        timeZone: { type: "string" },
        description: { type: "string" },
        location: { type: "string" },
        attendees: { type: "array", items: { type: "string" } },
        account: ACCOUNT_PROP,
      },
    },
    run: (c, p, s) =>
      c.calendarUpdateEvent(
        {
          calendarId: str(p.calendarId),
          eventId: reqStr(p.eventId, "eventId"),
          summary: str(p.summary),
          start: str(p.start),
          end: str(p.end),
          timeZone: str(p.timeZone),
          description: str(p.description),
          location: str(p.location),
          attendees: p.attendees !== undefined ? strArr(p.attendees) : undefined,
          account: str(p.account),
        },
        s,
      ),
  },
  {
    name: "google_calendar_delete_event",
    label: "Calendar delete",
    description: "Delete a Google Calendar event by eventId.",
    parameters: {
      type: "object",
      required: ["eventId"],
      properties: {
        calendarId: { type: "string", description: "Calendar ID (default 'primary')." },
        eventId: { type: "string", description: "Event ID to delete." },
        account: ACCOUNT_PROP,
      },
    },
    run: (c, p, s) =>
      c.calendarDeleteEvent(
        {
          calendarId: str(p.calendarId),
          eventId: reqStr(p.eventId, "eventId"),
          account: str(p.account),
        },
        s,
      ),
  },
  {
    name: "google_drive_search",
    label: "Drive search",
    description: "Search Google Drive files and folders by keyword or raw Drive query (`q`).",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Keyword to search in file names and content." },
        rawQuery: { type: "string", description: "Optional raw Google Drive API `q` expression (overrides query)." },
        maxResults: { type: "integer", description: "Max files (1-100, default 20)." },
        pageToken: { type: "string" },
        account: ACCOUNT_PROP,
      },
    },
    run: (c, p, s) =>
      c.driveSearch(
        {
          query: str(p.query),
          rawQuery: str(p.rawQuery),
          maxResults: num(p.maxResults),
          pageToken: str(p.pageToken),
          account: str(p.account),
        },
        s,
      ),
  },
  {
    name: "google_drive_get_file",
    label: "Drive file",
    description:
      "Read a Google Drive file by fileId. Automatically exports Google Docs as text, Google Sheets as CSV, and Google Slides as text. Pass asBase64=true to fetch binary file bytes.",
    parameters: {
      type: "object",
      required: ["fileId"],
      properties: {
        fileId: { type: "string", description: "Google Drive fileId." },
        includeContent: { type: "boolean", description: "Include file content (default true)." },
        asBase64: { type: "boolean", description: "Return binary content as base64 (default false)." },
        account: ACCOUNT_PROP,
      },
    },
    run: (c, p, s) =>
      c.driveGetFile(
        {
          fileId: reqStr(p.fileId, "fileId"),
          includeContent: p.includeContent !== undefined ? Boolean(p.includeContent) : true,
          asBase64: bool(p.asBase64),
          account: str(p.account),
        },
        s,
      ),
  },
];

/** Tools that change mail or calendar. Bots of the Agents plugin may only read (setting `botsReadOnly`). */
const WRITE_TOOLS = new Set([
  "google_gmail_create_draft",
  "google_gmail_send",
  "google_gmail_modify_labels",
  "google_calendar_create_event",
  "google_calendar_update_event",
  "google_calendar_delete_event",
]);

export default async function plugin(bb: BbPluginApi) {
  const settings = bb.settings.define({
    useWebCallback: {
      type: "boolean",
      label: "Use BB server HTTPS callback",
      description:
        "Enable only if your Google OAuth client is a Web application with the BB server callback URL authorized. Leave off for standard Google Desktop OAuth clients (uses http://127.0.0.1:8788/callback + `bb google finish`).",
      default: false,
    },
    publicUrl: {
      type: "string",
      label: "Public bb URL",
      description: "Optional base URL of this bb server when useWebCallback is enabled. Empty uses BB_APP_URL.",
      default: "",
    },
    botsReadOnly: {
      type: "boolean",
      label: "Bots only read",
      description:
        "Refuse sending, drafts, label changes and calendar edits when a bot of the Agents plugin, or a thread it started, calls them. Your own threads keep every tool.",
      default: true,
    },
  });

  /** Throws when a bot's thread (or a child of one) calls a tool that writes. Fails closed. */
  const assertMayWrite = async (name: string, threadId: string | null | undefined): Promise<void> => {
    if (!WRITE_TOOLS.has(name) || !threadId || !(await settings.get()).botsReadOnly) return;
    let id: string | null = threadId;
    for (let depth = 0; id && depth < 10; depth++) {
      const thread = (await bb.sdk.threads.get({ threadId: id })) as {
        originPluginId?: string | null;
        parentThreadId?: string | null;
      };
      if (thread.originPluginId === "agents")
        throw new Error(`${name} is off for bots: they only read mail and calendar. Report the exact action you would have taken instead.`);
      id = thread.parentThreadId ?? null;
    }
  };

  const store = new Store(bb.storage.experimental_directory());
  const client = new GoogleClient(store);

  const computeRedirect = async (): Promise<string> => {
    const cfg = await settings.get();
    if (!cfg.useWebCallback) return DESKTOP_REDIRECT;
    const base = (cfg.publicUrl || bb.server.experimental_appUrl || "").replace(/\/+$/, "");
    return base ? `${base}/api/v1/plugins/${bb.pluginId}/http${CALLBACK_PATH}` : DESKTOP_REDIRECT;
  };

  const executeTool = async (name: string, params: Record<string, unknown>, signal?: AbortSignal, threadId?: string | null): Promise<string> => {
    const normalized = name.startsWith("google_") ? name : `google_${name}`;
    await assertMayWrite(normalized, threadId);
    if (normalized === "google_accounts") {
      const a = store.auth();
      return JSON.stringify(
        {
          defaultAccount: a.defaultAccount ?? null,
          accounts: Object.values(a.accounts).map((acc) => ({
            email: acc.email,
            signedInAt: acc.signedInAt,
            scope: acc.scope,
          })),
        },
        null,
        2,
      );
    }
    const def = TOOLS.find((t) => t.name === normalized);
    if (!def) {
      throw new Error(`Unknown Google tool: ${name}. Available: ${TOOLS.map((t) => t.name).join(", ")}`);
    }
    const result = await def.run(client, params, signal);
    return truncate(JSON.stringify(result, null, 2));
  };

  for (const tool of TOOLS) {
    bb.agents.registerTool({
      name: tool.name,
      description: `Google Workspace: ${tool.description}`,
      parameters: tool.parameters,
      presentation: { label: { pending: tool.label, completed: tool.label } },
      async execute(params, ctx) {
        try {
          const text = await executeTool(tool.name, (params ?? {}) as Record<string, unknown>, ctx.signal, ctx.threadId);
          return { content: [{ type: "text" as const, text }] };
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error);
          return { isError: true, content: [{ type: "text" as const, text: msg }] };
        }
      },
    });
  }

  bb.agents.contributeInstructions(() => {
    const a = store.auth();
    const emails = Object.keys(a.accounts);
    if (emails.length === 0) {
      return "Google Workspace (Gmail, Calendar, Drive) is available via the `google_*` bb-bridge tools and `bb google`, but no Google account is signed in yet on the bb server. Ask the user to run `bb google login`.";
    }
    return `Google Workspace (Gmail, Calendar, Drive, Docs, Sheets) is available across all providers and machines via bb-bridge tools named \`google_*\` (e.g. \`google_gmail_search\`, \`google_gmail_get_thread\`, \`google_gmail_get_attachment\`, \`google_calendar_list_events\`, \`google_drive_search\`, \`google_drive_get_file\`). Signed-in accounts on the bb server: ${emails.join(", ")} (default: ${a.defaultAccount ?? emails[0]}). Never open a browser to read Gmail/Calendar/Drive when these tools work. Where bb-bridge tools are missing (GitHub Copilot) or when saving binary attachments directly to disk, run \`bb google call <tool> --args '<json>'\`.`;
  });

  bb.http.route(
    "GET",
    CALLBACK_PATH,
    async (c) => {
      try {
        const account = await finishLogin(store, c.req.url);
        return c.html(
          page(
            "Google Workspace signed in",
            `Signed in as <b>${escapeHtml(account.email)}</b>. You can close this tab and use Gmail, Calendar, and Drive from any bb thread.`,
          ),
        );
      } catch (error) {
        return c.html(
          page("Google Workspace sign-in failed", escapeHtml(String((error as Error).message ?? error))),
          400,
        );
      }
    },
    { auth: "none" },
  );

  bb.cli.register(
    defineCli({
      name: "google",
      summary: "Google Workspace (Gmail, Calendar, Drive) on the bb server: sign in, manage accounts, call tools",
      commands: {
        status: cliCommand({
          summary: "Show OAuth client status and signed-in Google accounts",
          options: { json: { type: "boolean", description: "Emit JSON" } },
          async run(input) {
            const clientCfg = store.getOrBootstrapClient();
            const a = store.auth();
            const redirect = await computeRedirect();
            const info = {
              clientConfigured: Boolean(clientCfg),
              clientIdPrefix: clientCfg ? `${clientCfg.clientId.slice(0, 20)}...` : null,
              defaultAccount: a.defaultAccount ?? null,
              accounts: Object.values(a.accounts).map((acc) => ({
                email: acc.email,
                signedInAt: acc.signedInAt,
                scope: acc.scope,
              })),
              redirect,
              tools: TOOLS.map((t) => t.name),
            };
            if (input.options.json) return { exitCode: 0, stdout: JSON.stringify(info, null, 2) };
            return {
              exitCode: 0,
              stdout: [
                `OAuth client: ${info.clientConfigured ? `configured (${info.clientIdPrefix})` : "missing; run bb google set-client"}`,
                `Accounts: ${info.accounts.length ? info.accounts.map((x) => `${x.email}${x.email === info.defaultAccount ? " (default)" : ""}`).join(", ") : "none; run bb google login"}`,
                `Callback: ${info.redirect}`,
                `Tools: ${info.tools.length} registered`,
              ].join("\n"),
            };
          },
        }),
        "set-client": cliCommand({
          summary: "Store Google OAuth client credentials on the bb server (mode 0600)",
          options: {
            file: { type: "string", description: "Path to Google OAuth client_secret.json on the bb server" },
            "from-gog": { type: "boolean", description: "Import existing credentials.json from gogcli on the bb server" },
          },
          async run(input) {
            if (input.options["from-gog"]) {
              const clientCfg = store.getOrBootstrapClient();
              if (!clientCfg) {
                throw new PluginCliError("No gogcli credentials.json found on the bb server.", { code: "not_found" });
              }
              return { exitCode: 0, stdout: `Imported OAuth client (${clientCfg.clientId.slice(0, 20)}...) into bb server storage.` };
            }
            const filePath = str(input.options.file);
            if (!filePath) {
              throw new PluginCliError("Pass --from-gog or --file <server-path-to-client_secret.json>.", {
                code: "missing_args",
              });
            }
            const parsed = parseOAuthClientJson(readFileSync(filePath, "utf8"));
            store.updateAuth((s) => {
              s.client = parsed;
            });
            return { exitCode: 0, stdout: `Saved OAuth client (${parsed.clientId.slice(0, 20)}...) into bb server storage.` };
          },
        }),
        login: cliCommand({
          summary: "Start Google OAuth sign-in; prints the URL to open in any browser",
          options: {
            account: { type: "string", description: "Optional email hint (login_hint)" },
            readonly: { type: "boolean", description: "Request read-only scopes instead of full access" },
          },
          async run(input) {
            const redirect = await computeRedirect();
            try {
              const url = startLogin(store, redirect, {
                readonly: Boolean(input.options.readonly),
                loginHint: str(input.options.account),
              });
              const hint =
                redirect === DESKTOP_REDIRECT
                  ? `After clicking Allow, the browser redirects to ${DESKTOP_REDIRECT}?state=...&code=... (it will show "can't reach page" — that's expected). Copy that full URL from the address bar and run:\nbb google finish '<pasted-url>'`
                  : `After clicking Allow, the browser lands on ${redirect} and finishes automatically. If that page does not load, copy its URL and run:\nbb google finish '<pasted-url>'`;
              return { exitCode: 0, stdout: `Open this URL in your browser to sign in:\n${url}\n\n${hint}` };
            } catch (error) {
              if (error instanceof NeedsClientError) {
                throw new PluginCliError(error.message, { code: "needs_client" });
              }
              throw error;
            }
          },
        }),
        finish: cliCommand({
          summary: "Finish Google OAuth sign-in with the redirect URL from the browser",
          positionals: [{ name: "url", description: "The callback URL containing ?code=...", required: true }],
          async run(input) {
            const acc = await finishLogin(store, String(input.positionals.url));
            return {
              exitCode: 0,
              stdout: `Signed in as ${acc.email} (default: ${store.auth().defaultAccount}). All providers and machines can now access Gmail, Calendar, and Drive via bb.`,
            };
          },
        }),
        default: cliCommand({
          summary: "Set the default Google account",
          positionals: [{ name: "email", description: "Signed-in account email", required: true }],
          async run(input) {
            const email = String(input.positionals.email).trim().toLowerCase();
            const a = store.auth();
            if (!a.accounts[email]) {
              throw new PluginCliError(`Account ${email} is not signed in.`, { code: "not_found" });
            }
            store.updateAuth((s) => {
              s.defaultAccount = email;
            });
            return { exitCode: 0, stdout: `Default Google account set to ${email}.` };
          },
        }),
        logout: cliCommand({
          summary: "Remove a signed-in Google account from the bb server",
          positionals: [{ name: "email", description: "Signed-in account email", required: true }],
          async run(input) {
            const email = String(input.positionals.email).trim().toLowerCase();
            store.updateAuth((s) => {
              delete s.accounts[email];
              if (s.defaultAccount === email) {
                s.defaultAccount = Object.keys(s.accounts)[0];
              }
            });
            return { exitCode: 0, stdout: `Removed ${email} from bb server storage.` };
          },
        }),
        tools: cliCommand({
          summary: "List available Google Workspace tools",
          options: { json: { type: "boolean", description: "Emit JSON" } },
          async run(input) {
            const list = TOOLS.map((t) => ({ name: t.name, description: t.description, parameters: t.parameters }));
            if (input.options.json) return { exitCode: 0, stdout: JSON.stringify(list, null, 2) };
            return {
              exitCode: 0,
              stdout: TOOLS.map((t) => `${t.name}(${Object.keys(((t.parameters as { properties?: object }).properties) ?? {}).join(", ")})`).join("\n"),
            };
          },
        }),
        call: cliCommand({
          summary: "Call one Google Workspace tool (useful for GitHub Copilot or piping binary attachments to disk)",
          positionals: [{ name: "tool", description: "Tool name, with or without the google_ prefix", required: true }],
          options: { args: { type: "string", description: "Arguments as a JSON object" } },
          async run(input, ctx) {
            let args: Record<string, unknown> = {};
            if (input.options.args) {
              try {
                args = JSON.parse(String(input.options.args));
              } catch {
                throw new PluginCliError("--args is not valid JSON", { code: "invalid_args" });
              }
            }
            try {
              const out = await executeTool(String(input.positionals.tool), args, ctx.signal, ctx.threadId);
              return { exitCode: 0, stdout: out };
            } catch (error) {
              if (error instanceof NeedsLoginError) {
                throw new PluginCliError(error.message, { code: "not_signed_in", hint: "bb google login" });
              }
              if (error instanceof NeedsClientError) {
                throw new PluginCliError(error.message, { code: "needs_client" });
              }
              throw new PluginCliError(error instanceof Error ? error.message : String(error), { code: "call_failed" });
            }
          },
        }),
      },
    }),
  );
}

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.length > 0 ? v : undefined;
}
function reqStr(v: unknown, field: string): string {
  if (typeof v !== "string" || !v.trim()) throw new Error(`Missing required string argument: ${field}`);
  return v.trim();
}
function num(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}
function bool(v: unknown): boolean | undefined {
  return typeof v === "boolean" ? v : undefined;
}
function strArr(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  return v.filter((x): x is string => typeof x === "string" && x.length > 0);
}
function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
}
function page(title: string, body: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title></head><body style="font-family:sans-serif;max-width:40em;margin:4em auto"><h1>${escapeHtml(title)}</h1><p>${body}</p></body></html>`;
}
