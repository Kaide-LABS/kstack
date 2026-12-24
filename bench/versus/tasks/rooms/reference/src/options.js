import { InputError } from "./times.js";

export function readOptions(args, { required = [], optional = [], positional = 0 }) {
  const known = new Set([...required, ...optional]);
  const opts = {};
  const rest = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!a.startsWith("--")) {
      rest.push(a);
      continue;
    }
    const name = a.slice(2);
    if (!known.has(name)) throw new InputError(`unknown option ${a}`);
    if (Object.hasOwn(opts, name)) throw new InputError(`${a} is given twice`);
    const value = args[(i += 1)];
    if (value === undefined || value.trim() === "" || value.startsWith("--")) throw new InputError(`${a} needs a value`);
    opts[name] = value.trim();
  }
  for (const r of required) if (!Object.hasOwn(opts, r)) throw new InputError(`--${r} is missing`);
  if (rest.length !== positional) throw new InputError(positional === 0 ? `unexpected "${rest[0]}"` : "give one booking number");
  return { opts, rest };
}
