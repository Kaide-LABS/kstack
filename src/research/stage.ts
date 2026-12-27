// The research stage of the spec phase (WS3): outline + fields from the locked PRD -> tool-driven academic
// and prior-art lookups -> one web-search agent per item (batched, resumable, validated) -> mandatory
// documentation check -> compiled report -> cross-provider check. Runs unattended after the lock.

import { mkdir, readdir, writeFile } from "node:fs/promises";
import { StageError } from "../domain/errors.ts";
import type { BabyPrd } from "../domain/intake.ts";
import { resolvePool } from "../domain/osa-config.ts";
import type { OsaConfig } from "../domain/osa-config.ts";
import type { Outline } from "../domain/research.ts";
import type { ProviderId } from "../domain/run.ts";
import type { TextCall } from "../ports/text-provider.ts";
import { ADAPTER_REGISTRY } from "../adapters/registry.ts";
import { isTextCapable } from "../ports/text-provider.ts";
import type { EventSink } from "../osa/events.ts";
import { commitPaths } from "../verify/git.ts";
import { repoRelToAbs } from "../util/paths.ts";
import { redactJson, redactText } from "../util/redact.ts";
import { runAcademicSearch } from "./academic.ts";
import type { AcademicResult } from "./academic.ts";
import { runAllItems } from "./agent.ts";
import type { ItemOutcome, ResearchSwarm, ReuseCandidate, ReuseSeam } from "./agent.ts";
import { appendCrosscheck } from "./report.ts";
import { crossCheckReport } from "./crosscheck.ts";
import type { CrosscheckResult } from "./crosscheck.ts";
import { assertDocsPresent, collectDocs } from "./docs.ts";
import type { DocsReport } from "./docs.ts";
import { runGithubLookup } from "./github-lookup.ts";
import type { PriorArtResult } from "./github-lookup.ts";
import type { HttpDeps, MinIntervalLimiter } from "./net/http.ts";
import { limitNote, limitResearch, withoutDoubles } from "./limit.ts";
import type { AlreadyRead } from "./limit.ts";
import { buildFields, buildOutline, docsItemTitle, docsTargetOf, writeOutlineFiles } from "./outline.ts";
import { flagsOf, screenUntrusted } from "../osa/untrusted.ts";
import { compileReport } from "./report.ts";
import { chooseResearchProviders, joinProviderNames, pickResearchSwarm, swarmFileAccessWarnings } from "./routing.ts";
import { classifyModel } from "../adapters/model-classes.ts";
import { describeIndependence, independenceOf } from "../domain/independence.ts";
import type { Independence, Seat } from "../domain/independence.ts";
import type { ResearchRouting } from "./routing.ts";

/** Inputs of {@link runResearchStage}. */
export interface ResearchStageInput {
  readonly repoDir: string;
  readonly runId: string;
  readonly prd: BabyPrd;
  readonly config: OsaConfig;
  readonly textCall: TextCall;
  readonly events: EventSink;
  /** Whether a provider has built-in web search. Default: the adapter registry's declared capability. */
  readonly hasWebSearch?: (p: ProviderId) => boolean;
  readonly http?: HttpDeps;
  readonly arxivLimiter?: MinIntervalLimiter;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly nowIso?: () => string;
  /** Commit the research artifacts (default true; tests may disable). */
  readonly commit?: boolean;
  /** Path to the global memory database for documentation reuse (tests pass a temp path; production uses the default/`OSA_MEMORY_DB`). */
  readonly memoryDbPath?: string;
  /** A light run's cap on sources per documentation target; absent for a full run. */
  readonly maxSourcesPerTarget?: number;
  /** Whether a provider's web-enabled call has no file access. Default: the adapter registry's declared containment (see the routing below). */
  readonly hasNoFileAccess?: (p: ProviderId) => boolean;
  /** The run's dispatch scheduler: research items lease their provider from it when `providers.pool` is set. Absent: no swarm. */
  readonly scheduler?: { acquire(provider: ProviderId): Promise<{ release(): void }> };
}

/** What the stage produced. */
export interface ResearchStageResult {
  readonly skipped: boolean;
  readonly researchDirRel: string;
  readonly reportRel: string;
  readonly reportMd: string;
  readonly outline: Outline | null;
  readonly outcomes: readonly ItemOutcome[];
  readonly docs: DocsReport;
  readonly academic: AcademicResult | null;
  readonly priorArt: PriorArtResult | null;
  readonly routing: ResearchRouting | null;
  readonly crosscheck: CrosscheckResult | null;
  readonly warnings: readonly string[];
  /** What `research.maxItems` left out of an approved plan here, in words; null when nothing was. */
  readonly limited: string | null;
}

/** What an interrupted run left in `resultsDir`: a result per item, named after the item as the whole plan names it. */
async function alreadyRead(prd: BabyPrd, config: OsaConfig, resultsDir: string): Promise<AlreadyRead> {
  const files = new Set(await readdir(resultsDir));
  const found = buildOutline(withoutDoubles(prd), config).items.filter((it) => files.has(`${it.slug}.json`));
  const free = new Set(found.filter((it) => it.kind === "research").map((it) => it.title));
  const docs = new Set(found.flatMap((it) => (it.kind === "docs" ? [it.title] : [])));
  return { item: (i) => free.has(i.title), target: (t) => docs.has(docsItemTitle(t)) };
}

/** A short plain brief of the locked PRD for research prompts. Pure. */
export function briefOf(prd: BabyPrd): string {
  return [
    "TL;DR:",
    ...prd.tldr.map((l) => `- ${l}`),
    "Acceptance criteria:",
    ...prd.acceptanceCriteria.map((c, i) => `${String(i + 1)}. ${c}`),
    ...(prd.constraints.length > 0 ? ["Constraints:", ...prd.constraints.map((c) => `- ${c}`)] : []),
  ].join("\n");
}

/** The lock wait reuse uses -- the same short 1.5 s capture uses, so a busy database never makes a run wait long. */
const REUSE_BUSY_TIMEOUT_MS = 1500;

/** Classifies a database failure during reuse into the typed {@link import("../memory/global/db.ts").MemoryDbReason} class, duck-typed so this file never statically imports the sqlite-backed store. Pure. */
function reuseFailReason(err: unknown): string {
  const reason = (err as { reason?: unknown } | null)?.reason;
  return reason === "locked" || reason === "corrupt" || reason === "unwritable" || reason === "fts-unavailable" ? reason : "other";
}

/** One warning per swarm provider whose items were run again on the lead, naming its failure kinds and how many items moved. Pure. */
function movedWarnings(outcomes: readonly ItemOutcome[], lead: ProviderId): string[] {
  const moved = new Map<ProviderId, { kinds: string[]; items: number }>();
  for (const o of outcomes) {
    if (o.movedFrom === undefined) continue;
    const m = moved.get(o.movedFrom.provider) ?? { kinds: [], items: 0 };
    if (!m.kinds.includes(o.movedFrom.kind)) m.kinds.push(o.movedFrom.kind);
    m.items += 1;
    moved.set(o.movedFrom.provider, m);
  }
  return Array.from(moved, ([provider, m]) => `The research swarm provider ${provider} failed with ${m.kinds.join(" or ")}, so ${String(m.items)} research ${m.items === 1 ? "item was" : "items were"} run again on ${lead}, the lead researcher.`);
}

function defaultHasWebSearch(p: ProviderId): boolean {
  const a = ADAPTER_REGISTRY[p];
  return isTextCapable(a) && a.textCapabilities.webSearch;
}

function defaultNoFileAccess(p: ProviderId): boolean {
  const a = ADAPTER_REGISTRY[p];
  return isTextCapable(a) && a.textCapabilities.webContainment === "no-file-access";
}

/** Runs the research stage. Throws {@link StageError} for the loud failures the directive names. */
export async function runResearchStage(input: ResearchStageInput): Promise<ResearchStageResult> {
  const { repoDir, runId, config, events } = input;
  const researchDirRel = `runs/${runId}/research`;
  const reportRel = `${researchDirRel}/report.md`;
  const nowIso = input.nowIso ?? ((): string => new Date().toISOString());

  if (!config.research.enabled) {
    await events.emit("research_validated", { skipped: true, reason: "research.enabled is false" });
    return {
      skipped: true,
      researchDirRel,
      reportRel,
      reportMd: "# Research report\n\n_Research was disabled (research.enabled is false); no research was done._\n",
      outline: null,
      outcomes: [],
      docs: { sources: [], covered: [], uncovered: [] },
      academic: null,
      priorArt: null,
      routing: null,
      crosscheck: null,
      warnings: ["Research is disabled: the spec was written without researched documentation sources."],
      limited: null,
    };
  }

  const warnings: string[] = [];
  const hasWeb = input.hasWebSearch ?? defaultHasWebSearch;
  const pinOf = (r: { readonly provider: ProviderId; readonly model?: string | undefined } | undefined) => (r === undefined ? undefined : { provider: r.provider, model: r.model ?? config.providers.modelOverrides?.[r.provider] ?? null });
  const noFileAccess = input.hasNoFileAccess ?? (input.hasWebSearch === undefined ? defaultNoFileAccess : () => false);
  const routing = chooseResearchProviders(config.providers.pair, hasWeb, noFileAccess, config.providers.seatModels, { researcher: pinOf(config.research.researcher), reviewer: pinOf(config.research.crossChecker) });
  const researcherSeat: Seat = { provider: routing.researcher, model: routing.researcherModel ?? config.providers.modelOverrides?.[routing.researcher] ?? null };
  const reviewerSeat: Seat = { provider: routing.reviewer, model: routing.reviewerModel ?? config.providers.modelOverrides?.[routing.reviewer] ?? null };
  const independence = independenceOf(researcherSeat, reviewerSeat, classifyModel);
  await events.emit("review_independence", { role: "research", author: researcherSeat, reviewer: reviewerSeat, level: independence });
  if (routing.routedAway) await events.emit("research_routed", { to: routing.researcher, reason: routing.reason });

  const researchDir = repoRelToAbs(repoDir, researchDirRel);
  const resultsDir = `${researchDir}/results`;
  await mkdir(resultsDir, { recursive: true });

  // ---- 1. outline + fields: a pure function of the locked PRD, within research.maxItems ----
  // The plan was cut to the limit when it was made. This cut is for a limit that is stricter now, or a plan made before the limit covered documentation.
  const overLimit = limitResearch(input.prd, config.research.maxItems, await alreadyRead(input.prd, config, resultsDir));
  const prd = overLimit.prd;
  const limited = overLimit.skipped.length === 0 ? null : limitNote(overLimit, config.research.maxItems);
  if (limited !== null) {
    warnings.push(limited);
    await events.emit("research_limited", { max: config.research.maxItems, planned: overLimit.planned, skipped: overLimit.skipped });
  }
  const outline = buildOutline(prd, config, input.maxSourcesPerTarget);
  const fields = buildFields(outline);
  await writeOutlineFiles(researchDir, outline, fields);

  // ---- 2. tool-driven lookups ----
  let academic: AcademicResult | null = null;
  if (outline.execution.academic.enabled) {
    academic = await runAcademicSearch({
      queries: outline.execution.academic.queries,
      openalexMailto: config.research.openalexMailto,
      semanticScholar: config.research.semanticScholar,
      events,
      ...(input.env !== undefined ? { env: input.env } : {}),
      ...(input.http !== undefined ? { http: input.http } : {}),
      ...(input.arxivLimiter !== undefined ? { arxivLimiter: input.arxivLimiter } : {}),
    });
    await writeFile(`${resultsDir}/academic-papers.json`, JSON.stringify(redactJson(academic), null, 2) + "\n", "utf8");
  }

  const modelOverride = researcherSeat.model;
  let priorArt: PriorArtResult | null = null;
  if (outline.execution.githubLookup.enabled) {
    priorArt = await runGithubLookup({
      queries: outline.execution.githubLookup.queries,
      events,
      ...(input.env !== undefined ? { env: input.env } : {}),
      ...(input.http !== undefined ? { http: input.http } : {}),
      summariser: { textCall: input.textCall, provider: routing.researcher, model: modelOverride, cwd: repoDir, timeoutMs: config.providers.textTimeoutMs, prdBrief: briefOf(prd) },
    });
    await writeFile(`${resultsDir}/prior-art.json`, JSON.stringify(redactJson(priorArt), null, 2) + "\n", "utf8");
  }

  // ---- 2b. documentation reuse: load reusable prior-run results with ONE database open (dynamic import, only when enabled) ----
  const reuseEnabled = config.memory.enabled && config.memory.global.reuse.enabled;
  let reuseSeam: ReuseSeam | undefined;
  /** A lookup that found the database LOCKED means the remember at the end would wait for the same lock; it is skipped so a busy database costs one wait, not two. */
  let lookupLocked = false;
  if (reuseEnabled) {
    const docsItems = outline.items.filter((it) => it.kind === "docs");
    const targetBySlug = new Map<string, string>();
    for (const it of docsItems) {
      const target = docsTargetOf(it.title);
      if (target !== null) targetBySlug.set(it.slug, target);
    }
    if (targetBySlug.size > 0) {
      try {
        const { findReusable, docsKey } = await import("../memory/global/research.ts"); // dynamic: the feature-off static import graph never reaches node:sqlite
        const byKey = findReusable([...targetBySlug.values()], {
          maxAgeDays: config.memory.global.reuse.maxAgeDays,
          now: new Date(nowIso()),
          busyTimeoutMs: REUSE_BUSY_TIMEOUT_MS,
          ...(input.memoryDbPath !== undefined ? { dbPath: input.memoryDbPath } : {}),
        });
        const bySlug = new Map<string, ReuseCandidate>();
        for (const [slug, target] of targetBySlug) {
          const candidate = byKey.get(docsKey(target));
          if (candidate !== undefined) bySlug.set(slug, candidate);
        }
        reuseSeam = { lookup: (slug: string): ReuseCandidate | null => bySlug.get(slug) ?? null };
      } catch (err) {
        const reason = reuseFailReason(err);
        lookupLocked = reason === "locked";
        await events.emit("research_reuse_failed", { reason, phase: "lookup" });
      }
    }
  }

  // ---- 3a. research swarm: only when a provider pool is set; the eligible providers are leased round-robin ----
  let swarm: ResearchSwarm | undefined;
  /** Swarm providers whose model family is the cross-checker's: compared with it the way the lead is, and reported in the same place. */
  const swarmComparisons: { level: Independence; note: string }[] = [];
  if (config.providers.pool !== undefined) {
    const scheduler = input.scheduler;
    const pinned = config.research.researcher;
    if (pinned !== undefined) {
      warnings.push(`The research swarm is off because research.researcher is pinned to ${pinned.provider}.`);
    } else if (scheduler === undefined) {
      warnings.push(`The provider pool was not used for research: there is no dispatch scheduler to lease providers from, so research ran on ${routing.researcher} alone, as before.`);
    } else {
      const poolSeats = resolvePool(config, { pair: config.providers.pair, seatModels: config.providers.seatModels });
      const eligible = pickResearchSwarm({ pool: poolSeats.map((s) => s.provider), crossChecker: routing.reviewer, hasWebSearch: hasWeb, hasNoFileAccess: noFileAccess });
      if (eligible === null) {
        warnings.push(`The provider pool has no eligible research provider (one with web search, other than the cross-checker's); research ran on ${routing.researcher} alone, as before.`);
      } else {
        const researchers: Partial<Record<ProviderId, TextCall>> = {};
        const models: Partial<Record<ProviderId, string | null>> = {};
        for (const p of eligible) {
          researchers[p] = input.textCall;
          models[p] = p === routing.researcher ? modelOverride : (poolSeats.find((s) => s.provider === p)?.model ?? null);
        }
        swarm = { providers: eligible, acquire: (p) => scheduler.acquire(p), researchers, models };
        warnings.push(...swarmFileAccessWarnings(eligible, noFileAccess));
        await events.emit("research_swarm", { providers: eligible });
        const reviewerFamily = classifyModel(reviewerSeat).family;
        for (const p of eligible) {
          const seat: Seat = { provider: p, model: models[p] ?? null };
          const family = classifyModel(seat).family;
          if (p === routing.researcher || family === "unknown" || family !== reviewerFamily) continue;
          const level = independenceOf(seat, reviewerSeat, classifyModel);
          await events.emit("review_independence", { role: "research", author: seat, reviewer: reviewerSeat, level });
          swarmComparisons.push({ level, note: describeIndependence(level, seat, reviewerSeat) });
        }
      }
    }
  }

  // ---- 3. one agent per item ----
  const outcomes = await runAllItems({
    textCall: input.textCall,
    researcher: routing.researcher,
    cwd: repoDir,
    timeoutMs: config.providers.textTimeoutMs,
    events,
    resultsDir,
    outline,
    fields,
    prdBrief: briefOf(prd),
    academicLeads: academic?.papers ?? [],
    modelOverride,
    ...(reuseSeam !== undefined ? { reuse: reuseSeam } : {}),
    ...(swarm !== undefined ? { swarm } : {}),
  });
  /** Every provider whose research call ran for an item, in call order; empty without a swarm. */
  const researchedBy = swarm === undefined ? [] : Array.from(new Set(outcomes.flatMap((o) => o.providers ?? [])));
  warnings.push(...movedWarnings(outcomes, routing.researcher));
  const done = outcomes.filter((o) => o.status === "done").length;
  const resumed = outcomes.filter((o) => o.status === "resumed").length;
  const reused = outcomes.filter((o) => o.status === "reused");
  const failed = outcomes.filter((o) => o.status === "failed");
  await events.emit("research_validated", { items: outcomes.length, done, resumed, reused: reused.length, failed: failed.length, failedSlugs: failed.map((f) => f.slug) });
  if (reused.length > 0) {
    const resultCharsEstimate = reused.reduce((n, o) => n + (o.result === null ? 0 : JSON.stringify(o.result).length), 0);
    await events.emit("research_reused", { items: reused.length, oldestAgeDays: Math.max(...reused.map((o) => o.reusedFrom?.ageDays ?? 0)), resultCharsEstimate });
  }
  if (done + resumed + reused.length === 0) {
    // A usage limit or a missing sign-in is the same for every item: the person has to read which it was.
    const said = [...new Set(failed.flatMap((f) => f.problems.slice(0, 1)))].slice(0, 2).map((p) => p.slice(0, 300).replace(/[.\s]+$/, ""));
    throw new StageError(`Every research item failed (${failed.map((f) => f.slug).join(", ")}); there is nothing to build a spec from.${said.length === 0 ? "" : ` The reason: ${said.join("; ")}.`}`, { failed: failed.map((f) => f.slug) });
  }
  for (const f of failed) warnings.push(`Research item "${f.slug}" could not be completed: ${f.problems.join(" ")}`);
  for (const o of outcomes) {
    if (o.sourcesCut !== undefined) warnings.push(`Light run: documentation item "${o.slug}" cited more sources than the cap; ${String(o.sourcesCut)} were cut (process.light.maxSourcesPerTarget).`);
  }

  // ---- 4. mandatory documentation ----
  const results = new Map(outcomes.map((o) => [o.slug, o.result] as const));
  const docs = collectDocs(outline, results);
  if (docs.uncovered.length > 0) warnings.push(`No official documentation was found for: ${docs.uncovered.join("; ")}.`);

  // ---- 5. report (written before the check, so artifacts survive a check failure) ----
  let reportMd = compileReport({ outline, outcomes, docs, academic, priorArt, generatedAt: nowIso(), researcher: researchedBy.length > 0 ? joinProviderNames(researchedBy) : routing.researcher });
  reportMd = await screenUntrusted({ text: reportMd, kind: "research report", source: "report.md", events, grow: false });
  await writeFile(`${researchDir}/report.md`, redactText(reportMd), "utf8");
  await assertDocsPresent(docs, config.research.docsRequired, events);

  // ---- 6. cross-provider check ----
  // Lines that only looked like commands (most READMEs have some) are no evidence of planting: one calm line in the report, no warning.
  const cut = flagsOf(events);
  const commandLines = cut.filter((f) => f.rule === "command").reduce((n, f) => n + (f.lines ?? 1), 0);
  let crosscheck: CrosscheckResult | null = null;
  if (config.research.crossProviderCheck) {
    crosscheck = await crossCheckReport({
      reportMd,
      researcher: routing.researcher,
      ...(researchedBy.length > 0 ? { researchers: researchedBy } : {}),
      reviewer: routing.reviewer,
      reviewerHasWebSearch: routing.reviewerHasWebSearch,
      planted: cut.filter((f) => f.rule !== "command"),
      textCall: input.textCall,
      cwd: repoDir,
      timeoutMs: config.providers.textTimeoutMs,
      events,
      modelOverride: reviewerSeat.model,
      independenceNote: [describeIndependence(independence, researcherSeat, reviewerSeat), ...swarmComparisons.map((c) => c.note)].join(" "),
    });
    if (independence === "same-model" || independence === "unverified") warnings.push(describeIndependence(independence, researcherSeat, reviewerSeat));
    for (const c of swarmComparisons) if (c.level === "same-model" || c.level === "unverified") warnings.push(c.note);
    reportMd = appendCrosscheck(reportMd, crosscheck.sectionMd);
    if (crosscheck.degraded) warnings.push(`The research check by ${routing.reviewer} was consistency-only: it has no web access to open the cited sources.`);
    if (crosscheck.flagged.length > 0) warnings.push(`${String(crosscheck.flagged.length)} research claim(s) were not confirmed by the independent check.`);
  } else {
    await events.emit("research_crosscheck", { skipped: true, reason: "research.crossProviderCheck is false" });
    reportMd = appendCrosscheck(reportMd, "## Independent check\n\n_Skipped: research.crossProviderCheck is false in the configuration. This report was NOT independently checked._");
    warnings.push("The independent research check was disabled by configuration (research.crossProviderCheck); the research report was not independently checked.");
  }
  if (commandLines > 0) reportMd += `\n${commandLines === 1 ? "1 line that looked like a command was" : `${String(commandLines)} lines that looked like commands were`} left out of the web material; see .osa/runs/${runId}/events.jsonl.\n`;
  await writeFile(`${researchDir}/report.md`, redactText(reportMd), "utf8");

  // ---- 6b. remember: store freshly-researched documentation items, only when the independent check ran and flagged nothing ----
  // The gate is strict on purpose (accuracy first): the check must have been a FULL one (the reviewer could open the sources, not a consistency-only read),
  // must have ended in a pass, must have actually examined at least one claim, must have flagged none, and nothing may have been cut from the sources. Anything less remembers nothing.
  const fullyChecked = crosscheck !== null && !crosscheck.degraded && crosscheck.verdict.verdict === "pass" && crosscheck.flagged.length === 0 && cut.length === 0 && crosscheck.verdict.claims.some((c) => c.status === "supported");
  if (reuseEnabled && !lookupLocked && crosscheck !== null && fullyChecked) {
    const toRemember: { target: string; title: string; resultJson: string; checkLevel: "full" | "consistency-only"; project: string; createdAt: string }[] = [];
    for (const o of outcomes) {
      if (o.status !== "done" || o.result === null) continue; // only freshly done items (never resumed, reused or failed)
      const item = outline.items.find((it) => it.slug === o.slug);
      if (item === undefined || item.kind !== "docs") continue;
      // An item whose own researcher said it could not verify some fields is not something to hand to a later project as settled.
      const uncertain = o.result["uncertain"];
      if (Array.isArray(uncertain) && uncertain.length > 0) continue;
      const target = docsTargetOf(item.title);
      if (target === null) continue;
      toRemember.push({ target, title: item.title, resultJson: JSON.stringify(o.result, null, 2) + "\n", checkLevel: "full", project: "", createdAt: nowIso() });
    }
    if (toRemember.length > 0) {
      try {
        const { rememberItems } = await import("../memory/global/research.ts"); // dynamic: the feature-off static import graph never reaches node:sqlite
        const { projectNameFor } = await import("../memory/global/capture.ts");
        const { validateLabel } = await import("../memory/global/memory.ts");
        let project = "default";
        try {
          project = validateLabel(projectNameFor(repoDir), "project name", 100) || "default";
        } catch {
          project = "default"; // a folder name the store would refuse never costs the run its reuse
        }
        const r = rememberItems(
          toRemember.map((t) => ({ ...t, project })),
          { busyTimeoutMs: REUSE_BUSY_TIMEOUT_MS, ...(input.memoryDbPath !== undefined ? { dbPath: input.memoryDbPath } : {}) },
        );
        await events.emit("research_remembered", { stored: r.stored, refused: r.refused });
      } catch (err) {
        await events.emit("research_reuse_failed", { reason: reuseFailReason(err), phase: "remember" });
      }
    }
  }

  if (input.commit !== false) {
    await commitPaths(repoDir, `chore: research artifacts for OSA run ${runId}`, [researchDirRel]);
  }

  return { skipped: false, researchDirRel, reportRel, reportMd, outline, outcomes, docs, academic, priorArt, routing, crosscheck, warnings, limited };
}
