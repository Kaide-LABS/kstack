import type { RunRow } from "./types.ts";

export interface TableRow extends RunRow {
  readonly checks_pass: number;
  readonly checks_total: number;
  /** Swarm rows only: checks failing here that pass in the sequential row of the same task and repeat. null on sequential rows. */
  readonly extra_defects: number | null;
}

/** Checks that fail in `swarm` and pass, by name, in `sequential`. A check the sequential run does not list does not count. */
export function extraDefects(sequential: RunRow, swarm: RunRow): number {
  const seqPass = new Set(sequential.checks.filter((c) => c.pass).map((c) => c.name));
  return swarm.checks.filter((c) => !c.pass && seqPass.has(c.name)).length;
}

export function toTableRows(rows: readonly RunRow[]): TableRow[] {
  return rows.map((r) => {
    const seq = rows.find((o) => o.variant === "sequential" && o.task === r.task && o.repeat === r.repeat);
    return {
      ...r,
      checks_pass: r.checks.filter((c) => c.pass).length,
      checks_total: r.checks.length,
      extra_defects: r.variant === "swarm" && seq !== undefined ? extraDefects(seq, r) : null,
    };
  });
}

/** The module a check belongs to: the text before the first ": " of its name, or null when the name has none. */
export const checkModule = (name: string): string | null => {
  const at = name.indexOf(": ");
  return at > 0 ? name.slice(0, at) : null;
};

/**
 * Failed acceptance checks grouped by module, one line per run that has any, for tasks whose check names start with "<module>: " (fourmods does).
 * Empty when nothing failed or no failing check names a module. Counts only; the names are in results.json.
 */
export function failedByModule(rows: readonly RunRow[]): string[] {
  const lines: string[] = [];
  for (const r of rows) {
    const total = new Map<string, number>();
    const failed = new Map<string, number>();
    for (const c of r.checks) {
      const m = checkModule(c.name);
      if (m === null) continue;
      total.set(m, (total.get(m) ?? 0) + 1);
      if (!c.pass) failed.set(m, (failed.get(m) ?? 0) + 1);
    }
    if (failed.size > 0) lines.push(`- ${r.task} ${r.variant} run ${String(r.repeat + 1)}: ${[...failed].map(([m, n]) => `${m} ${String(n)}/${String(total.get(m) ?? n)} failed`).join(", ")}`);
  }
  return lines;
}

const sec = (ms: number | null): string => (ms === null ? "n/a" : (ms / 1000).toFixed(1));
const int = (n: number | null): string => (n === null ? "n/a" : String(Math.round(n)));
/** A number from a run that ended in an error is not an ordinary timing or count: say so next to it. */
const flag = (text: string, errored: boolean): string => (errored && text !== "n/a" ? `${text} (error)` : text);

/** True when any run carries how the build was split (a benchmark started with --max-parts); only then does the table show the parts columns. */
export const hasPartData = (rows: readonly RunRow[]): boolean => rows.some((r) => r.parts_made !== undefined);

/** Builders at once, or "unknown": the run has no harness times, or its row was written when a run in parts was counted from times the models typed. */
function buildersText(r: RunRow): string {
  if (r.builders_overlapped === undefined) return "n/a";
  const typed = r.builders_clock !== "harness" && (r.parts_made ?? 0) > 0;
  return r.builders_overlapped === null || typed ? "unknown" : String(r.builders_overlapped);
}

export function renderTable(rows: readonly RunRow[]): string {
  const withParts = hasPartData(rows);
  const head = ["task", "variant", "run", "build wall s", "total wall s", "tokens", "token source", "turns", "parts overlapped", ...(withParts ? ["parts made", "builders at once"] : []), "tests pass/fail", "acceptance", "extra defects", "error"];
  const lines = [`| ${head.join(" | ")} |`, `| ${head.map(() => "---").join(" | ")} |`];
  for (const r of toTableRows(rows)) {
    lines.push(
      `| ${[
        r.task,
        r.variant,
        String(r.repeat + 1),
        flag(sec(r.build_wall_ms), r.error !== null),
        flag(sec(r.total_wall_ms), r.error !== null),
        flag(int(r.tokens), r.error !== null),
        r.token_source,
        String(r.turns),
        r.variant === "swarm" ? (r.parallel_engaged === null ? "unknown" : r.parallel_engaged ? "yes" : "no") : "-",
        ...(withParts ? (r.variant === "swarm" ? [r.parts_made === undefined ? "n/a" : String(r.parts_made), buildersText(r)] : ["-", "-"]) : []),
        `${String(r.tests_pass)}/${String(r.tests_fail)}`,
        `${String(r.checks_pass)}/${String(r.checks_total)}`,
        r.extra_defects === null ? "-" : String(r.extra_defects),
        r.error ?? "",
      ].join(" | ")} |`,
    );
  }
  return lines.join("\n");
}
