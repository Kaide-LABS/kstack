// Temporary: names each failed test in a GitHub annotation, which can be read without a sign-in.
const esc = (s) => String(s).replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
export default async function* (source) {
  for await (const e of source) {
    if (e.type !== "test:fail") continue;
    const err = e.data.details?.error;
    if (err?.failureType === "subtestsFailed") continue;
    const cause = err?.cause ?? err;
    yield `::error::${esc(`${e.data.file ?? ""}:${e.data.line ?? 0} ${e.data.name} | ${String(cause?.stack ?? cause).slice(0, 1500)}`)}\n`;
  }
}
