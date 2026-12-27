// A build with fake builders that kills its own process at one point, the way a crash or a power cut does: nothing gets to clean up. The parent (a test)
// reads where the build lies from the first line of stdout and carries it on in its own process.
//
//   node evals/sw5/kill-child.ts <point>      point: a FakePoint of lib.ts, or an event of the build (`combine_done`, `repair_changed_tests`)
//   KSTACK_KILL_AT=... node --import <kill-at-write.ts> evals/sw5/kill-child.ts at-write [reviewers]      killed at one write (see kill-at-write.ts)
//   With KSTACK_CARRY_ON=<that first line of an earlier child> the child carries that build on instead of beginning one; KSTACK_PREMORTEM=<JSON array of
//   replies> is what the pre-mortem's AI answers.

import { BuildSession, killedBuildSpec, type BuildPlace, type FakeOptions } from "./lib.ts";

const point = process.argv[2] ?? "";
const die = (at: string): void => {
  if (at === point) process.kill(process.pid, "SIGKILL");
};
/** A killed process is gone at once on every system, but the call returns first: nothing more may be done here. */
const fake: FakeOptions = {
  at: async (p) => {
    die(p);
    if (p === point) await new Promise(() => setInterval(() => undefined, 1000));
  },
};
const earlier = process.env["KSTACK_CARRY_ON"];
const replies = process.env["KSTACK_PREMORTEM"];
const session = new BuildSession(
  { ...(await killedBuildSpec(process.argv[3] === "reviewers")), fake, eventsFile: point === "at-write", onEvent: die, ...(replies !== undefined ? { premortemReplies: JSON.parse(replies) as string[] } : {}) },
  earlier !== undefined ? (JSON.parse(earlier) as BuildPlace) : undefined,
);
await session.prepare();
process.stdout.write(`${JSON.stringify(session.place())}\n`);
await session.invoke();
process.stdout.write("the build ended without reaching the point\n");
process.exitCode = 9;
