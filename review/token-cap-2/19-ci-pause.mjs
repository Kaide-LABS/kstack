// Preloaded (node --import) into the Windows-failing test: blocks the test process once, for PAUSE ms, AT ms after its second fake run starts, the way a
// loaded hosted runner does. Usage: see README.
import { performance } from "node:perf_hooks";
const at = Number(process.env.AT ?? 0), pause = Number(process.env.PAUSE ?? 0);
if (pause > 0 && process.argv.some((a) => a.includes("no-progress-stop")) ) {
  const t0 = performance.now();
  setTimeout(() => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, pause); }, at);
  void t0;
}
