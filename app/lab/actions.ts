"use server"

import { revalidatePath } from "next/cache"
import { getSessionUser, isReviewer } from "@/lib/_stubs/auth"
import { embedMany } from "ai"
import { openai } from "@ai-sdk/openai"
import { generateDiscoveryObject, isMockLlm } from "@/lib/_stubs/llm"
import { createEmbedder } from "@/lib/dedup/embeddings"
import { semanticEdges, type SemanticEdge } from "@/lib/dedup/semantic"
import { moderate } from "@/lib/_stubs/moderation"
import { createSafeDiscovery } from "@/lib/discovery/safe-discovery"
import { createSafeTermLookup } from "@/lib/safety/safe-term-lookup"
import { checkRequestSafety } from "@/lib/safety/request-safety"
import { readSafetyActivity, type SafetyActivity } from "@/lib/safety/activity"
import { createSearchTerm } from "@/lib/search"
import { createSuggestTerm } from "@/lib/suggestions"
import { recordSuggestion } from "@/lib/feedback"
import type { DedupSavings } from "@/lib/dedup/savings"
import { similarityGraph, type DedupGraphData } from "@/lib/dedup/graph"
import { readDedupRows, readDedupSavings } from "@/lib/dedup/store"
import { loadGoldenSet } from "@/lib/eval/golden"
import { checkInputSafety, type SafetyVerdict } from "@/lib/safety/gate"
import { getAiCallsAvoided, getTermByKey, getTermEvents, listPublishedTermNames, listTermsWithSearchData, logTermEvent, saveDiscoveredTerm, setTermStatus } from "@/lib/terms-store"
import { auraTrend, TREND_WEEKS } from "@/lib/aura"
import { createAuraDashboardLoader, createAuraDashboardRows, createAuraFit, type AuraFitResult } from "@/lib/aura/fit"
import { fitBatchCommand, parseFitBatch, runFit, type SyntheticCountsByTerm } from "@/lib/aura/fit-command"
import { sanitizeUserText } from "@/lib/discovery/prompt"
import { prepareSafetyInput } from "@/lib/safety/input"
import { safetyResponseMessage } from "@/lib/safety/responses"
import type { ActionResult, SearchOutcome } from "@/lib/types"
// Pipeline: input → safety gate → lexicon lookup → AI discovery → stored for
// review. Mirrors the order production uses; the gate always runs first.

const generateSafeDiscovery = createSafeDiscovery(generateDiscoveryObject, moderate)
const getSafeTermByKey = createSafeTermLookup(getTermByKey, moderate)
const runSearch = createSearchTerm({ checkInputSafety: checkRequestSafety, getTermByKey: getSafeTermByKey, logTermEvent, generateDiscoveryObject: generateSafeDiscovery, saveDiscoveredTerm })

export async function searchTerm(raw: string): Promise<SearchOutcome> {
  return runSearch(raw)
}

export async function fetchAiCallsAvoided(): Promise<number> {
  return getAiCallsAvoided()
}

const runSuggestion = createSuggestTerm({ checkInputSafety: checkRequestSafety, recordSuggestion })

export async function suggestTerm(rawTerm: string, rawContext?: string): Promise<ActionResult<SafetyVerdict>> {
  return runSuggestion(rawTerm, rawContext)
}

export async function reviewTerm(id: string, decision: "published" | "rejected"): Promise<ActionResult> {
  const user = await getSessionUser()
  if (!user || !isReviewer(user)) return { success: false, message: "Reviewer access required." }
  if (typeof id !== "string" || !id || (decision !== "published" && decision !== "rejected")) {
    return { success: false, message: "Invalid review request." }
  }
  try {
    const changed = await setTermStatus(id, decision)
    if (!changed) return { success: false, message: "That term is no longer awaiting review." }
    revalidatePath("/lab/review")
    return { success: true, message: decision === "published" ? "Term published." : "Term rejected." }
  } catch (error) {
    console.error("reviewTerm failed:", error instanceof Error ? error.message : error)
    return { success: false, message: "Could not save the review decision." }
  }
}

// Lab tools read reviewer data or start paid/slow work, so they are reviewer-only like reviewTerm.
async function requireReviewer(): Promise<void> {
  const user = await getSessionUser()
  if (!user || !isReviewer(user)) throw new Error("Reviewer access required.")
}

export async function getSafetyActivity(from: string, to: string): Promise<SafetyActivity> {
  await requireReviewer()
  return readSafetyActivity({ from, to })
}

// Aura dashboard: gate the term like search, then fit it (vendored SIRS data or our own events).
// One instance per server process, so its cache makes repeat lookups instant.
const runAuraFit = createAuraFit({ runFit, getTermEvents, listPublishedTermNames, now: () => new Date() })

export type AuraFitOutcome = AuraFitResult | { kind: "blocked"; message: string } | { kind: "invalid"; message: string }

export async function fitAuraTerm(raw: string): Promise<AuraFitOutcome> {
  const user = await getSessionUser()
  if (!user || !isReviewer(user)) return { kind: "blocked", message: "Reviewer access required." }
  const term = sanitizeUserText(raw, 100)
  if (!term || term.length < 2) return { kind: "invalid", message: "Enter a term between 2 and 100 characters." }
  const verdict = await checkRequestSafety(prepareSafetyInput(raw), "search", raw)
  if (verdict.action !== "safe") return { kind: "blocked", message: safetyResponseMessage(verdict, "search") }
  return runAuraFit(term)
}

const getCachedAuraDashboardRows = createAuraDashboardLoader(listTermsWithSearchData, async (terms, day) => {
  if (!terms.length) return []
  const now = new Date()
  const eventRows = await Promise.all(terms.map(async (term) => [term, await getTermEvents(term)] as const))
  const counts: SyntheticCountsByTerm = {}
  for (const [term, events] of eventRows) {
    const weeklyCounts = auraTrend(events, now)
    if (!weeklyCounts.some((count) => count > 0)) continue
    const weeks = weeklyCounts.map((_, index) =>
      new Date(now.getTime() - (TREND_WEEKS - 1 - index) * 7 * 86_400_000).toISOString().slice(0, 10),
    )
    counts[term] = { weeks, counts: weeklyCounts }
  }

  const command = fitBatchCommand(terms, { now: day, counts })
  const { code, stdout } = await runFit(command)
  if (code !== 0) throw new Error(`SIRS batch fit exited with code ${code}`)
  const fitted = parseFitBatch(stdout)
  return createAuraDashboardRows(terms, async (term) => {
    const result = fitted[term]
    if (!result) throw new Error(`SIRS batch omitted ${term}`)
    if (result.kind === "no_data") return { kind: "no_data", term, suggestions: [] }
    const outcome: AuraFitResult = {
      kind: "fit",
      fit: result.fit,
      source: result.source,
      stageNote: result.fit.stage ? null : "No stage yet: the curve hasn't taken off",
    }
    runAuraFit.prime(term, outcome)
    return outcome
  })
})

export async function getAuraDashboardRows() {
  await requireReviewer()
  return getCachedAuraDashboardRows()
}

export async function getDedupSavings(minutesPerReview = 2): Promise<DedupSavings> {
  await requireReviewer()
  const ok = Number.isFinite(minutesPerReview) && minutesPerReview >= 0 && minutesPerReview <= 10000
  return readDedupSavings(ok ? minutesPerReview : 2)
}

/** Reviewer hints only: separate from the lexical graph, so merge counts are never affected. */
export async function getSemanticEdges(): Promise<SemanticEdge[]> {
  await requireReviewer()
  const graph = similarityGraph(await readDedupRows(), await listPublishedTermNames(), 0.3)
  const embed = createEmbedder({ mock: isMockLlm(), embed: (words) => embedMany({ model: openai.embedding("text-embedding-3-small"), values: words }).then((r) => r.embeddings) })
  return semanticEdges(graph, await embed(graph.nodes.map((n) => n.label)))
}

export async function getDedupGraph(): Promise<DedupGraphData> {
  await requireReviewer()
  let golden: DedupGraphData["golden"] = []
  try {
    golden = loadGoldenSet().cases.flatMap((c) => (c.kind === "dedup" ? [{ input: c.input, candidate: c.dedup.candidate, sameTerm: c.dedup.sameTerm }] : []))
  } catch {
    // No readable golden set: the explorer then says "No golden dedup cases loaded." instead of failing.
  }
  return { rows: await readDedupRows(), lexicon: await listPublishedTermNames(), golden }
}
