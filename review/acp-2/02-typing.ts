// Stop and typing during a build, research, the spec and the review; and the rule about messages that arrive within 3 seconds of the end of a build.
import { alive, atGate, built, cancel, cases, codeOf, events, files, hangingPids, methods, plans, repo, row, say, short, sleep, startAgent, until } from "./kit.ts";

await cases({
  heldBackOne: async () => {
    for (const wait of [0, 1000, 2500, 3500]) {
      const h = await startAgent({}); const dir = await repo(); const { id } = await atGate(h, dir);
      await h.send(id, `approve ${codeOf(h, id)}`); await sleep(wait);
      const before = await plans(h); const r = await say(h, id, "how is it going?");
      row(`one message ${wait} ms after the build ended`, `new plans paid: ${(await plans(h)) - before} | ${short(r.text, 90)}`);
      await h.stop();
    }
  },
  heldBackTwo: async () => {
    const h = await startAgent({}); const dir = await repo(); const { id } = await atGate(h, dir);
    await h.send(id, `approve ${codeOf(h, id)}`);
    // An app that queues sends each held message the moment the turn before it ends.
    for (const m of ["how is it going?", "also, is the review done?", "ok thanks"]) {
      const before = await plans(h); const r = await say(h, id, m);
      row(`queued: ${m}`, `new plans paid: ${(await plans(h)) - before} | ${short(r.text, 110)}`);
    }
    await h.stop();
  },
  heldBackPlan: async () => {
    const h = await startAgent({}); const dir = await repo(); const id = await h.open(dir);
    await say(h, id, "make me a word counter");
    for (const m of ["is it working?", "hello?"]) { const before = await plans(h); const r = await say(h, id, m); row(`queued while the first plan was written: ${m}`, `new plans paid: ${(await plans(h)) - before} | ${short(r.text, 80)}`); }
    await h.stop();
  },
  steerDuringPlanChange: async () => {
    // hang: intake hangs every plan, so use the text of the prompt to see what was asked.
    const h = await startAgent({ hang: "intake" }); const dir = await repo(); const id = await h.open(dir);
    const a = h.send(id, "make me a word counter"); await hangingPids(h.dir); await cancel(h, id);
    const b = h.send(id, "how is it going?"); await a; await until("a second plan", async () => (await plans(h)) >= 2, 10_000).catch(() => undefined);
    row("typed while the first plan is written (steer)", `plans paid for: ${await plans(h)}`);
    await cancel(h, id); await b; await h.stop();
  },
  stages: async () => {
    const S = { research: { hang: "spec" }, "turn 1": { hang: "turn-once" }, "turn 1 after its commit": { hang: "turn-once", commitFirst: true }, "turn 2": { hang: "turn-once", hangAt: 2 }, reviewer: { hang: "turn-once", hangAt: 3 }, "parts, first": { hang: "turn-once", parts: true }, "parts, second": { hang: "turn-once", parts: true, hangAt: 2 }, "parts, reviewer": { hang: "turn-once", parts: true, hangAt: 3 } } as const;
    const run1 = async ([name, sc]: [string, unknown]): Promise<void> => {
      const h = await startAgent(sc as never); const dir = await repo(); const id = await h.open(dir);
      await say(h, id, "make me a word counter");
      let run;
      if (name === "research") run = h.send(id, "go"); else { await say(h, id, "go"); run = h.send(id, `approve ${codeOf(h, id)}`); }
      const pids = await hangingPids(h.dir); const doneBefore = h.seen(id).tools().filter((t) => t.status === "completed" && /Builder|Reviewer|Part/.test(t.title)).map((t) => t.title);
      const t0 = Date.now(); await cancel(h, id); const typed = await say(h, id, "how is it going?"); await run;
      await sleep(2000); const left = pids.filter(alive).length; const ms = Date.now() - t0 - 2000;
      let end = "";
      if (name !== "research") { const c = await say(h, id, "continue"); end = /FINISHED OK/.test(c.text) ? "continue: FINISHED OK" : `continue: ${short(c.text.slice(-400), 300)}`; }
      const log = name === "research" ? "" : (await import("node:child_process")).execFileSync("git", ["log", "--format=%s"], { cwd: dir, encoding: "utf8" }).split("\n").filter((l) => /^write/.test(l)).sort().join(",");
      row(name, `processes left 2 s later: ${left}; answered in ${ms} ms; plans ${await plans(h)}; ${/Nothing was started/.test(typed.text) ? "nothing started" : short(typed.text)}; ${end}; done before: [${doneBefore}]; commits: ${log}`);
      await h.stop();
    };
    const list = Object.entries(S);
    while (list.length > 0) await Promise.all(list.splice(0, 2).map(run1));
  },
  stopTwiceAndContinueWhileEnding: async () => {
    const h = await startAgent({ hang: "turn-once" }); const dir = await repo(); const { id } = await atGate(h, dir);
    const b = h.send(id, `approve ${codeOf(h, id)}`); await hangingPids(h.dir);
    await cancel(h, id); await cancel(h, id); const c = await Promise.allSettled([h.send(id, "continue"), h.send(id, "continue")]); await b;
    row("two stops, then `continue` twice at once", `${c.map((x) => (x.status === "fulfilled" ? x.value.stopReason : short(String(x.reason), 60)))} built=${built(dir)} build_started=${(await events(dir)).filter((e) => e === "build_started").length}`);
    row("  files", files(dir).join(","));
    await h.stop();
  },
  stopThenOtherChat: async () => {
    const h = await startAgent({ hang: "turn-once" }); const dir = await repo(); const { id } = await atGate(h, dir);
    const b = h.send(id, `approve ${codeOf(h, id)}`); await hangingPids(h.dir); await cancel(h, id); await b;
    const other = await h.open(dir); await say(h, other, "something else");
    row("stopped build, another chat starts a run in the folder", short((await say(h, other, "go")).text, 120));
    row("  back in the first chat: continue", short((await say(h, id, "continue")).text, 250));
    await say(h, other, "reject"); await sleep(500);
    row("  after rejecting the other: continue", short((await say(h, id, "continue")).text.slice(-500), 250));
    await h.stop();
  },
  closeAndResume: async () => {
    const h = await startAgent({ hang: "turn-once", parts: true }); const dir = await repo(); const { id } = await atGate(h, dir);
    const b = h.send(id, `approve ${codeOf(h, id)}`).catch(() => undefined); const pids = await hangingPids(h.dir);
    h.child.kill("SIGTERM"); await h.exited; await b; await sleep(1500);
    row("SIGTERM with several builders: processes left", pids.filter(alive).length);
    const h2 = await startAgent({ hang: "turn-once", parts: true }, { dir: h.dir });
    await h2.connection.agent.request(methods.agent.session.resume, { sessionId: id, cwd: dir, mcpServers: [] });
    const r = await say(h2, id, "how is it going?"); row("  message after the restart", `plans ${await plans(h2)} ${short(r.text, 80)}`);
    row("  continue", /FINISHED OK/.test((await say(h2, id, "continue")).text) ? "FINISHED OK" : "NOT FINISHED"); await h2.stop();
  },
});
process.exit(0);
