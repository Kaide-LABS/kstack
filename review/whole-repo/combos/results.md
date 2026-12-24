# Combination runs (fake providers) at 729d347

Produced by `node review/whole-repo/combos/run-combos.ts`.

### C01 defaults, sequential, one phase
- ok exit=0 stage=done
- turns: p1 main executor codex-cli, p1 main executor claude-code, p1 main reviewer codex-cli
- text calls: intake github-lookup-summary research:*x3 research-crosscheck spec lateral-architecture architecture-decision implication premortem step14-summary-1 application plain-choices
- warnings: []
- tree: ?? .osa/
(1.1 s)

### C02 swarm, one phase
- ok exit=0 stage=done
- p1:PARTS
- turns: p1 p1-a executor codex-cli, p1 p1-b executor claude-code, p1 main reviewer codex-cli
- warnings: ["phase 1: Turn 0 (reviewer/codex-cli) is reviewing its own prior work: the reviewer seat and the seat whose diff it reviews are the same provider and the same model (role_pins left no other seat eligible, or no second model was set)."]
- review_independence: {"role":"build","author":{"provider":"claude-code","model":null},"reviewer":{"provider":"codex-cli","model":null},"level":"different-family"}
- git worktrees=2 dirs=2
- tree: ?? .osa/
(1.3 s)

### C03 swarm, two phases (phase 2 spec written by the reviewer has Files lines)
- ok exit=0 stage=done
- p1:PARTS | p2:PARTS
- turns: p1 p1-a executor codex-cli, p1 p1-b executor claude-code, p1 main reviewer codex-cli, p2 p2-a executor codex-cli, p2 p2-b executor claude-code, p2 main reviewer codex-cli
- premortem checks: 2
- warnings: ["phase 1: Turn 0 (reviewer/codex-cli) is reviewing its own prior work: the reviewer seat and the seat whose diff it reviews are the same provider and the same model (role_pins left no other seat eligible, or no second mod","phase 2: Turn 0 (reviewer/codex-cli) is reviewing its own prior work: the reviewer seat and the seat whose diff it reviews are the same provider and the same model (role_pins left no other seat eligible, or no second mod"]
(2.2 s)

### C04 swarm + pre-mortem with a confirmed finding (fixPhases default 2)
- ok exit=0 stage=done
- p1:PARTS | p2:seq(Parallel parts are not used: Part A has no 'Files:' line, so its files are not declared.) | p3:seq(Parallel parts are not used: Part A has no 'Files:' line, so its files are not declared.)
- turns: p1 p1-a executor codex-cli, p1 p1-b executor claude-code, p1 main reviewer codex-cli, p2 main executor codex-cli, p2 main executor claude-code, p2 main reviewer codex-cli, p3 main executor codex-cli, p3 main executor claude-code, p3 main reviewer codex-cli
- premortem checks: 3, fix phases: 2
- build: {"ok":true,"exit_code":0,"phases_run":3,"final_state":"D3_BUILD_COMPLETE_PRESENT"}
- warnings: ["Parallel parts were not used for phase 2: Parallel parts are not used: Part A has no 'Files:' line, so its files are not declared.","phase 1: Turn 0 (reviewer/codex-cli) is reviewing its own prior work: the reviewer seat and the seat whose diff it reviews are the same provider and the same model (role_pins left no other seat eligible, or no second mod","The pre-mortem found 1 proven problem(s) after the last stage, so OSA added fix stage 2.","The pre-mortem found 2 proven problem(s) after the last stage, so OSA added fix stage 3.","3 proven problem(s) are still open after 2 fix stage(s), the limit set by premortem.fixPhases.","Pre-mortem finding still open: the counter drops the last word","Pre-mortem finding still open: the counter drops the last word","Pre-mortem finding still open: the counter drops the last word"]
(2.6 s)

### C04s sequential + pre-mortem with a confirmed finding (for comparison with C04)
- ok exit=0 stage=done
- turns: p1 main executor codex-cli, p1 main executor claude-code, p1 main reviewer codex-cli, p2 main executor codex-cli, p2 main executor claude-code, p2 main reviewer codex-cli, p3 main executor codex-cli, p3 main executor claude-code, p3 main reviewer codex-cli
- premortem checks: 3, fix phases: 2
- build: {"ok":true,"exit_code":0,"phases_run":3,"final_state":"D3_BUILD_COMPLETE_PRESENT"}
- warnings: ["The pre-mortem found 1 proven problem(s) after the last stage, so OSA added fix stage 2.","The pre-mortem found 2 proven problem(s) after the last stage, so OSA added fix stage 3.","3 proven problem(s) are still open after 2 fix stage(s), the limit set by premortem.fixPhases.","Pre-mortem finding still open: the counter drops the last word","Pre-mortem finding still open: the counter drops the last word","Pre-mortem finding still open: the counter drops the last word"]
(2.2 s)

### C05 swarm + memory + pre-mortem + stop (part A halts) + resume  [the example named in the brief]
- earlier run in the repo: ok exit=0 stage=done; memory files: .gitignore,conventions.md,decisions.md
- first swarm run: ok exit=0 stage=done; p1:seq(Phase 1 already started building one part at a time, so it stays sequential.) | p2:seq(Parallel parts are not used: Part A has no 'Files:' line, so its files are not declared.) | p3:seq(Parallel parts are not used: Part A has no 'Files:' line, so its files are not declared.)
- a memory fact ("- Technologies/libraries this project documents and relies on: Node.js _(run efe") reached: intake prompt true; spec prompt true; first builder prompt false
- stale BUILD_COMPLETE.md archived: 1
- carry-on: ok exit=0 stage=done; 
- carry-on turns: 
- carry-on text calls: application plain-choices
- premortem checks first/carry-on: 3/0; fix phases: 0
- memory_written first/carry-on: 1/1
- carry-on warnings: ["This run was carried on from its saved spec: intake, research and spec were not repeated.","The build was carried on after it had finished all 1 phases: only the final check and the summary were still to do.","Pre-mortem finding still open: the counter drops the last word","Pre-mortem finding still open: the counter drops the last word","Pre-mortem finding still open: the counter drops the last word"]
- git worktrees=0 dirs=0
- tree: ?? .osa/
(3.5 s)

### C06 second run in a repo with a finished run (stale marker + memory + swarm)
- ok exit=0 stage=done
- p1:seq(Phase 1 already started building one part at a time, so it stays sequential.)
- turns: p1 main executor codex-cli, p1 main executor claude-code, p1 main reviewer codex-cli
- stale marker archived: 1
- warnings: ["An earlier build had left \"BUILD_COMPLETE.md\" in the repository; it was moved to \"docs/previous-builds/BUILD_COMPLETE.before-run-efefefef.md\" (and committed) so this build could start.","Parallel parts were not used for phase 1: Phase 1 already started building one part at a time, so it stays sequential."]
- tree: ?? .osa/
(2.4 s)

### C07 swarm + token cap (providers.maxRunTokens generous: 5,000,000)
- ok exit=0 stage=done
- p1:seq(Parallel parts are not used on a run with a token cap, because the cap counts each part's turns only.)
- turns: p1 main executor codex-cli, p1 main executor claude-code, p1 main reviewer codex-cli
- warnings: ["Parallel parts were not used for phase 1: Parallel parts are not used on a run with a token cap, because the cap counts each part's turns only."]
(1 s)

### C08 sequential + tiny token cap (1000): where does the run stop, and what still runs after?
- THREW RunHaltedError: The run stopped before the call "github-lookup-summary": the token cap of 1000 (providers.maxRunTokens) was reached. Raise or remove providers.maxRunTokens and run it again to carry on. (The stage rep
- turns: none
- text calls made: intake
- warnings: []
(0.1 s)

### C08b sequential + cap that is reached during the build (cap 12,000)
- NOT ok exit=11 stage=build problems=["Phase 1's own runDispatch() call did not complete successfully: The run stopped before turn 0: the token cap of 12000 was reached.."]
- turns: none
- text calls made: intake github-lookup-summary research:*x3 research-crosscheck spec lateral-architecture architecture-decision implication
- last token_breakdown total: 12806
- warnings: ["The run stopped before the call \"step14-summary-1\": the token cap of 12000 (providers.maxRunTokens) was reached. Raise or remove providers.maxRunTokens and run it again to carry on."]
(0.3 s)

### C09 swarm + light level
- ok exit=0 stage=done
- p1:seq(Parallel parts are not used on a light run.) | p2:seq(Parallel parts are not used on a light run.)
- turns: p1 main executor claude-code, p1 main reviewer codex-cli, p2 main executor claude-code, p2 main reviewer codex-cli
- text calls: intake github-lookup-summary research:*x3 research-crosscheck spec lateral-architecture architecture-decision implication step14-summary-1 step14-summary-2 application plain-choices
- premortem checks: 0
- warnings: ["Parallel parts were not used for phase 1: Parallel parts are not used on a light run."]
(1.2 s)

### C10 providers.pool set, swarm build OFF: does anything else change? (spec swarm switch)
- ok exit=0 stage=done
- text calls: intake github-lookup-summary research:*x3 research-crosscheck spec lateral-architecture implication fidelity spec-merge premortem step14-summary-1 application plain-choices
- events: research_swarm,spec_swarm_started,lateral_arch_done,implication_done,spec_swarm_merged
- agents: {"architecture":{"chosen":"planned","why":"The planned architecture is simpler and meets every criterion.","provider":"claude-code"},"implications":{"acceptanceAdded":1,"outOfScopeAdded":0},"application":{"passed":true,"met":3,"unmet":0,"could_not_run":null}}
- warnings: []
(0.9 s)

### C11 spec discussion ON + pool + swarm build (fake debaters answer '{}')
- ok exit=0 stage=done
- p1:PARTS
- text calls: intake github-lookup-summary research:*x3 research-crosscheck spec-debate:*x4 spec lateral-architecture implication fidelity spec-merge premortem step14-summary-1 application plain-choices
- events: research_swarm,spec_discussion_started,spec_discussion_progress,spec_discussion_debater_dropped,spec_discussion_fallback,spec_swarm_started,lateral_arch_done,implication_done,spec_swarm_merged
- warnings: ["The spec discussion could not give a spec (fewer than two debaters are left (D1 dropped at brainstorm: the reply was refused twice: ✖ Invalid input: expected array, received undefined → at proposals; ✖ Invalid input: exp","phase 1: Turn 0 (reviewer/codex-cli) is reviewing its own prior work: the reviewer seat and the seat whose diff it reviews are the same provider and the same model (role_pins left no other seat eligible, or no second mod"]
(1.3 s)

### C12 swarm + cancel while part B is building + resume
- cancelled run: NOT ok exit=25 stage=build problems=["Phase 1's own runDispatch() call did not complete successfully: Phase 1 was built in parts and not every part finished, so the build stopped with every part kept and nothing combined. The run was cancelled and 1 part(s) stopped. Everything built so far is kept, so the run can be resumed. The unfin
- after cancel: git worktrees=2 dirs=2; run.lock present: false; tree: ?? .osa/
- carry-on: ok exit=0 stage=done; p1:PARTS
- carry-on turns: p1 p1-b executor claude-code, p1 main reviewer codex-cli
- carry-on warnings: ["This run was carried on from its saved spec: intake, research and spec were not repeated.","The build was carried on from phase 1: phases 1 to 0 were already finished and kept.","phase 1: Turn 0 (reviewer/codex-cli) is reviewing its own prior work: the reviewer seat and the seat whose diff it reviews are the same provider and the same model (role_pins left no other seat eligible, or no second mod"]
- after carry-on: git worktrees=2 dirs=2
(1.7 s)

### C13 sequential + cancel during the second builder turn + resume (pre-mortem on)
- cancelled run: THREW RunCancelledError: The run was cancelled; no further attempt was made. (hung turns: 1)
- after cancel: run.lock present: false; tree: ?? .osa/
- carry-on: ok exit=0 stage=done
- carry-on turns: p1 main executor codex-cli, p1 main executor claude-code, p1 main reviewer codex-cli
- carry-on text calls: premortem step14-summary-1 application plain-choices
- carry-on warnings: ["This run was carried on from its saved spec: intake, research and spec were not repeated.","The build was carried on at turn 1 of phase 1: phases 1 to 0 and 0 finished turn(s) of phase 1 were kept, and nothing was reset. The unfinished turn ran in a new session: codex-cli has no caller-chosen sessions."]
(1.3 s)

### C14 swarm run stops (part A halts), then carried on with build.parallel.enabled switched OFF
- first: NOT ok exit=11 stage=build problems=["Phase 1's own runDispatch() call did not complete successfully: Phase 1 was built in parts and not every part finished, so the build stopped with every part kept and nothing combined. Part p1-a stopped: the fake builder halted for the test. The unfinished part resumes from its own record when the 
- carry-on (parallel off): NOT ok exit=23 stage=build problems=["Phase 1 was built as parts (p1-a, p1-b), which cannot be carried on as one builder. Nothing was changed."]; 
- carry-on turns: none
- carry-on warnings: ["This run was carried on from its saved spec: intake, research and spec were not repeated."]
- git worktrees=2 dirs=2
(0.5 s)

### C15 sequential run stops at the reviewer, then carried on with the swarm switched ON
- first: NOT ok exit=1 stage=build problems=["Phase 1's own runDispatch() call did not complete successfully: codex-cli: The AI provider stopped with an error (it exited with code 1).."]
- carry-on (swarm on): ok exit=0 stage=done; p1:seq(Phase 1 already started building one part at a time, so it stays sequential.)
- carry-on turns: p1 main reviewer codex-cli
- carry-on warnings: ["This run was carried on from its saved spec: intake, research and spec were not repeated.","The build was carried on at turn 3 of phase 1: phases 1 to 0 and 2 finished turn(s) of phase 1 were kept, and nothing was reset. 2 commit(s) since the turn first started are counted as its work: Harnessify's record of wh","Parallel parts were not used for phase 1: Phase 1 already started building one part at a time, so it stays sequential."]
(1.2 s)

### C16 swarm, two phases, pause after phase 1 (stopAfterPhase) + resume
- first: NOT ok exit=0 stage=build; paused_after_phase=1; memory_written=0
- carry-on: NOT ok exit=11 stage=build problems=["Phase 2's own runDispatch() call did not complete successfully: The main repository has staged files outside .osa. Nothing was merged. Every part is kept, and the build stopped at this phase.."]; p2:PARTS
- carry-on turns: p2 p2-a executor codex-cli, p2 p2-b executor claude-code
- carry-on text calls: plain-choices
- premortem checks first/carry-on: 1/0
- carry-on warnings: ["This run was carried on from its saved spec: intake, research and spec were not repeated.","The build was carried on from phase 2: phases 1 to 1 were already finished and kept. 1 commit(s) from the interrupted attempt were folded back into the working tree so the reviewer still sees that work."]
(1.6 s)

### C17 swarm + partReviewers + pool(maxConcurrent 2)
- ok exit=0 stage=done
- p1:PARTS
- turns: p1 p1-b executor claude-code, p1 p1-a executor codex-cli, p1 p1-b reviewer codex-cli, p1 p1-a reviewer claude-code, p1 main reviewer codex-cli
- events: review_independence,parts_started,part_setup,part_review_started,part_review_done,parts_finished,parts_balance,combine_done,reviewer_defects,combined_review_done
- warnings: ["phase 1: Turn 0 (reviewer/codex-cli) is reviewing its own prior work: the reviewer seat and the seat whose diff it reviews are the same provider and the same model (role_pins left no other seat eligible, or no second mod"]
(1.4 s)

### C18 swarm + a test suite that fails
- NOT ok exit=26 stage=build problems=["Phase 1's own runDispatch() call did not complete successfully: Phase 1: the test command did not pass at 8693bb6b73ea (failed, could not compare). The reviewer still reviewed the work and was told the tests did not pass; its verdict is recorded. The run stopped as unverified; all work is kept and
- p1:PARTS
- turns: p1 p1-a executor codex-cli, p1 p1-b executor claude-code, p1 main executor claude-code, p1 main reviewer codex-cli
- suite runs: baseline:failed,phase:failed,phase:failed,phase:failed
- warnings: ["The test suite was already failing before the build (baseline at e2354b69656c)."]
- carry-on (suite now passes): NOT ok exit=11 stage=build problems=["Phase 1's own runDispatch() call did not complete successfully: An earlier combined-review attempt of phase 1 committed: main is at 9d7d779cfb96b221e70fd640385e270704e7af4a, not the merge 80238ec606ed7532ea41112f788e3eea9a821204. Harnessify does not run a second review over a changed main branch, ; turns: none
(1.5 s)

### C18s sequential + a test suite that fails (for comparison with C18)
- NOT ok exit=26 stage=build problems=["Phase 1's own runDispatch() call did not complete successfully: Phase 1: the test command did not pass at b7db2f089b85 (failed, could not compare). The reviewer still reviewed the work and was told the tests did not pass; its verdict is recorded. The run stopped as unverified; all work is kept and
- carry-on (suite now passes): ok exit=0 stage=done; turns: none; warnings ["This run was carried on from its saved spec: intake, research and spec were not repeated.","The build was carried on after every turn of phase 1 had finished: phases 1 to 0 and 3 finished turn(s) of phase 1 were kept, and nothing was reset."]
- turns: p1 main executor codex-cli, p1 main executor claude-code, p1 main executor claude-code, p1 main reviewer codex-cli
- suite runs: baseline:failed,phase:failed,phase:failed,phase:failed
- warnings: ["The test suite was already failing before the build (baseline at f594884b7618)."]
(1.4 s)

### C19 sequential + cancel during the reviewer + resume: is the pre-mortem run exactly once?
- cancelled run: THREW RunCancelledError: The run was cancelled; no further attempt was made.; premortem checks: 0; memory_written: 0
- carry-on: ok exit=0 stage=done; premortem checks: 1
- carry-on turns: p1 main reviewer codex-cli
- carry-on warnings: ["This run was carried on from its saved spec: intake, research and spec were not repeated.","The build was carried on at turn 3 of phase 1: phases 1 to 0 and 2 finished turn(s) of phase 1 were kept, and nothing was reset. The unfinished turn ran in a new session: codex-cli has no caller-chosen sessions."]
(1.3 s)

### C20 swarm + fallback auto + pool
- ok exit=0 stage=done
- p1:PARTS
- turns: p1 p1-a executor codex-cli, p1 p1-b executor claude-code, p1 main reviewer codex-cli
- warnings: ["phase 1: Turn 0 (reviewer/codex-cli) is reviewing its own prior work: the reviewer seat and the seat whose diff it reviews are the same provider and the same model (role_pins left no other seat eligible, or no second mod"]
(1.2 s)

### C21 swarm + index.enabled false + memory.enabled false + premortem off + application off (everything optional off)
- ok exit=0 stage=done
- p1:PARTS
- text calls: intake spec step14-summary-1 plain-choices
- warnings: ["Research is disabled: the spec was written without researched documentation sources.","phase 1: Turn 0 (reviewer/codex-cli) is reviewing its own prior work: the reviewer seat and the seat whose diff it reviews are the same provider and the same model (role_pins left no other seat eligible, or no second mod","The application check is switched off (agents.application is false): nobody ran the finished project against the acceptance criteria."]
(1 s)

### C22 resume a FINISHED run (resumeBuild on a run that already ended ok)
- first: ok exit=0 stage=done
- carry-on: ok exit=0 stage=done
- carry-on turns: none
- carry-on text calls: application plain-choices
- memory_written first/carry-on: 1/1
- application checks first/carry-on: 1/1
- carry-on warnings: ["This run was carried on from its saved spec: intake, research and spec were not repeated.","The build was carried on after it had finished all 1 phases: only the final check and the summary were still to do."]
- summary commits: 2
(1.4 s)

### C16s sequential, two phases, pause after phase 1 + resume (for comparison with C16)
- first: NOT ok exit=0 stage=build; paused_after_phase=1
- carry-on: ok exit=0 stage=done
- carry-on turns: p2 main executor codex-cli, p2 main executor claude-code, p2 main reviewer codex-cli
- premortem checks first/carry-on: 1/1
- carry-on warnings: ["This run was carried on from its saved spec: intake, research and spec were not repeated.","The build was carried on from phase 2: phases 1 to 1 were already finished and kept. 1 commit(s) from the interrupted attempt were folded back into the working tree so the reviewer still sees that work."]
(1.6 s)

### C23 token cap reached by the LAST turn of the phase: what still calls a model afterwards?
- uncapped: run total 27875, phase 1 undefined; categories {"file_exploration":0,"research_input":4793,"handoffs":13390,"spec_prd":8265,"tool_output":0,"model_output":1427}
- cap 16725: NOT ok exit=11 stage=build problems=["Phase 1's own runDispatch() call did not complete successfully: The run stopped before turn 1: the token cap of 16725 was ; turns 1; model calls after the cap could apply: none; premortem_check 0 skipped 0; cap warnings ["The run stopped before the call \"step14-summary-1\": the token cap of 16725 (providers.maxRunTokens) was reached. Raise or remove providers.maxRunTokens and run it again to carry on."]
- cap 22300: ok exit=0 stage=done; turns 3; model calls after the cap could apply: none; premortem_check 0 skipped 1; cap warnings ["The run stopped before the call \"step14-summary-1\": the token cap of 22300 (providers.maxRunTokens) was reached. Raise or remove providers.maxRunTokens and run it again to carry on.","The pre-mortem of stage 1 was not run: the run's token cap (providers.maxRunTokens) was already reached. The build goes on without it.","The application check was not started: the token cap of 22300 (providers.ma
- cap 26481: ok exit=0 stage=done; turns 3; model calls after the cap could apply: premortem; premortem_check 1 skipped 0; cap warnings ["The run stopped before the call \"step14-summary-1\": the token cap of 26481 (providers.maxRunTokens) was reached. Raise or remove providers.maxRunTokens and run it again to carry on.","The application check was not started: the token cap of 26481 (providers.maxRunTokens) was reached, so nobody ran the finished project against the acceptance criteria."]
(3.1 s)

### C24 swarm, second run in the same repository (first run finished sequentially): does the swarm still engage?
- first run: ok exit=0 stage=done
- second run: ok exit=0 stage=done
- p1:seq(Phase 1 already started building one part at a time, so it stays sequential.)
- turns: p1 main executor codex-cli, p1 main executor claude-code, p1 main reviewer codex-cli
- last commits before the build: chore: run summary for OSA run efefefef-efef-4fef-8fef-000000000034 <- chore: application check for OSA run efefefef-efef-4fef-8fef-000000000034 <- chore: step 14 handoff for phase 1 of OSA run efefefef-efef-4fef-8fef-000000000034 <- chore: pre-mortem for phase 1 of OSA run efefefef-efef-4fef-8fef-000000000034
- warnings: ["An earlier build had left \"BUILD_COMPLETE.md\" in the repository; it was moved to \"docs/previous-builds/BUILD_COMPLETE.before-run-efefefef.md\" (and committed) so this build could start.","Parallel parts were not used for phase 1: Phase 1 already started building one part at a time, so it stays sequential."]
(2 s)
