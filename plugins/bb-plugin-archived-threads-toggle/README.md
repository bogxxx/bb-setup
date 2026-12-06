# Archived Threads Toggle

A sidebar footer button that shows or hides archived threads in bb's own thread list by flipping the built-in Thread list plugin's `threadLifecycles` preference. No server, no storage. See [the skill](skills/archived-toggle/SKILL.md).

Forked from [brzvsk/bb-plugins `archived-toggle`](https://github.com/brzvsk/bb-plugins/tree/42a7a8b2662fdccfc9e9a21873df8e2cf9a579e4/plugins/archived-toggle) at commit `42a7a8b2662fdccfc9e9a21873df8e2cf9a579e4` (MIT, copyright 2026 brzvsk; see [LICENSE](LICENSE)). Changes from upstream:

- Toggles run one at a time (a module-level promise chain in `lib/lifecycles.ts`). Upstream read the preference and wrote it in two separate requests with no guard, so two quick clicks could both read the old value and write the same new one. A double click now ends where it started.
- Tests use `bun test`, as in the other plugins in this repo.
- The package is named `bb-plugin-archived-threads-toggle` so its plugin id (`archived-threads-toggle`) does not clash with the upstream install (`archived-toggle`).

The footer button's label is fixed at registration, and the footer API has no pressed state, so the button cannot show whether archived threads are currently shown.

```sh
npm install
npm run typecheck
npm test
bb plugin build .
bb plugin install .
```
