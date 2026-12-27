// A build with fake builders that kills its own process at one point, the way a crash or a power cut does: nothing gets to clean up. The parent (a test)
// reads where the build lies from the first line of stdout and carries it on in its own process.
//
//   node evals/sw5/kill-child.ts <point>      point: a FakePoint of lib.ts, or an event of the build (`combine_done`, `repair_changed_tests`)
//   KSTACK_KILL_AT=... node --import <kill-at-write.ts> evals/sw5/kill-child.ts at-write      killed at one write (see kill-at-write.ts)

import { BuildSession, DEFAULT_SEATS, loadMeetingTask, type FakeOptions } from "./lib.ts";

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
const session = new BuildSession({ task: await loadMeetingTask(), parts: 2, parallel: true, mode: "fake", seats: DEFAULT_SEATS, fake, oneProvider: true, eventsFile: point === "at-write", onEvent: die });
await session.prepare();
process.stdout.write(`${JSON.stringify(session.place())}\n`);
await session.invoke();
process.stdout.write("the build ended without reaching the point\n");
process.exitCode = 9;
