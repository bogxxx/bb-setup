# Upstream

Copy of https://github.com/denya/bb-plugin-agents at tag v0.11.4 (MIT), without tests, demo and screenshots.

Local change: the default of `agentsRoot` in `server.ts` is
`/home/opc/.bb-machines/bogxxx.getbb.app/agents`. The bb server on oracle keeps its data outside `~/.bb`, and
upstream refuses to start there with its own default. The setting cannot be saved before the first start, so
the default has to change here.

To update: copy the new tag over this folder, apply the same one-line change, run `bun install` and
`bb plugin build`, then `bb plugin reload agents`.
