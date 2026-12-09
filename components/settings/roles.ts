import type { Role } from "@/lib/data/types";

// The roles (backend 05 §6, ref.roles; D12) in the words the Members and
// Clients pages use, with what each may do.

export const ROLE_LABELS: Record<Role, string> = {
  owner: "Owner",
  admin: "Admin",
  specialist: "Specialist",
  viewer: "Viewer",
  client_viewer: "Client viewer",
};

export const ROLE_DESCRIPTIONS: Record<Role, string> = {
  owner: "Everything: members, clients, websites, connections and costs. Only owners make other owners.",
  admin: "Everything an owner can, except granting or removing the owner role.",
  specialist: "Works on the data: prompts, decisions, brand and page groups, on every client or the ones listed.",
  viewer: "Reads every number, on every client or the ones listed; changes nothing.",
  client_viewer: "A client's own login: reads that client's websites only. No credentials, collectors or costs.",
};
