// Preload: tests cannot delete their temporary folders, so the files a run leaves can be compared afterwards.
import fs from "node:fs"; import { syncBuiltinESMExports } from "node:module"; import { dirname } from "node:path"; import { tmpdir } from "node:os";
const top = (p) => dirname(String(p)) === tmpdir();
const a = fs.promises.rm, b = fs.rmSync;
fs.promises.rm = async (p, o) => (top(p) ? undefined : a(p, o)); fs.rmSync = (p, o) => (top(p) ? undefined : b(p, o)); syncBuiltinESMExports();
