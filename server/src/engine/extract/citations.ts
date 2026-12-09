// Citations (02 §4.2), from what a provider parser found in the response:
//
//   cited      URLs the answer cites (OpenAI url_citation annotations, …)
//   retrieved  URLs the engine consulted, cited or not (OpenAI action.sources)
//
// One row per distinct raw URL and kind. The URL is exactly the one the
// provider gave; nothing here builds or guesses a URL. rank is the order of
// first appearance within the kind.

import type { AnalysisProfile } from "./profile.ts";
import { classifyOwner, normalizeUrl, URL_NORM_VERSION } from "./urls.ts";

export const CITATIONS_VERSION = "citations@1";

/**
 * A citation as the provider parser saw it: span in the answer text, when it
 * has one. The span is the marker the model wrote ("([host](url))", "[3]"),
 * or, with `prose`, the sentence the citation is attached to (Anthropic cites
 * whole text blocks). `passage` is the source text the provider says it
 * cited (Anthropic's cited_text).
 */
export type CitedRef = { url: string; title: string | null; start: number | null; end: number | null; prose?: boolean; passage?: string | null };
export type RetrievedRef = { url: string; title: string | null };

export type Citation = {
  kind: "cited" | "retrieved";
  rank: number;
  /** As the provider sent it. */
  url: string;
  /** url_norm@1 key (host + path), or null when the URL doesn't parse as http(s). */
  normalizedUrl: string | null;
  host: string | null;
  title: string | null;
  owner: "own" | "competitor" | "third_party";
  competitorId: string | null;
  citedPassage: string | null;
  /** utm_source and the other tracking parameters on the URL. */
  tracking: Record<string, string>;
  /** Where the answer cites it ([start, end) in the answer text); empty for retrieved. */
  spans: Array<{ start: number; end: number }>;
  /** How often the answer cites it (cited), or how often the engine saw it (retrieved). */
  occurrences: number;
  /** retrieved only: the answer also cites this URL. */
  alsoCited: boolean | null;
  provenance: "sampled";
};

export type Citations = {
  deriverVersion: typeof CITATIONS_VERSION;
  urlNormVersion: typeof URL_NORM_VERSION;
  analysisProfileId: string;
  cited: Citation[];
  retrieved: Citation[];
};

function rowsFor(kind: Citation["kind"], refs: Array<CitedRef | RetrievedRef>, profile: AnalysisProfile): Citation[] {
  const rows = new Map<string, Citation>();
  for (const ref of refs) {
    const url = ref.url.trim();
    if (!url) continue;
    let row = rows.get(url);
    if (!row) {
      const normalized = normalizeUrl(url);
      const owner = normalized ? classifyOwner(normalized.host, profile) : { owner: "third_party" as const, competitorId: null };
      row = {
        kind,
        rank: rows.size + 1,
        url,
        normalizedUrl: normalized?.key ?? null,
        host: normalized?.host ?? null,
        title: ref.title,
        ...owner,
        citedPassage: ("passage" in ref ? ref.passage : null) ?? normalized?.citedPassage ?? null,
        tracking: normalized?.tracking ?? {},
        spans: [],
        occurrences: 0,
        alsoCited: null,
        provenance: "sampled",
      };
      rows.set(url, row);
    }
    row.occurrences += 1;
    if (!row.title && ref.title) row.title = ref.title;
    if (!row.citedPassage && "passage" in ref && ref.passage) row.citedPassage = ref.passage;
    if ("start" in ref && ref.start !== null && ref.end !== null) row.spans.push({ start: ref.start, end: ref.end });
  }
  return [...rows.values()];
}

export function buildCitations(cited: CitedRef[], retrieved: RetrievedRef[], profile: AnalysisProfile): Citations {
  // Answer order: by span start where known, otherwise as listed.
  const ordered = cited
    .map((ref, i) => ({ ref, i }))
    .sort((a, b) => (a.ref.start ?? Infinity) - (b.ref.start ?? Infinity) || a.i - b.i)
    .map(({ ref }) => ref);
  const citedRows = rowsFor("cited", ordered, profile);
  const citedUrls = new Set(citedRows.map((row) => row.url));
  const citedKeys = new Set(citedRows.map((row) => row.normalizedUrl).filter(Boolean));
  const retrievedRows = rowsFor("retrieved", retrieved, profile).map((row) => ({
    ...row,
    alsoCited: citedUrls.has(row.url) || (row.normalizedUrl !== null && citedKeys.has(row.normalizedUrl)),
  }));
  return {
    deriverVersion: CITATIONS_VERSION,
    urlNormVersion: URL_NORM_VERSION,
    analysisProfileId: profile.id,
    cited: citedRows,
    retrieved: retrievedRows,
  };
}
