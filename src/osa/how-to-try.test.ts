// Which command the last message names (how-to-try.ts): one that is sure to be a command and to be enough, else none.

import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { howToTry } from "./how-to-try.ts";

const sh = (...lines: string[]): string => `\`\`\`sh\n${lines.join("\n")}\n\`\`\`\n`;
const plain = (...lines: string[]): string => `\`\`\`\n${lines.join("\n")}\n\`\`\`\n`;
const PKG = (over: object = {}): Record<string, string> => ({ "package.json": JSON.stringify({ scripts: { start: "node server.js", dev: "node server.js", build: "x", test: "node --test" }, ...over }), "server.js": "" });
const PY = { "wordcount.py": "", "app.py": "", "init_db.py": "", "test_app.py": "" };

async function tried(readme: string, files: Record<string, string>): Promise<string | null | undefined> {
  const dir = await mkdtemp(join(tmpdir(), "kstack-try-"));
  for (const [path, text] of Object.entries({ "README.md": readme, ...files })) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), text);
  }
  const how = await howToTry(dir);
  return how === null ? undefined : how.yourFile === null ? how.command : `${how.command ?? ""} [your own ${how.yourFile}]`;
}

const NAMED: readonly (readonly [string, string, string, Record<string, string>])[] = [
  ["the word counter", "python3 wordcount.py notes.txt [your own notes.txt]", `# Word counter\n\nCounts the words in a text file.\n\n## Use it\n\n${sh("python3 wordcount.py notes.txt")}`, PY],
  ["a file that is there", "python wordcount.py notes.txt", `# W\n${sh("$ python wordcount.py notes.txt", "12")}`, { ...PY, "notes.txt": "a" }],
  ["Python alone is needed", "python3 app.py", `# A\n\n## Requirements\n\n- Python 3.8 or newer\n- Nothing to install.\n\n## Usage\n\n${sh("# start it", "python3 app.py")}`, PY],
  ["no dependencies, said in a sentence", "python3 app.py", `# A\n\nIt has no dependencies to install and needs Python 3.10+.\n\n${sh("python3 app.py")}`, PY],
  ["the same program in two ways, then its tests", "python3 wordcount.py a.txt [your own a.txt]", `# W\n${sh("python3 wordcount.py a.txt", "python3 wordcount.py --lines a.txt")}\n## Tests\n${sh("python3 -m unittest")}`, PY],
  ["the tests first", "python3 app.py", `# A\n## Tests\n${sh("python3 -m unittest")}\n## Run\n${sh("python3 app.py")}`, PY],
  ["what it prints, in a block after it", "python3 wordcount.py a.txt [your own a.txt]", `# W\n${sh("python3 wordcount.py a.txt")}\nIt prints:\n${plain("4")}`, PY],
  ["an npm project that needs nothing installed", "npm start", `# S\n${sh("npm start")}`, PKG()],
  ["a Go program", "go run . hello", `# G\n${sh("go run . hello")}`, { "go.mod": "module x\n" }],
  ["a word in quotes", 'python3 app.py "good morning"', `# A\n${sh('python3 app.py "good morning"')}`, PY],
];

const POINTED: readonly (readonly [string, string, Record<string, string>])[] = [
  ["a web app with an install step and a folder tree", `# App\n${sh("npm install", "npm start")}\n## Files\n${plain("my-app/", "  server.js")}`, PKG()],
  ["a folder tree first", `# App\n${plain("my-app/", "  server.js")}\n${sh("npm start")}`, PKG()],
  ["an address, not a command", `# API\n${plain("GET /todos")}`, PKG()],
  ["only what it prints", `# W\n${plain("4")}`, PY],
  ["an install step in a sentence", `# A\n\nFirst run \`pip install flask\`.\n${sh("python3 app.py")}`, PY],
  ["an install step after the command", `# A\n${sh("python3 app.py")}\n## Setup\n${sh("pip install -r requirements.txt")}`, PY],
  ["the README forgets the install step, the project does not (npm)", `# A\n${sh("npm start")}`, PKG({ dependencies: { express: "^4" } })],
  ["the README forgets the install step, the project does not (Python)", `# A\n${sh("python3 app.py")}`, { ...PY, "requirements.txt": "flask\n" }],
  ["a library under Requirements", `# A\n\n## Requirements\n\n- Python 3.8 or newer\n- flask\n\n## Usage\n\n${sh("python3 app.py")}`, PY],
  ["a step before, in the same block", `# A\n${sh("python3 init_db.py", "python3 app.py")}`, PY],
  ["a step before, in another block", `# A\n## Prepare\n${sh("python3 init_db.py")}\n## Run\n${sh("python3 app.py")}`, PY],
  ["a step before, in a sentence", `# A\nRun \`python3 init_db.py\` once.\n${sh("python3 app.py")}`, PY],
  ["a key that must be set", `# A\nPut your key into \`OPENAI_API_KEY\`.\n${sh("python3 app.py")}`, PY],
  ["a file to write first", `# A\nWrite this:\n\`\`\`json\n{"port": 1}\n\`\`\`\n${sh("python3 app.py")}`, PY],
  ["another folder first", `# A\n${sh("cd my-app", "python3 app.py")}`, PY],
  ["only tests", `# A\n${sh("npm test")}\n${sh("python3 -m pytest")}`, { ...PY, ...PKG() }],
  ["a test file run by hand", `# A\n${sh("python3 test_app.py")}`, PY],
  ["a script that only builds", `# A\n${sh("npm run build")}`, PKG()],
  ["a script the project does not have", `# A\n${sh("npm run serve")}`, PKG()],
  ["a file the project does not have", `# A\n${sh("python3 main.py")}`, PY],
  ["a placeholder", `# A\n${sh("python3 wordcount.py <file>")}`, PY],
  ["a placeholder in words", `# A\n${sh("python3 wordcount.py path/to/file.txt")}`, PY],
  ["a pipe", `# A\n${sh("cat a.txt | python3 wordcount.py")}`, PY],
  ["a file it writes", `# A\n${sh("python3 wordcount.py a.txt -o out.csv")}`, PY],
  ["a program nobody knows", `# A\n${sh("wordcount notes.txt")}`, PY],
  ["a way out of the project", `# A\n${sh("python3 ../x.py")}`, PY],
  ["a block that is not closed", "# A\n```sh\npython3 app.py\n", PY],
  ["a second program that must run too", `# A\n${sh("npm start")}\nThen, in another terminal:\n${sh("node server.js")}`, PKG()],
  ["nothing about use", "# A\nA fine thing.\n", PY],
];

test("a command is named when it starts something of the project and nothing comes before it", async () => {
  for (const [what, expected, readme, files] of NAMED) assert.equal(await tried(readme, files), expected, what);
});

test("in any doubt no command is named, and the README is pointed at", async () => {
  for (const [what, readme, files] of POINTED) {
    assert.equal(await tried(readme, files), null, what);
    assert.equal(await tried(readme.replaceAll("\n", "\r\n"), files), null, `${what}, with the line ends of Windows`);
  }
  assert.equal(await tried("", PY), undefined, "no README, nothing to point at");
});
