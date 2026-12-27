---
name: google-workspace
description: Access Gmail, Google Calendar, and Google Drive/Docs/Sheets from any bb thread, machine, and provider via the server-side `google_*` bb-bridge tools or `bb google`. Use whenever the user asks about emails, attachments, calendar events, or Drive files—never fall back to browser automation when this plugin is signed in.
---

# Google Workspace in bb

The `google-workspace` plugin holds Google OAuth tokens centrally on the bb server (`oracle` or whichever server hosts bb) and exposes every tool to every thread, machine, and provider (Antigravity/Gemini, Claude Code, Codex, Grok Build, Copilot) even when the user's laptop is powered off.

## Tools (`bb-bridge`)

- **Accounts:** `google_accounts`
- **Gmail:** `google_gmail_search`, `google_gmail_get_thread`, `google_gmail_get_message`, `google_gmail_get_attachment`, `google_gmail_create_draft`, `google_gmail_send`, `google_gmail_modify_labels`
- **Calendar:** `google_calendar_list_events`, `google_calendar_create_event`, `google_calendar_update_event`, `google_calendar_delete_event`
- **Drive / Docs / Sheets:** `google_drive_search`, `google_drive_get_file`

Pass `account` (e.g. `krechko.bogdan@gmail.com`) only when overriding the default account.

## Downloading binary attachments to disk (PDFs, images, Office files)

To save a Gmail PDF/image attachment directly to the local workspace without dumping base64 into chat context, use the CLI:

```sh
bb google call google_gmail_get_attachment --args '{"messageId":"<id>","attachmentId":"<attId>","asBase64":true}' | node -e '
const fs = require("node:fs");
const d = JSON.parse(fs.readFileSync(0, "utf8"));
fs.writeFileSync(process.argv[1], Buffer.from(d.content, "base64"));
console.log("Saved", d.filename, d.size, "bytes");
' ./attachment.pdf
```

## CLI & Sign-in

- Where bb-bridge tools are unavailable (GitHub Copilot), run `bb google call <tool> --args '<json>'`.
- Check status: `bb google status`
- First-time sign-in or adding another account:
  1. Ensure OAuth client is stored: `bb google set-client --from-gog` (or `--file <path-on-server>`).
  2. Run `bb google login` (optionally `--account <email>` or `--readonly`), give the user the printed URL.
  3. After the user approves and copies the redirect URL (`http://127.0.0.1:8788/callback?code=...`), run `bb google finish '<url>'`.
- Always confirm with the user before calling `google_gmail_send` or `google_calendar_delete_event` unless explicitly asked to send/delete directly.
