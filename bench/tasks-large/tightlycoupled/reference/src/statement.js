import { LedgerError } from "./errors.js";
import { Money } from "./money.js";

export function statement(ledger, account, { from, to } = {}) {
  const currency = ledger.accounts().find((a) => a.name === account)?.currency;
  if (currency === undefined) throw new LedgerError("UNKNOWN_ACCOUNT", String(account));
  ledger.entriesFor(account, { from, to });
  if (from !== undefined && to !== undefined && from > to) throw new LedgerError("BAD_RANGE", `${from} is after ${to}`);
  const all = ledger.entriesFor(account);
  const signed = (e) => (e.debit === account ? e.amount : e.amount.negate());
  let opening = Money.of(0, currency);
  if (from !== undefined) for (const e of all) if (e.date < from) opening = opening.add(signed(e));
  let running = opening;
  const lines = [];
  for (const e of all) {
    if ((from !== undefined && e.date < from) || (to !== undefined && e.date > to)) continue;
    const amount = signed(e);
    running = running.add(amount);
    lines.push({ id: e.id, date: e.date, memo: e.memo, other: e.debit === account ? e.credit : e.debit, amount, balance: running });
  }
  return { account, currency, opening, lines, closing: running };
}

export function renderStatement(st) {
  const out = [`Statement for ${st.account} (${st.currency})`, `Opening balance: ${st.opening.toString()}`];
  for (const l of st.lines) out.push(`${l.date}  ${l.other}  ${l.amount.toString()}  ${l.balance.toString()}${l.memo === "" ? "" : `  ${l.memo}`}`);
  out.push(`Closing balance: ${st.closing.toString()}`);
  return out.join("\n");
}
