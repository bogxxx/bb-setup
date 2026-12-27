# BB twins of the Grok Bots (trial run)

17 agents in the Agents plugin, section "Пробный режим". They run beside the Grok originals and change nothing outside.

- Data, private, not in git: `/home/opc/bots` on oracle (mode 700): exported profiles, prompts, skills, working files.
- `build.py` turns the export into instructions and routine specs; `install.py` creates missing agents, skills and routines (off until the user turns them on). Both run from `/home/opc/bots/bin`. Neither changes an agent that exists.
- `grok-read "<Bot>" [n]` prints a Grok Bot's last messages. Needs the MacBook online with Grok Bot open.
- Results: `Jarvis/agent memory/bb-shadow/<slug>/` in the Zettel vault.
- Guard: `botsReadOnly` in the google-workspace plugin refuses mail and calendar changes from any agent's thread.
- Not copied: finished one-off routines, "Order Norgespris 2027" (stays in Grok, one order only), LinkedIn metrics pull (needs a signed-in LinkedIn), X data collection (only Grok has X search; the 06:30 digest depends on it).
