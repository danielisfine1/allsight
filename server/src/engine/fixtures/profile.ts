// The analysis profile the engine fixtures are scored against: a fictional
// agency tool, Tallyboard, and four competitors.

import type { AnalysisProfile } from "../extract/profile.ts";

export const tallyboardProfile: AnalysisProfile = {
  id: "profile-tallyboard-v1",
  siteHosts: ["tallyboard.com"],
  brands: [{ id: "brand-tallyboard", name: "Tallyboard", aliases: [{ text: "Tally Board" }], domains: ["tallyboard.com"] }],
  competitors: [
    { id: "comp-asana", name: "Asana", aliases: [], domains: ["asana.com"] },
    { id: "comp-monday", name: "Monday.com", aliases: [{ text: "monday", ambiguous: true }], domains: ["monday.com"] },
    { id: "comp-teamwork", name: "Teamwork", aliases: [{ text: "Teamwork", ambiguous: true }], domains: ["teamwork.com"] },
    { id: "comp-notion", name: "Notion", aliases: [{ text: "Notion", ambiguous: true }], domains: ["notion.so"] },
  ],
};
