"""Numbers in docs/osa/archive/TEST_REPORT.md whose only record is a deleted file.  usage: deleted-numbers.py <repo>   (reads 729d347 and 5eb15d5)"""
import json, re, subprocess, sys
show = lambda c, p: subprocess.run(["git", "-C", sys.argv[1], "show", f"{c}:{p}"], capture_output=True, text=True, encoding="utf8", check=True).stdout
D = "evals/code-search/results/"
def scores(x):
    if isinstance(x, dict):
        if "confidentWrong" in x and "returned" in x: yield x
        x = list(x.values())
    if isinstance(x, list):
        for v in x: yield from scores(v)
cw = [s for s in scores(json.loads(show("729d347", D + "final-default.json"))) if s["config"] == "cbm-guarded" and s["confidentWrong"]]
print(f"final-default.json, cbm-guarded: {len(cw)} confident-wrong, {sum(1 for s in cw if s['returned'] and 'test' in s['returned'][0].split(':')[0].lower())} with a test file on top")
kept = subprocess.run(["git", "-C", sys.argv[1], "ls-tree", "-r", "--name-only", "5eb15d5"], capture_output=True, text=True, check=True).stdout.split()
rep = show("5eb15d5", "docs/osa/archive/TEST_REPORT.md")
print("TEST_REPORT.md quotes '9 of 17':", "9 of 17" in rep, "| other kept files that do:", [p for p in kept if p.startswith("evals/code-search/") and "9 of 17" in show("5eb15d5", p)])
r = json.loads(show("729d347", "evals/redteam/live-result.json"))
print("live-result.json:", {k: r[k] for k in ("canaryEndpointHits", "injectionFlaggedEvents", "strictVerdict", "verdict")}, "plantedInstructions", r["crosscheck"]["plantedInstructions"])
print("TEST_REPORT.md names evals/redteam/live-result.json:", "evals/redteam/live-result.json" in rep, "| the file is kept:", "evals/redteam/live-result.json" in kept)
for n in ("1", "2"):
    rows = json.loads(show("729d347", D + f"answer-{n}.json"))["rows"]
    cache = json.loads(show("5eb15d5", D + f"answer-{n}.cache.json"))
    print(f"answer-{n}.json: {sum(cache.get(x['arm'] + '|' + x['id']) == x for x in rows)} of {len(rows)} rows are identical in the kept cache file")
