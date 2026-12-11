---
name: copilot-troubleshoot
description: >-
  Troubleshoot and fix GitHub Copilot in bb on macOS (Windows equivalents noted). Use when Copilot threads fail, the model picker shows "Could not load model(s) for GitHub Copilot", the copilot CLI is missing or broken, copilot-acp is missing or dangling, a preToolUse hook fails closed with exit 127 so every tool is denied, a Copilot agent pin is unavailable and falls back to another model, or attachments fail with "Refusing to fetch project attachment over insecure server URL: http://…" because the bb server URL is plain HTTP.
---

# Troubleshoot GitHub Copilot in bb

Work through the checks in order. Each check is independent, but a later failure can be a symptom of an earlier one. Start with the read-only script, which prints PASS or FAIL for checks 1 to 5 and writes nothing:

```sh
sh ~/src/bb-setup/skills/copilot-troubleshoot/scripts/check.sh
```

Run it from the bb-setup repo path or the linked skill path (`~/.bb/skills/copilot-troubleshoot/scripts/check.sh`). It exits 1 when any check fails. Use the sections below for the detail behind each FAIL. The script does not run the Copilot CLI with a prompt, so it makes no model calls.

## Rules

- Never run `gh auth switch`. The active gh account `bohdan-krechko-akerbp` is the Copilot seat. The `bogxxx` account is used only for the bb-setup repo, through `gh auth token --user bogxxx`.
- Do not run `~/src/ai-agents-setup` `install.sh` blindly. Read it first.
- Never run `scripts/sync.sh` while the bb-setup working tree has deleted tracked files. It would commit and push the deletions.
- Restarting bb kills running threads. Ask the user before restarting it.
- After you change a file in bb-setup (agent pins, launcher, hooks), run `scripts/sync.sh -m "<what changed>"`.

## 1. Copilot CLI binary

Symptom: the CLI does not start, or `copilot` is not found. The Homebrew symlink can dangle into an empty Caskroom version folder.

```sh
copilot --version
ls -l /opt/homebrew/bin/copilot
ls /opt/homebrew/Caskroom/copilot-cli/
```

Expected: `copilot --version` prints `GitHub Copilot CLI <ver>`. The symlink target exists and the Caskroom folder holds that version.

Fix (incident 2026-11-09: `/opt/homebrew/bin/copilot` pointed at an empty `/opt/homebrew/Caskroom/copilot-cli/<ver>/`):

```sh
brew reinstall --cask copilot-cli
copilot --version
```

Windows: `Get-Command copilot` and `copilot --version`. If it is missing or broken, reinstall it through the same channel that installed it. This channel was not verified on Windows.

## 2. copilot-acp launcher and deleted repo files

Symptom: bb cannot start the Copilot ACP provider. The launcher `~/.local/bin/copilot-acp` is a symlink to `~/src/bb-setup/bb/bin/copilot-acp`, and it dangles when tracked files were deleted from the bb-setup working tree (incident 2026-11-09).

```sh
test -e ~/.local/bin/copilot-acp && echo OK || echo DANGLING
git --no-optional-locks -C ~/src/bb-setup status --short
```

`--no-optional-locks` keeps status from writing the git index. Expected: `OK`, and no line with a `D` in either of its first two columns. That covers unstaged deletions (` D`) and staged deletions (`D `, which `git status` shows after `git rm` or an index-only delete).

Fix: first confirm each deletion is accidental. Ask the user if you are not sure, because a removed plugin or skill can be intentional. Then restore only the named paths from HEAD:

- Unstaged deletion (` D`): `git -C ~/src/bb-setup checkout -- <path>`
- Staged deletion (`D `): `git checkout -- <path>` cannot restore it, because the path is gone from the index. Use `git -C ~/src/bb-setup restore --source=HEAD --staged --worktree -- <path>`.

Before either restore, check that the path has no other uncommitted changes: `git -C ~/src/bb-setup diff -- <path>` and `git -C ~/src/bb-setup diff --cached -- <path>`. The restore commands overwrite only the named paths, so run them one path at a time and do not pass directories you have not checked.

Verify: `test -e ~/.local/bin/copilot-acp && echo OK`, and rerun the status command. Do not run `sync.sh` until status shows no deletions.

Windows: `copilot-acp.cmd` is in `C:\Users\krech\src\bb-setup\bb\bin`. Check it with `Test-Path`, and use the same `git -C C:\Users\krech\src\bb-setup status --short` check. Restore with the same staged/unstaged split as above, after the same confirmation: `git checkout -- <path>` for an unstaged deletion (` D`), and `git restore --source=HEAD --staged --worktree -- <path>` for a staged deletion (`D `).

## 3. Model list (`Could not load model(s) for GitHub Copilot`)

The failure can come from any bb host, not only this Mac. An unscoped `bb provider models acp-github-copilot-cli` reports the bb server host's result (here `oracle`), not this Mac's, so check each machine separately.

```sh
bb machine list
bb provider models acp-github-copilot-cli
```

The bb provider host replaces list-command errors with the generic message "ACP model list command failed to provide a model catalog". Test the launcher on the failing host directly, not through bb. Run these on that host:

```sh
ls -la ~/.cache/bb-copilot-acp/
gh auth status
gh auth token --user bohdan-krechko-akerbp >/dev/null; echo rc=$?
copilot-acp --list-models; echo rc=$?
```

Expected: `models-v2.txt` is present, the akerbp token exists (`rc=0`, or Copilot has its own valid login; see the token note above), and the list prints about 180 lines, each `id - Name`, for example `claude-sonnet-5.5-medium - Claude Sonnet 5.5 (936k) Medium`, with `rc=0`.

How the launcher behaves: it serves a cache under 24 hours old. Otherwise it probes live. A successful live probe writes the cache, so a missing cache does not by itself cause a failure. It exits 1 only when the live probe fails and there is no usable fallback cache. Use `copilot-acp --list-models --refresh` to force a live probe.

Diagnose the gh token with care. `gh auth token --user bohdan-krechko-akerbp` failing does not by itself mean authentication is broken. The launcher's copilotEnv falls back to Copilot's own login. Treat the missing token as the cause only when `copilot-acp --list-models` also fails on that host and Copilot has no valid login of its own.

Other cases:
- `spawn copilot-acp-sopra ENOENT`, or `missing_executable`: that host lacks the `copilot-acp-sopra` launcher in `~/.local/bin`. Link it the same way as `copilot-acp` in bb-setup.
- A bb restart does not help here. Provider bridges are spawned per call, so do not restart bb for this failure.

TODO (open question): the Mac returns an empty catalog with no error. The cause is not known yet. When you see it, record the exact command, its output, and the `models-v2.txt` line count.

Windows: the same commands with `copilot-acp.cmd`. The cache location on Windows was not verified here.

## 4. preToolUse hook fails closed (every tool denied)

Symptom: Copilot denies every tool call. Its log has:

```
Error in preToolUse hook from "agent" (fail-closed): Hook command failed with code 127
```

Code 127 means the hook command could not be found or run (incident 2026-11-09). The agents in `~/src/bb-setup/copilot/agents/orchestrator.agent.md` run `$HOME/.copilot/cantrip/cantrip-agent-guard.sh` and `archgate-stop-gate.mjs`.

```sh
ls ~/.copilot/cantrip/
grep -l 'code 127' ~/.copilot/logs/process-*.log | tail -n 5
```

Expected: `cantrip-agent-guard.sh` and `archgate-stop-gate.mjs` are present. The grep lists every log that ever hit the error, so old logs appear too. Only a log from after the fix with `code 127` means the fix is not in place (`ls -lt ~/.copilot/logs/ | head` shows the newest).

Fix: copy the hook scripts from the ai-agents-setup repo, then start a new Copilot session. Existing sessions keep the old state. Create the destination first, because `~/.copilot/cantrip` may not exist. Name both files explicitly; brace expansion is not available in POSIX `sh`.

```sh
mkdir -p ~/.copilot/cantrip
cp ~/src/ai-agents-setup/copilot/hooks/cantrip-agent-guard.sh ~/src/ai-agents-setup/copilot/hooks/archgate-stop-gate.mjs ~/.copilot/cantrip/
```

Guard self-test. Expected: exit 0 and no output.

```sh
echo '{"toolName":"bash","toolArgs":{"command":"echo ok"}}' | sh ~/.copilot/cantrip/cantrip-agent-guard.sh; echo "exit=$?"
```

End-to-end test. This makes a model call, so run it only when the user wants a live check. Expected: the orchestrator runs `echo ok` and prints `ok`, with no fail-closed error in the newest log.

```sh
cd /tmp && copilot --agent orchestrator -p "run: echo ok" --allow-all-tools
```

Windows: copy `cantrip-agent-guard.ps1` from `ai-agents-setup\copilot\hooks` to `%USERPROFILE%\.copilot\cantrip\`. First check which hook script the Windows agent file calls.

## 5. Model pin unavailable

Symptom: the CLI warns that a pinned model is unavailable and falls back to another model, for example `claude-opus-5.5-medium` falling back to Sonnet.

```sh
grep -h '^model:' ~/.copilot/agents/*.agent.md
```

Each pin must appear in the catalog from check 3. Compare them:

```sh
awk -v id="claude-opus-5.5-medium" 'index($0, id " - ") == 1 {f=1} END {exit !f}' ~/.cache/bb-copilot-acp/models-v2.txt && echo PRESENT || echo MISSING
```

Refresh the catalog first (`copilot-acp --list-models --refresh`), because the cache can be stale.

Fix: change the `model:` line in the agent file in `~/src/bb-setup/copilot/agents/`, to an id from the catalog. Then run `sync.sh -m "<what changed>"`. Start a new Copilot session to pick it up.

Current pins on this machine: `orchestrator`, `planner`, and `reviewer` use `claude-opus-5.5-medium`. `worker` uses `gemini-4-neon-medium` (switched from `gpt-6.1-terra-medium` on 2026-12-08). `explorer` uses `claude-haiku-5.5-medium`. `interviewer` uses `gpt-6.1-sol-medium`. All were present in the catalog on 2026-11-09. BB `spawn plan` and `spawn review` swap the `-medium` suffix to the orchestrator's effort only when the catalog lists that id; the in-process Copilot planner stays `-medium`.

## 6. Attachments fail over plain HTTP

Symptom: pasted images or files fail in a thread with `Failed to fetch attachment <name>: Refusing to fetch project attachment over insecure server URL: http://…`. Copilot is not the cause; this affects every provider on the machine. It is listed here because the fix lives with the other machine-side checks.

Cause: the host daemon fetches attachments and self-updates only over `https:` or loopback (`127.0.0.1`, `localhost`, `::1`); see `usesSecureInternalFetchTransport` in `apps/host-daemon/src/server-client.ts`. A daemon on `http://<tailnet-ip>:38886` therefore cannot receive pasted screenshots or files. There is no setting to turn that off.

```sh
grep -h '"serverUrl"' ~/.bb-machines/*/config.json 2>/dev/null
```

Expected after the fix: `"serverUrl": "http://127.0.0.1:<port>"`. A `http://<tailnet-ip>:<port>` value is the failing state.

Fix: run a loopback TCP forwarder on the machine (127.0.0.1:`<port>` to `<server-ip>:<port>`, bytes only), and point the daemon's server URL at the loopback address. This was verified on macOS (2026-11-09): attachments worked afterwards.

Files in `~/src/bb-setup/skills/copilot-troubleshoot/assets/`: `bb-loopback-forward.py` (byte forwarder, placeholders `__SERVER_IP__` and `__PORT__`) and `com.bb-loopback.plist.template` (LaunchAgent, placeholders `__LABEL__`, `__FORWARDER__`, `__LOG__`). Use `~/Library/Application Support/bb-loopback/forward.py` and `~/Library/Logs/bb-loopback.log` unless the machine already has other paths.

Install the forwarder (macOS):

1. Fill in the template: `sed -e 's/__SERVER_IP__/<server-ip>/g' -e 's/__PORT__/<port>/g' ~/src/bb-setup/skills/copilot-troubleshoot/assets/bb-loopback-forward.py > "$HOME/Library/Application Support/bb-loopback/forward.py"` (create the directory first).
2. Write the plist with the label, forwarder and log paths filled in. launchd does not expand `~` or `$HOME` inside plist strings, so the shell must expand them before the XML is written. Use double quotes so the shell expands `$HOME`, and check the result has no `~` or `$`:
   `LABEL=com.<name>.bb-loopback; sed -e "s|__LABEL__|$LABEL|g" -e "s|__FORWARDER__|$HOME/Library/Application Support/bb-loopback/forward.py|g" -e "s|__LOG__|$HOME/Library/Logs/bb-loopback.log|g" ~/src/bb-setup/skills/copilot-troubleshoot/assets/com.bb-loopback.plist.template > "$HOME/Library/LaunchAgents/$LABEL.plist"`
   Then `grep -n '<string>[^<]*[~$]' "$HOME/Library/LaunchAgents/$LABEL.plist"` must print nothing (no `~` or `$` left in a path), and `plutil -lint "$HOME/Library/LaunchAgents/$LABEL.plist"` must print `OK`. Any `&`, `<` or `>` in a path must be written as `&amp;`, `&lt;` or `&gt;` in the XML, and as `\&` in a sed replacement; the default paths need neither. Load it with `launchctl bootstrap gui/$(id -u) "$HOME/Library/LaunchAgents/$LABEL.plist"`.
3. Check: `launchctl print gui/$(id -u)/<label>` shows `state = running`, and `curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:<port>/` returns the same code as `http://<server-ip>:<port>/`.

New Mac: install the forwarder first, then enroll with `http://127.0.0.1:<port>` as the server URL. Untested: the enrollment command comes from the app and was not run against a loopback URL yet. If the installer insists on the public host, enroll as usual and switch afterwards with the steps below. The enrollment steps are in the `onboard-bb-machine` skill.

Switch an enrolled daemon (macOS). Confirm the forwarder answers first; otherwise the daemon loses its connection.

1. Back up `~/.bb-machines/<server-dir>/config.json` and the daemon plist `~/Library/LaunchAgents/app.getbb.host-daemon.<dir-with-dashes>-<hostId>.plist` (the `<dir-with-dashes>` is the data dir name with dots turned into dashes, for example `100-116-88-55-38886`).
2. In `config.json`, set `"serverUrl": "http://127.0.0.1:<port>"`.
3. In the plist, set the argument after `--server-url` (find its index with `plutil -p`; it is `ProgramArguments` item 7 in our file): `/usr/libexec/PlistBuddy -c "Set :ProgramArguments:7 http://127.0.0.1:<port>" <plist>`. The flag takes precedence over `config.json`, so both must change.
4. Restart the daemon only with the user's permission, and never from a bb thread: the restart kills every bb thread on the machine, including the one doing the work. Do not use `launchctl submit`; it re-ran about every 10 seconds in our attempt and nothing stopped it. Use a one-shot LaunchAgent instead, which launchd runs outside the bb process tree, once, with nothing that depends on the calling thread:
   a. Write the restart script to `$HOME/Library/Application Support/bb-loopback/switch-restart.sh` with absolute paths. It takes the job label as `$1`. It exits at once if `$HOME/Library/Application Support/bb-loopback/$1.done` exists. Otherwise it runs `launchctl bootout gui/$(id -u)/<daemon-label>`, then `launchctl bootstrap gui/$(id -u) <daemon-plist>`, then waits until `launchctl print gui/$(id -u)/<daemon-label>` shows `state = running`. Only then does it create the `$1.done` marker. Its last two lines are `rm -f <job-plist>` and `launchctl bootout gui/$(id -u)/$1`, which unload the job itself. The marker records that this job restarted the daemon. It is not read from `config.json`: the config is already edited by steps 2 and 3, so it says nothing about what the running daemon has loaded.
   b. Write `$HOME/Library/LaunchAgents/<job-label>.plist` with `Label`, `ProgramArguments` (`/bin/bash`, the absolute script path, then `<job-label>`), `RunAtLoad` true, and `KeepAlive` false. Do not add `StartInterval`. Make `<job-label>` new on every execution, for example `com.<name>.bb-loopback-switch.$(date +%Y%m%d%H%M%S)`. A new label means a new marker, so every execution of steps 1 to 5 performs exactly one daemon restart after the edits.
   c. `launchctl bootstrap gui/$(id -u) "$HOME/Library/LaunchAgents/<job-label>.plist"`. RunAtLoad runs the script once.
5. Verify: `logs/host-daemon.1.log` has `Connected to server` with `"serverUrl":"http://127.0.0.1:<port>"`, and a pasted image in a thread loads.

Verify: `launchctl print gui/$(id -u)/<label>` shows `state = running`; the switch checks above pass; a pasted image in a thread loads.

Rollback: run it the same way as step 4, from a one-shot LaunchAgent with a new job label, never from a bb thread. Its script first restores the two backed-up files (or sets `serverUrl` and the `--server-url` argument back to `http://<server-ip>:<port>`). Then it does the same restart as step 4a, with its own `.done` marker, and removes its own job. The restored files do not count as the restart: the daemon must be bootout and bootstrapped again. The tailnet URL keeps chats working; only attachments and self-update fail on it. Unload the forwarder with `launchctl bootout gui/$(id -u)/<label>` when no machine uses it.

Dead ends, so nobody retries them:

- bb Connect is not a practical switch for an enrolled machine. The access provider is stored per machine (`hosts.server_access_provider_id`), a reconnect keeps it, and changing it needs a manual DB edit plus a reinstall.
- The Mac has no out-of-band shell: Tailscale SSH and sshd are off, so a broken switch needs local access.
- Windows: not done yet. The same idea (local forwarder, loopback server URL) should apply, but no Windows steps are verified here.
- `predator` and `IAV-P-STD02-1` probably need the same fix. Not yet checked on either.

## 7. New or resumed session fails: "could not turn off Copilot allow_all"

Symptom: a Copilot thread fails to start or resume with `copilot-acp: could not turn off Copilot allow_all: <reason>`. The launcher turns `allow_all` off before bb sees a session (see `docs/custom-bb-server.md`, 2026-12-11). It fails the session instead of letting Copilot run with `allow_all` on. The reasons:

- `allow_all has no "off" value`: the Copilot CLI changed the choices for `allow_all`. Look at the choices with the probe below and change `ALLOW_ALL_OFF` in `bb/bin/copilot-acp.mjs` to match.
- `Copilot returned an error` or `refused`: Copilot rejected the `session/set_config_option` request. Check the Copilot version and its log.
- `no reply within 10000 ms`: Copilot did not answer. Check that the CLI starts (check 1).
- `Copilot exited before it replied`: Copilot exited. Check its log.

Probe, read-only and with no model call. It prints the `allow_all` choices that Copilot reports on a new session:

```sh
( printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1,"clientCapabilities":{}}}' '{"jsonrpc":"2.0","id":2,"method":"session/new","params":{"cwd":"/tmp","mcpServers":[]}}'; sleep 15 ) | copilot --acp 2>/dev/null | grep -o '"id":"allow_all".\{0,400\}'
```

Expected: `"id":"allow_all"` followed by its `currentValue` and an `options` list that includes `"value":"off"`. If the output is an error such as `403 unauthorized`, the host's Copilot cannot start sessions (oracle is like this); run the probe on a host where Copilot works. On Windows, run the same steps with `copilot.exe` in PowerShell, which needs its own quoting.

## Logs

Copilot process logs are in `~/.copilot/logs/process-*.log`. Newest first: `ls -t ~/.copilot/logs/ | head`.
