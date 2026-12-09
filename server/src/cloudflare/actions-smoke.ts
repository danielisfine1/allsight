// Smoke test of allow / block against the real Cloudflare API (D15, S14).
// Skips unless CLOUDFLARE_API_TOKEN and CLOUDFLARE_ZONE_ID are set.
//
//   cd server && node --env-file-if-exists=../.env src/cloudflare/actions-smoke.ts [--write] [--record=dir]
//
// Without --write it changes nothing: it reads the zone's WAF custom rules and
// bot settings, says what blocks each AI crawler, checks write access with a
// dry run (Zone WAF Edit), and has Cloudflare validate the expressions
// AllSight writes, also as dry runs. With --write it adds a block rule for
// GPTBot on one throwaway path of the zone (/.allsight-smoke-<random>, a page
// nobody visits), reads it back, rewrites it, and deletes it, checking the
// zone after each step; then look at the zone's AI Crawl Control page to see
// whether Cloudflare shows rules written through the API (S14). --record
// writes every raw response to the directory, so real answers can become
// fixtures (the token is never in them).

import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CRAWLERS } from "../crawlers/registry.ts";
import { createCloudflareClient, type RawResponse } from "./client.ts";
import { compile, drift, otherRules, ruleLines, verdict, zoneRules, type Entry } from "./crawler-rules.ts";
import { addRule, deleteRule, probeRuleWrite, readBotSettings, readCustomRules, updateRule } from "./rulesets.ts";
import { listZones } from "./token.ts";

const token = process.env.CLOUDFLARE_API_TOKEN;
const zoneId = process.env.CLOUDFLARE_ZONE_ID;
if (!token || !zoneId) {
  console.log("CLOUDFLARE_API_TOKEN or CLOUDFLARE_ZONE_ID is not set: skipping the Cloudflare actions smoke test.");
  process.exit(0);
}

const flag = (name: string) => process.argv.find((a) => a === `--${name}` || a.startsWith(`--${name}=`))?.split("=")[1];
const write = process.argv.includes("--write");
const record = flag("record");
const responses: RawResponse[] = [];
const client = createCloudflareClient({ token, onResponse: (r) => responses.push(r) });

const zone = (await listZones(client)).find((z) => z.id === zoneId);
if (!zone) throw new Error(`The token can't see zone ${zoneId}.`);
// A made-up site on the zone: its own id, the zone's name as its host.
const site = { siteId: "00000000-0000-7000-8000-5a0e5a0e5a0e", primaryHost: zone.name, hosts: [zone.name] };
console.log("zone       ", `${zone.name} (${zone.plan})`);

const ruleset = await readCustomRules(client, zoneId);
const rules = zoneRules(ruleset, site.siteId);
console.log("rules      ", ruleset ? `${rules.rules.length} custom rule(s), version ${ruleset.version}` : "none yet (no entrypoint)");
for (const r of rules.rules) console.log(`  ${r.enabled ? "on " : "off"} ${r.action.padEnd(17)} ${r.description || "(no description)"}  [${r.ref ?? r.id}]`);
const bot = await readBotSettings(client, zoneId);
console.log("bot        ", bot ?? "can't read (no Bot Management Read): fine, it's optional");
console.log("crawlers   ");
for (const c of CRAWLERS.filter((x) => x.uaTokens.length)) {
  const v = verdict([], rules, bot, c, { kind: "site" });
  if (v.state !== "allowed" || otherRules(rules, c).allows.length) console.log(`  ${c.token.padEnd(22)} ${v.state} (${v.by.name})`);
}
console.log("write      ", await probeRuleWrite(client, zoneId, rules.rulesetId), "(dry run; needs Zone → Zone WAF → Edit)");

// Cloudflare validates what AllSight would write, without saving it.
const path = `/.allsight-smoke-${randomBytes(4).toString("hex")}`;
const entries: Entry[] = [
  { crawlerId: "openai.gptbot", scope: { kind: "page", path }, effect: "block" },
  { crawlerId: "anthropic.claudebot", scope: { kind: "folder", path: `${path}/` }, effect: "allow" },
];
const want = compile(entries, site);
if (rules.rulesetId) {
  for (const rule of [want.block!, want.allow!]) {
    try {
      await client.write("POST", `/zones/${zoneId}/rulesets/${rules.rulesetId}/rules`, rule, { dry_run: "true" });
      console.log("validated  ", ruleLines(rule).join("\n             "));
    } catch (err) {
      console.log("REFUSED    ", ruleLines(rule).join(" "), "→", err instanceof Error ? err.message : err);
    }
  }
}

if (write) {
  if (!rules.rulesetId) throw new Error("--write needs a zone with at least one custom rule (AllSight never PUTs the entrypoint in a smoke run).");
  const block = compile([entries[0]!], site).block!;
  let after = await addRule(client, zoneId, rules.rulesetId, block, { index: 1 });
  const added = after.rules.find((r) => r.ref === block.ref) ?? after.rules[0]!;
  console.log("added      ", added.id, added.ref === block.ref ? "(ref kept)" : `(ref NOT kept: ${added.ref})`, after.rules[0]!.id === added.id ? "first" : "NOT first");
  let read = zoneRules(await readCustomRules(client, zoneId), site.siteId, { block: added.id });
  console.log("read back  ", drift(read, compile([entries[0]!], site)).join("; ") || "as written");
  const wider = compile([{ ...entries[0]!, scope: { kind: "folder", path: `${path}/` } }], site).block!;
  after = await updateRule(client, zoneId, rules.rulesetId, added.id, wider);
  read = zoneRules(after, site.siteId, { block: added.id });
  console.log("rewritten  ", drift(read, { allow: null, block: wider }).join("; ") || "as written");
  console.log("           ", "Now open the zone's AI Crawl Control page: does it show GPTBot blocked? (S14) Press Enter to delete the rule.");
  await new Promise((resolve) => process.stdin.once("data", resolve));
  after = await deleteRule(client, zoneId, rules.rulesetId, added.id);
  console.log("deleted    ", after.rules.some((r) => r.id === added.id) ? "STILL THERE" : "gone", `(${after.rules.length} rule(s) left)`);
  process.stdin.pause();
}

if (record) {
  mkdirSync(record, { recursive: true });
  responses.forEach((r, i) => writeFileSync(join(record, `${String(i + 1).padStart(3, "0")}.json`), JSON.stringify({ ...r, body: JSON.parse(r.bodyText || "null") }, null, 2)));
  console.log("recorded   ", `${responses.length} responses in ${record}`);
}
