// Which chat works in a folder. An app may start one agent process per chat (T3 Code does), and the rule "one run at a time in a folder" is kept inside a
// process (src/mcp/tools/osa.ts). This keeps it between the processes, in the way one owner is kept per run (src/osa/run-owner.ts): numbered files in
// `.osa/acp/folder/`, each made by exactly one process, and touched while it works. So of two processes that find a leftover claim at the same moment one
// gets the folder, on every system, and a process number that another program uses after a restart blocks nothing for longer than half a minute.

import { access, constants, mkdir } from "node:fs/promises";
import { lookAtRun, OWNER_SILENT_LOOKS, takeRun } from "../osa/run-owner.ts";
import type { RunOwner } from "../osa/run-owner.ts";
import { osaDir } from "../util/paths.ts";

export const folderClaimDir = (cwd: string): string => `${osaDir(cwd)}/acp/folder`;

export interface FolderClaim {
  /** Aborted when this process was silent for so long (paused, say) that another one took the folder over. */
  readonly lost: AbortSignal;
  /** Gives the folder back once every claim of this process on it is given back. A second call does nothing. */
  release(): Promise<void>;
}

interface Hold {
  readonly owner: RunOwner;
  users: number;
}
/** The folders this process holds now. */
const holds = new Map<string, Hold>();
/** Claims and releases of one folder happen one after another in this process. */
const queues = new Map<string, Promise<unknown>>();

function inTurn<T>(key: string, work: () => Promise<T>): Promise<T> {
  const mine = (queues.get(key) ?? Promise.resolve()).then(work, work);
  queues.set(key, mine);
  return mine;
}

/**
 * Claims the folder for this process. Null when another process works in it. When this process holds it already the claim is given: then the rule inside the
 * process decides. A claim whose process is gone is taken over at once, one that only seems alive after the silence `silentLooks` stands for (30 s). A paused process
 * keeps its claim.
 */
export function claimFolder(cwd: string, silentLooks = OWNER_SILENT_LOOKS): Promise<FolderClaim | null> {
  const dir = folderClaimDir(cwd);
  return inTurn(dir, async () => {
    let hold = holds.get(dir);
    if (hold === undefined || !hold.owner.stillOwns()) {
      holds.delete(dir);
      await mkdir(dir, { recursive: true });
      // On a read-only disk the claim must fail now, not after the wait for the one that is there.
      await access(dir, constants.W_OK);
      const look = await lookAtRun(dir, silentLooks);
      // Where nobody can tell whether the silent process is still the same one, the silence decides: the run itself has an owner of its own.
      const owner = look.heldBy !== null && look.silent?.file === undefined ? null : await takeRun(dir, look);
      if (owner === null) return null;
      hold = { owner, users: 0 };
      holds.set(dir, hold);
    }
    const mine = hold;
    mine.users += 1;
    let given = false;
    return {
      lost: mine.owner.lost,
      release: () => inTurn(dir, async () => {
        if (given) return;
        given = true;
        mine.users -= 1;
        if (mine.users > 0) return;
        if (holds.get(dir) === mine) holds.delete(dir);
        await mine.owner.release();
      }),
    };
  });
}
