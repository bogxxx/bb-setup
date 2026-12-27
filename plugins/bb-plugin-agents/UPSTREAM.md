# Upstream

Copy of https://github.com/denya/bb-plugin-agents at tag v0.11.4 (MIT), without tests, demo and screenshots.

Local changes:

1. The default of `agentsRoot` in `server.ts` is
`/home/opc/.bb-machines/bogxxx.getbb.app/agents`. The bb server on oracle keeps its data outside `~/.bb`, and
upstream refuses to start there with its own default. The setting cannot be saved before the first start, so
the default has to change here.

2. `workerAvailability` in `lib/runtime.ts` starts work when the machine's own provider login reads
`unauthenticated`. Claude on oracle signs in through Account Pooler, and upstream kept every worker queued with
"No model is available".

To update: copy the new tag over this folder, apply both changes, run `bun install` and
`bb plugin build`, then `bb plugin reload agents`.
