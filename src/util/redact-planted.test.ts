// Two planted sets for the log redactor (docs/osa/FIRST_BUILD_NOTES.md): secrets in the shapes they really come in, and harmless texts that look a little
// like them. The first set must stay hidden whole, the second must come through untouched. Every secret is fake and built from pieces, so that no
// secret scanner sees a whole one here.

import { test } from "node:test";
import assert from "node:assert/strict";
import { redactText } from "./redact.ts";
import { detectCredentialShapedContent } from "../dispatch/chat-log.ts";

const RANDOM = "Zx9Qw8Er7Ty6Ui5Op4As";
const HEX = "9f8e7d6c5b4a39281706f5e4d3c2b1a0";
const LOWER = ["qzkv", "wtrpnx", "bdfgh"].join("");
const NUMBERS = ["8412", "9930", "17"].join("");
const HUNTER = ["hunter", "2-like"].join("");
const LONG = "aB3dE6gH9jK2mN5pQ8sT1vW4yZ7bC0eF";

/** Passwords made of plain words, which look like the name of a field or a function. */
const WORDS = "correctHorse" + "BatteryStapleGarden7";
const TWO_WORDS = "input" + "Output";
const SNAKE = "output" + "_total";

/** `[text, the part that must be gone]`. */
export const PLANTED_SECRETS: readonly (readonly [string, string])[] = [
  // well-known prefixes
  ...["sk-" + "proj-", "sk-" + "ant-api03-", "ghp" + "_", "github" + "_pat_", "glpat" + "-", "sk" + "_live_", "xox" + "b-", "npm" + "_", "hf" + "_", "AIza", "ya29" + ".", "wh" + "sec_"].map((p): readonly [string, string] => [`use ${p}${LONG}Ab12 here`, LONG]),
  ["id AKIA" + "IOSFODNN7EXAMPLE", "IOSFODNN7EXAMPLE"],
  // token = <random>
  ...["token = ", "token=", "token: ", "tokens: ", "tokens = ", "TOKEN=", "access_token = ", "refreshToken: ", "session_tokens = ", "auth_token: ", "input_token = ", "max_tokens = ", "GITHUB_TOKEN="].map((p): readonly [string, string] => [p + RANDOM, RANDOM]),
  [`token = ${HEX}`, HEX],
  [`tokens: ${LOWER}`, LOWER],
  [`token: ${LOWER} is the one`, LOWER],
  [`tokens: ${LOWER} is the one to use`, LOWER],
  [`access tokens: ${"butter" + "cups"} for the test server`, "butter" + "cups"],
  [`api_tokens = ${"butter" + "cups"} for the test server`, "butter" + "cups"],
  [`tokens: ${"butter" + "cups"}`, "butter" + "cups"],
  [`tokens: ${"butter" + "cups"} for the test server`, "butter" + "cups"],
  [`tokens: ${"butter" + "cups"} lines of text`, "butter" + "cups"],
  [`auth_token = ${NUMBERS}`, NUMBERS],
  // passwords
  ...["password: ", "password = ", "PASSWORD=", "db_password: ", "passwd: ", "pwd=", "the password is "].map((p): readonly [string, string] => [p + HUNTER, HUNTER]),
  [`password: ${"butter" + "cups"} for the test server`, "butter" + "cups"],
  [`password: ${"correct" + "Horse"}`, "correct" + "Horse"],
  [`password: ${"required" + "7"}`, "required" + "7"],
  [`secret = ${"input_tok" + "ens"}`, "input_tok" + "ens"],
  [`secret: "${"correct horse " + "battery"}"`, "battery"],
  [`login --password ${HUNTER}`, HUNTER],
  // headers
  [`Authorization: Bearer ${LONG}`, LONG],
  [`curl -H "Authorization: Bearer ${LONG}" https://x.example`, LONG],
  [`authorization: ${LONG}`, LONG],
  [`x-api-key: ${RANDOM}`, RANDOM],
  // in addresses
  [`https://api.example.com/v1?api_key=${RANDOM}&q=1`, RANDOM],
  [`https://api.example.com/v1?access_token=${RANDOM}`, RANDOM],
  [`https://me:${HUNTER}@example.com/x`, HUNTER],
  [`https://api.example.com/v1/${LONG}Ab12`, LONG],
  // in JSON, also JSON inside JSON and next to counts of tokens
  [JSON.stringify({ token: RANDOM }), RANDOM],
  [JSON.stringify({ usage: { input_tokens: 3 }, api_key: RANDOM }), RANDOM],
  [JSON.stringify({ thinkingTokens: 0, password: HUNTER }), HUNTER],
  [`{thinkingTokens:0,password:${HUNTER}}`, HUNTER],
  [`{thinkingTokens:0,apiKey:${RANDOM}}`, RANDOM],
  [`{thinkingTokens:0,cacheReadInputTokens:${RANDOM}}`, RANDOM],
  [`{thinkingTokens:0,id:${RANDOM}}`, RANDOM],
  [`tokens: input_tokens,${RANDOM}`, RANDOM],
  [`tokens = input_tokens+${HUNTER}`, HUNTER],
  [JSON.stringify({ result: JSON.stringify({ secret: RANDOM }) }), RANDOM],
  // after JSON inside JSON that was cut off
  [`\\"token\\":\\"${LOWER} and then cut off, password="${HUNTER}"`, HUNTER],
  [`{\\"token_type\\":\\"limited, input and api_key="${RANDOM}"`, RANDOM],
  // wrapped
  ["sk-" + `ant-api03-${LONG}\n${LONG.toLowerCase()}`, LONG.toLowerCase()],
  ["-----BEGIN " + `PRIVATE KEY-----\n${LONG}\n${LONG}\n-----END PRIVATE KEY-----`, LONG],
  [`auth_token:\n    ${HEX.slice(0, 20)}`, HEX.slice(0, 20)],
  // made of words
  ...["api key: V", "API key V", "**Password:** V", "**token**: V", "`token`: `V`", "| password | V |", "<password>V</password>", "the password is V", 'password => "V"', "token -> V", "token,V", "--tokens V", "Passwort: V", "setx TOKEN V", "curl -u admin:V https://x.example", "const pw: string = \"V\"", 'tokens: ["V"]', "secrets:\n  db: V", "passphrase: V", "apiKeys => V", "V is the password"].map((f): readonly [string, string] => [f.replace("V", WORDS), WORDS]),
  ...["token: ", "token = ", "access_token = ", "MY_BOT_TOKEN=", "sessionTokens: ", "refresh_tokens: ", "bot tokens: "].flatMap((p): readonly (readonly [string, string])[] => [[p + TWO_WORDS, TWO_WORDS], [p + SNAKE, SNAKE]]),
  [`access_token = ${"input_tok" + "ens"}`, "input_tok" + "ens"],
  [JSON.stringify({ token: "inputTok" + "ens" }), "inputTok" + "ens"],
  [`tokens: "${"new model final " + "result"}"`, "final result"],
  // long random words on their own
  [`it printed ${LONG}Ab12`, LONG],
  [`it printed ${LONG}`, LONG],
];

const USAGE = { input_tokens: 3, cache_creation_input_tokens: 1234567, cache_read_input_tokens: 45678, output_tokens: 4321, server_tool_use: { web_search_requests: 0 }, cache_creation: { ephemeral_1h_input_tokens: 1234567, ephemeral_5m_input_tokens: 0 } };
const MODEL_USAGE = { thinkingTokens: 0, cacheCreationInputTokens: 1234567, cacheReadInputTokens: 456789, cacheCreationEphemeral1hInputTokens: 1234567, webSearchRequests: 0, costUSD: 0.12345678, contextWindow: 200000 };
const RESULT = JSON.stringify({ type: "result", usage: USAGE, modelUsage: { "claude-x": MODEL_USAGE } });
const bare = (v: object): string => JSON.stringify(v).replaceAll('"', "");

/** What must come through as it is. The first ones are from the first real build. */
export const PLANTED_HARMLESS: readonly string[] = [
  "total_input_tokens = cache_read_input_tokens + cache_creation_input_tokens + input_tokens",
  "Usage fields read for tokens: input_tokens, output_token...",
  "miscounts tokens: transcript lines summed",
  RESULT,
  JSON.stringify({ stdout: RESULT }),
  JSON.stringify({ usage: USAGE, modelUsage: MODEL_USAGE }, null, 2),
  bare(MODEL_USAGE),
  "{thinkingTokens:0,cacheCreationInputTokens:1234567,cacheReadInputTokens:456789}",
  "thinkingTokens=0,cacheCreationInputTokens=1234567",
  bare(USAGE),
  "thinkingTokens: cacheCreationInputTokensTotal 1234567",
  "The field cacheCreationEphemeral1hInputTokens 1234567 is a part of it",
  "The field cache_creation_ephemeral_1h_input_tokens: 1234567 is a part of it",
  "tokens = usage.input_tokens + usage.output_tokens;",
  "total_tokens += message.usage.output_tokens",
  "max_tokens=max_output_tokens,",
  "outputTokens: totalOutputTokens,",
  "const token = nextToken;",
  "token = refresh_token",
  "sum of tokens: cached tokens count once, fresh tokens count in full",
  "Tokens: counted from the transcript, line by line",
  "prompt_tokens: number of words sent",
  "token_count: estimated from the length",
  "tokens: estimated",
  "The token is base64-encoded before it is sent",
  "Password: required",
  JSON.stringify({ stdout: JSON.stringify({ stdout: RESULT }) }),
  "password: hashed, never kept as it is",
  "one token is about 4 characters",
  "function shouldCountEachTokenOnlyOnce2Times() {}",
  '{"thinkingTokens":1234,"cacheCreationInputTokensPerRequest2":45678}',
  "It counts input_tokens, output_tokens and cache_read_input_tokens.",
];

test("planted secrets: every one stays hidden, alone and in the middle of a text", () => {
  const through = PLANTED_SECRETS.filter(([text, core]) => [text, `Notes.\n${text}\nEnd.`].some((t) => redactText(t).includes(core)));
  assert.deepEqual(through, [], `${String(through.length)} of ${String(PLANTED_SECRETS.length)} got through`);
});

test("planted harmless texts: counts of tokens, names of fields and sentences are not touched, and nobody is warned", () => {
  const hidden = PLANTED_HARMLESS.filter((t) => redactText(t) !== t || detectCredentialShapedContent([t]));
  assert.deepEqual(hidden, [], `${String(hidden.length)} of ${String(PLANTED_HARMLESS.length)} were hidden`);
});
