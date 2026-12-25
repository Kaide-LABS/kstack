import re,sys,subprocess,json
def git(*a): return subprocess.run(["git",*a],capture_output=True,text=True)
def both(m): return m[1]+m[2]
R=re.compile(r"<<<<<<< [^\n]*\n(.*?)=======\n(.*?)>>>>>>> [^\n]*\n",re.S)
for l in git("diff","--name-only","--diff-filter=U").stdout.split("\n"):
    if not l: continue
    if l.startswith("runs/"): git("rm","-q","--",l); continue
    if l=="src/dispatch/parts-limits.test.ts": git("checkout","--theirs","--",l)
    else:
        s=open(l).read()
        if l=="src/verify/git.ts": s=R.sub(lambda m:m[2],s).replace('":(top)", SKIP_OSA_PATHSPEC]','":(top)", ...SKIP_OSA_PATHSPECS]')
        elif l=="scripts/test-tiers.json":
            # keep the entries of both sides: rebuild from the three versions
            b,o,t=(json.loads(git("show",f":{i}:{l}").stdout) for i in (1,2,3))
            import os
            key=[k for k in o if isinstance(o[k],dict) and any(x.endswith(".test.ts") for x in o[k])][0]
            m={**o[key],**{k:v for k,v in t[key].items() if k not in o[key]}}
            o[key]={k:m[k] for k in sorted(m) if os.path.exists(k)}
            s=json.dumps(o,indent=2)+"\n"
        else: print("UNEXPECTED",l); s=R.sub(both,s)
        open(l,"w").write(s)
    git("add","--",l)
print(git("commit","--no-edit","-qm","trial merge").stderr, git("status","--short").stdout[:300])
