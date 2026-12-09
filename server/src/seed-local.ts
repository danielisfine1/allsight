// A local database seeded like production (STATUS, rollout): the
// organization example-agency, a client and site per property, one ingest
// key each, and a few days of collector events on two of them, so every
// screen can be checked against the shapes real data has: sites receiving,
// sites whose collector was never seen, and no fixture numbers anywhere.
//
//   npm run seed:local -w server -- --email you@example.com [--reset]
//
// The user must exist: sign up in the web app first. --reset deletes the
// organization and makes it again. Events go through the real pipeline (the
// collector's handler on a free port, then the ingest and rollup jobs,
// drained here on queues of their own); GPTBot's and ClaudeBot's addresses
// verify against the fixture ranges. The keys' secrets aren't printed: make
// a new key in the app to install a collector.

import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { kekFile } from "./config.ts";
import { closeDb } from "./db.ts";
import { setQueuePrefix, stopJobs } from "./jobs/boss.ts";
import { deleteOrganizations } from "./testing/cleanup.ts";
import { runJobs, startHarness } from "./testing/harness.ts";
import { batch, CLAUDEBOT_UA, crawlerEvent, fixtureVerification, GPTBOT_UA, PERPLEXITY_UA, postEvents, startCollector } from "./testing/ingest.ts";

const SLUG = "example-agency";

/** The rollout's properties (a made-up agency's portfolio): client name, primary host, platform. */
const PROPERTIES = [
  { name: "Example Agency", host: "agency.example", collector: "bd-widget" },
  { name: "Teacher Directory", host: "teachers.example", collector: "bd-widget" },
  { name: "Studio Finder", host: "studios.example", collector: "bd-widget" },
  { name: "Studio Finder rebuild", host: "beta.studios.example", collector: "allsight-next" },
  { name: "Price Compare", host: "compare.example", collector: "bd-widget" },
  { name: "Parts Directory", host: "parts.example", collector: "bd-widget" },
  { name: "Rewards App", host: "rewards.example", collector: "allsight-next" },
  { name: "Event Kit", host: "events.example", collector: "allsight-next" },
  { name: "Store Locator", host: "stores.example", collector: "allsight-next" },
] as const;

/** Which sites receive events, and what: the pilot BD site and one Next.js app. */
const RECEIVING: Record<string, { paths: string[]; perDay: number }> = {
  "agency.example": { paths: ["/", "/pricing", "/blog/ai-crawlers", "/about", "/robots.txt"], perDay: 9 },
  "stores.example": { paths: ["/", "/stores/san-jose"], perDay: 3 },
};

const arg = (name: string) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

const email = arg("--email");
if (!email) {
  console.error("Usage: npm run seed:local -w server -- --email you@example.com [--reset]");
  process.exit(1);
}
if (!existsSync(kekFile())) {
  console.error(`No credentials key at ${kekFile()}: run npm run keygen -w server first.`);
  process.exit(1);
}
setQueuePrefix(`seed${randomUUID().slice(0, 6)}.`);
fixtureVerification();

const h = await startHarness();
const collector = await startCollector({ limits: { perKey: 1000, burstPerKey: 1000, perIp: 1000, burstPerIp: 1000 } });
try {
  const { rows: users } = await h.owner.query<{ id: string }>(`select id from auth."user" where email = $1`, [email]);
  const userId = users[0]?.id;
  if (!userId) throw new Error(`No user ${email}: sign up in the web app first.`);

  const { rows: existing } = await h.owner.query<{ organization_id: string }>("select organization_id from core.organizations where slug = $1", [SLUG]);
  if (existing[0] && !process.argv.includes("--reset")) throw new Error(`${SLUG} already exists: add --reset to make it again.`);
  if (existing[0]) await deleteOrganizations(h.owner, [existing[0].organization_id]);

  const { organization } = await h.ok("/internal/orgs/create", { userId, name: "Example Agency", slug: SLUG, timezone: "America/Costa_Rica", managesClients: true });
  console.log(`organization ${SLUG} (${organization.id}), owner ${email}`);
  for (const p of PROPERTIES) {
    const clientSlug = p.host.split(".")[0]!.replace(/[^a-z0-9]+/g, "-");
    const { client } = await h.ok("/internal/clients/create", { userId, organizationId: organization.id, name: p.name, slug: clientSlug });
    const { site } = await h.ok("/internal/sites/create", { userId, clientId: client.id, primaryHost: p.host, name: p.name });
    const { secret } = await h.ok("/internal/ingest/keys/create", { userId, siteId: site.id, label: p.collector === "bd-widget" ? "BD widget" : "@allsight/next" });
    const receiving = RECEIVING[p.host];
    if (receiving) {
      const events = [];
      // The last three days, the newest an hour ago; GPTBot and ClaudeBot verify, PerplexityBot doesn't.
      for (let day = 0; day < 3; day++) {
        for (let i = 0; i < receiving.perDay; i++) {
          const at = new Date(Date.now() - (day * 24 + 1 + i) * 3_600_000);
          const bot = [
            { ua: GPTBOT_UA, ip: "20.171.207.12" },
            { ua: CLAUDEBOT_UA, ip: "160.79.104.10" },
            { ua: PERPLEXITY_UA, ip: "44.221.1.9" },
          ][i % 3]!;
          const path = receiving.paths[i % receiving.paths.length]!;
          events.push(crawlerEvent(p.host, { ts: at.toISOString(), path, ...bot, status: path === "/about" && bot.ua === GPTBOT_UA ? 404 : 200 }));
        }
      }
      const sent = await postEvents(collector.url, secret, batch(events, { name: p.collector, version: "1.0.0", platform: "seed" }));
      if (sent.status !== 202) throw new Error(`The collector answered ${sent.status}: ${JSON.stringify(sent.body)}`);
    }
    console.log(`  ${p.host.padEnd(26)} ${p.name}: key made${receiving ? `, ${receiving.perDay * 3} events sent` : ", never seen"}`);
  }
  await runJobs();
  console.log("events processed and rolled up. Sign in as that user to see them.");
} finally {
  await collector.close();
  await h.close();
  await stopJobs({ timeout: 5000 });
  await closeDb();
}
