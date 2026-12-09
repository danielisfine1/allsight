// Smoke test against a real provider: one run of one engine (openai.luna.search
// by default; --engine= any of engines.ts), analysed with a profile built from
// the flags. Skips unless that provider's key is set (OPENAI_API_KEY,
// ANTHROPIC_API_KEY, PERPLEXITY_API_KEY). One run costs about one to three
// cents on the default engines (07 §2.1); the add-ons about eight.
//
//   cd server && node --env-file-if-exists=../.env src/engine/smoke.ts \
//     "best project management tools for small agencies" --engine=anthropic.haiku.search \
//     --country=US --brand=Asana --brand-domain=asana.com --competitor=Monday.com:monday.com \
//     --record=src/engine/anthropic/fixtures/recorded.json
//
// --record writes the raw response body, so a real answer can become a fixture.

import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { PROVIDER_KEY_VARS, providerApiKey } from "../config.ts";
import { analyzeEnvelope } from "./analyze.ts";
import { getEngine } from "./engines.ts";
import type { AnalysisProfile } from "./extract/profile.ts";

const args = process.argv.slice(2);
const flag = (name: string) => args.filter((a) => a.startsWith(`--${name}=`)).map((a) => a.slice(name.length + 3));

const engine = getEngine(flag("engine")[0] ?? "openai.luna.search");
const apiKey = providerApiKey(engine.spec.provider);
if (!apiKey) {
  console.log(`${PROVIDER_KEY_VARS[engine.spec.provider]} is not set: skipping the ${engine.spec.id} smoke test.`);
  process.exit(0);
}
const prompt = args.find((a) => !a.startsWith("--")) ?? "What are the best project management tools for small agencies?";

const brand = flag("brand")[0];
const profile: AnalysisProfile = {
  id: "smoke",
  siteHosts: flag("brand-domain"),
  brands: brand ? [{ id: "brand", name: brand, aliases: [], domains: flag("brand-domain") }] : [],
  competitors: flag("competitor").map((spec, i) => {
    const [name = spec, domain] = spec.split(":");
    return { id: `competitor-${i + 1}`, name, aliases: [], domains: domain ? [domain] : [] };
  }),
};

const envelope = await engine.execute(
  { runId: randomUUID(), attempt: 1, promptText: prompt, market: { country: flag("country")[0] ?? "US", language: flag("language")[0] ?? "en" } },
  { apiKey },
);

console.log("engine    ", engine.spec.id, engine.spec.forcedSearch ? "(search forced)" : "(search not forced)");
console.log("outcome   ", envelope.outcome);
console.log("http      ", envelope.response.httpStatus, envelope.providerRequestId);
console.log("model     ", envelope.modelRequested, "→", envelope.modelReported);
console.log("latency   ", `${envelope.timing.latencyMs} ms`);
console.log("usage     ", envelope.usage);
console.log("cost      ", envelope.cost);

const record = flag("record")[0];
if (record && envelope.response.bodyText) {
  writeFileSync(record, envelope.response.bodyText);
  console.log("recorded  ", record);
}

if (envelope.outcome.status !== "failed") {
  const facts = analyzeEnvelope(envelope, profile);
  console.log("searched  ", facts.response.searched, `(${facts.response.searchCount} searches, ${facts.response.toolCalls} tool calls)`);
  console.log("queries   ", facts.response.searchQueries);
  console.log("answer    ", `${facts.response.answerChars} chars`);
  console.log("cited     ");
  for (const c of facts.citations.cited) console.log(`  ${c.rank}. [${c.owner}] ${c.url}  (${c.title ?? "no title"})${c.citedPassage ? `  “${c.citedPassage.slice(0, 80)}”` : ""}`);
  console.log("retrieved ", facts.citations.retrieved.length, "URLs");
  console.log("mentions  ");
  for (const m of facts.mentions.entities) console.log(`  ${m.entityKind} ${m.entityId}: ${m.status}, rank ${m.textRank}, list ${m.listRank}`);
}
