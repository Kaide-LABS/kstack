# Repro scripts written by the area reviewers

Each script uses fakes only (no model, no network). They were written in a scratch folder and copied here; the import paths were rewritten to be
relative to this folder and temp paths to `/tmp/kstack-review` (create it first). Run one with `node review/whole-repo/repros/<file>`.

- `agentB-repro1.ts` – cancel during a part reviewer leaves edits in a part recorded "built" (finding S-3).
- `agentB-repro2.ts` – cancel during `git worktree add` records the entry "kept" for good (S-5).
- `agentB-repro3.ts` – cancel during `installCommand` records the part "failed" for good (S-4).
- `agentC-e1.ts` … `e3.ts` – entry-point experiments: a terminal run seen from MCP, `resume` without the foreground wrapper, a dead owner process.
- `agentD-demo.ts` – unscreened text reaching prompts; the architecture rewrite skipping the directive scan; roles table vs spec-swarm routing.
- `graph.mjs`, `exports.mjs`, `ko_run.mjs` – import graph, unused exports and knock-out line counts behind the dead-weight section.
