// What T3 Code does with an ordinary message typed while an agent works, when its follow-up setting is the default ("steer") and the agent cannot be
// steered: session/cancel, then the message as a new prompt. (T3 Code 4f83dee4: packages/contracts/src/settings.ts followUpBehavior, default "steer";
// packages/provider-acp/src/server/capabilities.ts; apps/server/src/orchestration-v2/CommandPolicy.ts decideSteeringExecution -> "interrupt_restart".)
// Run: node review/acp/08-typing-during-build.ts
import { methods } from "@agentclientprotocol/sdk";
import { hangingPids } from "../../src/acp/client-kit.test.ts";
import { repo, row, say, short, startAgent } from "./kit.ts";

const h = await startAgent({ hang: "turn" });
const id = await h.open(await repo());
await say(h, id, "make me a word counter");
await say(h, id, "go");
const build = h.send(id, "approve");
await hangingPids(h.dir);
const from = h.seen(id).updates.length;
await h.connection.agent.notify(methods.agent.session.cancel, { sessionId: id });
const next = h.send(id, "how is it going?");
await build; await next;
row("person types 'how is it going?' during the build", short(h.seen(id).text(from), 420));
row("then 'continue'", short(await say(h, id, "continue"), 260));
await h.stop();
process.exit(0);
