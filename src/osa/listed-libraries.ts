// The libraries a project says it needs. A module that is not found and is one of these is not installed, which says nothing about the project's tests.
// Any other module that is not found may well be the project's own, and then its tests have failed.

import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { MissingLibrary } from "./tests-passed.ts";

/** Libraries whose module has another name than the package. */
const MODULES: Readonly<Record<string, readonly string[]>> = {
  attrs: ["attr"], beautifulsoup4: ["bs4"], discord_py: ["discord"], djangorestframework: ["rest_framework"], faiss_cpu: ["faiss"], grpcio: ["grpc"],
  mysqlclient: ["mysqldb"], opencv_python: ["cv2"], opencv_python_headless: ["cv2"], pillow: ["pil"], protobuf: ["google"], pycryptodome: ["crypto"],
  pyjwt: ["jwt"], pymupdf: ["fitz"], pyserial: ["serial"], python_dateutil: ["dateutil"], python_docx: ["docx"], python_multipart: ["multipart"],
  python_pptx: ["pptx"], pyyaml: ["yaml"], pyzmq: ["zmq"], scikit_image: ["skimage"], scikit_learn: ["sklearn"], setuptools: ["pkg_resources"],
  websocket_client: ["websocket"],
};

const plain = (name: string): string => name.toLowerCase().replace(/[-.]/g, "_");

async function textOf(path: string): Promise<string> {
  return readFile(path, "utf8").catch(() => "");
}

/** The package a requirement such as `PyYAML>=6` or `requests[socks]` names; null for an option (`-r`, `-e`) and anything else. */
const requirementName = (line: string): string | null => /^[ \t]*([A-Za-z0-9][A-Za-z0-9._-]*)[ \t]*(?:$|[[<>=!~;@#(])/.exec(line)?.[1] ?? null;

/** The names in pyproject.toml, Pipfile and setup.cfg, read line by line: KStack has no TOML reader. */
function namesInTables(text: string): string[] {
  const names: string[] = [];
  let table = "";
  let inList = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^[ \t]*#/.test(line)) continue;
    const header = /^\[\[?([^\]]+)\]\]?[ \t]*(?:#.*)?$/.exec(line)?.[1];
    if (header !== undefined && !inList) {
      table = header.replace(/["' ]/g, "");
      continue;
    }
    if (/^(?:packages|dev-packages)$|^tool\.poetry\..*dependencies$/.test(table)) {
      const key = /^["']?([A-Za-z0-9][A-Za-z0-9._-]*)["']?[ \t]*=/.exec(line)?.[1];
      if (key !== undefined && key !== "python") names.push(key);
      continue;
    }
    if (table === "options" || table.startsWith("options.extras")) {
      // setup.cfg: the items of a list are indented under its key.
      const name = /^[ \t]/.test(line) ? requirementName(line) : null;
      if (name !== null) names.push(name);
      continue;
    }
    const starts = (table === "project" && /^dependencies[ \t]*=[ \t]*\[/.test(line)) || ((table === "project.optional-dependencies" || table === "dependency-groups") && /=[ \t]*\[/.test(line));
    if (!inList && !starts) continue;
    for (const m of line.matchAll(/"([^"]*)"|'([^']*)'/g)) {
      const name = requirementName(m[1] ?? m[2] ?? "");
      if (name !== null) names.push(name);
    }
    // The list ends at a bracket outside every quoted requirement (`x[extra]` has its own).
    inList = !line.replace(/"[^"]*"|'[^']*'|#.*$/g, "").includes("]");
  }
  return names;
}

async function pythonModules(dir: string): Promise<Set<string>> {
  const names: string[] = [];
  const own = /^\[project\]\s*(?:.*\n)*?name[ \t]*=[ \t]*["']([^"']+)["']/m.exec(await textOf(join(dir, "pyproject.toml")))?.[1];
  const lists = (await readdir(dir).catch(() => [])).filter((n) => /^requirements[\w.-]*\.(?:txt|in)$/.test(n));
  for (const n of await readdir(join(dir, "requirements")).catch(() => [])) if (/\.(?:txt|in)$/.test(n)) lists.push(join("requirements", n));
  for (const list of lists) {
    for (const line of (await textOf(join(dir, list))).split(/\r?\n/)) {
      const name = requirementName(line);
      if (name !== null) names.push(name);
    }
  }
  for (const file of ["pyproject.toml", "Pipfile", "setup.cfg"]) names.push(...namesInTables(await textOf(join(dir, file))));
  const listed = /install_requires[ \t]*=[ \t]*\[((?:"[^"]*"|'[^']*'|[^\]"'])*)\]/.exec(await textOf(join(dir, "setup.py")))?.[1] ?? "";
  for (const m of listed.matchAll(/"([^"]*)"|'([^']*)'/g)) names.push(requirementName(m[1] ?? m[2] ?? "") ?? "");

  const modules = new Set<string>();
  for (const name of names.map(plain)) {
    if (name === "" || (own !== undefined && name === plain(own))) continue;
    for (const module of [name, name.replace(/^python_/, ""), name.replace(/_(?:python|binary)$/, ""), ...(MODULES[name] ?? [])]) modules.add(module);
  }
  return modules;
}

/** The packages package.json lists, without the project's own (itself, and others kept in its folders). */
async function nodePackages(dir: string): Promise<Set<string>> {
  const found = new Set<string>();
  let pkg: Record<string, unknown>;
  try {
    pkg = JSON.parse(await textOf(join(dir, "package.json"))) as Record<string, unknown>;
  } catch {
    return found;
  }
  for (const key of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]) {
    for (const [name, version] of Object.entries((pkg?.[key] ?? {}) as Record<string, unknown>)) {
      if (name !== pkg["name"] && !/^(?:file|link|workspace|portal):/.test(String(version))) found.add(name);
    }
  }
  return found;
}

/** Whether Node, looking from `dir`, has a folder for the package: then it is installed, and what was not found is something else. */
function installed(dir: string, name: string): boolean {
  for (let at = dir; ; at = dirname(at)) {
    if (existsSync(join(at, "node_modules", name))) return true;
    if (dirname(at) === at) return false;
  }
}

/** Reads the project's lists as they are now: a build may add to them. */
export async function listedLibraries(dir: string): Promise<MissingLibrary> {
  const python = await pythonModules(dir);
  const node = await nodePackages(dir);
  return (module, language) => {
    if (language === "python") {
      const own = ["", "src"].some((at) => existsSync(join(dir, at, module)) || existsSync(join(dir, at, `${module}.py`)));
      return !own && python.has(plain(module));
    }
    const name = module.split("/").slice(0, module.startsWith("@") ? 2 : 1).join("/");
    return node.has(name) && !installed(dir, name);
  };
}
