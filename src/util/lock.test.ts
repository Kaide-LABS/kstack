// Implements PHASE_1_SPEC.md §1.6 -- lock.test.ts
// Covers §8 acceptance criterion #25 and PHASE_1_SPEC.md §7 FM6's reviewer checklist.
//
// Never imports node:child_process (PHASE_1_SPEC.md §8 acceptance check #8 -- exactly one file,
// src/util/exec.ts, may). Consequently the real-OS-process cases here use processes that already
// exist -- this process (`process.pid`) and its real parent (`process.ppid`, a genuinely different
// OS process, so the cross-process path is exercised for real) -- and a "dead" pid is simulated
// with an implausibly large pid rather than by spawning and killing one. Probe *failures* other
// than ESRCH/EPERM cannot be produced on demand from a real OS at all, so those use `lock.ts`'s
// own `killFn` seam, mirroring the trailing-optional-`*Fn` injection convention used by
// `src/dispatch/run-loop.ts` and `src/cli/run.ts`.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import fsPromises from "node:fs/promises";
import { mkdir, mkdtemp, readFile, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { hostname, tmpdir, uptime } from "node:os";
import { randomUUID } from "node:crypto";
import { syncBuiltinESMExports } from "node:module";
import { InternalError, LockHeldError } from "../domain/errors.ts";
import type { KillProbeFn } from "./lock.ts";
import {
  acquireRunLock,
  currentBootId,
  LOCK_SILENT_MS,
  isProcessAlive,
  processLivenessVerdict,
  readRunLock,
  reclaimIfStaleOrThrow,
  releaseRunLock,
} from "./lock.ts";
import { osaDir, runLockPath } from "./paths.ts";
import { ownStart } from "./process-tree.ts";

const IMPLAUSIBLE_DEAD_PID = 2_147_483_647;

async function freshRepoDir(): Promise<string> {
  return mkdtemp(`${tmpdir()}/osa-lock-test-`);
}

/** A `process.kill`-shaped probe that always fails with `code`, for the error paths a real OS will not produce on demand. */
function killProbeFailingWith(code: string): KillProbeFn {
  return () => {
    const err: NodeJS.ErrnoException = new Error(`simulated ${code} from the liveness probe`);
    err.code = code;
    throw err;
  };
}

/** Writes a lock file directly, bypassing acquireRunLock, so its `host`/`pid` can be chosen freely. */
async function writeLockFile(
  dir: string,
  info: { pid: number; runId: string; host: string; acquiredAt: string; bootId?: string; uptime?: number; pidSpace?: string; born?: string },
): Promise<void> {
  await mkdir(osaDir(dir), { recursive: true });
  await writeFile(runLockPath(dir), JSON.stringify(info, null, 2) + "\n", "utf8");
}

test("isProcessAlive is true for the current process and false for an implausible pid", () => {
  assert.equal(isProcessAlive(process.pid), true);
  assert.equal(isProcessAlive(IMPLAUSIBLE_DEAD_PID), false);
});

test("processLivenessVerdict distinguishes alive, dead, and indeterminate", () => {
  // Real OS processes: this one, and its actual parent -- a genuinely different process.
  assert.equal(processLivenessVerdict(process.pid), "alive");
  assert.equal(processLivenessVerdict(process.ppid), "alive");
  assert.equal(processLivenessVerdict(IMPLAUSIBLE_DEAD_PID), "dead");

  // ESRCH is the ONLY errno that means "no such process".
  assert.equal(processLivenessVerdict(process.pid, killProbeFailingWith("ESRCH")), "dead");
  // EPERM means the process exists but belongs to someone else.
  assert.equal(processLivenessVerdict(IMPLAUSIBLE_DEAD_PID, killProbeFailingWith("EPERM")), "alive");
  // Any other errno means the probe failed, which is not information about the process.
  for (const code of ["EIO", "EACCES", "ENOSYS", "EINVAL"]) {
    assert.equal(processLivenessVerdict(IMPLAUSIBLE_DEAD_PID, killProbeFailingWith(code)), "indeterminate");
  }
  // A throw that is not a Node errno object at all is equally uninformative.
  assert.equal(
    processLivenessVerdict(IMPLAUSIBLE_DEAD_PID, () => {
      throw new Error("probe blew up with no errno");
    }),
    "indeterminate",
  );
});

test("isProcessAlive fails safe: an indeterminate probe reads as alive, not dead", () => {
  // The pid is one that genuinely does not exist -- the ONLY reason to answer true here is that
  // the probe failed and so cannot be trusted to say otherwise.
  assert.equal(isProcessAlive(IMPLAUSIBLE_DEAD_PID, killProbeFailingWith("EIO")), true);
  assert.equal(isProcessAlive(IMPLAUSIBLE_DEAD_PID, killProbeFailingWith("EPERM")), true);
  assert.equal(isProcessAlive(IMPLAUSIBLE_DEAD_PID, killProbeFailingWith("ESRCH")), false);
});

test("acquireRunLock creates a readable lock, then releaseRunLock removes it", async () => {
  const dir = await freshRepoDir();
  try {
    const runId = randomUUID();
    const info = await acquireRunLock(dir, runId);
    assert.equal(info.runId, runId);
    assert.equal(info.pid, process.pid);

    const read = await readRunLock(dir);
    assert.deepStrictEqual(read, info);

    await releaseRunLock(dir, runId);
    assert.equal(await readRunLock(dir), null);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("a second acquire in the same directory while the holder is alive throws LockHeldError (exit 8)", async () => {
  const dir = await freshRepoDir();
  try {
    const first = randomUUID();
    await acquireRunLock(dir, first);

    const second = randomUUID();
    await assert.rejects(
      () => acquireRunLock(dir, second),
      (err: unknown) => {
        assert.ok(err instanceof LockHeldError);
        assert.equal(err.exitCode, 8);
        return true;
      },
    );
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("a lock from before a restart of the computer is free although another program has its process number now; without that proof it stays held", async () => {
  const dir = await freshRepoDir();
  try {
    const left = { pid: process.ppid, runId: randomUUID(), host: hostname(), acquiredAt: new Date(0).toISOString() };
    const look = (): Promise<void> => reclaimIfStaleOrThrow(runLockPath(dir), undefined, 1_000);
    // An older lock, one from this start of the computer, and a restart that cannot be shown: a program that holds it may be alive.
    for (const more of [{}, { uptime: 0 }, { uptime: uptime() - 1 }]) {
      await writeLockFile(dir, { ...left, ...more });
      await assert.rejects(look, LockHeldError, JSON.stringify(more));
    }
    // The computer has been running for a shorter time than when the lock was made.
    await writeLockFile(dir, { ...left, uptime: uptime() + 3_600 });
    await look();
    assert.equal(await readRunLock(dir), null);
    const mine = await acquireRunLock(dir, randomUUID());
    assert.ok(typeof mine.uptime === "number");
    if (process.platform === "linux") {
      assert.ok(typeof mine.bootId === "string");
      await writeLockFile(dir, { ...left, bootId: mine.bootId, uptime: 0 });
      await assert.rejects(look, LockHeldError);
      await releaseRunLock(dir, left.runId);
      await writeLockFile(dir, { ...left, bootId: "another-start", uptime: 0 });
      await look();
      assert.equal(await readRunLock(dir), null);
    }
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("a lock whose holder is gone and whose process number a later program has got, without a restart, is free; one that is still touched, or whose holder lives, is not", async () => {
  const repoDir = await freshRepoDir();
  const path = runLockPath(repoDir);
  await mkdir(osaDir(repoDir), { recursive: true });
  const boot = currentBootId();
  const lock = { pid: process.ppid, runId: "r", host: hostname(), acquiredAt: new Date().toISOString(), ...(boot !== null ? { bootId: boot } : {}), uptime: uptime() };
  // The parent process of this test lives, and it began long after the process this names.
  const left = JSON.stringify({ ...lock, born: process.platform === "linux" ? `${String(boot)} 1` : "1000" });
  await writeFile(path, left);
  const beat = setInterval(() => void utimes(path, new Date(), new Date()).catch(() => undefined), 50);
  try {
    await assert.rejects(reclaimIfStaleOrThrow(path, undefined, 2_000), LockHeldError, "somebody touches it");
  } finally {
    clearInterval(beat);
  }
  await new Promise((r) => setTimeout(r, 200));
  await reclaimIfStaleOrThrow(path, undefined, 300);
  await assert.rejects(readFile(path), /ENOENT/, "taken away");
  // Without the start of its process, or with the right one, the number alone decides, as before.
  for (const born of [{}, { born: await ownStart() }]) {
    await writeFile(path, JSON.stringify({ ...lock, pid: process.pid, ...born }));
    await assert.rejects(reclaimIfStaleOrThrow(path, undefined, 300), LockHeldError);
  }
});

test("another computer of the same name keeps its lock: at once when this one ran before the lock was made, else as long as the holder touches it", async () => {
  const dir = await freshRepoDir();
  try {
    const lockPath = runLockPath(dir);
    const other = { pid: process.ppid, runId: randomUUID(), host: hostname(), uptime: uptime() + 3_600, bootId: "another-computer" };
    const said = (err: unknown): boolean => err instanceof LockHeldError && err.message.includes("another computer or container") && err.message.includes(`delete ${lockPath} by hand`);
    await writeLockFile(dir, { ...other, acquiredAt: new Date().toISOString() });
    const from = Date.now();
    await assert.rejects(() => acquireRunLock(dir, randomUUID()), said);
    assert.ok(Date.now() - from < 5_000, "no waiting");
    // A container that started after the lock was made, or a clock that was changed. The lock is touched by its real holder, this process.
    await rm(lockPath);
    await acquireRunLock(dir, other.runId);
    const old = { ...other, acquiredAt: new Date(0).toISOString() };
    await writeLockFile(dir, old);
    await assert.rejects(() => reclaimIfStaleOrThrow(lockPath, undefined, 8_000), said);
    assert.deepEqual(await readRunLock(dir), old);
    // The holder is gone: nobody touches the lock any more.
    await releaseRunLock(dir, other.runId);
    await writeLockFile(dir, old);
    await reclaimIfStaleOrThrow(lockPath, undefined, 3_000);
    assert.equal(await readRunLock(dir), null);
    assert.ok(LOCK_SILENT_MS >= 30_000);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("of many that find a left-over lock at the same moment, exactly one gets it", async () => {
  const dir = await freshRepoDir();
  try {
    for (let round = 0; round < 10; round++) {
      await writeLockFile(dir, { pid: IMPLAUSIBLE_DEAD_PID, runId: randomUUID(), host: hostname(), acquiredAt: new Date(0).toISOString() });
      const got = await Promise.allSettled(Array.from({ length: 6 }, () => acquireRunLock(dir, randomUUID())));
      const mine = got.flatMap((r) => (r.status === "fulfilled" ? [r.value.runId] : []));
      assert.equal(mine.length, 1);
      assert.ok(got.every((r) => r.status === "fulfilled" || r.reason instanceof LockHeldError));
      assert.deepEqual(await readdir(osaDir(dir)), ["run.lock"]);
      await releaseRunLock(dir, mine[0] as string);
    }
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("a lock whose pid is dead on THIS host is reclaimed automatically", async () => {
  // `host` must be this machine's own hostname: a dead pid is only positive evidence of a gone
  // holder when the pid was minted here. (This test previously used "some-other-host", which the
  // implementation ignored -- see the cross-host test below.)
  const dir = await freshRepoDir();
  try {
    await writeLockFile(dir, {
      pid: IMPLAUSIBLE_DEAD_PID,
      runId: randomUUID(),
      host: hostname(),
      acquiredAt: new Date(0).toISOString(),
    });

    const newRunId = randomUUID();
    const info = await acquireRunLock(dir, newRunId);
    assert.equal(info.runId, newRunId);
    assert.equal(info.pid, process.pid);
    assert.equal(info.host, hostname());
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("a lock recorded on a DIFFERENT host is refused, not reclaimed, even when its pid is dead here", async () => {
  // FM6 / shared-filesystem case: a pid number means nothing across machines. Probing the local
  // process table for a pid minted elsewhere reads "not found" essentially always, which would
  // steal a lock held by a live process on the other host.
  const dir = await freshRepoDir();
  try {
    const foreignHost = `not-${hostname()}-${randomUUID().slice(0, 8)}`;
    const staleInfo = {
      pid: IMPLAUSIBLE_DEAD_PID,
      runId: randomUUID(),
      host: foreignHost,
      acquiredAt: new Date(0).toISOString(),
      // Another computer's start says nothing about a restart of this one.
      bootId: "its-own-start",
      uptime: uptime() + 3_600,
    };
    await writeLockFile(dir, staleInfo);

    await assert.rejects(
      () => acquireRunLock(dir, randomUUID()),
      (err: unknown) => {
        assert.ok(err instanceof LockHeldError);
        assert.equal(err.exitCode, 8);
        // The message must name the actual mismatch, not just "lock held".
        assert.ok(err.message.includes(foreignHost), `message should name the holding host: ${err.message}`);
        assert.ok(err.message.includes(hostname()), `message should name this host: ${err.message}`);
        return true;
      },
    );

    // The foreign lock is still on disk, byte-for-byte its original owner's.
    const stillThere = await readRunLock(dir);
    assert.deepStrictEqual(stillThere, staleInfo);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("an indeterminate liveness probe refuses the reclaim instead of stealing the lock", async () => {
  // The pid here is genuinely dead and the host is genuinely this one, so EVERY other signal says
  // "reclaim me". The only thing standing between this lock and being unlinked is the probe
  // failing with an errno that is not ESRCH -- which the old code collapsed into "dead".
  const dir = await freshRepoDir();
  try {
    const info = {
      pid: IMPLAUSIBLE_DEAD_PID,
      runId: randomUUID(),
      host: hostname(),
      acquiredAt: new Date(0).toISOString(),
    };
    await writeLockFile(dir, info);
    const lockPath = runLockPath(dir);

    await assert.rejects(
      () => reclaimIfStaleOrThrow(lockPath, killProbeFailingWith("EIO")),
      (err: unknown) => {
        assert.ok(err instanceof LockHeldError);
        assert.equal(err.exitCode, 8);
        // It must say WHY it refused, not merely that it did.
        assert.ok(
          err.message.includes("could not be determined"),
          `message should explain the indeterminate probe: ${err.message}`,
        );
        return true;
      },
    );

    // Not unlinked: the untouched lock file is the actual assertion.
    assert.deepStrictEqual(await readRunLock(dir), info);

    // Control: the identical lock with a working probe IS reclaimed, proving the refusal above is
    // caused by the probe failure alone and nothing else about this fixture.
    await assert.doesNotReject(() => reclaimIfStaleOrThrow(lockPath));
    assert.equal(await readRunLock(dir), null);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("a corrupt lock file is treated as stale and reclaimed", async () => {
  const dir = await freshRepoDir();
  try {
    await mkdir(osaDir(dir), { recursive: true });
    await writeFile(runLockPath(dir), "{ this is not valid json", "utf8");

    const newRunId = randomUUID();
    const info = await acquireRunLock(dir, newRunId);
    assert.equal(info.runId, newRunId);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("after a stale reclaim, a live second holder still loses the retry (LockHeldError)", async () => {
  const dir = await freshRepoDir();
  try {
    // Same-host, dead pid -- the reclaimable case (previously written as "some-other-host", which
    // the implementation ignored; it is now refused rather than reclaimed).
    await writeLockFile(dir, {
      pid: IMPLAUSIBLE_DEAD_PID,
      runId: randomUUID(),
      host: hostname(),
      acquiredAt: new Date(0).toISOString(),
    });

    // First acquire reclaims the stale lock and holds it (its pid is now the live current process).
    const holder = randomUUID();
    await acquireRunLock(dir, holder);

    // A second acquire now contends with a genuinely live holder and must fail.
    await assert.rejects(() => acquireRunLock(dir, randomUUID()), LockHeldError);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("who judged a lock left over, but acts late, does not take the new holder's lock away", async () => {
  const dir = await freshRepoDir();
  try {
    const old = { pid: IMPLAUSIBLE_DEAD_PID, runId: randomUUID(), host: hostname(), acquiredAt: new Date(0).toISOString() };
    const next = { ...old, pid: process.pid, runId: randomUUID() };
    await writeLockFile(dir, old);
    // Between the look at the old lock and its removal another process has taken it.
    const late: KillProbeFn = (pid, signal) => {
      writeFileSync(runLockPath(dir), JSON.stringify(next));
      process.kill(pid, signal);
    };
    await assert.rejects(() => reclaimIfStaleOrThrow(runLockPath(dir), late), LockHeldError);
    assert.deepEqual(await readRunLock(dir), next);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("releasing another run's lock throws InternalError and leaves the lock in place", async () => {
  const dir = await freshRepoDir();
  try {
    const owner = randomUUID();
    await acquireRunLock(dir, owner);

    await assert.rejects(() => releaseRunLock(dir, randomUUID()), InternalError);
    const stillThere = await readRunLock(dir);
    assert.equal(stillThere?.runId, owner);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("releasing an already-absent lock is a no-op, not an error", async () => {
  const dir = await freshRepoDir();
  try {
    await assert.doesNotReject(() => releaseRunLock(dir, randomUUID()));
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("readRunLock returns null for a directory with no lock at all", async () => {
  const dir = await freshRepoDir();
  try {
    assert.equal(await readRunLock(dir), null);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("acquireRunLock does not use a check-then-act race (existsSync-style pattern)", async () => {
  // Behavioural proxy for the "wx atomic open, never existsSync-then-write" requirement: two
  // concurrent acquire calls in the same directory must never both succeed.
  const dir = await freshRepoDir();
  try {
    const results = await Promise.allSettled([acquireRunLock(dir, randomUUID()), acquireRunLock(dir, randomUUID())]);
    const succeeded = results.filter((r) => r.status === "fulfilled");
    assert.equal(succeeded.length, 1);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("the lock file on disk matches the LockInfo shape", async () => {
  const dir = await freshRepoDir();
  try {
    const runId = randomUUID();
    await acquireRunLock(dir, runId);
    const raw = await readFile(runLockPath(dir), "utf8");
    const parsed: unknown = JSON.parse(raw);
    assert.deepStrictEqual(Object.keys(parsed as Record<string, unknown>).sort(), [
      "acquiredAt",
      ...(process.platform === "linux" ? ["bootId"] : []),
      "born",
      "host",
      "pid",
      ...(process.platform === "linux" ? ["pidSpace"] : []),
      "runId",
      "uptime",
    ]);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("a lock whose number another program has now is taken over once nobody touches it; one of the holder itself, or without its start time, is not", async () => {
  const dir = await freshRepoDir();
  const holder = { pid: process.ppid, runId: randomUUID(), host: hostname(), acquiredAt: new Date().toISOString(), uptime: uptime() };
  // Alive, and it did not begin then: the number of a build that is gone.
  await writeLockFile(dir, { ...holder, born: "1" });
  await reclaimIfStaleOrThrow(runLockPath(dir), undefined, 100);
  assert.equal(await readRunLock(dir), null);

  // The holder's own start: held.
  const own = await acquireRunLock(dir, "mine");
  assert.equal(typeof own.born, "string");
  assert.equal((await readRunLock(dir))?.born, own.born);
  await assert.rejects(reclaimIfStaleOrThrow(runLockPath(dir), undefined, 100), LockHeldError);
  await releaseRunLock(dir, "mine");

  // An old lock does not say when its holder began: the process number decides, as before.
  await writeLockFile(dir, holder);
  await assert.rejects(reclaimIfStaleOrThrow(runLockPath(dir), undefined, 100), LockHeldError);
});

// ---- a number that somebody had for a moment, and a number that means nothing here ----

/** What a lock of this process, made now, says about its computer and container. */
async function placeOfNow(dir: string): Promise<{ host: string; acquiredAt: string; uptime: number; bootId?: string; pidSpace?: string }> {
  const { pid: _pid, runId, born: _born, uptime: up, ...place } = await acquireRunLock(dir, randomUUID());
  await releaseRunLock(dir, runId);
  return { ...place, uptime: up as number };
}
const nobody = killProbeFailingWith("ESRCH");
/** Somebody has the number at the first `looks` looks, and nobody later. */
const passingBy = (looks: number): KillProbeFn => {
  let asked = 0;
  return (pid, signal) => (++asked <= looks ? undefined : nobody(pid, signal));
};
/** Touches the lock as a holder at work does, until the returned function is called. */
function holderAtWork(dir: string): () => void {
  const beat = setInterval(() => void utimes(runLockPath(dir), new Date(), new Date()).catch(() => undefined), 50);
  // A test that fails before it stops the holder still ends.
  beat.unref();
  return () => clearInterval(beat);
}

test("a lock whose number a short-lived program had for a moment is free once nobody has the number; a number that stays in use, by a program the system says nothing about, keeps it", async (t) => {
  const dir = await freshRepoDir();
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  // No program can have this number, so the system never tells when it began: the case of Windows, where it ended while the system was asked.
  const left = { ...(await placeOfNow(dir)), pid: IMPLAUSIBLE_DEAD_PID, runId: randomUUID(), born: "1" };
  for (const looks of [1, 2]) {
    await writeLockFile(dir, left);
    await reclaimIfStaleOrThrow(runLockPath(dir), passingBy(looks), 300);
    assert.equal(await readRunLock(dir), null);
  }
  await writeLockFile(dir, left);
  await assert.rejects(reclaimIfStaleOrThrow(runLockPath(dir), () => undefined, 300), LockHeldError);
  // Somebody touches it: the number was never one of here.
  const stop = holderAtWork(dir);
  await assert.rejects(reclaimIfStaleOrThrow(runLockPath(dir), passingBy(1), 2_000), LockHeldError);
  stop();
  assert.deepEqual(await readRunLock(dir), left);
});

test("that nobody has the number here does not free the lock of a build at work in another container, or on another computer of the same name", async (t) => {
  const dir = await freshRepoDir();
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const here = { ...(await placeOfNow(dir)), pid: IMPLAUSIBLE_DEAD_PID, runId: randomUUID(), born: "1" };
  const look = (probe: KillProbeFn, ms: number): Promise<void> => reclaimIfStaleOrThrow(runLockPath(dir), probe, ms);
  const { bootId: _bootId, pidSpace: _pidSpace, ...noNames } = here;
  const elsewhere = {
    "another container of this computer": { ...here, pidSpace: "pid:[1]" },
    // Its lock names what ours does not, or the other way round: Windows and its Linux share the folder and the name.
    "another system on this computer": process.platform === "linux" ? noNames : { ...here, bootId: "linux", pidSpace: "pid:[1]" },
    "another computer, by when it was started": { ...here, uptime: Math.max(0, here.uptime - 3_600), acquiredAt: new Date(Date.now() + 3_600_000).toISOString() },
  };
  for (const [which, lock] of Object.entries(elsewhere)) {
    await writeLockFile(dir, lock);
    for (const probe of [nobody, passingBy(1)]) {
      const stop = holderAtWork(dir);
      await assert.rejects(look(probe, 2_000), (err: unknown) => err instanceof LockHeldError && err.message.includes("another computer or container"), which);
      stop();
    }
    assert.deepEqual(await readRunLock(dir), lock, which);
    await new Promise((r) => setTimeout(r, 100));
    await look(nobody, 300);
    assert.equal(await readRunLock(dir), null, `${which}: its holder is gone`);
  }
  // Another computer that was started while this one ran: held at once, also when nobody here has the number, and also when somebody had it for a moment.
  await writeLockFile(dir, { ...here, bootId: "another-computer", uptime: here.uptime + 3_600 });
  for (const probe of [nobody, passingBy(1)]) await assert.rejects(look(probe, 100), LockHeldError);
  // From here: no waiting, as before.
  await writeLockFile(dir, here);
  const from = performance.now();
  await look(nobody, 60_000);
  assert.ok(performance.now() - from < 30_000);
});

test("a lock that cannot be read the whole time says nothing about its holder", async (t) => {
  const dir = await freshRepoDir();
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const lockPath = runLockPath(dir);
  const lock = { ...(await placeOfNow(dir)), pid: IMPLAUSIBLE_DEAD_PID, runId: randomUUID(), born: "1", pidSpace: "pid:[1]", bootId: "x", uptime: uptime() + 3_600, acquiredAt: new Date(0).toISOString() };
  await writeLockFile(dir, lock);
  // The network folder goes away just after the first look: here the name leads to a folder, which cannot be read as a file.
  const aside = `${lockPath}.aside`;
  const goesAway: KillProbeFn = (pid, signal) => {
    renameSync(lockPath, aside);
    mkdirSync(lockPath);
    nobody(pid, signal);
  };
  const back = setTimeout(() => {
    rmdirSync(lockPath);
    renameSync(aside, lockPath);
  }, 700);
  t.after(() => clearTimeout(back));
  await assert.rejects(reclaimIfStaleOrThrow(lockPath, goesAway, 500), LockHeldError);
  await new Promise((r) => setTimeout(r, 900));
  assert.deepEqual(await readRunLock(dir), lock);
});

// ---- two builds that find the same dead lock, a clock that is set, a computer that sleeps ----

/** Runs `then` each time the lock was read while somebody takes it over, before the reader gets the answer. */
function afterLookOfTaker(t: { after: (fn: () => void) => void }, lockPath: string, then: () => void): void {
  const real = fsPromises.readFile;
  const put = (fn: typeof real): void => {
    fsPromises.readFile = fn;
    syncBuiltinESMExports();
  };
  put((async (...args: Parameters<typeof real>) => {
    try {
      return await real(...args);
    } finally {
      if (args[0] === lockPath && existsSync(`${lockPath}.taking`)) then();
    }
  }) as typeof real);
  t.after(() => put(real));
}

test("two builds that find the same dead lock: the later one does not take away the lock that the earlier one makes at that moment", async (t) => {
  const dir = await freshRepoDir();
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const lockPath = runLockPath(dir);
  const mine = JSON.stringify({ ...(await placeOfNow(dir)), pid: process.pid, runId: randomUUID() });
  await writeLockFile(dir, { ...(await placeOfNow(dir)), pid: IMPLAUSIBLE_DEAD_PID, runId: randomUUID(), born: "1" });
  // The earlier build has taken the dead lock away before the later one looks again, and makes its own just after that look.
  afterLookOfTaker(t, lockPath, () => writeFileSync(lockPath, mine));
  const goneMeanwhile: KillProbeFn = (pid, signal) => {
    unlinkSync(lockPath);
    nobody(pid, signal);
  };
  await reclaimIfStaleOrThrow(lockPath, goneMeanwhile, 100);
  assert.equal(await readFile(lockPath, "utf8"), mine);
});

test("an empty lock file that a killed build left is free, and one that another build is just making is not", async (t) => {
  const dir = await freshRepoDir();
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const lockPath = runLockPath(dir);
  await mkdir(osaDir(dir), { recursive: true });
  const leave = async (): Promise<void> => {
    await writeFile(lockPath, "");
    await utimes(lockPath, new Date(0), new Date(0));
  };
  await leave();
  await reclaimIfStaleOrThrow(lockPath);
  assert.equal(existsSync(lockPath), false);
  // Judged as left over; then the other build replaces it by its own, which is still empty.
  await leave();
  const real = fsPromises.open;
  const put = (fn: typeof real): void => {
    fsPromises.open = fn;
    syncBuiltinESMExports();
  };
  t.after(() => put(real));
  put((async (...args: Parameters<typeof real>) => {
    if (args[0] === `${lockPath}.taking`) {
      unlinkSync(lockPath);
      writeFileSync(lockPath, "");
    }
    return real(...args);
  }) as typeof real);
  await assert.rejects(reclaimIfStaleOrThrow(lockPath), LockHeldError);
  assert.equal(existsSync(lockPath), true);
});

test("a clock that is set while a build runs: its lock stays held, and nobody is told to delete it as another computer's", async (t) => {
  const dir = await freshRepoDir();
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  await acquireRunLock(dir, randomUUID());
  const now = Date.now;
  for (const minutes of [5, -5]) {
    t.mock.method(Date, "now", () => now() + minutes * 60_000);
    await assert.rejects(reclaimIfStaleOrThrow(runLockPath(dir), undefined, 100), (err: unknown) => err instanceof LockHeldError && !/another computer|by hand/.test(err.message));
    t.mock.restoreAll();
  }
  await rm(runLockPath(dir));
});

test("a computer that slept while a build waited: the holder gets the whole time to touch its lock after it woke up", async (t) => {
  const dir = await freshRepoDir();
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  await writeLockFile(dir, { ...(await placeOfNow(dir)), pid: IMPLAUSIBLE_DEAD_PID, runId: randomUUID(), born: "1", pidSpace: "pid:[1]", bootId: "x", uptime: uptime() + 3_600, acquiredAt: new Date(0).toISOString() });
  const real = performance.now.bind(performance);
  const began = real();
  t.mock.method(performance, "now", () => real() + (real() - began > 100 ? 3_600_000 : 0));
  setTimeout(() => void utimes(runLockPath(dir), new Date(), new Date()), 1_000);
  await assert.rejects(reclaimIfStaleOrThrow(runLockPath(dir), undefined, 5_000), LockHeldError);
});
