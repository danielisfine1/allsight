// Saved Explorer views (W5-F; uiux 05 §2.2, 03 §6.3): a name for an Explorer
// query string, kept for its owner or shared with everyone who can see the
// site (core.saved_views). The server half of lib/data/explorer.ts's
// listViews / saveView / deleteView.
//
//   POST /internal/explorer/views/list    { userId, siteId } → SavedViewList (the user's own, and the shared ones)
//   POST /internal/explorer/views/save    { userId, siteId, view: SavedViewInput } → SavedView (new, or the owner's edit)
//   POST /internal/explorer/views/delete  { userId, siteId, viewId } → { deleted }
//
// Owners, admins and specialists save views (contract §5: views are the
// specialist's); every role reads the shared ones. A view is changed only by
// its owner; a shared one can also be deleted by an owner or admin. The state
// is the Explorer's query string as it was, never parsed here: the Explorer
// reads it like any link, so a view and a copied link always agree.

import { invalid, optionalBoolean, RequestError, text, uuid, type Body } from "../http.ts";
import { EDIT, MANAGE, READ, withTenant, type Access, type Tx } from "../tenant.ts";
import type { SavedView, SavedViewList } from "./contract.ts";

/** Views one person keeps on one site. */
const MAX_VIEWS = 50;
const MAX_STATE = 4000;

type ViewRow = { id: string; name: string; state: string; shared: boolean; owner_user_id: string; owner_name: string | null; created_at: Date; updated_at: Date };

const roleOn = (access: Access, clientId: string) => access.clients.get(clientId)?.role;

function toView(r: ViewRow, userId: string, role: string | undefined): SavedView {
  const mine = r.owner_user_id === userId;
  return {
    id: r.id,
    name: r.name,
    state: r.state,
    shared: r.shared,
    owner: { name: r.owner_name ?? "A former member", isYou: mine },
    createdAt: r.created_at.toISOString(),
    updatedAt: r.updated_at.toISOString(),
    canEdit: mine,
    canDelete: mine || (r.shared && (MANAGE as readonly string[]).includes(role ?? "")),
  };
}

const SELECT = `select v.view_id::text as id, v.name, v.state, v.shared, v.owner_user_id::text, u.name as owner_name, v.created_at, v.updated_at
                  from core.saved_views v left join auth."user" u on u.id = v.owner_user_id`;

async function views(tx: Tx, clientId: string, siteId: string, userId: string, role: string | undefined): Promise<SavedView[]> {
  const { rows } = await tx.query<ViewRow>(
    `${SELECT} where v.client_id = $1 and v.site_id = $2 and (v.owner_user_id = $3 or v.shared)
      order by (v.owner_user_id = $3) desc, lower(v.name), v.view_id`,
    [clientId, siteId, userId],
  );
  return rows.map((r) => toView(r, userId, role));
}

/** A view's state: the Explorer's query string, without "?". */
function stateOf(value: unknown): string {
  if (typeof value !== "string" || value.length > MAX_STATE || value.startsWith("?") || /[\s#]/.test(value)) {
    throw invalid(`view.state is the Explorer's query string (no "?", up to ${MAX_STATE} characters).`);
  }
  return value;
}

/** A view that exists here but isn't the user's to change is a 403; one that doesn't is a 404. */
async function refuse(tx: Tx, clientId: string, siteId: string, viewId: string, message: string): Promise<never> {
  const { rows } = await tx.query("select 1 from core.saved_views where client_id = $1 and site_id = $2 and view_id = $3", [clientId, siteId, viewId]);
  if (rows.length) throw new RequestError(403, "forbidden", message);
  throw new RequestError(404, "not_found", "This saved view doesn't exist.");
}

export async function listViews(body: Body): Promise<SavedViewList> {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  return withTenant(userId, { siteId, roles: READ }, async (tx, { clientId, access }) => {
    const role = roleOn(access, clientId!);
    return { views: await views(tx, clientId!, siteId, userId, role), canSave: (EDIT as readonly string[]).includes(role ?? "") };
  });
}

export async function saveView(body: Body): Promise<SavedView> {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  const view = (body.view ?? {}) as Body;
  if (typeof view !== "object" || Array.isArray(view)) throw invalid("view is { id?, name, state, shared }.");
  const name = text(view, "name", 100).trim();
  if (!name) throw invalid("Give the view a name.");
  const state = stateOf(view.state);
  const shared = optionalBoolean(view, "shared") ?? false;
  const id = view.id === undefined ? null : uuid(view, "id");

  return withTenant(userId, { siteId, roles: EDIT }, async (tx, { clientId, access }) => {
    const role = roleOn(access, clientId!);
    if (id) {
      const { rows } = await tx.query<{ id: string }>(
        `update core.saved_views set name = $4, state = $5, shared = $6, updated_at = now()
          where client_id = $1 and site_id = $2 and view_id = $3 and owner_user_id = $7 returning view_id::text as id`,
        [clientId, siteId, id, name, state, shared, userId],
      );
      if (!rows.length) await refuse(tx, clientId!, siteId, id, "Only its owner can change a saved view.");
    } else {
      const { rows: count } = await tx.query<{ n: number }>("select count(*)::int as n from core.saved_views where client_id = $1 and site_id = $2 and owner_user_id = $3", [
        clientId,
        siteId,
        userId,
      ]);
      if (count[0]!.n >= MAX_VIEWS) throw invalid(`You have ${MAX_VIEWS} saved views on this site: delete one first.`);
    }
    const { rows } = id
      ? await tx.query<ViewRow>(`${SELECT} where v.client_id = $1 and v.view_id = $2`, [clientId, id])
      : await tx.query<ViewRow>(
          `with made as (insert into core.saved_views (client_id, site_id, owner_user_id, name, state, shared) values ($1, $2, $3, $4, $5, $6) returning *)
           select v.view_id::text as id, v.name, v.state, v.shared, v.owner_user_id::text, u.name as owner_name, v.created_at, v.updated_at
             from made v left join auth."user" u on u.id = v.owner_user_id`,
          [clientId, siteId, userId, name, state, shared],
        );
    return toView(rows[0]!, userId, role);
  });
}

export async function deleteView(body: Body): Promise<{ deleted: true }> {
  const userId = uuid(body, "userId");
  const siteId = uuid(body, "siteId");
  const viewId = uuid(body, "viewId");
  // Viewers can see shared views but delete none.
  return withTenant(userId, { siteId, roles: EDIT }, async (tx, { clientId, access }) => {
    const manager = (MANAGE as readonly string[]).includes(roleOn(access, clientId!) ?? "");
    const { rowCount } = await tx.query(
      `delete from core.saved_views where client_id = $1 and site_id = $2 and view_id = $3 and (owner_user_id = $4 or (shared and $5))`,
      [clientId, siteId, viewId, userId, manager],
    );
    if (!rowCount) await refuse(tx, clientId!, siteId, viewId, "Only its owner can delete this view (or an owner or admin, once it's shared).");
    return { deleted: true as const };
  });
}
