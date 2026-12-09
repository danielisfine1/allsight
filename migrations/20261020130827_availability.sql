-- availability
--
-- Onboarding checks an organization's address and a website's host as the
-- user types (02 F1, F2). Both are unique across every tenant (the
-- organizations' slug; BR7, a host belongs to one live site), so the check
-- has to look past row-level security: these two functions answer yes or no
-- and nothing else, never whose organization or site it is.

create function core.organization_slug_taken(p_slug text)
  returns boolean
  language sql stable security definer
  set search_path = pg_catalog, pg_temp
  as $$
    select exists (select 1 from core.organizations o where o.slug = p_slug)
  $$;
comment on function core.organization_slug_taken(text) is 'Whether any organization (archived ones included) has this slug: yes or no, nothing about which.';
revoke all on function core.organization_slug_taken(text) from public;
grant execute on function core.organization_slug_taken(text) to app_rw;

create function core.site_host_taken(p_host text)
  returns boolean
  language sql stable security definer
  set search_path = pg_catalog, pg_temp
  as $$
    select exists (select 1 from core.site_hosts h where h.host = p_host and h.archived_at is null)
  $$;
comment on function core.site_host_taken(text) is 'Whether a live site already has this host (BR7): yes or no, nothing about which site.';
revoke all on function core.site_host_taken(text) from public;
grant execute on function core.site_host_taken(text) to app_rw;
