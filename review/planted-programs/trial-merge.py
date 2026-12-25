"""Question 7: settles the known conflicts of a trial merge as the report advises. Run it inside the checkout where "git merge --no-commit" stopped."""
import json, re, subprocess
def git(*a, ok=True): return subprocess.run(["git", *a], capture_output=True, text=True, encoding="utf8", check=ok).stdout
for f in [x for x in git("diff", "--name-only", "--diff-filter=U").split("\n") if x]:
    if f == "scripts/test-tiers.json":
        ours, theirs, base = (json.loads(git("show", f":{n}:{f}")) for n in (2, 3, 1))
        key = "files" if "files" in ours else next(k for k, v in ours.items() if isinstance(v, dict) and "src/util/planted-programs.test.ts" in v)
        merged = {k: v for k, v in {**ours[key], **theirs[key]}.items() if not (k in base[key] and (k not in ours[key] or k not in theirs[key]))}
        ours[key] = dict(sorted(merged.items()))
        open(f, "w", encoding="utf8", newline="\n").write(json.dumps(ours, indent=2, ensure_ascii=False) + "\n")
    elif f.startswith("runs/"): git("rm", "-q", "-f", "--", f); print("kept deleted", f); continue
    elif f == "src/dispatch/parts-limits.test.ts": git("checkout", "--theirs", "--", f)
    elif f == "src/util/exec.ts":
        s = open(f, encoding="utf8").read()
        s = re.sub(r"<<<<<<< [^\n]*\n(.*?)=======\n(.*?)>>>>>>> [^\n]*\n", lambda m: m[2], s, flags=re.S)  # runInteractive stays deleted
        open(f, "w", encoding="utf8", newline="\n").write(s)
        t = "src/util/planted-programs.test.ts"; s = open(t, encoding="utf8").read()
        s = re.sub(r'test\("the editor at the approval question.*?\n\}\);\n\n', "", s, flags=re.S).replace("runInteractive, ", "")
        open(t, "w", encoding="utf8", newline="\n").write(s); git("add", t)
    else: print("UNEXPECTED CONFLICT", f); continue
    print("settled", f); git("add", "--", f)
