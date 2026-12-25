// Preload (node --import): wait HOLD ms before the first rename of a run record, so that two processes are both past their checks when they try to take it.
import fs from "node:fs"; import { syncBuiltinESMExports } from "node:module";
const real = fs.promises.rename; let held = false;
fs.promises.rename = async (...a) => { if (!held && /(mcp|cli)-result\.json$/.test(String(a[0]))) { held = true; await new Promise((r) => setTimeout(r, Number(process.env.HOLD ?? 0))); } return real.apply(fs.promises, a); };
syncBuiltinESMExports();
