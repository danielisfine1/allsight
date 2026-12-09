// Rule-based mention matching (02 §4.3): finds the brand, the competitors and
// their aliases and domains in an answer, deterministically.
//
//   - Aliases match case-insensitively on Unicode word boundaries, on the NFKC
//     text; per-alias options: exactCase, allowPossessive, allowPlural.
//   - Domains match in text too ("acme.com", "www.acme.com", "blog.acme.com").
//   - Text that isn't prose is skipped: markdown link targets "](https://…)",
//     and any ranges the caller excludes. The pipeline excludes the citation
//     markers the provider inserted, so a citation alone never counts as a
//     mention (citation_rate and mention_rate stay separate measurements).
//   - Where matches overlap, the longest wins, then the brand.
//   - A match on an ambiguous alias is `unverified`: it waits for the judge
//     and doesn't count as a mention or take a rank.
//
// Positions: text_rank is the order of first appearance among the mentioned
// entities; list_rank is the item number when that first mention sits in a
// top-level markdown list item.

import { listItemAt, normalizeAnswer, originalRange, type NormalizedAnswer } from "./normalize.ts";
import type { Alias, AnalysisProfile, EntityKind, TrackedEntity } from "./profile.ts";

export const MENTIONS_VERSION = "mentions@1";

export type Span = { start: number; end: number };

export type MentionOccurrence = {
  entityKind: EntityKind;
  entityId: string;
  /** The alias or domain from the profile that matched. */
  matched: string;
  via: "alias" | "domain";
  /** Span in the original answer text, [start, end), UTF-16 offsets. */
  start: number;
  end: number;
  /** The original text at the span. */
  text: string;
  listItem: { list: number; index: number } | null;
  /** False for an ambiguous alias: the judge decides (02 §4.4). */
  verified: boolean;
};

export type EntityMention = {
  entityKind: EntityKind;
  entityId: string;
  status: "mentioned" | "unverified";
  occurrences: number;
  /** Where the first counted occurrence starts (first unverified one when none counts). */
  firstStart: number;
  /** 1-based order of first appearance among mentioned entities; null when unverified. */
  textRank: number | null;
  /** The list item number of the first mention, when it is in a list. */
  listRank: number | null;
};

export type Mentions = {
  deriverVersion: typeof MENTIONS_VERSION;
  analysisProfileId: string;
  method: "rule";
  provenance: "sampled";
  occurrences: MentionOccurrence[];
  /** One row per entity found, brand and competitors, in order of first appearance. */
  entities: EntityMention[];
};

type Candidate = Omit<MentionOccurrence, "text" | "listItem"> & { order: number };

const WORD = String.raw`[\p{L}\p{N}\p{M}_]`;

// In Unicode mode only syntax characters may be escaped.
function escapeRegExp(text: string): string {
  return text.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");
}

function aliasPattern(alias: Alias): RegExp {
  const body = escapeRegExp(alias.text.normalize("NFKC").trim()).replace(/\s+/g, String.raw`\s+`);
  const plural = alias.allowPlural ? "(?:e?s)?" : "";
  const noPossessive = alias.allowPossessive === false ? String.raw`(?!['’]s(?!${WORD}))` : "";
  return new RegExp(`(?<!${WORD})${body}${plural}(?!${WORD})${noPossessive}`, alias.exactCase ? "gu" : "giu");
}

function domainPattern(domain: string): RegExp {
  const bare = escapeRegExp(domain.trim().toLowerCase().replace(/^www\./, "").replace(/\.$/, ""));
  // Optional subdomain labels in front; not part of a longer host or word.
  return new RegExp(String.raw`(?<![\p{L}\p{N}_.-])(?:[\p{L}\p{N}-]+\.)*${bare}(?![\p{L}\p{N}_-]|\.[\p{L}\p{N}])`, "giu");
}

/** Markdown link destinations: the "(https://…)" after "]". Not visible text. */
export function linkTargets(text: string): Span[] {
  const spans: Span[] = [];
  const target = /\]\(\s*<?[^()\s>]*(?:\([^()\s]*\)[^()\s>]*)*>?(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g;
  for (const m of text.matchAll(target)) spans.push({ start: m.index + 1, end: m.index + m[0].length });
  return spans;
}

const overlaps = (a: Span, b: Span) => a.start < b.end && b.start < a.end;

export function matchMentions(
  answer: string | NormalizedAnswer,
  profile: AnalysisProfile,
  options: { exclude?: Span[] } = {},
): Mentions {
  const normalized = typeof answer === "string" ? normalizeAnswer(answer) : answer;
  const excluded = [...linkTargets(normalized.original), ...(options.exclude ?? [])];

  const entities: Array<{ kind: EntityKind; entity: TrackedEntity }> = [
    ...profile.brands.map((entity) => ({ kind: "brand" as const, entity })),
    ...profile.competitors.map((entity) => ({ kind: "competitor" as const, entity })),
  ];

  const candidates: Candidate[] = [];
  let order = 0;
  for (const { kind, entity } of entities) {
    // The name matches as a plain alias, unless an alias entry for it sets options.
    const nameListed = entity.aliases.some((alias) => alias.text.trim().toLowerCase() === entity.name.trim().toLowerCase());
    const patterns: Array<{ matched: string; via: "alias" | "domain"; verified: boolean; regex: RegExp }> = [
      ...(nameListed ? [] : [{ matched: entity.name, via: "alias" as const, verified: true, regex: aliasPattern({ text: entity.name }) }]),
      ...entity.aliases
        .filter((alias) => alias.text.trim() !== "")
        .map((alias) => ({ matched: alias.text, via: "alias" as const, verified: !alias.ambiguous, regex: aliasPattern(alias) })),
      ...entity.domains
        .filter((domain) => domain.trim() !== "")
        .map((domain) => ({ matched: domain, via: "domain" as const, verified: true, regex: domainPattern(domain) })),
    ];
    for (const pattern of patterns) {
      for (const m of normalized.text.matchAll(pattern.regex)) {
        if (m[0] === "") continue;
        const span = originalRange(normalized, m.index, m.index + m[0].length);
        if (excluded.some((range) => overlaps(range, span))) continue;
        candidates.push({ entityKind: kind, entityId: entity.id, matched: pattern.matched, via: pattern.via, verified: pattern.verified, ...span, order: order++ });
      }
    }
  }

  // Longest match first at each position, then the brand, then a verified alias.
  candidates.sort(
    (a, b) =>
      a.start - b.start ||
      b.end - b.start - (a.end - a.start) ||
      (a.entityKind === b.entityKind ? 0 : a.entityKind === "brand" ? -1 : 1) ||
      Number(b.verified) - Number(a.verified) ||
      a.order - b.order,
  );
  const occurrences: MentionOccurrence[] = [];
  let keptUntil = -1;
  for (const { entityKind, entityId, matched, via, start, end, verified } of candidates) {
    if (start < keptUntil) continue;
    keptUntil = end;
    const item = listItemAt(normalized, start);
    occurrences.push({
      entityKind,
      entityId,
      matched,
      via,
      start,
      end,
      text: normalized.original.slice(start, end),
      listItem: item ? { list: item.list, index: item.index } : null,
      verified,
    });
  }

  return {
    deriverVersion: MENTIONS_VERSION,
    analysisProfileId: profile.id,
    method: "rule",
    provenance: "sampled",
    occurrences,
    entities: summarize(occurrences),
  };
}

function summarize(occurrences: MentionOccurrence[]): EntityMention[] {
  const byEntity = new Map<string, MentionOccurrence[]>();
  for (const occurrence of occurrences) {
    const key = `${occurrence.entityKind}:${occurrence.entityId}`;
    byEntity.set(key, [...(byEntity.get(key) ?? []), occurrence]);
  }
  const summaries = [...byEntity.values()].map((list): EntityMention => {
    const first = list.find((o) => o.verified) ?? list[0]!;
    return {
      entityKind: first.entityKind,
      entityId: first.entityId,
      status: first.verified ? "mentioned" : "unverified",
      occurrences: list.length,
      firstStart: first.start,
      textRank: null,
      listRank: first.verified ? (first.listItem?.index ?? null) : null,
    };
  });
  summaries.sort((a, b) => a.firstStart - b.firstStart);
  let rank = 0;
  for (const summary of summaries) if (summary.status === "mentioned") summary.textRank = ++rank;
  return summaries;
}
