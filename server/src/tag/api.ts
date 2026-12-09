// The tag's /internal endpoints (lib/data/tag.ts; W5-H). Everyone who can see
// the site reads its tag; owners and admins create it, change its mode and
// switch it off or on (like ingest keys). The collector caches a tag for a
// minute, so a change takes effect within one.
//
//   POST /internal/tag/get       { userId, siteId } → TagSetup
//   POST /internal/tag/create    { userId, siteId, mode? } → TagSetup (the existing tag when there is one)
//   POST /internal/tag/settings  { userId, siteId, mode?, enabled? } → TagSetup
//   POST /internal/tag/verify    { userId, siteId, code } → TagVerify ("Verify": did the test hit arrive?)

import { invalid, pgConstraint, RequestError, uuid, type Body, type Route } from "../http.ts";
import { siteInfo } from "../api/sources.ts";
import type { TagSetup, TagVerify } from "../api/contract.ts";
import { MANAGE, READ, withTenant, type TenantContext } from "../tenant.ts";
import { TEST_CODE, type TagMode } from "./contract.ts";
import { generateTagId } from "./ids.ts";
import { readTagSetup } from "./status.ts";

function modeOf(body: Body): TagMode | undefined {
  const mode = body.mode;
  if (mode === undefined || mode === null) return undefined;
  if (mode !== "cookieless" && mode !== "consent") throw invalid('mode is "cookieless" or "consent".');
  return mode;
}

const manages = (ctx: TenantContext) => MANAGE.includes(ctx.access.clients.get(ctx.clientId!)?.role ?? "client_viewer");

async function get(body: Body): Promise<TagSetup> {
  const siteId = uuid(body, "siteId");
  return withTenant(uuid(body, "userId"), { siteId, roles: READ }, async (tx, ctx) => readTagSetup(tx, await siteInfo(tx, ctx.clientId!, siteId), manages(ctx)), {
    snapshot: true,
  });
}

async function create(body: Body): Promise<TagSetup> {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  const mode = modeOf(body) ?? "cookieless";
  return withTenant(userId, { siteId, roles: MANAGE }, async (tx, { clientId }) => {
    for (let attempt = 0; ; attempt++) {
      try {
        await tx.query("savepoint new_tag");
        await tx.query(
          `insert into core.tag_installs (client_id, site_id, tag_id, mode, created_by) values ($1, $2, $3, $4, $5)
           on conflict (client_id, site_id) do nothing`,
          [clientId, siteId, generateTagId(), mode, userId],
        );
        await tx.query("release savepoint new_tag");
        break;
      } catch (err) {
        // Two sites drawing the same random id: draw again.
        if (pgConstraint(err) !== "tag_installs_tag_id" || attempt >= 3) throw err;
        await tx.query("rollback to savepoint new_tag");
      }
    }
    return readTagSetup(tx, await siteInfo(tx, clientId!, siteId), true);
  });
}

async function settings(body: Body): Promise<TagSetup> {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  const mode = modeOf(body);
  const enabled = body.enabled;
  if (enabled !== undefined && typeof enabled !== "boolean") throw invalid("enabled is true or false.");
  return withTenant(userId, { siteId, roles: MANAGE }, async (tx, { clientId }) => {
    const { rowCount } = await tx.query(
      `update core.tag_installs
          set mode = coalesce($3, mode),
              disabled_at = case when $4::boolean is null then disabled_at when $4 then null else coalesce(disabled_at, now()) end,
              updated_at = now()
        where client_id = $1 and site_id = $2`,
      [clientId, siteId, mode ?? null, enabled ?? null],
    );
    if (!rowCount) throw new RequestError(404, "not_found", "This site has no tag yet: create it first.");
    return readTagSetup(tx, await siteInfo(tx, clientId!, siteId), true);
  });
}

async function verify(body: Body): Promise<TagVerify> {
  const siteId = uuid(body, "siteId");
  const code = body.code;
  if (typeof code !== "string" || !TEST_CODE.test(code)) throw invalid("code is the verification code: 6–32 letters or digits.");
  return withTenant(uuid(body, "userId"), { siteId, roles: READ }, async (tx, { clientId }) => {
    const { rows } = await tx.query<{
      last_test_code: string | null;
      last_test_at: Date | null;
      last_test_host: string | null;
      last_test_path: string | null;
      last_test_consent: TagVerify["consent"];
      last_hit_at: Date | null;
      rejected: string | null;
    }>(
      `select last_test_code, last_test_at, last_test_host, last_test_path, last_test_consent, last_hit_at,
              (select r ->> 'host' from jsonb_array_elements(rejected_hosts) r
                where (r ->> 'lastSeenAt')::timestamptz > now() - interval '10 minutes'
                order by r ->> 'lastSeenAt' desc limit 1) as rejected
         from core.tag_installs where client_id = $1 and site_id = $2`,
      [clientId, siteId],
    );
    const r = rows[0];
    if (!r) throw new RequestError(404, "not_found", "This site has no tag yet: create it first.");
    const seen = r.last_test_code === code;
    return {
      seen,
      at: seen ? (r.last_test_at?.toISOString() ?? null) : null,
      host: seen ? r.last_test_host : null,
      path: seen ? r.last_test_path : null,
      consent: seen ? r.last_test_consent : null,
      lastHitAt: r.last_hit_at?.toISOString() ?? null,
      rejectedHost: r.rejected,
    };
  });
}

export const tagRoutes: Route[] = [
  ["/internal/tag/get", get],
  ["/internal/tag/create", create],
  ["/internal/tag/settings", settings],
  ["/internal/tag/verify", verify],
];
