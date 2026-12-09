import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import plugin from "../server";
import {
  MAX_RESULT_CHARS,
  Store,
  StoreAuthProvider,
  bridgeToolName,
  finishLogin,
  parseCallback,
  resultText,
} from "../lib/wispr";

const tmp = () => mkdtempSync(path.join(tmpdir(), "wispr-"));

describe("callback parsing", () => {
  test("reads code and state from a full URL or a bare query", () => {
    expect(parseCallback("http://127.0.0.1:8787/callback?code=abc&state=s1&iss=x")).toEqual({ code: "abc", state: "s1" });
    expect(parseCallback("code=abc&state=s1")).toEqual({ code: "abc", state: "s1" });
  });
  test("an OAuth error or a missing code is an error", () => {
    expect(() => parseCallback("http://x/cb?error=access_denied")).toThrow(/refused/);
    expect(() => parseCallback("http://x/cb?state=s1")).toThrow(/no code/);
  });
});

describe("sign-in state", () => {
  test("a code with another login's state is refused before any network call", async () => {
    const store = new Store(tmp());
    store.updateAuth({ state: "expected", codeVerifier: "v" });
    await expect(finishLogin(store, "http://r", "code", "other")).rejects.toThrow(/does not match/);
    await expect(finishLogin(store, "http://r", "code", null)).rejects.toThrow(/does not match/);
  });
  test("a client registered for another redirect URL is registered again", () => {
    const store = new Store(tmp());
    store.updateAuth({ clientInformation: { client_id: "c1" }, redirectUrl: "http://old" });
    expect(new StoreAuthProvider(store, "http://old", true).clientInformation()).toEqual({ client_id: "c1" });
    expect(new StoreAuthProvider(store, "http://new", true).clientInformation()).toBeUndefined();
  });
  test("a non-interactive call that needs a browser fails with the login hint", () => {
    const provider = new StoreAuthProvider(new Store(tmp()), "http://r", false);
    expect(() => provider.redirectToAuthorization(new URL("https://auth"))).toThrow(/bb wispr login/);
  });
});

describe("results", () => {
  test("text parts are joined and long output is capped", () => {
    expect(resultText({ content: [{ type: "text", text: "a" }, { type: "text", text: "b" }] })).toBe("a\nb");
    expect(resultText({ content: [], structuredContent: { x: 1 } })).toBe('{"x":1}');
    const long = resultText({ content: [{ type: "text", text: "x".repeat(MAX_RESULT_CHARS + 10) }] });
    expect(long.length).toBeLessThan(MAX_RESULT_CHARS + 200);
    expect(long).toContain("[truncated: 10 more characters");
  });
  test("bridge names are prefixed and sanitized", () => {
    expect(bridgeToolName("search_meetings")).toBe("wispr_search_meetings");
    expect(bridgeToolName("a.b")).toBe("wispr_a_b");
  });
});

describe("plugin load", () => {
  test("registers one bb-bridge tool per snapshot tool without signing in", async () => {
    const { bb, harness } = createFakePluginHost({ pluginId: "wispr-flow" });
    const dir = bb.storage.experimental_directory();
    writeFileSync(
      path.join(dir, "tools.json"),
      JSON.stringify([
        { name: "search_meetings", description: "Search", inputSchema: { type: "object", properties: { query: { type: "string" } } } },
        { name: "get_meeting", inputSchema: { type: "object", properties: {} } },
      ]),
    );
    await plugin(bb);
    expect(harness.registrations.agentTools.map((t) => t.name)).toEqual(["wispr_search_meetings", "wispr_get_meeting"]);
    const status = await harness.behavior.runCli(["status", "--json"]);
    expect(JSON.parse(status.stdout)).toMatchObject({ signedIn: false, registeredTools: 2 });
  });

  test("a tool call without a sign-in tells the agent to ask for bb wispr login", async () => {
    const { bb, harness } = createFakePluginHost({ pluginId: "wispr-flow" });
    writeFileSync(path.join(bb.storage.experimental_directory(), "tools.json"), JSON.stringify([{ name: "list_folders", inputSchema: { type: "object" } }]));
    await plugin(bb);
    const result = await harness.behavior.runCli(["call", "wispr_list_folders"]);
    expect(result.exitCode).not.toBe(0);
    expect(result.stdout + result.stderr).toContain("bb wispr login");
    const tool = (await harness.behavior.callAgentTool("wispr_list_folders", {})) as { isError?: boolean; content: Array<{ text: string }> };
    expect(tool.isError).toBe(true);
    expect(tool.content[0].text).toContain("bb wispr login");
  });
});
