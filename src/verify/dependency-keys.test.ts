// The repository's own package.json depends on exactly the three allowed runtime packages (AC38).
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("package.json dependencies are exactly the ACP SDK, the MCP SDK and zod", async () => {
  const pkg = JSON.parse(await readFile(fileURLToPath(new URL("../../package.json", import.meta.url)), "utf8")) as { dependencies?: Record<string, string> };
  assert.deepEqual(Object.keys(pkg.dependencies ?? {}).sort(), ["@agentclientprotocol/sdk", "@modelcontextprotocol/sdk", "zod"]);
});
