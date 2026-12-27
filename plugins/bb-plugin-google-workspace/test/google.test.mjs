import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  Store,
  decodeBase64Url,
  decodeFullMessage,
  parseCallback,
  parseOAuthClientJson,
  startLogin,
} from "../lib/google.ts";

test("parseOAuthClientJson supports installed, web, and flat formats", () => {
  const flat = parseOAuthClientJson(JSON.stringify({ client_id: "id1", client_secret: "sec1" }));
  assert.deepEqual(flat, { clientId: "id1", clientSecret: "sec1", projectId: undefined });

  const installed = parseOAuthClientJson(
    JSON.stringify({ installed: { client_id: "id2", client_secret: "sec2", project_id: "p2" } }),
  );
  assert.deepEqual(installed, { clientId: "id2", clientSecret: "sec2", projectId: "p2" });
});

test("parseCallback parses full URL and query string and surfaces OAuth errors", () => {
  assert.deepEqual(parseCallback("http://127.0.0.1:8788/callback?state=abc&code=xyz"), {
    code: "xyz",
    state: "abc",
  });
  assert.deepEqual(parseCallback("?code=onlycode"), { code: "onlycode", state: undefined });
  assert.throws(() => parseCallback("http://127.0.0.1:8788/callback?error=access_denied"), /access_denied/);
});

test("startLogin persists state and builds offline consent URL", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bb-google-test-"));
  try {
    const store = new Store(dir);
    store.updateAuth((s) => {
      s.client = { clientId: "cid-123", clientSecret: "csec-456" };
    });
    const url = new URL(startLogin(store, "http://127.0.0.1:8788/callback", { loginHint: "a@b.com" }));
    assert.equal(url.searchParams.get("client_id"), "cid-123");
    assert.equal(url.searchParams.get("access_type"), "offline");
    assert.equal(url.searchParams.get("prompt"), "consent");
    assert.equal(url.searchParams.get("login_hint"), "a@b.com");
    assert.equal(url.searchParams.get("state"), store.auth().pending?.state);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("decodeFullMessage extracts plain text body and attachments", () => {
  const b64 = (s) => Buffer.from(s, "utf8").toString("base64url");
  const decoded = decodeFullMessage({
    id: "m1",
    threadId: "t1",
    payload: {
      mimeType: "multipart/mixed",
      headers: [
        { name: "From", value: "Runar <runar@revia.no>" },
        { name: "Subject", value: "Tilbud fra Revia" },
      ],
      parts: [
        { mimeType: "text/plain", body: { data: b64("Hei Bohdan!") } },
        {
          mimeType: "application/pdf",
          filename: "deck.pdf",
          body: { attachmentId: "att_1", size: 12345 },
        },
      ],
    },
  });
  assert.equal(decoded.from, "Runar <runar@revia.no>");
  assert.equal(decoded.body, "Hei Bohdan!");
  assert.equal(decoded.attachments.length, 1);
  assert.equal(decoded.attachments[0].filename, "deck.pdf");
  assert.equal(decodeBase64Url(b64("hello")).toString("utf8"), "hello");
});
