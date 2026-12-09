import "server-only";
import { callServer, ServerError } from "@/lib/server";
import type {
  ClientRef,
  ClientsAdmin,
  Invitation,
  InvitationCreated,
  InvitationInput,
  InvitationPreview,
  Member,
  MemberList,
  MemberRoleInput,
  OrgSettings,
  OrgSettingsInput,
  PageGroupInput,
  SiteGeneralInput,
  SiteMarket,
  SiteSettings,
  TrackedEntityInput,
  UsageReport,
} from "./types";

// Organization and site administration (W5-A; uiux 04 B2, B6, D5): settings,
// members and invitations, clients and who sees them, usage and caps, site
// settings. Every function takes the signed-in user's id; the server decides
// what that user may see and change (404 not visible, 403 role not enough,
// 409 with a message the forms show). Demo organizations (DEMO_DATA=1) have
// no settings: their ids aren't uuids, and isDemoOrganization says so first.
//
//   getOrgSettings     POST /internal/org/settings            saveOrgSettings  …/settings/save
//   getMembers         POST /internal/members/list            updateMember, removeMember
//   inviteMember       POST /internal/invitations/create      revokeInvitation
//   getInvitation      POST /internal/invitations/lookup      (no user: the link is the credential)
//   acceptInvitation   POST /internal/invitations/accept
//   getClients         POST /internal/clients/list            addClient, renameClient, archiveClient, restoreClient, setClientAccess
//   moveSite           POST /internal/sites/move
//   getUsage           POST /internal/usage                   setClientCap
//   getSiteSettings    POST /internal/site-settings           saveSiteGeneral, addHost, archiveHost, makePrimaryHost,
//                                                             saveMarkets, savePageGroup, archivePageGroup, saveBrandProfile

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A fixture organization (DEMO_DATA=1): nothing to administer. */
export function isDemoOrganization(organizationId: string): boolean {
  return !UUID.test(organizationId);
}

export function getOrgSettings(userId: string, organizationId: string) {
  return callServer<OrgSettings>("/internal/org/settings", { userId, organizationId });
}

export function saveOrgSettings(userId: string, organizationId: string, input: OrgSettingsInput) {
  return callServer<OrgSettings>("/internal/org/settings/save", { userId, organizationId, ...input });
}

export function getMembers(userId: string, organizationId: string) {
  return callServer<MemberList>("/internal/members/list", { userId, organizationId });
}

export function updateMember(userId: string, organizationId: string, memberUserId: string, input: MemberRoleInput) {
  return callServer<Member>("/internal/members/update", { userId, organizationId, memberUserId, ...input });
}

export function removeMember(userId: string, organizationId: string, memberUserId: string) {
  return callServer<{ removed: boolean }>("/internal/members/remove", { userId, organizationId, memberUserId });
}

export function inviteMember(userId: string, organizationId: string, input: InvitationInput) {
  return callServer<InvitationCreated>("/internal/invitations/create", { userId, organizationId, ...input });
}

export function revokeInvitation(userId: string, organizationId: string, invitationId: string) {
  return callServer<Invitation>("/internal/invitations/revoke", { userId, organizationId, invitationId });
}

/** What an invitation link shows; null when the link isn't valid. */
export async function getInvitation(token: string): Promise<InvitationPreview | null> {
  try {
    return await callServer<InvitationPreview>("/internal/invitations/lookup", { token });
  } catch (err) {
    if (err instanceof ServerError && err.status === 404) return null;
    throw err;
  }
}

export function acceptInvitation(userId: string, token: string) {
  return callServer<{ organizationSlug: string }>("/internal/invitations/accept", { userId, token });
}

export function getClients(userId: string, organizationId: string) {
  return callServer<ClientsAdmin>("/internal/clients/list", { userId, organizationId });
}

export function addClient(userId: string, organizationId: string, name: string) {
  return callServer<{ client: ClientRef }>("/internal/clients/add", { userId, organizationId, name });
}

export function renameClient(userId: string, clientId: string, name: string) {
  return callServer<{ client: ClientRef }>("/internal/clients/rename", { userId, clientId, name });
}

export function archiveClient(userId: string, clientId: string) {
  return callServer<{ archived: boolean }>("/internal/clients/archive", { userId, clientId });
}

export function restoreClient(userId: string, clientId: string) {
  return callServer<{ restored: boolean }>("/internal/clients/restore", { userId, clientId });
}

export function setClientAccess(userId: string, input: { organizationId: string; clientId: string; memberUserId: string; grant: boolean }) {
  return callServer<{ changed: boolean }>("/internal/clients/access", { userId, ...input });
}

export function moveSite(userId: string, siteId: string, clientId: string) {
  return callServer<{ moved: boolean }>("/internal/sites/move", { userId, siteId, clientId });
}

export function getUsage(userId: string, organizationId: string, month?: string) {
  return callServer<UsageReport>("/internal/usage", { userId, organizationId, ...(month ? { month } : {}) });
}

export function setClientCap(userId: string, clientId: string, capUsd: number | null) {
  return callServer<{ capUsd: number; monthlyCapUsd: number | null }>("/internal/usage/cap", { userId, clientId, capUsd });
}

export function getSiteSettings(userId: string, siteId: string) {
  return callServer<SiteSettings>("/internal/site-settings", { userId, siteId });
}

export function saveSiteGeneral(userId: string, siteId: string, input: SiteGeneralInput) {
  return callServer<SiteSettings>("/internal/site-settings/general", { userId, siteId, ...input });
}

export function addHost(userId: string, siteId: string, host: string, mergeIntoPrimary: boolean) {
  return callServer<SiteSettings>("/internal/site-settings/hosts/add", { userId, siteId, host, mergeIntoPrimary });
}

export function archiveHost(userId: string, siteId: string, host: string) {
  return callServer<SiteSettings>("/internal/site-settings/hosts/archive", { userId, siteId, host });
}

export function makePrimaryHost(userId: string, siteId: string, host: string) {
  return callServer<{ settings: SiteSettings; rekeyed: number; previousHost: string }>("/internal/site-settings/hosts/primary", { userId, siteId, host });
}

export function saveMarkets(userId: string, siteId: string, markets: SiteMarket[]) {
  return callServer<SiteSettings>("/internal/site-settings/markets", { userId, siteId, markets });
}

export function savePageGroup(userId: string, siteId: string, pageGroup: PageGroupInput) {
  return callServer<SiteSettings>("/internal/site-settings/page-groups/save", { userId, siteId, pageGroup });
}

export function archivePageGroup(userId: string, siteId: string, pageGroupId: string) {
  return callServer<SiteSettings>("/internal/site-settings/page-groups/archive", { userId, siteId, pageGroupId });
}

/** A new version of the site's brand profile: what answers are scored against from now on (answers/profile.ts). */
export async function saveBrandProfile(userId: string, siteId: string, profile: { brands: TrackedEntityInput[]; competitors: TrackedEntityInput[] }) {
  await callServer("/internal/sites/profile/save", { userId, siteId, ...profile });
}
