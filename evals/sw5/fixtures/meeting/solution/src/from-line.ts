export function fromLine(line: string): { name: string; amount: number } {
  const at = line.lastIndexOf(";");
  if (at < 0) throw new RangeError(`no semicolon in "${line}"`);
  return { name: line.slice(0, at), amount: Number(line.slice(at + 1)) };
}
