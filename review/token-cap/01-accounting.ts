// Checks 1, 2, 3: the budget over plan / spec / build, many cancelled sessions, and the saved total against the fakes' own meter.
import { BUILD, Meter, PLAN, RESUME, SPEC, check, config, deps, done, info, model, runCancelScope, savedTotal, session, world } from "./kit.ts";

{ // B-3: plan uses most of the cap, the later sessions must see it.
  const { repo, w } = await world();
  const m = new Meter();
  const call = model(m, { pad: { intake: 400_000 } });
  const { opts } = await import("./kit.ts");
  await session(opts(repo, PLAN), deps(w, config(100_000), call, m));
  const n = m.calls;
  const s = await session(opts(repo, SPEC), deps(w, config(100_000), call, m));
  check("B-3: a spec session after a plan that used the cap makes no call", m.calls === n, `calls made ${String(m.calls - n)}, exit ${String(s.exit)}, ok ${String(s.ok)}`);
}
{ // sum over plan, spec, build with metered turns
  const { repo, w } = await world();
  const { opts } = await import("./kit.ts");
  const m = new Meter();
  const call = model(m, { delayMs: 5 });
  for (const o of [PLAN, SPEC, BUILD]) {
    const s = await session(opts(repo, o), deps(w, config(50_000_000, { application: true }), call, m));
    info(`${Object.keys(o).join("+")}: ok ${String(s.ok)} saved ${String(savedTotal(repo))} meter ${String(m.total)} (text ${String(m.text)}, turns ${String(m.turns)})`);
  }
  check("saved total = independent sum (text + turns)", savedTotal(repo) === m.total, `diff ${String(savedTotal(repo) - m.total)}, max calls in flight ${String(m.maxInFlight)}`);
}
{ // many cancelled sessions of one build under a tight cap, each cancelled at a turn; total use must stay under cap + the biggest call
  const { repo, w } = await world();
  const { opts } = await import("./kit.ts");
  const m = new Meter();
  const call = model(m);
  const cap = 60_000;
  await session(opts(repo, { stopAfterSpec: true }), deps(w, config(cap), call, m));
  let sessions = 1;
  let last: any = null;
  for (let k = 0; k < 14; k++) {
    const abort = new AbortController();
    const d = deps(w, config(cap), call, m, {}, () => 20_000);
    const inner = d.drive.runProcessFn;
    // cancelled while the turn runs, before it did anything: its output is printed and counted
    d.drive = { ...d.drive, runProcessFn: async (o: any) => {
      abort.abort();
      m.add("turns", (o.stdin ?? "").length, 20_000);
      return { exitCode: null, signal: "SIGTERM", stdout: "y".repeat(20_000), stderr: "", durationMs: 1, timedOut: false };
    } };
    void inner;
    last = await runCancelScope(abort.signal, () => session(opts(repo, k === 0 ? BUILD : RESUME), d));
    sessions += 1;
    if (last.exit === 11) break;
  }
  info(`${String(sessions)} sessions, last: exit ${String(last.exit)} ${String(last.text).slice(0, 130)}`);
  check("stop/resume loop is ended by the cap", last.exit === 11);
  check("use <= cap + one call", m.total <= cap + m.biggest, `used ${String(m.total)}, cap ${String(cap)}, biggest call ${String(m.biggest)}`);
  check("saved total = independent sum after the loop", savedTotal(repo) === m.total, `saved ${String(savedTotal(repo))} meter ${String(m.total)}`);
  // raised, then lowered
  const up = await session(opts(repo, RESUME), deps(w, config(m.total + 500_000), call, m));
  check("raised cap finishes the build", up.ok, `${String(up.exit)} ${up.text.slice(0, 200)}`);
  const n = m.calls;
  const down = await session(opts(repo, RESUME), deps(w, config(cap), call, m));
  check("lowered cap refuses at once", down.exit === 11 && m.calls === n, down.text.slice(0, 120));
  check("saved total = independent sum at the end", savedTotal(repo) === m.total, `saved ${String(savedTotal(repo))} meter ${String(m.total)}`);
}
{ // calls in parallel: how far can one session pass the cap?
  const { repo, w } = await world();
  const { opts } = await import("./kit.ts");
  const m = new Meter();
  const call = model(m, { pad: { "*": 40_000 }, delayMs: 30 });
  const cap = 30_000;
  const s = await session(opts(repo, {}), deps(w, config(cap), call, m));
  info(`parallel: exit ${String(s.exit)}, used ${String(m.total)}, max in flight ${String(m.maxInFlight)}, calls ${m.purposes.join(",")}`);
  check("overshoot <= the calls in flight when the cap was reached", m.total <= cap + m.maxInFlight * m.biggest, `used ${String(m.total)} cap ${String(cap)}`);
  check("saved = meter with parallel calls", savedTotal(repo) === m.total, `${String(savedTotal(repo))} / ${String(m.total)}`);
}
{ // a text call and a turn that throw
  const { repo, w } = await world();
  const { opts } = await import("./kit.ts");
  const m = new Meter();
  const call = model(m, { hook: (p) => { if (p === "architecture-decision") throw new Error("boom"); } });
  const s = await session(opts(repo, {}), deps(w, config(50_000_000), call, m));
  info(`throwing text call: ok ${String(s.ok)} ${s.text.slice(0, 100)}`);
  check("saved = meter after a text call that throws", savedTotal(repo) === m.total, `${String(savedTotal(repo))} / ${String(m.total)}`);
  const { repo: r2, w: w2 } = await world();
  const m2 = new Meter();
  const t = await session(opts(r2, {}), deps(w2, config(50_000_000), model(m2), m2, {}, () => 400, (i) => { if (i === 2) throw new Error("spawn failed"); }));
  info(`throwing process: ok ${String(t.ok)} ${t.text.slice(0, 100)}`);
  check("saved = meter after a turn that throws", savedTotal(r2) === m2.total, `${String(savedTotal(r2))} / ${String(m2.total)}`);
}
done();
