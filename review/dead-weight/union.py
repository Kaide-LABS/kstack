"""Resolve a conflict in scripts/test-tiers.json by keeping the entries of both sides (sorted by file name), checking that the result is JSON."""
import json, re, sys
p = sys.argv[1]
t = open(p, encoding="utf8").read()
sides = [re.sub(r"<<<<<<< .*?\n(.*?)=======\n(.*?)>>>>>>> .*?\n", rf"\{i}", t, flags=re.S) for i in (1, 2)]
a, b = (json.loads(s) for s in sides)
a["files"] = dict(sorted({**b["files"], **a["files"]}.items()))
open(p, "w", encoding="utf8", newline="\n").write(json.dumps(a, indent=2, ensure_ascii=False) + "\n")
