import {
  ArrowUpRight,
  Bell,
  ChartNoAxesCombined,
  Files,
  Flag,
  Gauge,
  House,
  ListChecks,
  MessageSquareQuote,
  Radar,
  Settings,
  ShieldCheck,
  Users,
  UsersRound,
  type LucideIcon,
} from "lucide-react";

// The sidebar reads top to bottom like the AI discovery path (03 §3.1).
// Release gating: R2/R3 items (Search, Reports) aren't shown as teasers;
// they appear when they exist. Sections without a page yet open "coming soon".

export type NavItem = {
  label: string;
  /** Path under the site (or org); "" is the Overview (or Portfolio). */
  path: string;
  icon: LucideIcon;
  shortcut?: string;
};

export type NavGroup = { label?: string; items: NavItem[] };

export const SITE_NAV: NavGroup[] = [
  { items: [{ label: "Overview", path: "", icon: House, shortcut: "g o" }] },
  {
    label: "Discovery",
    items: [
      { label: "Crawlers", path: "crawlers", icon: Radar, shortcut: "g c" },
      { label: "Pages", path: "pages", icon: Files, shortcut: "g p" },
      { label: "Answers", path: "answers", icon: MessageSquareQuote, shortcut: "g a" },
      { label: "Traffic", path: "traffic", icon: ArrowUpRight, shortcut: "g t" },
    ],
  },
  {
    label: "Act",
    items: [
      { label: "Readiness", path: "readiness", icon: ShieldCheck, shortcut: "g r" },
      { label: "Decisions", path: "decisions", icon: Flag, shortcut: "g d" },
    ],
  },
  { label: "Analyze", items: [{ label: "Explorer", path: "explorer", icon: ChartNoAxesCombined, shortcut: "g e" }] },
];

export const SITE_FOOTER_NAV: NavItem[] = [
  { label: "Setup", path: "setup", icon: ListChecks },
  { label: "Site settings", path: "settings", icon: Settings },
];

export const ORG_NAV: NavGroup[] = [
  {
    items: [
      { label: "Portfolio", path: "", icon: House },
      { label: "Clients", path: "clients", icon: UsersRound },
      { label: "Alerts", path: "alerts", icon: Bell },
    ],
  },
  {
    label: "Organization",
    items: [
      { label: "Members", path: "settings/members", icon: Users },
      { label: "Usage & cost", path: "settings/usage", icon: Gauge },
      { label: "Settings", path: "settings", icon: Settings },
    ],
  },
];

/** Every site section the sitemap names (03 §4), for "coming soon" and breadcrumbs. */
export const SITE_SECTIONS: Record<string, string> = {
  crawlers: "Crawlers",
  pages: "Pages",
  answers: "Answers",
  traffic: "Traffic",
  readiness: "Readiness",
  decisions: "Decisions",
  explorer: "Explorer",
  setup: "Setup",
  settings: "Site settings",
};

export const ORG_SECTIONS: Record<string, string> = {
  clients: "Clients",
  alerts: "Alerts",
  settings: "Settings",
  "new-site": "Add a website",
};
