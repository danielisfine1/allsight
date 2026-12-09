// From a stored attempt to facts (02 §4.5): the response row, the citations
// and the mentions. Runs on the stored envelope, never on a live call, so any
// run can be re-scored later with a new extractor or analysis profile.
//
// Provenance (02 §10): the answer, its citations and its mentions are one
// sampled draw, `sampled`, with run_surface "api"; timing and usage on the
// envelope are `measured`; cost is `estimated`.

import { buildCitations, type Citations } from "./extract/citations.ts";
import { matchMentions, type Mentions } from "./extract/mentions.ts";
import { normalizeAnswer } from "./extract/normalize.ts";
import type { AnalysisProfile } from "./extract/profile.ts";
import { getEngine } from "./engines.ts";
import type { ParsedAnswer, RunEnvelope } from "./types.ts";

export const RESPONSE_VERSION = "response@1";

/** facts.responses */
export type ResponseFacts = {
  deriverVersion: typeof RESPONSE_VERSION;
  provenance: "sampled";
  runSurface: "api";
  text: string;
  answerChars: number;
  refusal: string | null;
  searched: boolean;
  searchCount: number;
  toolCalls: number;
  searchQueries: string[];
  modelReported: string | null;
  providerStatus: string | null;
  incompleteReason: string | null;
};

export type AnswerFacts = { response: ResponseFacts; citations: Citations; mentions: Mentions };

export type RunFacts = AnswerFacts & { runId: string; attempt: number; engineId: string; engineVersion: number };

/** Pure: a parsed answer + the analysis profile → facts. */
export function analyzeAnswer(parsed: ParsedAnswer, profile: AnalysisProfile): AnswerFacts {
  const answer = normalizeAnswer(parsed.text);
  const citations = buildCitations(parsed.cited, parsed.retrieved, profile);
  // The provider's citation markers aren't prose: a citation alone isn't a mention.
  // A span that is the cited sentence itself (Anthropic) is prose, and stays.
  const markers = parsed.cited.flatMap((ref) => (ref.start !== null && ref.end !== null && !ref.prose ? [{ start: ref.start, end: ref.end }] : []));
  const mentions = matchMentions(answer, profile, { exclude: markers });
  return {
    response: {
      deriverVersion: RESPONSE_VERSION,
      provenance: "sampled",
      runSurface: "api",
      text: parsed.text,
      answerChars: parsed.text.length,
      refusal: parsed.refusal,
      searched: parsed.search.searched,
      searchCount: parsed.search.searchCount,
      toolCalls: parsed.search.toolCalls,
      searchQueries: parsed.search.queries,
      modelReported: parsed.modelReported,
      providerStatus: parsed.providerStatus,
      incompleteReason: parsed.incompleteReason,
    },
    citations,
    mentions,
  };
}

/**
 * A stored attempt → facts. Only attempts with an answer have facts: a failed
 * attempt (no body, an error status) throws, and the caller records the failure.
 */
export function analyzeEnvelope(envelope: RunEnvelope, profile: AnalysisProfile): RunFacts {
  if (envelope.outcome.status === "failed" || envelope.response.bodyText === null) {
    throw new Error(`Run ${envelope.runId} attempt ${envelope.attempt} has no answer to analyse (${envelope.outcome.errorCode}).`);
  }
  const parsed = getEngine(envelope.engineId).parse(envelope.response.bodyText);
  return {
    runId: envelope.runId,
    attempt: envelope.attempt,
    engineId: envelope.engineId,
    engineVersion: envelope.engineVersion,
    ...analyzeAnswer(parsed, profile),
  };
}
