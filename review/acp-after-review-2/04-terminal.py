# Real terminals (Mac and Linux): what is left of an AI call after Ctrl+C, Ctrl+Z, a closed terminal, kill, kill -9 and the like?
# Usage: 04-terminal.py <checkout> [<checkout of main>]   Made-up tools only. Every case runs side by side.
import os, pty, signal, subprocess, sys, tempfile, time, threading, select, shutil
HERE = os.path.dirname(os.path.abspath(__file__)); NODE = shutil.which("node"); SH = "bash"
def alive(p):
    try: s = subprocess.run(["ps", "-o", "stat=", "-p", str(p)], capture_output=True, text=True).stdout.strip()
    except Exception: return ""
    return "" if s.startswith("Z") else s
def rd(d, f):
    try: return open(os.path.join(d, f)).read().split("\n")[:-1]
    except OSError: return []
def wait(f, t=20):
    e = time.time() + t
    while time.time() < e:
        if f(): return True
        time.sleep(.05)
    return False
class Term:
    def __init__(s):
        s.pid, s.fd = pty.fork()
        if s.pid == 0:
            os.environ["PS1"] = "$ "; os.execvp(SH, [SH, "--norc", "--noprofile", "-i"] if SH == "bash" else [SH, "-f", "-i"])
        s.out = b""; s.on = True; threading.Thread(target=s.read, daemon=True).start()
    def read(s):
        while s.on:
            try:
                if select.select([s.fd], [], [], .1)[0]: s.out += os.read(s.fd, 65536)
            except OSError: return
    def type(s, t): os.write(s.fd, t.encode())
    def close(s):
        s.on = False; time.sleep(.3); os.close(s.fd)
def run(co, case):
    d = tempfile.mkdtemp(prefix="ks-term-"); mode = {"ctrl-z then fg": "short", "sign-in question": "ask"}.get(case, "hang")
    cmd = f'"{NODE}" "{HERE}/stand.ts" "{co}" "{d}" {mode}'
    k = lambda: int([l for l in rd(d, "log.txt") if l.startswith("kstack")][0].split()[1])
    ready = lambda: len(rd(d, "pids")) >= (2 if mode == "hang" else 1)
    note = ""; t = None
    if case.startswith("no terminal"):
        p = subprocess.Popen(["/bin/sh", "-c", ("exec " if "group" not in case else "") + cmd + (" ; true" if "group" in case else "")], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, start_new_session=True)
        if not wait(ready): return "NOT READY"
        t0 = time.time()
        if "group" in case: os.killpg(p.pid, signal.SIGKILL)
        else: os.kill(k(), signal.SIGKILL if "-9" in case else signal.SIGHUP if "hup" in case else signal.SIGTERM)
        p.stdout.read(); p.wait(); note = f"the runner's pipe closed after {time.time()-t0:.1f}s"
    else:
        t = Term(); time.sleep(.5); t.type(cmd + "\n")
        if not wait(ready): t.close(); return "NOT READY"
        time.sleep(.5)
        if case == "ctrl-c": t.type("\x03")
        elif case == "ctrl-c twice": t.type("\x03\x03")
        elif case == "ctrl-z then fg":
            t.type("\x1a"); time.sleep(1); note = f"while paused: kstack {alive(k())}, tool {alive(int(rd(d,'pids')[0])) or 'gone'}"; time.sleep(5); t.type("fg\n"); wait(lambda: any(l.startswith("result") for l in rd(d, "log.txt")), 10); note += "; after fg: " + (rd(d, "log.txt")[-1])
        elif case == "ctrl-z then kill": t.type("\x1a"); time.sleep(.5); t.type("kill %1\n")
        elif case == "ctrl-z then kill -9": t.type("\x1a"); time.sleep(.5); t.type("kill -9 %1\n")
        elif case == "ctrl-z then close": t.type("\x1a"); time.sleep(.5); t.close(); t = None
        elif case == "close": t.close(); t = None
        elif case == "kill": os.kill(k(), signal.SIGTERM)
        elif case == "kill -9": os.kill(k(), signal.SIGKILL)
        elif case == "sign-in question": t.type("1234\n"); wait(lambda: any(l.startswith("result") for l in rd(d, "log.txt")), 5); note = "; ".join(rd(d, "log.txt")[1:]) or "no result"
    pids = [int(x) for x in rd(d, "pids")]
    wait(lambda: not any(alive(p) for p in pids) and not alive(k()), 4)
    left = [p for p in pids if alive(p)]; guards = subprocess.run(["ps", "-A", "-o", "pid=,command="], capture_output=True, text=True).stdout
    g = [l for l in guards.split("\n") if "kstack-guard" in l and l.rstrip().endswith(" " + str(pids[0])) and "ps -A" not in l]
    res = f"tools left {len(left)} of {len(pids)}, kstack {'still there' if alive(k()) else 'gone'}, watcher shells left {len(g)}" + (f"; {note}" if note else "")
    if t: t.close()
    for p in left + ([k()] if alive(k()) else []):
        try: os.kill(p, signal.SIGKILL)
        except OSError: pass
    return res
CASES = ["ctrl-c", "ctrl-c twice", "ctrl-z then fg", "ctrl-z then kill", "ctrl-z then kill -9", "ctrl-z then close", "close", "kill", "kill -9", "sign-in question", "no terminal: kill", "no terminal: hup", "no terminal: kill -9", "no terminal: kill -9 the group"]
if __name__ == "__main__":
    out = {}; sem = threading.Semaphore(4)
    # pty.fork from threads is not safe everywhere, so each case has a process of its own.
    if len(sys.argv) > 3 and sys.argv[1] == "--one": print(run(sys.argv[2], sys.argv[3])); sys.exit()
    def one(c, i, co):
        with sem: out[c, i] = subprocess.run([sys.executable, "-I", os.path.abspath(__file__), "--one", co, c], capture_output=True, text=True).stdout.strip()
    ts = [threading.Thread(target=one, args=(c, i, os.path.abspath(co))) for c in CASES for i, co in enumerate(sys.argv[1:])]
    [t.start() for t in ts]; [t.join() for t in ts]
    for c in CASES:
        for i in range(len(sys.argv) - 1): print(f"{c:32} {['branch','main'][i]:7} {out[c, i]}")
