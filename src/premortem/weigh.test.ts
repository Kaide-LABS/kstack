import assert from "node:assert/strict";
import { test } from "node:test";
import { weigh, type Weight } from "./premortem.ts";
import type { Finding } from "./premortem.ts";

// What would now start a build stage, on the first real build's case (a word counter for a person) and others.
type Case = readonly [string, Weight, Partial<Pick<Finding, "severity" | "command" | "likelihood" | "harm" | "accepted">>];

const CASES: readonly Case[] = [
  ["the first real build: standard error closed with 2>&-", "note", { command: "python3 wordcount.py missing.txt 2>&-" }],
  ["the same, as the second AI would now describe it", "note", { command: "python3 wordcount.py missing.txt 2>&-", likelihood: "exotic", harm: "minor" }],
  ["standard output on a full disk device", "note", { command: "python3 wordcount.py a.txt > /dev/full" }],
  ["a traceback for a file that does not exist", "fix", { likelihood: "ordinary", harm: "acceptance", severity: "high" }],
  ["a wrong count for an ordinary file", "fix", { likelihood: "ordinary", harm: "wrong_result" }],
  ["the program overwrites the file it reads", "fix", { likelihood: "exotic", harm: "data_loss", severity: "low" }],
  ["a file name is run as a shell command", "fix", { likelihood: "exotic", harm: "security" }],
  ["data lost although the plan mentions it", "fix", { harm: "data_loss", accepted: true }],
  ["words joined by dashes count as one, which the plan allows", "accepted", { accepted: true }],
  ["a UTF-16 file is counted wrongly", "note", { likelihood: "unusual", harm: "wrong_result", severity: "medium" }],
  ["a 4 GB file runs out of memory", "fix", { likelihood: "unusual", harm: "wrong_result", severity: "high" }],
  ["a directory given as the file shows a traceback", "note", { likelihood: "unusual", harm: "minor", severity: "low" }],
  ["the help text has a typing error", "note", { likelihood: "ordinary", harm: "minor", severity: "low" }],
  ["an acceptance criterion broken only in a strange setup", "note", { likelihood: "exotic", harm: "acceptance" }],
  ["a reply that says nothing about likelihood or harm", "fix", {}],
  ["an ordinary log file makes the program crash, shown with a memory limit", "fix", { command: "ulimit -v 200000; python3 wordcount.py app.log", severity: "critical", likelihood: "ordinary", harm: "wrong_result" }],
  ["the same, and the second AI did not say how likely it is", "fix", { command: "ulimit -v 200000; python3 wordcount.py app.log", severity: "high" }],
  ["an ordinary problem of medium weight, shown with a closed stream", "fix", { command: "python3 wordcount.py a.txt 2>&-", likelihood: "ordinary", harm: "wrong_result" }],
  ["another stream than the standard ones is closed", "fix", { command: "exec 9>&- 10>&- 9<&-; python3 wordcount.py a.txt" }],
  ["a serious problem shown on a full disk device", "fix", { command: "python3 wordcount.py a.txt > /dev/full", severity: "high", likelihood: "ordinary" }],
];

test("a proven problem is weighed by who the thing is for and how likely it is", () => {
  for (const [name, expected, f] of CASES) assert.equal(weigh({ severity: "medium", command: "python3 wordcount.py a.txt", ...f }), expected, name);
});
