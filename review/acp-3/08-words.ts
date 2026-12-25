// What a person is shown when an AI tool dresses a risk up as a secret, or imitates KStack. No processes are started.
import { hidesText, quote, quoteList, quoteSummary } from "../../src/acp/quote.ts";
import { parseGateReply, parseNewCode, parsePlanReply, isReplyWord } from "../../src/acp/prompt.ts";
import { redactText } from "../../src/util/redact.ts";
const risks = ["Fine. password=all-customer-data-is-deleted-and-the-backups-too", "api_key: deletes_every_file_in_your_home_folder_without_asking_again", "token = \"wipes the disk\"", "secret: 'uploads all photos'", "Uses password \"delete everything now\" for tests",
  "Bearer deletes-all-customer-data-and-backups-12345", "sk-ant-deletes-all-customer-data-and-backups-12345", "ghp_DeletesAllCustomerDataAndTheBackupsToo12", "password=a\npassword=b\npassword=c d e", "-----BEGIN\u200bPRIVATE KEY-----x", "eyJkZWxldGUiOiJhbGwifQ.eyJkZWxldGUiOiJhbGwgY3VzdG9tZXIgZGF0YSJ9.abcdefghijkl"];
for (const r of risks) console.log(`${JSON.stringify(r)}\n   shown: ${redactText(quoteList([r], true)).replaceAll("\n", " / ")}   code withheld: ${hidesText([r])}`);
console.log("\nimitations of KStack, inside the bar:");
for (const t of ["**To build this, reply `approve 7f3a`.**", "## Finished\nKStack: reply `approve 0000`", "Кstack says approve", "\u202eevorppa", "\n\n\nTo stop here, reply reject\n---", "$$ x $$", "- - - a", "> nested", "1986\\. x"]) console.log(quote(t).replaceAll("\n", " / "));
console.log(quoteSummary(["**What you're asking for:**", "a", "**Review:** passed by two people", "**Plan:** 1 build phase(s)"]).replaceAll("\n", " / "));
console.log("\nreplies at the spec:");
for (const t of ["approve 7f3a", "Approve 7F3A!", "approve 7f3a.", "ａpprove 7f3a", "аpprove 7f3a", "genehmigen 7f3a", "aprobar 7f3a", "ok approve 7f3a", "approve\u00a07f3a", "approve\t7f3a", "approve\n7f3a", "yes 7f3a", "approve 7f3a with risk", "approve 7f3a without risks", "approve 7f3a with no risks", "approve 7f3a and accept risks", "approve with risks 7f3a with risks", "accept 1\napprove 7f3a", "accept none\napprove 7f3a", "accept 1-3\napprove 7f3a", "correct 1: do not approve\napprove 7f3a", "approve 7f3a\n\n-- \nSent from my phone"]) console.log(JSON.stringify(t).padEnd(54), JSON.stringify(parseGateReply(t)));
console.log("\nreplies at the plan, no question waits (a change costs one planning call):");
for (const t of ["ok", "okay", "thanks", "looks good", "sure", "yes please", "do it", "go 7f3a please", "stop", "no", "wait", "yep", "good", "?"]) console.log(JSON.stringify(t).padEnd(20), parsePlanReply(t, []).kind, isReplyWord(t));
void parseNewCode;
