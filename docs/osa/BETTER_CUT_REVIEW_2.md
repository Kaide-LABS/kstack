# Second review of the better cut (2026-12-26, code `dd3b887`, `main` at `ebdd51a`)

**Verdict: no blockers.** Reviewed: only the repair and the join with main. Fake AI tools only, no paid call.

**Commit that may be merged:** `51b432ce154bbd0a89dace44717050ec7d85856d` (`feat/better-cut`). Its code is `dd3b887`; the two commits after it change only `BETTER_CUT_REPAIR.md`.

**1. The first review's blockers are repaired**
- *Private paths:* 33 reasons (Linux, macOS, Windows, WSL, network, `~`, home variables, Markdown links, quotes), each plain and with ordinary colour codes, a code inside the path, and a terminal link. Every normally written full path was hidden; only the file's name was shown. What still gets through is under "Fix later" 2.
- *Names:* `SessionStore`, `RunLoop`, `.gitignore`, `Gemfile`, `.env`, `go.mod`, `App` in backticks and `src\store\index.ts` are accepted. Of 47 ordinary reasons, 7 were still refused: see 3.
- *Ordinary reasons* are quoted whole, except those in 4.

**2. The clearing**
- *`continue` after a kill:* works in the suite's kill tests and in my own real kills of the ACP process. The online run 51960037398 on `dd3b887` is green, Windows included.
- *Deletes only its own:* another branch, a person's file in the part's folder, and a commit made there during a wait were all kept.
- *Ends:* a folder held for good gave up after 6.5 s, a stuck branch after 7 to 8 s. Each git step has a time limit of its own.
- *Sentence:* plain, names the part and the reason, shows no path. "Nothing was built" means this try: a part or phase finished earlier is kept.
- *Paid for:* nothing on the try that shows this sentence (0 AI calls). The repair report's "builds nothing" is too broad, though: if another process seems to hold the lock of a part already in the parts index, the sentence does not come, and the other part is built and paid for. It is kept, and the next `continue` finished the run without paying for it again. Main does the same.

**3. The join:** main has not moved since `ebdd51a` and is fully contained. Git's own merge of the two sides gives exactly the files of `dd5bbdc`, so nothing of main is lost. Types pass. Full suite in two halves side by side: 4297 tests, 4250 passed, 46 skipped, 1 failed. That one (`watch-e2e.test.ts`) needs `npm run build`, which I had not run first; after a build it passes. It is not a code fault.

**Fix later** (1, 2a and 3 tried together: types and 100 related tests pass, not the full suite)
1. **A run can get stuck for good after "Reply `continue` to try again".** Needs a stop or kill before the part is in the parts index, *and* a part branch that git will not delete for over 6 s. The next `continue` then skips the part, pays for the other one, and every later one ends with "The branch ... already exists". Rare, and main gets stuck the same way, so not a blocker, but it is the first thing to repair. In `clearUnstartedParts`, skip a removed part only when its branch is gone too: `e.state === "removed" && part === undefined && (await tipOf(repoDir, e.branch).catch(() => null)) === null`. With it, the same kill was finished by the second `continue`.
2. **Unusual forms still show a private path:** (a) after the rare codes `ESC ( B` or `U+009B`; repair: `ANSI` in `part-split.ts` also takes `\u009b` as a start, and `\u001b[ -/]+[0-~]`. (b) After a colour code that has lost its ESC (`[31m/home/...`), or written without its start (`home/jane/...`, `Users\jane\...`). (c) A folder with a space can leave one word of its name: `/Users/jane/My SecretClient stuff/a.ts` shows `SecretClient`.
3. `HTTPServer`, `APIClient`, `URLParser`, `IStore` without backticks still count as no name, which costs one more spec call. The planner is now told to use backticks, and then they count. Repair: `isCodeWord` also accepts `/^[A-Z]+[A-Z][a-z][a-z0-9]+[A-Za-z0-9]*$/`. `Store::save`, a folder name and a plain word such as "parser" stay refused.
4. Some paths inside the project are taken for private ones, so only the file's name is shown: `../lib/b.ts`, `app/[locale]/blog/page.tsx`, `@/lib/store.ts`, and a route such as `/users/:id/orders`. For `@/lib/store` the person is told that it "names a place outside the project", which is not true.
5. Not shown by anyone: why Windows could not clear the part, and that a real model cuts better with these words.

MERGE VERDICT: YES
