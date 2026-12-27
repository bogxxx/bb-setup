#!/usr/bin/env python3
"""Creates the missing twins in the Agents plugin and adds their missing skills and routines. Run on oracle after build.py."""
import json, pathlib, subprocess
ROOT = pathlib.Path("/home/opc/bots"); SECTION = "Пробный режим"
def bb(*a, ok=False):
    r = subprocess.run(["bb","agents",*a], capture_output=True, text=True)
    out = (r.stdout + r.stderr).strip()
    if r.returncode and not ok: raise SystemExit(f"bb agents {a[0]} {a[1] if len(a)>1 else ''}: {out[-600:]}")
    return out
have = bb("list", "--json"); d = json.loads(have); L = d if isinstance(d, list) else next(v for v in d.values() if isinstance(v, list))
slugs = {a["slug"] for a in L}
if SECTION not in bb("sections"): bb("sections", "add", SECTION)
for b in json.loads((ROOT/"bots.json").read_text()):
    s = b["slug"]
    if s not in slugs:
        out = json.loads(bb("create", b["name"], "--role", (ROOT/"identities"/f"{s}.md").read_text(), "--section", SECTION, "--emoji", b["emoji"], "--json"))
        assert out["slug"] == s, (out["slug"], s)
        if b["opus"]:
            bb("set", s, "--provider","claude-code","--model","claude-opus-5-6","--reasoning","medium","--worker-provider","claude-code","--worker-model","claude-opus-5-6","--worker-reasoning","medium")
    skills = bb("skills", s)
    for k in b["skills"]:
        if k not in skills: bb("skills", s, "add", str(ROOT/"skills"/k))
    f = ROOT/"routine-specs"/f"{s}.json"
    print("ready", s, bb("routine","add",s,"--file",str(f)).splitlines()[-1] if f.exists() else "no routines")
