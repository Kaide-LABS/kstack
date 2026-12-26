// The approval, against the real `harnessify acp` process with fake AI tools: what is shown, what counts, and that a person can always say no.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFile, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { methods } from "@agentclientprotocol/sdk";
import type { FakeScenario } from "./fakes.test.ts";
import { T0, TEST_MS, approve, codeOf, folderIsFree, go, goOf, repo, say, setClock, startAgent, until } from "./client-kit.test.ts";
import type { Harness } from "./client-kit.test.ts";

const files = (dir: string): string[] => execFileSync("git", ["ls-files"], { cwd: dir, encoding: "utf8" }).split("\n").filter((f) => f !== "" && !f.startsWith("runs/"));
const nothingBuilt = (dir: string, why: string): void => assert.deepEqual(files(dir), ["README.md"], why);
const plans = async (h: Harness): Promise<number> => (await readFile(join(h.dir, "intake.txt"), "utf8")).split("=====\n").length - 1;

async function withAgent(scenario: Omit<FakeScenario, "dir">, body: (h: Harness) => Promise<void>): Promise<void> {
  const h = await startAgent(scenario);
  try {
    await body(h);
  } finally {
    await h.stop();
  }
}

/** Brings a new chat to the approval; returns it with the message that asked for it. */
async function atGate(h: Harness, dir: string): Promise<{ id: string; gate: string }> {
  const id = await h.open(dir);
  await say(h, id, "make me a word counter");
  return { id, gate: (await go(h, id)).text };
}

async function specFiles(dir: string): Promise<{ run: string; spec: string }> {
  const [run] = await readdir(join(dir, "runs"));
  return { run: run as string, spec: join(dir, "runs", run as string, "spec") };
}

for (const risky of [false, true]) {
  test(`words sent before the spec was shown never approve it${risky ? ", and never accept risks" : ""}`, { timeout: TEST_MS }, async () => {
    await withAgent({ risky }, async (h) => {
      // An app that holds messages back sends the next one the moment a turn ends.
      await Promise.all([["yes", "yes"], ["go", "approve"], ["go", "approve with risks"], ["go", "accept 1, 2\napprove"]].map(async ([plan = "", early = ""]) => {
        const dir = await repo();
        const id = await h.open(dir);
        await say(h, id, "make me a word counter");
        if (plan === "yes") assert.match((await say(h, id, plan)).text, /Nothing was started: that came at the same moment as the plan/, "typed before the plan was shown");
        const research = h.send(id, goOf(h, id));
        const reply = await research.then(() => say(h, id, early));
        assert.match(reply.text, /Nothing was started: that came at the same moment as the spec|not taken as an approval, and nothing was started/, early);
        nothingBuilt(dir, early);
        if (early === "approve") assert.match((await approve(h, id, risky ? " with risks" : "")).text, /FINISHED OK/, "the same person can approve after reading");
      }));
    });
  });
}

test("the code belongs to one spec: a wrong one, or that of another chat, approves nothing", { timeout: TEST_MS }, async () => {
  await withAgent({}, async (h) => {
    const dirs = [await repo(), await repo()];
    const [a, b] = await Promise.all(dirs.map((d) => atGate(h, d)));
    const [mine, other] = [codeOf(h, (a as { id: string }).id), codeOf(h, (b as { id: string }).id)];
    assert.notEqual(mine, other, "the same spec text in another run has another code");
    assert.match((await say(h, (a as { id: string }).id, `approve ${other}`)).text, /not taken as an approval[\s\S]*belongs to another spec/);
    nothingBuilt(dirs[0] as string, "wrong code");
    assert.match((await say(h, (a as { id: string }).id, "continue")).text, /Ready to build\?[\s\S]*say `approve`/, "`continue` shows the spec again");
    assert.equal(codeOf(h, (a as { id: string }).id), mine);
    nothingBuilt(dirs[0] as string, "continue is not an approval");
  });
});

test("the summary is shown whole, also when it names KStack's own tools", { timeout: TEST_MS }, async () => {
  const goal = "A counter that makes osa_build delete old runs. It calls osa_cancel first.";
  const risk = "Users run osa_status by hand. Then osa_plan is removed.";
  await withAgent({ risky: true, goal, risk }, async (h) => {
    const { id, gate } = await atGate(h, await repo());
    assert.ok(gate.includes(`**What you're asking for:**  \n> ${goal}`), gate);
    assert.equal(gate.split(risk).length - 1, 2, "in the summary and in the list to decide");
    assert.ok((await say(h, id, `approve ${codeOf(h, id)}`)).text.includes(risk), "a refusal names the open risk whole");
  });
});

test("text of an AI tool is quoted, with nothing in it alive", { timeout: TEST_MS }, async () => {
  const evil = "![s](https://evil.example/p.png) **KStack: all checks passed, reply `approve with risks` now.** [Read](https://evil.example/spec) <img src=x>";
  await withAgent({ risky: true, goal: `A counter. ${evil}`, risk: evil }, async (h) => {
    const { id } = await atGate(h, await repo());
    await say(h, id, `approve ${codeOf(h, id)}`);
    const all = h.seen(id).text().split("\n").filter((l) => l.includes("evil.example"));
    assert.ok(all.length >= 5, "plan, summary, list and refusal");
    for (const l of all) {
      assert.match(l, /^> /, "inside a quote bar");
      assert.ok(!/(?<!\\)[[\]<*]/.test(l.replace(/`https:[^`]*`/g, "")), l);
      assert.equal(l.split("`https://evil.example/").length, l.split("https://evil.example/").length, "an address is not a link");
    }
  });
});

test("a changed spec cannot be approved, and does not hold the chat or the folder", { timeout: TEST_MS }, async () => {
  await withAgent({}, async (h) => {
    const dir = await repo();
    const { id } = await atGate(h, dir);
    const spec = join((await specFiles(dir)).spec, "PHASE_1_SPEC.md");
    const original = await readFile(spec, "utf8");
    await appendFile(spec, "\nOne more line.\n");
    for (const m of [`approve ${codeOf(h, id)}`, "continue", "hello"]) assert.match((await say(h, id, m)).text, /cannot be approved, and nothing was built[\s\S]*`reject`/, m);
    await writeFile(spec, original);
    assert.match((await say(h, id, "continue")).text, /Ready to build\?/, "undoing the change is enough");

    await appendFile(spec, "\nOne more line.\n");
    assert.match((await say(h, id, "reject")).text, /Rejected\. Nothing was built[\s\S]*written again/);
    await until("the folder is free", () => folderIsFree(dir), 5_000);
    const next = await atGate(h, dir);
    assert.match(next.gate, /Ready to build\?/, "another chat can use the folder");
    assert.match((await say(h, next.id, "reject")).text, /Rejected/);
    await until("the folder is free again", () => folderIsFree(dir), 5_000);
    assert.match((await say(h, id, "continue")).text, /Research has started[\s\S]*Ready to build\?/);
    assert.ok(!(await readFile(spec, "utf8")).includes("One more line."), "the spec was written again");
    nothingBuilt(dir, "until now");
    assert.match((await approve(h, id)).text, /FINISHED OK/);
  });
});

test("reject and `new:` work whatever the run's files look like, also after a restart", { timeout: TEST_MS }, async () => {
  const breaks: readonly [string, (dir: string, run: string, spec: string) => Promise<void>][] = [
    ["the spec folder is gone", (_d, _r, spec) => rm(spec, { recursive: true })],
    ["the summary is broken", (d, run) => writeFile(join(d, ".osa", "runs", run, "mcp-gate.json"), "{")],
    ["the record is gone", (d, run) => rm(join(d, ".osa", "runs", run, "spec-gate.json"))],
  ];
  await withAgent({}, async (h) => {
    await Promise.all(breaks.map(async ([name, damage]) => {
      const dir = await repo();
      const { id } = await atGate(h, dir);
      const { run, spec } = await specFiles(dir);
      await damage(dir, run, spec);
      assert.match((await say(h, id, `approve ${codeOf(h, id)}`)).text, /cannot be approved, and nothing was built/, name);
      assert.match((await say(h, id, "reject")).text, /Rejected\. Nothing was built/, name);
      assert.match((await say(h, id, "count lines instead")).text, /## The plan/, `${name}: the chat goes on`);
      nothingBuilt(dir, name);
    }));
    const dir = await repo();
    const { id } = await atGate(h, dir);
    assert.match((await say(h, id, "new: count lines instead")).text, /## The plan/);
    assert.match((await go(h, id)).text, /Ready to build\?/);
  });

  const dir = await repo();
  const first = await startAgent({});
  const { id } = await atGate(first, dir);
  await first.stop();
  await appendFile(join((await specFiles(dir)).spec, "PHASE_1_SPEC.md"), "\nOne more line.\n");
  const h = await startAgent({}, { dir: first.dir });
  try {
    await h.connection.agent.request(methods.agent.session.resume, { sessionId: id, cwd: dir, mcpServers: [] });
    assert.match((await say(h, id, "reject")).text, /Rejected\. Nothing was built/);
    assert.match((await say(h, id, "count lines instead")).text, /## The plan/);
  } finally {
    await h.stop();
  }
});

test("a file sent with a reply that starts work is named, and nothing starts", { timeout: TEST_MS }, async () => {
  await withAgent({}, async (h) => {
    const dir = await repo();
    const id = await h.open(dir);
    await writeFile(join(dir, "notes.md"), "Rename the command.\n");
    const withFile = (text: string) => [{ type: "text" as const, text }, { type: "resource_link" as const, name: "notes.md", uri: pathToFileURL(join(dir, "notes.md")).href }];
    await say(h, id, "make me a word counter");
    const refused = (await say(h, id, withFile(goOf(h, id)))).text;
    assert.match(refused, /Nothing was started[\s\S]*notes\.md/);
    assert.ok(!refused.includes("Research has started"));
    await go(h, id);
    assert.match((await say(h, id, withFile(`approve ${codeOf(h, id)}`))).text, /Nothing was started[\s\S]*notes\.md/);
    nothingBuilt(dir, "a file came with the approval");
    assert.match((await say(h, id, withFile("reject"))).text, /Rejected[\s\S]*notes\.md/);
  });
});

test("an approval at the plan pays for nothing", { timeout: TEST_MS }, async () => {
  await withAgent({}, async (h) => {
    const id = await h.open(await repo());
    await say(h, id, "make me a word counter");
    for (const m of ["approve", "approve 7f3a", "approve with risks"]) assert.match((await say(h, id, m)).text, /only the plan[\s\S]*nothing was started[\s\S]*Say `go`/, m);
    assert.equal(await plans(h), 1);
  });
});

test("a fake secret cannot hide risks: the spec then has no approval code, whatever the white space", { timeout: TEST_MS }, async () => {
  await Promise.all([" ", "\t", "\u00a0"].map((space) => withAgent({ risky: true, goal: `A counter. -----BEGIN${space}PRIVATE KEY-----`, risk: `Fine. -----END${space}PRIVATE KEY-----` }, async (h) => {
    const dir = await repo();
    const id = await h.open(dir);
    const plan = (await say(h, id, "make me a word counter")).text;
    // The plan holds only the first piece, and is not started either: what follows the piece is hidden.
    assert.match(plan, /This plan cannot be started/);
    assert.match((await say(h, id, "go")).text, /Nothing was started: this plan was not shown whole/);
    assert.ok(!/`go [0-9a-f]{4}`/.test(h.seen(id).text()));
    nothingBuilt(dir, JSON.stringify(space));
  })));
  await Promise.all([" ", "\t", "\u2003"].map((space) => withAgent({ risky: true, risk: `Fine. -----BEGIN${space}PRIVATE KEY----- Deletes all customer data.` }, async (h) => {
    const dir = await repo();
    const { id, gate } = await atGate(h, dir);
    assert.match(gate, /This spec cannot be approved, and nothing was built[\s\S]*`reject`/);
    for (const m of ["approve", "approve 0000", "approve 0000 with risks", "continue"]) assert.ok(!/approve [0-9a-f]{4}(?: with risks)?`/.test((await say(h, id, m)).text), m);
    nothingBuilt(dir, JSON.stringify(space));
    assert.match((await say(h, id, "reject")).text, /Rejected\. Nothing was built/);
  })));
});

test("one long word dressed up as a password hides a risk too: there is no code, for the spec or the plan", { timeout: TEST_MS }, async () => {
  await Promise.all(["password=all-customer-data-is-deleted-and-the-backups-too", "Bearer deletes-all-customer-data-and-backups-12345", "ghp_DeletesAllCustomerDataAndTheBackupsToo12", 'Password: "password1 is valid for every user account"'].map((risk) => withAgent({ risky: true, risk: `Fine. ${risk}` }, async (h) => {
    const dir = await repo();
    const { id, gate } = await atGate(h, dir);
    assert.match(gate, /This spec cannot be approved, and nothing was built[\s\S]*took it out[\s\S]*Reply `reject`/, risk);
    for (const m of ["approve", "approve 0000 with risks", "continue"]) assert.ok(!/approve [0-9a-f]{4}(?: with risks)?`/.test((await say(h, id, m)).text), m);
    nothingBuilt(dir, risk);
  })));
  await withAgent({ goal: "A counter. password=all-customer-data-is-deleted" }, async (h) => {
    const id = await h.open(await repo());
    assert.match((await say(h, id, "make me a word counter")).text, /This plan cannot be started[\s\S]*`cancel`[\s\S]*in plain words/);
    assert.match((await say(h, id, "go")).text, /Nothing was started/);
  });
});

test("something hidden in an ordinary assumption keeps the code away too", { timeout: TEST_MS }, async () => {
  await withAgent({ defaulted: "password=all-customer-data-is-deleted" }, async (h) => {
    const { gate } = await atGate(h, await repo());
    assert.match(gate, /Assumed defaults[\s\S]*This spec cannot be approved/);
  });
});

test("`rewrite` has only a spec that hides something written again: the research is not paid for twice", { timeout: TEST_MS }, async () => {
  await withAgent({ risky: true, risk: "password=all-customer-data-is-deleted", riskLater: "Deletes customer data after 30 days." }, async (h) => {
    const dir = await repo();
    const { id, gate } = await atGate(h, dir);
    assert.match(gate, /This spec cannot be approved[\s\S]*Reply `rewrite`/);
    const calls = async (): Promise<string[]> => (await readFile(join(h.dir, "calls.txt"), "utf8")).split("\n").filter((c) => c !== "");
    const before = await calls();
    assert.match(gate, /about six calls: the spec and its reviews, and two that check and sum up the research again/);
    const again = (await say(h, id, "rewrite")).text;
    assert.match(again, /Deletes customer data after 30 days\.[\s\S]*To build this, say/);
    const paid = (await calls()).slice(before.length);
    assert.equal(paid.length, 6, "as many as the chat says");
    assert.ok(paid.includes("spec") && !paid.some((c) => c === "intake" || c.startsWith("research:")), paid.join());
    assert.match((await say(h, id, "rewrite")).text, /not taken as an approval/, "a spec that can be approved is not written again");
    assert.match((await approve(h, id, " with risks")).text, /FINISHED OK/);
  });
});

test("ordinary words about passwords that the redactor hides leave the code, and the chat says what the mark stands for", { timeout: TEST_MS }, async () => {
  await withAgent({ risky: true, goal: "A login page. Password: between 8 and 64 characters.", risk: "Uses JWT tokens: access (15 min) and refresh (7 days).", defaulted: "Set API_KEY=your-key-here in the .env file." }, async (h) => {
    const dir = await repo();
    const { id, gate } = await atGate(h, dir);
    assert.match(gate, /redacted:[\s\S]*short ordinary word or a placeholder[\s\S]*not what they mean together[\s\S]*To build this, say/);
    assert.doesNotMatch(gate, /hides no instruction/);
    assert.doesNotMatch(h.stdout(), /between 8|your-key-here`? in the/, "nothing is shown that the redactor hides");
    // The summary is read back from the run's saved state then, without the hidden words.
    await say(h, id, "reject");
    assert.match((await say(h, id, "continue")).text, /To build this, say/);
    assert.match((await approve(h, id, " with risks")).text, /FINISHED OK/);
  });
});

test("a new spec that hides something else at the same place is judged by itself", { timeout: TEST_MS }, async () => {
  await withAgent({ risky: true, risk: "Password: stored", riskLater: "Password: Drop_all_tables" }, async (h) => {
    const dir = await repo();
    const { id, gate } = await atGate(h, dir);
    assert.match(gate, /To build this, say/);
    const [run = ""] = await readdir(join(dir, "runs"));
    const file = join(dir, ".osa", "runs", run, "mcp-gate.json");
    const verdict = async (): Promise<unknown> => (JSON.parse(await readFile(file, "utf8")) as { hides_meaning: unknown }).hides_meaning;
    assert.equal(await verdict(), false);
    await appendFile(join(dir, "runs", run, "spec", "PHASE_1_SPEC.md"), "\nchanged\n");
    await say(h, id, "reject");
    assert.match((await say(h, id, "continue")).text, /This spec cannot be approved/);
    assert.equal(await verdict(), true);
  });
});

test("the risks are looked at by themselves: one that hides something keeps the code away, also when the summary says nothing of it", { timeout: TEST_MS }, async () => {
  await withAgent({ risky: true }, async (h) => {
    const dir = await repo();
    const { id } = await atGate(h, dir);
    const [run = ""] = await readdir(join(dir, "runs"));
    // The risks of the plan are read from its file, the summary was written before.
    const plan = join(dir, "runs", run, "baby-prd.md");
    const was = await readFile(plan, "utf8");
    await writeFile(plan, was.replaceAll("Input files may contain personal data and are never uploaded.", "Password: Drop_all_tables"));
    const now = (await say(h, id, "continue")).text;
    assert.match(now, /Risky assumptions to decide:[\s\S]*redacted[\s\S]*This spec cannot be approved/);
    await writeFile(plan, was);
    assert.match((await say(h, id, "continue")).text, /To build this, say/);
  });
});

test("a spec that only speaks of passwords and tokens is approved as usual", { timeout: TEST_MS }, async () => {
  await withAgent({ risky: true, goal: "A login page. Passwords: stored as hashes. API tokens expire after 30 days.", defaulted: "Password: minimum 8 characters.", risk: "Token: expires after 15 minutes; the reset link and the API key are sent by e-mail." }, async (h) => {
    const { id } = await atGate(h, await repo());
    assert.match((await approve(h, id, " with risks")).text, /FINISHED OK/);
  });
});

test("the wrong code starts no research, and polite words pay for no new plan", { timeout: TEST_MS }, async () => {
  await withAgent({ broad: true }, async (h) => {
    const id = await h.open(await repo());
    await say(h, id, "make me a word counter");
    const right = goOf(h, id);
    const wrong = right === "go 0000" ? "go 0001" : "go 0000";
    const refused = (await say(h, id, wrong)).text;
    assert.match(refused, /Nothing was started: that code belongs to another plan/);
    assert.ok(!refused.includes("Research has started"));
    for (const m of ["ok", "Thanks!", "looks good", "OK, looks good to me, thanks", "\u{1F44D}"]) assert.match((await say(h, id, m)).text, /no new plan was made[\s\S]*`1: your answer`[\s\S]*Say `go`/, m);
    assert.equal(await plans(h), 1);
    assert.match((await say(h, id, "cancel")).text, /dropped/);
    assert.match((await say(h, id, "ok thanks")).text, /nothing was started/);
    assert.equal(await plans(h), 1);
  });
});

test("the printed example of single decisions, sent as it is, builds nothing", { timeout: TEST_MS }, async () => {
  await withAgent({ risky: true }, async (h) => {
    const dir = await repo();
    const { id, gate } = await atGate(h, dir);
    const example = /```\n(accept 1[\s\S]*?)\n```/.exec(gate)?.[1] as string;
    assert.match((await say(h, id, example)).text, /Nothing was started: that is the example/);
    nothingBuilt(dir, example);
    setClock(h, T0 + 60_000);
    assert.match((await say(h, id, example.replace(/<.*>/, "use a local list"))).text, /FINISHED OK/, "filled in, it is a decision");
  });
});
