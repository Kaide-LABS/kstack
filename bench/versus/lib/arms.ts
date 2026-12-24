// What each arm is: its command, its settings, and how its ending is read. Everything the arms have in common (model, limits, starting files, tools on
// PATH, the recording wrapper) is in workspace.ts, so a difference between arms can only come from here.
import { join } from "node:path";
import { ExitCode } from "../../../src/domain/errors.ts";
import { OsaConfig } from "../../../src/domain/osa-config.ts";
import { REVIEW_OPENING } from "./sessions.ts";
import type { Arm } from "./types.ts";

export const MODEL = "claude-sonnet-5-5";

/**
 * Flags of a plain session. "Default tools": no --tools and no --allowedTools. Nobody can answer a permission question, so none are asked; KStack starts
 * its own sessions with the same mode. The last two keep the owner's personal instructions and MCP servers out, exactly as KStack does for its sessions.
 */
export const PLAIN_ARGS = ["-p", "--output-format", "json", "--model", MODEL, "--permission-mode", "bypassPermissions", "--setting-sources", "project", "--strict-mcp-config"] as const;

/** The second session of arm A2. It gets the same request again and a general instruction, nothing about the task. */
export function reviewPrompt(request: string): string {
  return [
    `${REVIEW_OPENING}, in this folder. You did not write their work. Review it critically against the request: read the changes, run the program and the tests, and try inputs that could break it. Fix everything that is wrong or missing, then run the tests again.`,
    "",
    "The request:",
    "",
    request,
  ].join("\n");
}

/** Parts and turns at once for the swarm: the setting of the one measured swarm run (fourindep: four parts, four at once). */
export const SWARM_WIDTH = 4;

/**
 * KStack's settings. They reach KStack through OSA_USER_CONFIG, not through a file in the project, so the starting files are the same for all arms.
 * Only what the test itself needs is set; every other key keeps its default:
 *  - both seats and the list of models KStack may choose from name the test's model, because by default KStack would pick Opus for some seats;
 *  - the swarm arm adds the switch, the number of parts, and a pool, without which one provider runs one turn at a time and nothing is ever parallel.
 */
export function kstackSettings(arm: "kstack" | "kstack-swarm"): Record<string, unknown> {
  const settings = {
    providers: {
      pair: ["claude-code", "claude-code"],
      seatModels: [MODEL, MODEL],
      models: { "claude-code": [MODEL] },
      ...(arm === "kstack-swarm" ? { pool: [{ provider: "claude-code", model: MODEL, maxConcurrent: SWARM_WIDTH }] } : {}),
    },
    ...(arm === "kstack-swarm" ? { build: { parallel: { enabled: true, maxParts: SWARM_WIDTH } } } : {}),
  };
  OsaConfig.parse(settings); // a key KStack does not know must fail here, not after an hour
  return settings;
}

/**
 * KStack's questions and its approval gate, answered without a person and in the same way for every task: `--yes` makes KStack ask nothing (its own
 * suggested answers stand, recorded as its assumptions) and `--accept-risky` approves the plan and the spec as KStack wrote them. No text of ours reaches
 * KStack beyond the request, so it learns nothing the other arms do not.
 */
export const kstackArgs = (program: string, request: string): string[] => [program, request, "--yes", "--accept-risky", "--json"];
export const kstackProgram = (home: string): string => join(home, "dist", "cli", "main.js");

export interface Ending {
  readonly outcome: "finished" | "stopped" | "crashed";
  readonly note: string | null;
}

/** Reads KStack's exit code. Its last self-check can fail a build that is complete and ran to its end: that is a finished run whose result is graded. */
export function kstackEnding(exitCode: number | null, cause: string | null): Ending {
  if (exitCode === ExitCode.OK) return { outcome: "finished", note: null };
  if (exitCode === ExitCode.APPLICATION_CHECK_FAILED) return { outcome: "finished", note: "KStack finished, and its own last check says that something is not met" };
  const name = Object.entries(ExitCode).find(([, v]) => v === exitCode)?.[0];
  if (exitCode === null || name === undefined || exitCode === ExitCode.INTERNAL) return { outcome: "crashed", note: `KStack ended with code ${String(exitCode)}${cause === null ? "" : `: ${cause}`}` };
  return { outcome: "stopped", note: `KStack stopped (${name})${cause === null ? "" : `: ${cause}`}` };
}

export const isKstack = (arm: Arm): arm is "kstack" | "kstack-swarm" => arm === "kstack" || arm === "kstack-swarm";
