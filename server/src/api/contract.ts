// The web app ↔ server data contract, as the server produces it: a copy of
// lib/data/types.ts (the UI's side), which the server can't import (the root
// package isn't an ES module). lib/api-data.ts asserts at typecheck time that
// every type here is identical to its lib/data/types.ts twin, so the copies
// can't drift: change both together. Shapes and names follow
// docs/planning/backend/contract-for-ui.md and uiux/contract-for-backend.md.

/** A calendar date, "2026-10-19". */
export type IsoDate = string;

// ---- Provenance (scope map §4, contract C1–C3) ----

export type Provenance = "measured" | "reported" | "sampled" | "estimated" | "ai_generated";

export type Qualifier =
  | "ai_classified"
  | "thresholded"
  | "provider_sampled"
  | "delayed_source"
  | "unverified_bots_included"
  | "restated"
  | "low_n";

// ---- Vocabulary (contract C4, §3) ----

export type PlatformId =
  | "openai"
  | "google"
  | "anthropic"
  | "perplexity"
  | "microsoft"
  | "meta"
  | "apple"
  | "bytedance"
  | "amazon"
  | "xai"
  | "mistral"
  | "deepseek"
  | "common_crawl";

export type SourceId = "logs" | "cloudflare" | "cloudflare_config" | "prompt_runs" | "site_fetch" | "ga4" | "tag" | "gsc" | "bing";

export type MetricId =
  | "runs"
  | "mention_rate"
  | "citation_rate"
  | "citations"
  | "visibility_score"
  | "crawler_requests"
  | "crawler_urls_unique"
  | "crawler_blocked"
  | "ai_referral_sessions"
  | "ai_referral_share"
  | "ai_conversions";

export type Unit = "count" | "ratio" | "score";

/** Machine-readable states the UI tells apart (contract-for-backend §16). */
export type SourceState =
  | "not_connected"
  | "connecting"
  | "backfilling"
  | "no_backfill"
  | "provider_terms"
  | "no_api"
  | "awaiting_first_data"
  | "healthy"
  | "stale"
  | "token_expired"
  | "reauth_required"
  | "insufficient_scope"
  | "quota_exceeded"
  | "rate_limited"
  | "provider_error"
  | "paused_by_user"
  | "budget_exhausted";

export type GapReason =
  | "not_connected"
  | "before_history"
  | "sync_failed"
  | "token_expired"
  | "quota_exceeded"
  | "collector_outage"
  | "source_delay"
  | "paused"
  | "budget_exhausted";

// ---- Scope (contract §4, §5): Organization → Client → Site ----

export type Role = "owner" | "admin" | "specialist" | "viewer" | "client_viewer";

export type SiteHealth = "healthy" | "warning" | "critical" | "setup";

export type Site = {
  id: string;
  clientId: string;
  /** The primary host, which is also the site's URL segment (03 §4.1). */
  primaryHost: string;
  hosts: string[];
  timezone: string;
  health: SiteHealth;
  /** One line explaining the health state, e.g. "GA4 access expires in 3 days". */
  healthNote: string;
  /** Setup checklist progress (required + recommended steps), for the sidebar's "3 left". */
  onboarding: { done: number; total: number };
  /** Detected changes waiting for a yes / no, for the sidebar's Decisions badge. */
  decisionsToReview: number;
};

export type Client = {
  id: string;
  organizationId: string;
  slug: string;
  name: string;
  /** A direct business has one implicit client, hidden in the UI. */
  implicit: boolean;
  sites: Site[];
};

export type Organization = {
  id: string;
  slug: string;
  name: string;
  role: Role;
  clients: Client[];
};

/** Everything the signed-in user may see: drives the switcher (contract-for-backend §2). */
export type Scope = { organizations: Organization[] };

// ---- The universal query (contract-for-backend §3.1) ----

export type FilterDimension = "platform" | "folder" | "country" | "device";

export type Filter = { dim: FilterDimension; op: "in" | "not_in"; values: string[] };

export type AnalyticsQuery = {
  scope: { siteIds: string[] };
  metrics: MetricId[];
  /** `crawler` applies to the log metrics only (crawler_requests, crawler_urls_unique, crawler_blocked). */
  breakdown: ("platform" | "crawler")[];
  filters: Filter[];
  range: { from: IsoDate; to: IsoDate; tz: "site" };
  compare: { mode: "none" } | { mode: "previous_period" } | { mode: "previous_year" } | { mode: "custom"; from: IsoDate; to: IsoDate };
  grain: "day" | "week" | "month";
  /** Top-N series plus an "All others" bucket (C7). */
  limit?: number;
  rest?: boolean;
  unsupported?: "ignore_and_flag" | "omit";
};

// ---- The response envelope (contract-for-ui §2) ----

export type Point = {
  t: IsoDate;
  v: number;
  /** Sampled values always carry k of n and an interval. */
  k?: number;
  n?: number;
  lo?: number;
  hi?: number;
  /** The bucket is still open, or inside the source's restatement window. */
  partial?: boolean;
};

export type Total = { v: number; k?: number; n?: number; lo?: number; hi?: number; method?: string };

export type Delta = {
  abs: number;
  pct: number | null;
  /** Present only where the method defines it (sampled rates); omitted, not false, otherwise. */
  significant?: boolean;
  method?: string;
};

export type Gap = { from: IsoDate; to: IsoDate; reason: GapReason };

/** `{ "__rest__": true }` is the display-only "All others" bucket (C7). */
export type SeriesKey =
  | { platform?: PlatformId }
  | { crawler: string; platform: PlatformId }
  | { __rest__: true; count: number; members: PlatformId[] }
  | Record<string, never>;

export type Series = {
  metric: MetricId;
  key: SeriesKey;
  source: SourceId;
  provenance: Provenance;
  qualifiers: Qualifier[];
  unit: Unit;
  definitionVersion: string;
  points: Point[];
  compare?: { range: { from: IsoDate; to: IsoDate }; alignment: "index" | "weekday"; points: Point[] };
  total: Total;
  delta?: Delta;
  unsupportedFilters: FilterDimension[];
  gaps: Gap[];
  /** Only for visibility_score (contract §6A). */
  meta?: { formulaVersion: string; engines: string[]; promptCount: number; comparable: boolean };
};

export type SourceStatus = {
  source: SourceId;
  status: SourceState;
  /** What the UI calls it, e.g. "Cloudflare logs". */
  label: string;
  lastDataAt?: string;
  lastSyncAt?: string;
  /** The last complete day. */
  dataThrough?: IsoDate;
  historyFrom?: IsoDate;
  tz: string;
  note?: string;
};

export type AnalyticsResponse = {
  series: Series[];
  sources: SourceStatus[];
  query: { grainUsed: "day" | "week" | "month"; cached: boolean; ms: number };
};

// ---- Capabilities: what this site can show right now (contract-for-backend §2) ----

export type Engine = {
  id: string;
  platform: PlatformId;
  label: string;
  status: "active" | "provider_terms" | "no_api";
  note?: string;
  /** A paid add-on (D6): offered, not selected by default. */
  addOn?: boolean;
};

export type SiteCapabilities = {
  siteId: string;
  sources: SourceStatus[];
  engines: Engine[];
  setup: { done: number; total: number; required: number; requiredDone: number };
  prompts: { active: number; runsToday: { done: number; total: number } };
  /** Platforms whose crawlers robots.txt disallows on every page (robots_access, measured). */
  blocked: { platform: PlatformId; rule: string; since: IsoDate }[];
};

// ---- Facets (contract-for-backend §5) ----

export type FacetValue = { value: string; label: string; count: number };

// ---- Annotations (contract-for-backend §9, uiux 07 §1) ----

export type AnnotationType = "decision" | "auto_change" | "external" | "data_gap" | "prompt_edit";

export type EvidenceCode =
  | "insufficient_data"
  | "no_detectable_change"
  | "change_confounded"
  | "correlated"
  | "supported_by_control"
  | "randomized";

export type DecisionCategory =
  | "crawler_access"
  | "edge_permissions"
  | "structured_data"
  | "new_content"
  | "content_update"
  | "technical_seo"
  | "internal_linking"
  | "sitemap"
  | "migration"
  | "off_site"
  | "other";

export type Annotation = {
  id: string;
  type: AnnotationType;
  /** ISO timestamp. */
  at: string;
  endAt?: string;
  title: string;
  category?: DecisionCategory;
  status?: "planned" | "done" | "reverted" | "to_review";
  affects: { urls: string[]; platforms: PlatformId[]; prompts: string[] };
  relevantMetrics: MetricId[];
  impact?: { evidence: EvidenceCode; metric: MetricId };
  createdBy?: string;
  source: "user" | "auto_detected" | "registry" | "system";
  /** For data gaps: which source and why. */
  gap?: { source: SourceId; reason: GapReason };
};

// ---- Overview blocks that aren't universal queries ----

export type AttentionItem = {
  id: string;
  severity: "critical" | "serious" | "warning";
  title: string;
  evidence: string;
  provenance: Provenance;
  /** `section` is a path under the site, e.g. "crawlers?platform=perplexity". */
  actions: { label: string; section: string }[];
};

export type ChangeItem = {
  id: string;
  direction: "up" | "down" | "decision";
  text: string;
  provenance?: Provenance;
  significant?: boolean;
  metric?: MetricId;
  /** The platform the change is about, if one. */
  platform?: PlatformId;
  /** Where the evidence is: the Overview chart in some state, or a section of the site. */
  target: { chart: MetricId; platform?: PlatformId } | { section: string };
};

export type PageMove = {
  pageId: string;
  path: string;
  metric: MetricId;
  provenance: Provenance;
  value: number;
  delta: Delta;
  note?: { text: string; severity: "warning" };
};

export type DecisionRow = {
  id: string;
  at: string;
  title: string;
  category: DecisionCategory;
  status: "planned" | "done" | "reverted";
  source: "user" | "auto_detected" | "integration_action";
  affects: string[];
  evidence?: EvidenceCode;
  evidenceMetric?: MetricId;
};

// ---- Crawlers (contract §6B; contract-for-backend §6 "Crawlers") ----

/** What a crawler fetches for (contract C4). */
export type CrawlerPurpose = "training" | "search_index" | "user_fetch" | "agent";

/** failed: claimed a bot user agent but came from outside the operator's published ranges (contract C8). */
export type Verification = "verified" | "unverified" | "failed";

/** crawler_status_share classes, with the refusals broken out; "4xx" is every other 4xx. */
export type StatusClass = "2xx" | "3xx" | "403" | "429" | "4xx" | "5xx";

/** One known bot, as the server's registry describes it (server/src/crawlers/registry.ts). */
export type Crawler = {
  /** "<platform>.<token in lower case>", e.g. "openai.gptbot". */
  id: string;
  platform: PlatformId;
  /** The robots.txt token, as the operator writes it. */
  token: string;
  purpose: CrawlerPurpose;
  /** What the operator says about robots.txt: user-triggered fetchers often ignore it by their own docs. */
  robots: "honours" | "may_ignore" | "unstated";
  verificationMethod: "ip_ranges" | "reverse_dns" | "none";
  /** A robots.txt token with no user agent of its own (Google-Extended): it never shows up in logs. */
  tokenOnly?: boolean;
  docUrl: string | null;
};

/** robots_access for one crawler token, and on a Page profile for one path, from the robots.txt in force. unknown: robots.txt isn't fetched yet (site_fetch). */
export type RobotsAccess = {
  state: "allowed" | "partial" | "disallowed" | "unknown";
  /** The rule that decides it and its line, e.g. "Disallow: /" on line 14. */
  rule?: string;
  line?: number;
  since?: IsoDate;
};

export type CrawlerRow = {
  crawler: Crawler;
  source: SourceId;
  provenance: Provenance;
  qualifiers: Qualifier[];
  requests: { total: number; delta?: Delta; points: Point[] };
  /** crawler_urls_unique: distinct pages it fetched in the range. */
  pages: number;
  /** Requests by status class. */
  status: Record<StatusClass, number>;
  /** Requests by verification result. */
  verification: Record<Verification, number>;
  /** An ISO timestamp, or a site-local date (YYYY-MM-DD) when the source keeps days only (rollups). */
  lastSeenAt: string | null;
  access: RobotsAccess;
};

export type RobotsFile = { url: string; fetchedAt: string; lines: string[] };

export type CrawlersReport = {
  /** Every registry crawler that fetched the site in the range, or that robots.txt names. */
  rows: CrawlerRow[];
  robots: RobotsFile | null;
  sources: SourceStatus[];
};

// ---- Pages (contract §4 Page, §6E; contract-for-backend §6A) ----

export type PageKind = "document" | "asset" | "feed" | "robots" | "sitemap" | "llms_txt" | "api";

/** Pages explorer segments, each a question (contract-for-backend §6A.1). */
export type PageSegment = "all" | "crawled_not_cited" | "cited" | "blocked" | "errors" | "never_crawled" | "new";

export type PageSort = "path" | "crawler_requests" | "last_crawled" | "status" | "cited" | "ai_visits" | "decisions";

export type PageSummary = {
  pageId: string;
  /** The url_norm@1 path on the site's primary host. */
  path: string;
  title: string | null;
  kind: PageKind;
  firstSeenAt: IsoDate;
  /** The source that saw it first; decision or user when a person named it before any source did. */
  firstSeenVia: SourceId | "decision" | "user";
};

/** One row of the Pages explorer. Each column is single-class; null means its source isn't connected (unknown, not zero). */
export type PageRow = PageSummary & {
  crawlerRequests: { v: number; delta?: Delta; points: Point[] } | null;
  /** crawler_requests_by_platform: ≤ 6 platforms for the inline stacked bar. */
  byPlatform: Partial<Record<PlatformId, number>>;
  /** An ISO timestamp, or a site-local date (YYYY-MM-DD) when the source keeps days only (rollups). */
  lastCrawledAt: string | null;
  status: Record<StatusClass, number> | null;
  /** Crawler ids that robots.txt disallows on this path. */
  blockedCrawlers: string[];
  /** Runs in the range that cite this page, out of all runs (sampled). */
  cited: { k: number; n: number } | null;
  aiVisits: { v: number; delta?: Delta } | null;
  decisions: number;
};

export type FolderRow = Omit<PageRow, keyof PageSummary> & {
  folder: string;
  pageCount: number;
  /** Its first pages in the current sort, for expanding the row in place. */
  top: PageRow[];
};

export type PagesQuery = {
  siteId: string;
  range: { from: IsoDate; to: IsoDate };
  compare: { from: IsoDate; to: IsoDate } | null;
  filters: Filter[];
  /** A crawler id: only that crawler's requests count. */
  crawler?: string;
  segment: PageSegment;
  search?: string;
  kind: "documents" | "all";
  group: "none" | "folder";
  sort: { by: PageSort; dir: "asc" | "desc" };
  offset: number;
  limit: number;
};

export type PagesResult = {
  rows: PageRow[];
  /** Folder roll-up rows (group "folder"), with the same columns aggregated. */
  folders: FolderRow[];
  /** Pages matching the segment and filters, before paging. */
  total: number;
  segments: Record<PageSegment, number>;
  sources: SourceStatus[];
};

export type PageProfile = {
  page: PageSummary & { url: string; host: string; variants: { url: string; requests: number; lastSeenAt: string }[] };
  /** Per AI crawler: allowed or not by robots.txt for this path, and refusals seen in the logs. */
  access: { crawler: Crawler; robots: RobotsAccess; refused: { status: number; requests: number; since: IsoDate } | null }[];
  /** at: an ISO timestamp or a site-local date, as lastSeenAt; status: null when only its class is kept. */
  lastFetch: { crawler: Crawler; at: string | null; status: number | null }[];
  /** crawler_requests for this page by platform, in the envelope of contract §2. */
  activity: Series[];
  crawl: { requests: number; delta?: Delta; status: Record<StatusClass, number> } | null;
  citations: {
    total: { k: number; n: number; lo: number; hi: number };
    byEngine: { engineId: string; k: number; n: number }[];
    prompts: { promptId: string; text: string; engineId: string; k: number; n: number; lastCitedAt: string; runId: string }[];
    /** Runs that consulted the page without citing it (citation kind "retrieved", C12). */
    retrieved: number;
  } | null;
  visits: { v: number; delta?: Delta; byPlatform: { platform: PlatformId; v: number }[]; keyEvents: number } | null;
  decisions: DecisionRow[];
  sources: SourceStatus[];
};

// ---- AI answers (contract §4 Prompt … Citation, §6A; uiux 08) ----

export type PromptStatus = "active" | "paused" | "archived";

/** The country + language a run asks from. */
export type Market = { country: string; language: string };

export type Cadence = "daily" | "weekly";

/**
 * When a prompt runs (08 §5): a slot every day or on one weekday (site time),
 * samplesPerSlot runs per engine spread across the slot's day. Core prompts
 * default to 3 runs, extended ones to 1 (D7).
 */
export type PromptSchedule = { cadence: Cadence; samplesPerSlot: number; weekday?: number; importance?: "core" | "extended" };

export type Prompt = {
  id: string;
  text: string;
  /** Editing the text starts a new version; history is never rewritten. */
  version: number;
  groupId: string | null;
  tags: string[];
  origin: "user" | "ai_generated";
  status: PromptStatus;
  engineIds: string[];
  market: Market;
  schedule: PromptSchedule;
  createdAt: string;
  /** When the current status began (paused, archived). */
  statusSince?: string;
  versions: { version: number; text: string; at: string; by: string }[];
};

export type PromptGroup = { id: string; name: string; count: number };

/** One run in a run strip (08 §6): filled = mentioned, hollow = not, ✕ = failed (not counted). */
export type RunDot = { runId: string; at: string; status: Run["status"]; mentioned: boolean; cited: boolean };

/** k of n with the Wilson interval (contract §2: a bare rate is never returned). */
export type Rate = { k: number; n: number; lo: number; hi: number };

export type PromptEngineResult = {
  engineId: string;
  mention: Rate;
  citation: Rate;
  /** Mention rate vs the comparison period. */
  delta?: Delta;
  /** The last ten runs, oldest first. */
  recent: RunDot[];
  /** Mention rate per day over the range, for the sparkline. */
  points: Point[];
  lastRunAt: string | null;
};

export type PromptRow = Prompt & {
  results: PromptEngineResult[];
  lastRunAt: string | null;
  nextRunAt: string | null;
  /** Runs queued or running now ("Running… 4 of 9"). */
  pending: { done: number; total: number } | null;
};

export type PromptList = {
  prompts: PromptRow[];
  groups: PromptGroup[];
  engines: Engine[];
  /** The client's monthly cap on AI calls (D8), in USD. */
  budget: { spentUsd: number; capUsd: number };
  nextRunAt: string | null;
  limit: { active: number; max: number };
  source: SourceStatus;
};

export type PromptInput = {
  text: string;
  groupId: string | null;
  tags: string[];
  engineIds: string[];
  market: Market;
  schedule: PromptSchedule;
};

/** What running or scheduling costs, before anything runs (D8). */
export type CostEstimate = {
  runs: number;
  usd: number;
  budgetLeftUsd: number;
  /** For a schedule: runs a month and their cost. */
  monthly?: { runs: number; usd: number };
  /** Plain-language precision: ± points on a rate over 28 days, per engine. */
  precisionPts?: number;
};

/** A brand or competitor named in an answer, with its character span [start, end). */
export type Mention = { entity: string; kind: "brand" | "competitor"; span: [number, number]; position: number; method: "rule" };

export type Citation = {
  rank: number;
  url: string;
  domain: string;
  title: string;
  owner: "own" | "competitor" | "third_party";
  competitor?: string;
  /** cited: linked in the answer; retrieved: consulted but not cited (C12). Rates count cited only. */
  kind: "cited" | "retrieved";
  /** From a text fragment in the cited URL. */
  citedPassage?: string;
  pageId?: string;
};

export type Run = {
  id: string;
  promptId: string;
  promptVersion: number;
  promptText: string;
  engine: Engine;
  modelReported: string | null;
  market: Market;
  scheduledFor: string;
  completedAt: string | null;
  status: "succeeded" | "failed" | "queued" | "running";
  error?: string;
  costUsd: number | null;
  /** Every R1 run goes through the provider's API (contract §6A). */
  runSurface: "api";
  searched: boolean;
  searchQueries: string[];
  text: string;
  mentions: Mention[];
  citations: Citation[];
  mentioned: boolean;
  cited: boolean;
  /** Rank of the brand among the tracked brands named, by first appearance (rule-based). */
  position: { rank: number; of: number } | null;
  /** The run strip this run belongs to: same prompt and engine, oldest first. */
  siblings: RunDot[];
  /** The same prompt on the other engines, nearest in time. */
  otherEngines: { engineId: string; runId: string }[];
  /** The provider's response body (specialists only). */
  raw: string;
};

// ---- Decisions and impact (contract §4 Decision, §8; contract-for-backend §9, §10; uiux 07) ----

export type DecisionAffects = { urls: string[]; prompts: string[]; platforms: PlatformId[] };

export type ExpectedOutcome = { metric: MetricId; direction: "up" | "down" | "none"; horizonDays: number };

export type DecisionInput = {
  title: string;
  /** ISO timestamp. */
  occurredAt: string;
  /** End of a rollout. */
  endAt?: string;
  category: DecisionCategory;
  status: "planned" | "done" | "reverted";
  affects: DecisionAffects;
  description?: string;
  expected?: ExpectedOutcome;
  notes?: string;
  /** The detected change this decision logs, if any. */
  detectedChangeId?: string;
};

export type Decision = DecisionInput & {
  id: string;
  source: DecisionRow["source"];
  createdBy: string;
  createdAt: string;
  history: { at: string; by: string; what: string }[];
};

export type Confounder = {
  type: "concurrent_decision" | "external_event" | "data_gap" | "prompt_edit" | "engine_model_change" | "definition_change";
  title: string;
  at: string;
  ref?: string;
};

/** One metric's before / after for one decision. The backend writes evidenceText; the UI renders it as is. */
export type ImpactAssessment = {
  decisionId: string;
  metric: MetricId;
  provenance: Provenance;
  /** What it was measured on: "/order", "All pages", "ClaudeBot". */
  scope: string;
  windows: { before: { from: IsoDate; to: IsoDate }; after: { from: IsoDate; to: IsoDate }; settling: { from: IsoDate; to: IsoDate } | null };
  before: { v: number; k?: number; n?: number } | null;
  after: { v: number; k?: number; n?: number } | null;
  /** Plain arithmetic: rates in points (abs), counts in % (pct). */
  observedChange: { abs: number; pct: number | null } | null;
  /** The range of normal variation for the change, in the same unit. */
  interval: { lo: number; hi: number } | null;
  confounders: Confounder[];
  evidence: EvidenceCode;
  evidenceText: string;
  /** "before/after, windows 28 d vs 28 d". */
  method: string;
  methodVersion: string;
  computedAt: string;
  /** The metric across both windows, for the chart. */
  series: Series | null;
};

export type DetectedChange = {
  id: string;
  kind: "robots_txt";
  at: string;
  title: string;
  diff: { op: "+" | "-"; line: number; text: string }[];
  affects: DecisionAffects;
  suggested: Pick<DecisionInput, "title" | "category">;
  status: "to_review" | "logged" | "dismissed";
};

export type DecisionList = {
  decisions: (DecisionRow & {
    endAt?: string;
    expected?: ExpectedOutcome;
    createdBy: string;
    affectsPlatforms: PlatformId[];
    /** The primary assessment's observed change: rates in points (abs), counts in % (pct). */
    observed?: { abs: number; pct: number | null; rate: boolean } | null;
  })[];
  toReview: DetectedChange[];
};

export type DecisionDetail = {
  decision: Decision;
  /** The expected-outcome metric first, then the other relevant ones. */
  assessments: ImpactAssessment[];
  /** What it meant for the business: AI-referred visits (Patton's impact). */
  business: ImpactAssessment | null;
  affectedPages: { pageId: string; path: string; before: number; after: number; metric: MetricId }[];
  /** Everything on the time axis around the decision, for the chart's rail. */
  annotations: Annotation[];
};

// ---- Setup: connections, the checklist, onboarding (contract-for-backend §8, §14, §16; uiux 09 §2–§3) ----

export type ConnectionProvider = "cloudflare" | "logs" | "ga4" | "tag" | "site_fetch";

export type Connection = {
  provider: ConnectionProvider;
  label: string;
  /** The data sources it feeds. */
  sources: SourceId[];
  status: SourceState;
  /** What it adds, in plain words: shown most when it isn't connected. */
  adds: string;
  /** The Cloudflare zone, the GA4 property. */
  externalProperty?: string;
  lastSyncAt?: string;
  dataThrough?: IsoDate;
  historyFrom?: IsoDate;
  /** While history is being imported. */
  backfill?: { progress: number; rows: number; etaSeconds: number; days: number };
  /** Never the secret: its kind, last four characters and what it may do. */
  credentials?: { kind: string; last4: string; scopes: string[]; addedBy: string; addedAt: string; expiresAt?: string };
  /** A state that needs someone: what happened and how to fix it. */
  problem?: { title: string; fix: string; action?: { label: string; href: string } };
  note?: string;
  beta?: boolean;
};

export type CloudflarePermissions = { zoneRead: boolean; analyticsRead: boolean | null; logsEdit: boolean | null };

export type CloudflareTokenCheck =
  | { ok: true; kind: "account" | "user"; last4: string; permissions: CloudflarePermissions; zones: { id: string; name: string; plan: string; matches: boolean }[] }
  | { ok: false; reason: "auth" | "permission" | "unavailable"; message: string };

export type ChecklistItem = {
  id: "website" | "brand" | "competitors" | "prompts" | "cloudflare" | "ga4" | "decisions" | "logs" | "tag";
  label: string;
  level: "required" | "recommended" | "optional";
  /** waiting: the user's part is done and the system is working (counts as done). */
  state: "done" | "waiting" | "todo";
  detail: string;
  unlocks: string;
  action?: { label: string; href: string };
};

export type Checklist = {
  items: ChecklistItem[];
  counts: Record<ChecklistItem["level"], { done: number; total: number }>;
};

export type OrganizationInput = { name: string; slug: string; timezone: string; agency: boolean };

export type SiteInput = { primaryHost: string; hosts: string[]; timezone: string; clientName?: string };

export type BrandInput = { brands: string[]; competitors: { name: string; domain: string }[] };

// ---- Server logs: ingest keys, the collector's health, verify installation (D20, D23; uiux 09 §3) ----

export type CollectorInfo = { name: string; version: string | null; platform: string | null };

/** A site's ingest key, never the key itself: it is shown once, when it is made. */
export type IngestKey = {
  id: string;
  siteId: string;
  label: string | null;
  /** "as_live_AbCd1234…": enough to tell keys apart, never to use one. Null for a client's own users. */
  prefix: string | null;
  last4: string | null;
  createdAt: string;
  lastUsedAt: string | null;
  /** The collector that last sent with it: bd-widget, allsight-next. */
  collector: CollectorInfo | null;
  lastTestAt: string | null;
  revokedAt: string | null;
};

export type CollectorHealth = {
  state: "no_key" | "never_seen" | "receiving" | "silent";
  /** "receiving", "silent for 5 hours", "never seen", "no key yet". */
  label: string;
  lastEventAt: string | null;
  silentHours: number | null;
  collector: CollectorInfo | null;
  lastTestAt: string | null;
};

export type LogCollection = {
  collector: CollectorHealth;
  keys: IngestKey[];
  /** What happened to the events of the last 24 hours. */
  last24h: { accepted: number; duplicates: number; tests: number; offSite: number; notAi: number; outOfRange: number };
  /** The BD cPanel archive pull, when connected. */
  archive: {
    status: SourceState;
    note: string | null;
    host: string;
    lastPullAt: string | null;
    files: { name: string; coversFrom: string | null; coversTo: string | null; status: string; error: string | null }[];
  } | null;
  /** Where the site's collector sends events (POST, ingest event v1). */
  endpoint: string;
  /** Owners and admins create and revoke keys. */
  canManage: boolean;
  /** Owners, admins and specialists run "Verify installation". */
  canVerify: boolean;
};

/** "Verify installation": the BD widget's status and test event, or @allsight/next's last test event. */
export type VerifyResult = {
  collector: "bd-widget" | "allsight-next";
  /** The BD widget's own answer; null for @allsight/next. */
  widget: { reachable: boolean; httpStatus: number | null; name: string | null; version: string | null; checks: Record<string, boolean>; error: string | null } | null;
  test: { requested: boolean; arrived: boolean; arrivedAt: string | null; error: string | null };
  /** Installed and working: the test event arrived. */
  ok: boolean;
  note: string;
};

// ---- W5-A: organization and site administration (uiux 04 B2, B6, D5; backend 05 §2.3, §6; D2, D12) ----

export type OrgRole = "owner" | "admin" | "specialist" | "viewer";

/** Organization settings · General. */
export type OrgSettings = {
  id: string;
  slug: string;
  name: string;
  defaultTimezone: string;
  /** false: a direct business, whose one client is hidden (D2). */
  managesClients: boolean;
  /** Live clients: the client layer can be hidden only while there is one. */
  clientCount: number;
  role: OrgRole;
  /** Owners and admins change the settings. */
  canEdit: boolean;
};

export type OrgSettingsInput = { name?: string; defaultTimezone?: string; managesClients?: boolean };

/** A client's name, for lists of who sees what. */
export type ClientRef = { id: string; name: string };

/** A staff member of the organization (core.org_memberships). */
export type Member = {
  userId: string;
  name: string;
  email: string;
  role: OrgRole;
  /** all: every client; listed: only `clients`. Owners and admins are always all. */
  clientScope: "all" | "listed";
  clients: ClientRef[];
  joinedAt: string;
  isYou: boolean;
};

/** A client's own user (core.client_memberships, client_viewer, D12): read-only, on the clients listed. */
export type ClientViewer = { userId: string; name: string; email: string; clients: ClientRef[]; isYou: boolean };

export type InvitationStatus = "pending" | "accepted" | "revoked" | "expired";

export type Invitation = {
  id: string;
  email: string;
  role: Role;
  clientScope: "all" | "listed";
  clients: ClientRef[];
  invitedBy: string | null;
  createdAt: string;
  expiresAt: string;
  /** When the link was emailed; null while queued, or when no mailer is configured (the link was shown to copy). */
  emailedAt: string | null;
  status: InvitationStatus;
};

export type MemberList = {
  members: Member[];
  clientViewers: ClientViewer[];
  /** Pending first, then the last 30 days' accepted, revoked and expired. */
  invitations: Invitation[];
  /** The organization's live clients, for scopes. */
  clients: ClientRef[];
  managesClients: boolean;
  /** Owners and admins invite, change roles and remove. */
  canManage: boolean;
  /** Only owners grant or take away the owner role. */
  canManageOwners: boolean;
  /** Invitations are emailed (SMTP_URL is set); otherwise the link is shown to copy. */
  mailer: boolean;
};

export type MemberRoleInput = { role: OrgRole; clientIds?: string[] };

export type InvitationInput = { email: string; role: Role; clientIds?: string[] };

/** A new invitation: `link` is in this answer only (its token is never stored). */
export type InvitationCreated = { invitation: Invitation; link: string; emailed: boolean };

/** What an invitation link shows before it is accepted (uiux 04 A3). */
export type InvitationPreview = {
  status: InvitationStatus;
  email: string;
  organization: { name: string; slug: string };
  role: Role;
  clientScope: "all" | "listed";
  clients: ClientRef[];
  invitedBy: string | null;
  expiresAt: string;
  /** An AllSight account already exists for the email: sign in to accept. */
  accountExists: boolean;
};

/** Clients · one client with its sites and who can see it. */
export type ClientAdmin = {
  id: string;
  slug: string;
  name: string;
  /** The hidden client of a direct business. */
  implicit: boolean;
  createdAt: string;
  archivedAt: string | null;
  monthlyCapUsd: number | null;
  sites: { id: string; primaryHost: string; name: string; hasData: boolean }[];
  /** Everyone who can see the client, and through what. */
  access: { userId: string; name: string; email: string; role: Role; via: "all_clients" | "listed" | "client_viewer" }[];
};

export type ClientsAdmin = {
  clients: ClientAdmin[];
  /** Staff who can be given listed clients, and client viewers. */
  members: { userId: string; name: string; email: string; role: Role; clientScope: "all" | "listed" | null }[];
  managesClients: boolean;
  canManage: boolean;
};

/** Usage & cost for one UTC month (D8; budgets are UTC calendar months). */
export type UsageReport = {
  /** "2026-10". */
  month: string;
  /** Months with any spend or ingest, newest first, for the picker. */
  months: string[];
  defaultCapUsd: number;
  clients: {
    id: string;
    name: string;
    implicit: boolean;
    /** This month's cap: the client's own or the default. */
    capUsd: number;
    /** The cap the client starts each month with; null: the default. */
    monthlyCapUsd: number | null;
    /** Estimated cost of the calls made (usage × list price), and what calls in flight hold. */
    spentUsd: number;
    reservedUsd: number;
    sites: { id: string; primaryHost: string; runs: number; costUsd: number; events: { accepted: number; duplicates: number; tests: number; dropped: number } }[];
  }[];
  engines: { engineId: string; label: string; runs: number; succeeded: number; failed: number; costUsd: number }[];
  /** Owners and admins change caps. */
  canEditCaps: boolean;
};

export type AliasInput = { text: string; exactCase?: boolean; ambiguous?: boolean; allowPlural?: boolean };

/** A brand or a competitor in the site's analysis profile. */
export type TrackedEntityInput = { name: string; aliases: AliasInput[]; domains: string[] };

export type SiteMarket = { country: string; language: string };

/** A named set of pages by path prefix; `pageCount`: the site's pages it matches today. */
export type PageGroup = { id: string; name: string; prefixes: string[]; pageCount: number; createdAt: string };

/** Site settings (uiux 04 D5). */
export type SiteSettings = {
  id: string;
  name: string;
  timezone: string;
  clientId: string;
  hosts: { host: string; isPrimary: boolean; mergeIntoPrimary: boolean }[];
  /** The brand profile answers are scored against; version 0 is the default nobody saved yet. */
  brand: { version: number; isDefault: boolean; savedAt: string | null; brands: TrackedEntityInput[]; competitors: TrackedEntityInput[] };
  markets: SiteMarket[];
  pageGroups: PageGroup[];
  /** Owners and admins change the name, hosts and timezone. */
  canManage: boolean;
  /** Owners, admins and specialists change the brand, markets and page groups. */
  canEdit: boolean;
};

export type SiteGeneralInput = { name?: string; timezone?: string };

export type PageGroupInput = { id?: string; name: string; prefixes: string[] };

// ---- W5-B: the cPanel archive form, the portfolio and alerts ----

/** The BD cPanel archive connection, as the logs page's form edits it. Never the password. */
export type ArchiveConnection = {
  id: string;
  siteId: string;
  source: "logs";
  kind: "bd_cpanel_archive";
  status: SourceState;
  statusNote: string | null;
  ftp: { host: string; port: number; tls: "explicit" | "implicit" | "none"; user: string; directory: string };
  createdAt: string;
  checkedAt: string | null;
  lastPullAt: string | null;
};

/** What connecting or checking an archive found: the connection and the files for the site's hosts in its directory. */
export type ArchiveConnectResult = {
  connection: ArchiveConnection;
  /** The site's -ssl_log- archives found ("www.example.com-ssl_log-Oct-2026.gz"). */
  files: string[];
  /** Other sites' archives in the same directory, to spot a wrong host. */
  otherArchives: string[];
};

/** One alert: a "Needs attention" item over time (uiux 04 B4), from first seen to resolved. */
export type Alert = {
  id: string;
  siteId: string;
  clientId: string;
  /** The site's primary host, its URL segment. */
  host: string;
  /** The rule that raised it: the attention item's id. */
  rule: string;
  severity: AttentionItem["severity"];
  title: string;
  evidence: string;
  provenance: Provenance;
  actions: AttentionItem["actions"];
  firstSeenAt: string;
  lastSeenAt: string;
  resolvedAt: string | null;
  /** This user marked it read. */
  read: boolean;
};

export type AlertState = "open" | "resolved" | "all";

export type AlertInbox = {
  /** Open ones first (worst, then newest), then resolved ones (latest first). */
  alerts: Alert[];
  /** Across the organization (or the site asked for), whatever the state asked for. */
  counts: { open: number; unreadOpen: number; resolved: number };
  /** More alerts matched than `alerts` holds. */
  truncated: boolean;
  /** When the rules last ran for these sites (the oldest site's last check); null before the first run. */
  checkedAt: string | null;
};

/** One site on the organization's portfolio (uiux 05 §2.4, 04 B1). */
export type PortfolioSite = {
  siteId: string;
  clientId: string;
  primaryHost: string;
  /** The days the numbers cover, in the site's timezone: the last 28 complete days, or through today while its data is under 7 days old (D27). */
  window: { from: IsoDate; to: IsoDate; includesToday: boolean };
  /** AI crawlers on the site, from its crawler source; null when it has none yet. */
  crawled: {
    pages: number;
    requests: number;
    /** The 28 days before; null when the source didn't cover most of them. */
    previousRequests: number | null;
    source: "logs" | "cloudflare";
    provenance: Provenance;
  } | null;
  /** Prompt runs that mention the brand / cite the site, k of n; null without runs in the window. */
  answers: { mentioned: number; cited: number; runs: number; previous: { mentioned: number; runs: number } | null } | null;
  /** AI-referred visits; not available until a referral source is read here. */
  referred: { visits: number; provenance: Provenance } | { available: false; reason: string };
  collector: { state: CollectorHealth["state"]; label: string; lastEventAt: string | null; eventsLast24h: number };
  archive: { status: SourceState; lastPullAt: string | null } | null;
  alerts: { open: number; unread: number; top: Pick<Alert, "id" | "severity" | "title" | "evidence" | "actions" | "firstSeenAt"> | null };
  lastDecision: { title: string; occurredAt: string } | null;
};

export type Portfolio = {
  /** Sorted by what needs attention first: open alerts by severity, then the largest crawler drops. */
  sites: PortfolioSite[];
  /** When the alert rules last ran (the oldest site's last check); null before the first run. */
  checkedAt: string | null;
};

// ---- W5-E: AI Readiness and page structure scores (D21) ----

/** pass / warn / fail are judged; info is a choice or an optional extra, never scored; unknown: AllSight couldn't check it. */
export type CheckStatus = "pass" | "warn" | "fail" | "info" | "unknown";

export type ReadinessArea = "robots" | "llms_txt" | "sitemaps" | "page_controls" | "declared_vs_actual" | "cloudflare";

/** One piece of what a check found: a robots.txt line, a URL and its status, a crawler and its counts. */
export type CheckEvidence = { label: string; detail?: string; line?: number; url?: string; status?: CheckStatus };

export type ReadinessCheck = {
  /** "robots.parses", "actual.refusals", … */
  id: string;
  area: ReadinessArea;
  title: string;
  status: CheckStatus;
  /** What AllSight found, with the numbers. */
  summary: string;
  why: string;
  /** How to fix it; null when it passes. */
  fix: string | null;
  evidence: CheckEvidence[];
  /** measured: AllSight's own fetch or the site's logs; reported: Cloudflare's. */
  provenance: Provenance;
  /** What measured it: "robots.txt fetch", "Site fetch", "Server logs", "Cloudflare". */
  source: string;
  /** Optional extras (llms.txt, Content Signals): never counted against the site. */
  optional: boolean;
  /** The first day (site-local) of the current status's run. */
  since: IsoDate | null;
  /** The last 30 days, oldest first; "unknown" on a day without a check. */
  history: { day: IsoDate; status: CheckStatus }[];
  /** What "Log the fix as a decision" pre-fills; null when it passes. */
  decision: { title: string; category: DecisionCategory; platforms: PlatformId[]; urls: string[] } | null;
};

/** The last fetch of one of the site's AI-facing files. */
export type ReadinessFile = {
  kind: "robots_txt" | "llms_txt" | "sitemap";
  url: string;
  /** The final answer's status; null when nothing answered. */
  status: number | null;
  error: string | null;
  fetchedAt: string;
  bytes: number | null;
  redirects: number;
};

/** One version of a host's robots.txt, with the lines that changed from the one before. */
export type RobotsVersion = {
  /** The first fetch that saw it. */
  id: string;
  host: string;
  from: string;
  until: string | null;
  state: "file" | "none";
  lines: number;
  /** The detected change that started it; null for the first version AllSight saw. */
  changeId: string | null;
  diff: { op: "+" | "-"; line: number; text: string }[];
};

/** A registry crawler's access to the site under the robots.txt in force, and which group it reads. */
export type CrawlerPolicy = { crawler: Crawler; access: RobotsAccess; group: string };

export type WatchedPage = {
  pageId: string;
  path: string;
  score: number | null;
  /** Points since the first score in the last 30 days. */
  delta: number | null;
  checkedAt: IsoDate | null;
  /** Why there's no score (the page answered 404). */
  error: string | null;
  /** The titles of the checks it fails. */
  failing: string[];
};

export type ReadinessReport = {
  /** When the last fetch run finished; null before the first. */
  checkedAt: string | null;
  state: "never" | "queued" | "running" | "done" | "failed";
  stateNote: string | null;
  counts: Record<CheckStatus, number>;
  checks: ReadinessCheck[];
  robots: { file: RobotsFile | null; policies: CrawlerPolicy[]; versions: RobotsVersion[] };
  files: ReadinessFile[];
  pages: { watched: WatchedPage[]; limit: number; renderer: boolean; scoreVersion: string };
  /** The fetcher's user agent, as the site's logs show it. */
  userAgent: string;
  sources: SourceStatus[];
  /** Owners, admins and specialists check now and pick pages. */
  canEdit: boolean;
};

export type PageCheckId = "js_readable" | "schema_present" | "schema_valid" | "schema_complete" | "headings" | "title" | "description" | "canonical" | "visible_date" | "brand_contact";

export type PageScoreCheck = {
  id: PageCheckId;
  title: string;
  status: CheckStatus;
  weight: number;
  earned: number;
  summary: string;
  why: string;
  fix: string | null;
  evidence: CheckEvidence[];
};

/** A page's structure score (page_score@1): measured, a documented checklist, never a prediction of citations. */
export type PageScore = {
  pageId: string;
  path: string;
  watched: boolean;
  canEdit: boolean;
  /** Watching it would pass the site's limit of watched pages. */
  limitReached: boolean;
  limit: number;
  score: number | null;
  version: string;
  formula: string;
  checkedAt: IsoDate | null;
  pageType: string | null;
  method: "headless_browser" | "raw_html_heuristic" | null;
  checks: PageScoreCheck[];
  history: { day: IsoDate; score: number | null }[];
  error: string | null;
  /** A check was asked for and hasn't finished. */
  checking: boolean;
};

// ---- W5-C: AI answers: citations, competitors, prompt detail (08 §7, 04 C11, C12; 05 §4.1) ----

/**
 * A rate pooled across prompts (k of n over every run of them), with a
 * prompt-cluster bootstrap interval: prompts aren't independent coin flips
 * (backend 02 §3.3). One prompt: its Wilson interval.
 */
export type PooledRate = Rate & { method: "wilson" | "cluster_bootstrap"; prompts: number };

/** A rate on one engine: k of n runs with the Wilson interval. */
export type EngineRate = Rate & { engineId: string };

/** Who an answer cited, by owner: the site's own URLs, a tracked competitor's, anyone else's. */
export type CitationOwner = "own" | "competitor" | "third_party";

/** One of the site's URLs that answers cited or retrieved in the range. */
export type CitedPageRow = {
  url: string;
  path: string;
  pageId: string | null;
  /** Runs whose answer cited it (kind cited), and how many times in all. */
  citedRuns: number;
  citations: number;
  /** Runs whose engine retrieved it (consulted); retrieved but never cited is a signal of its own. */
  retrievedRuns: number;
  byEngine: { engineId: string; citedRuns: number; retrievedRuns: number }[];
  prompts: { id: string; text: string; citedRuns: number }[];
  firstCitedAt: string | null;
  lastCitedAt: string | null;
  /** The latest run that cited it (or retrieved it, when none cited it), for the inspector. */
  latestRunId: string;
};

/** A cited or retrieved domain (registrable host without www). */
export type CitedDomainRow = {
  domain: string;
  owner: CitationOwner;
  competitor?: string;
  citedRuns: number;
  citations: number;
  retrievedRuns: number;
  urls: number;
  byEngine: { engineId: string; citedRuns: number; retrievedRuns: number }[];
  latestRunId: string;
};

/** Answers → Citations (04 C11): which of the site's pages answers cite, by engine, over time; who else is cited; cited vs retrieved. */
export type CitationsReport = {
  source: SourceStatus;
  engines: Engine[];
  /** Completed runs in the range (the denominators). */
  runs: number;
  prompts: number;
  /** Runs citing at least one of the site's URLs: pooled over prompts, and per engine. */
  citationRate: { all: PooledRate; byEngine: EngineRate[]; compare?: PooledRate; delta?: Delta };
  /** The site's share of every cited URL in those runs (citation_share). */
  ownShare: PooledRate;
  totals: { citations: number; own: number; competitor: number; thirdParty: number; citedUrls: number; citedDomains: number; retrievedUrls: number };
  /** Cited entries per day by owner (column chart), with that day's runs. */
  byDay: { t: IsoDate; own: number; competitor: number; thirdParty: number; runs: number }[];
  /** citation_rate per engine per day, k of n with Wilson. */
  rateByEngine: { engineId: string; points: Point[] }[];
  pages: CitedPageRow[];
  domains: CitedDomainRow[];
};

/** A tracked entity's presence in answers: the brand ("You") or one competitor. */
export type CompetitorRow = {
  /** "brand" for the site's brand (every alias); a competitor's name, lower-cased, otherwise. */
  key: string;
  name: string;
  kind: "brand" | "competitor";
  /** Runs naming it, pooled over prompts and engines. */
  mention: PooledRate;
  byEngine: EngineRate[];
  /** Runs citing one of its domains. */
  citedRuns: number;
  /** Mention rate per day over every engine, k of n. */
  points: Point[];
  /** Mean position among the tracked entities named, over runs naming it (rule-based, 1 = first). */
  avgPosition: { mean: number; n: number } | null;
};

/** A prompt where a competitor is named and the brand isn't (head-to-head gap). */
export type HeadToHead = { promptId: string; text: string; competitor: string; engineId: string; competitorRuns: number; brandRuns: number; runs: number };

/** Answers → Competitors (04 C12): share of voice, mention rates by competitor and engine, with intervals. */
export type CompetitorsReport = {
  source: SourceStatus;
  engines: Engine[];
  runs: number;
  prompts: number;
  /** The analysis profile (competitor set) version the newest answers were scored against. */
  profileVersion: number | null;
  /** Brand first, then competitors by mention rate. */
  entities: CompetitorRow[];
  /** Presence-based share of voice: runs naming the brand ÷ all tracked-entity presences (02 §5). */
  shareOfVoice: { all: PooledRate; byEngine: EngineRate[]; byDay: Point[] };
  headToHead: HeadToHead[];
};

/** One run in a prompt's Runs tab. */
export type PromptRunRow = {
  runId: string;
  at: string;
  engineId: string;
  modelReported: string | null;
  market: string;
  status: Run["status"];
  error?: string;
  searched: boolean;
  mentioned: boolean;
  cited: boolean;
  position: { rank: number; of: number } | null;
  /** Competitors the answer named, in order. */
  competitors: string[];
  costUsd: number | null;
};

/** A prompt's history: versions (wording) and every other change (engines, schedule, status). */
export type PromptHistoryItem = { at: string; by: string; what: string; version?: number; text?: string };

/** The prompt detail page (08 §7, 04 C7). */
export type PromptDetail = {
  prompt: PromptRow;
  engines: Engine[];
  source: SourceStatus;
  /** Mention and citation rate per engine per day, k of n with Wilson. */
  series: { engineId: string; mention: Point[]; citation: Point[] }[];
  /** Run strips per engine per day, oldest first. */
  strips: { engineId: string; days: { day: IsoDate; dots: RunDot[] }[] }[];
  /** Every run in the range, newest first (up to 500). */
  runs: PromptRunRow[];
  runsTruncated: boolean;
  /** Who else is named for this prompt, per engine, and engines naming them alone. */
  competitors: { name: string; kind: "brand" | "competitor"; mention: Rate; byEngine: EngineRate[]; onlyOn: string[] }[];
  citations: { url: string; domain: string; owner: CitationOwner; competitor?: string; pageId?: string; citedRuns: number; retrievedRuns: number; engines: string[]; lastAt: string }[];
  history: PromptHistoryItem[];
};

// ---- W5-D: Traffic and the GA4 connector (uiux 04 C13, D2; 05 §4.3; backend 01 §4, 03 §3.3, 05 §1.2; contract C5, C13) ----

/** A source of AI-referred visits. Sources are never added up (C5): the site has one primary. */
export type TrafficSourceId = "logs" | "ga4" | "tag";

/** One traffic source's numbers for the range, in its own unit and provenance. */
export type TrafficSourceSummary = {
  source: TrafficSourceId;
  label: string;
  provenance: Provenance;
  qualifiers: Qualifier[];
  /** What one visit is in this source: a GA4 session, a server-log landing. */
  unit: { one: string; many: string };
  /** How it decides a visit is AI-referred (the provenance popover). */
  method: string;
  status: SourceStatus;
  /** Null when the source has no known day in the range (not connected, or nothing yet): unknown, not zero. */
  visits: { v: number; delta?: Delta; points: Point[] } | null;
  /** AI-referred visits over all visits, from the same source; null without a denominator (logs keep no human visits). */
  share: { v: number; delta?: Delta } | null;
  /** Key events in AI-referred visits; null when the source has none (logs). */
  keyEvents: { v: number; delta?: Delta } | null;
  /** GA4: sessions counted by its AI Assistant channel vs only by AllSight's referrer list. */
  methods: { aiChannel: number; referrer: number } | null;
  primary: boolean;
  /** It can be made primary: connected now, or holding history. */
  selectable: boolean;
};

/** A landing page of AI-referred visits, from the primary source. */
export type LandingPageRow = {
  /** Null when the source doesn't know the page (GA4 "(not set)"). */
  pageId: string | null;
  path: string;
  visits: number;
  delta?: Delta;
  byPlatform: Partial<Record<PlatformId, number>>;
  /** GA4 engaged sessions; null for logs. */
  engaged: number | null;
  /** GA4 key events in these visits; null for logs. */
  keyEvents: number | null;
};

/** Key events by name from AI-referred visits. */
export type KeyEventRow = { name: string; keyEvents: number; byPlatform: Partial<Record<PlatformId, number>> };

export type TrafficReport = {
  primary: TrafficSourceId;
  /** A user picked the primary; false: the default (the measured source with data first). */
  chosen: boolean;
  /** Owners, admins and specialists pick the primary source. */
  canChoose: boolean;
  /** Every registered source, the primary first. */
  sources: TrafficSourceSummary[];
  /** The primary's AI-referred visits by platform (top 6 and All others), in the series envelope. */
  trend: Series[];
  /** C13: an earlier source's total where the primary starts later, drawn beside it, never joined. */
  handover: { from: TrafficSourceId; to: TrafficSourceId; at: IsoDate; overlap: { from: IsoDate; to: IsoDate } | null; series: Series } | null;
  /** The primary's landing pages, most visits first (top 50). */
  landingPages: LandingPageRow[];
  /** Landing pages in the range before the cut. */
  landingPagesTotal: number;
  /** Key events from AI-referred visits, from the source that has them (GA4); null when none does. */
  keyEvents: { source: TrafficSourceId; series: Series | null; rows: KeyEventRow[] } | null;
};

/** A Google account a client connected GA4 with (never its token). */
export type Ga4Account = {
  grantId: string;
  email: string | null;
  status: "healthy" | "reauth_required" | "insufficient_scope";
  addedBy: string;
  addedAt: string;
};

export type Ga4PropertyOption = { propertyId: string; name: string; accountName: string; suggested: boolean };

export type Ga4PropertyList = { account: Ga4Account; properties: Ga4PropertyOption[] };

/** The GA4 page (setup/sources/ga4): the connection, its property and the client's Google accounts. */
export type Ga4Setup = {
  /** GOOGLE_OAUTH_CLIENT_ID and GOOGLE_OAUTH_CLIENT_SECRET are set on the server. */
  configured: boolean;
  /** Owners and admins connect and disconnect. */
  canManage: boolean;
  /** Owners, admins and specialists sync now. */
  canSync: boolean;
  connection: Connection;
  property: {
    id: string;
    name: string;
    accountName: string | null;
    /** GA4's dates are in this timezone. */
    timeZone: string;
    currency: string | null;
    serviceLevel: "standard" | "360" | null;
    /** Whether the Data API has returned GA4's AI Assistant channel for it; null before the first pull. */
    aiChannelSeen: boolean | null;
  } | null;
  /** The account the connection reads with; null for a client's own users. */
  account: Ga4Account | null;
  /** What GA4 said was left of its quotas at the last pull. */
  quota: { hourRemaining: number | null; dayRemaining: number | null; checkedAt: string } | null;
  /** The client's connected Google accounts, to connect another property without consenting again. */
  accounts: Ga4Account[];
  siteTimezone: string;
};

/** What the OAuth callback found: a grant to pick a property with, a second consent to ask for, or why it failed. */
export type Ga4CallbackResult = { siteId: string; grantId: string | null; retryUrl: string | null; error: string | null };
// ---- W5-H: the tracking tag (beta) ----

export type TagMode = "cookieless" | "consent";
export type TagConsent = "none" | "granted" | "pending" | "denied";

/** The tag on the site: not created, created but never heard from, receiving, silent, or switched off. */
export type TagState = "not_installed" | "never_seen" | "receiving" | "silent" | "disabled";

/** What the collector saw from the tag, as counts: every page view, AI-referred or not, and what it dropped and why. */
export type TagCounts = {
  views: number;
  landings: number;
  aiEvents: number;
  tests: number;
  bots: number;
  otherHost: number;
  noConsent: number;
  late: number;
  limited: number;
};

/** AI-referred visits the tag measured over a range (rollups, source tag, measured). */
export type TagMeasured = {
  from: IsoDate;
  to: IsoDate;
  provenance: "measured";
  sessions: number;
  pageviews: number;
  keyEvents: number;
  convertedSessions: number;
  byPlatform: { platform: string; name: string; sessions: number }[];
  topPages: { pageId: string; path: string; sessions: number; keyEvents: number }[];
  events: { name: string; events: number; sessions: number }[];
};

/** The tag's setup page (04 D3, 02 F6): the install, its health and what it has measured. */
export type TagSetup = {
  install: { tagId: string; mode: TagMode; enabled: boolean; createdAt: string; tagVersion: string | null } | null;
  /** Where the snippet loads the script from, and where it sends. */
  scriptUrl: string;
  endpoint: string;
  /** The hostnames the tag is accepted from: the site's own. */
  hosts: string[];
  state: TagState;
  /** "Receiving", "Silent for 9 hours", … */
  label: string;
  lastHit: { at: string; host: string | null; path: string | null } | null;
  lastAiAt: string | null;
  last24h: TagCounts;
  /** The last 14 days in the site's timezone, oldest first: page views the tag saw, AI-referred visits. */
  daily: { day: IsoDate; views: number; aiSessions: number }[];
  /** Hits from hostnames that aren't the site's, latest first. */
  rejectedHosts: { host: string; count: number; lastSeenAt: string }[];
  measured: TagMeasured;
  canManage: boolean;
};

/** "Verify": whether the test hit with this code arrived, and what else the tag has said lately. */
export type TagVerify = {
  seen: boolean;
  at: string | null;
  host: string | null;
  path: string | null;
  /** The visitor's consent when the test was sent (consent mode: pending means the banner hasn't been answered). */
  consent: TagConsent | null;
  lastHitAt: string | null;
  /** A hostname hits came from in the last 10 minutes that isn't the site's. */
  rejectedHost: string | null;
};

// ---- W5-G: Cloudflare actions: allow / block AI crawlers (D15; uiux 07 §6, 02 F17, 04 §8A) ----

export type EdgeEffect = "allow" | "block";

/** Where an allow / block applies: the whole site, a folder (ends with "/") or one page. */
export type EdgeScope = { kind: "site" } | { kind: "folder"; path: string } | { kind: "page"; path: string };

/** What Cloudflare does with one AI crawler, from the zone's WAF rules as AllSight last read them (cloudflare_config, measured). */
export type EdgeAccess = {
  /** partial: AllSight's rules treat some folders or pages differently from the rest of the site. unknown: the rules aren't read. */
  state: "allowed" | "blocked" | "partial" | "unknown";
  /** What decides it: AllSight's own rule, Cloudflare's AI Crawl Control rule, another rule, the "Block AI bots" setting, or nothing. */
  by: { kind: "allsight" | "ai_crawl_control" | "rule" | "bot_settings" | "none"; name: string; ruleId: string | null };
  /** On the whole site: AllSight's rules for narrower paths that differ ("blocked on /private/"). */
  exceptions: { scope: EdgeScope; effect: EdgeEffect }[];
  /** Other rules in the zone that name it, or its verified-bot category, and may block it. */
  others: { id: string; description: string; action: string; how: "names_it" | "category" }[];
  /** A WAF rule can match it (false for a robots.txt token with no user agent). */
  actionable: boolean;
};

export type EdgeCrawler = { crawlerId: string; token: string; platform: PlatformId; access: EdgeAccess };

/**
 * not_connected: no Cloudflare connection. read_only: connected, allow / block not turned on.
 * missing_permission: turned on, but the token can't write WAF rules. changed_outside: AllSight's
 * rules were edited in Cloudflare, so AllSight changes nothing until someone looks. ready: it can act.
 */
export type EdgeStatus = "not_connected" | "read_only" | "missing_permission" | "changed_outside" | "ready";

/** A site's Cloudflare allow / block state: the access display on Crawlers and the Page profile, and the setup panel. */
export type SiteEdge = {
  status: EdgeStatus;
  zone: { id: string; name: string; plan: string | null } | null;
  tokenLast4: string | null;
  /** When the zone's rules were last read; null: never. */
  readAt: string | null;
  /** false when the token can't read the zone's rules (Zone WAF Read); readError says why. */
  canRead: boolean;
  readError: string | null;
  /** Whether the token may write WAF custom rules (a dry run), and the permission it needs, by name. */
  permission: { wafEdit: "granted" | "missing" | "unchecked" | null; checkedAt: string | null; needed: string };
  enabled: { at: string; by: string } | null;
  /** WAF custom rules in the zone and the plan's limit (null: plan unknown). */
  quota: { used: number; limit: number | null };
  botSettings: { aiBotsProtection: string | null; fightMode: boolean | null } | null;
  /** How AllSight's rules in the zone differ from its record (changed_outside). */
  drift: string[];
  /** The path the crawler states are for; null: the whole site. */
  path: string | null;
  crawlers: EdgeCrawler[];
  /** What this user may do: apply (owner, admin), request (everyone else), view (demo data). */
  can: "apply" | "request" | "view";
  /** An action being applied right now. */
  inFlight: string | null;
  pendingRequests: number;
};

export type EdgeChange = { crawlerId: string; effect: EdgeEffect; scope: EdgeScope } | { revertsActionId: string };

/** A rule as lines: "block when http.host in {…} and one of:", then one clause per line. */
export type RuleText = { allow: string[]; block: string[] };

export type ActionPreview =
  | {
      ok: true;
      /** "Block GPTBot on example.com". The confirm button says it. */
      title: string;
      /** Before → after in one sentence. */
      sentence: string;
      /** What it means, in plain words; never a promise about citations. */
      consequences: string[];
      /** What robots.txt says about the crawler there (AllSight doesn't change robots.txt). */
      robots: string | null;
      before: RuleText;
      after: RuleText;
      /** Other rules or settings that also decide this crawler. */
      conflicts: string[];
      quota: { used: number; after: number; limit: number | null };
      /** Pass back to apply: the zone must still be as previewed. */
      hash: string;
    }
  | { ok: false; code: "no_change" | "not_ready" | "changed_outside" | "quota" | "too_long" | "not_actionable" | "in_flight"; reason: string };

export type IntegrationActionStatus = "requested" | "dismissed" | "fulfilled" | "applying" | "applied" | "verified" | "failed" | "reverted";

/** One allow / block action, or a request for one. Applied ones are decisions (source integration_action). */
export type IntegrationAction = {
  id: string;
  status: IntegrationActionStatus;
  crawler: { id: string; token: string; platform: PlatformId };
  /** default: AllSight's rule for it removed (an undo back to no rule). */
  effect: EdgeEffect | "default";
  scope: EdgeScope;
  title: string;
  note: string | null;
  requestedBy: string;
  createdAt: string;
  appliedAt: string | null;
  decisionId: string | null;
  revertsActionId: string | null;
  revertedByActionId: string | null;
  before: RuleText | null;
  after: RuleText | null;
  ruleIds: string[];
  verification: {
    /** The rule read back from Cloudflare: as applied, changed since, or gone. */
    config: "confirmed" | "changed" | "missing" | null;
    checkedAt: string | null;
    /** The crawler's first request after the change with the new answer, from Cloudflare's data. */
    evidence: string | null;
    verifiedAt: string | null;
    note: string | null;
  };
  error: string | null;
  /** Completed by the reconcile job (Cloudflare took the change; AllSight's record came later). */
  repaired: boolean;
  /** This user may undo it now. */
  canUndo: boolean;
};

export type ActionList = { actions: IntegrationAction[]; requests: IntegrationAction[] };

// ---- W5-F: the Explorer (uiux 05 §2.2, 10 W3; contract-for-ui §6, §7, §9) ----

/**
 * Every metric the Explorer offers: the universal query's, plus the ones the
 * answer and readiness rollups made possible. The catalog in each answer says
 * which a site can chart now, and why not.
 */
export type ExplorerMetricId =
  | MetricId
  | "runs_failed"
  | "crawler_verified_share"
  | "cited_urls_unique"
  | "cited_domains_unique"
  | "citation_share"
  | "competitor_mention_rate"
  | "avg_position"
  | "ai_landing_requests"
  | "readiness_checks"
  | "page_score";

/** What a series can be broken down or filtered by (contract §7, the dimension × source matrix). */
export type ExplorerDimension =
  | "platform"
  | "crawler"
  | "crawler_purpose"
  | "verification"
  | "status_class"
  | "page"
  | "folder"
  | "engine"
  | "prompt"
  | "market"
  | "entity"
  | "cited_domain"
  | "citation_owner"
  | "check"
  | "check_area"
  | "check_status";

/** The control bar's filters (country, device: no source records them yet) and the Explorer's own. */
export type ExplorerFilterDimension = ExplorerDimension | FilterDimension;

export type ExplorerFilter = { dim: ExplorerFilterDimension; op: "in" | "not_in"; values: string[] };

/** rank: a position, 1 = named first (avg_position). */
export type ExplorerUnit = Unit | "rank";

export type ExplorerQuery = {
  siteId: string;
  /** One to four metrics; metrics of different units are stacked panels, never a second axis (05 §5.3). */
  metrics: ExplorerMetricId[];
  /** Up to two dimensions, applied to every metric (each must support them). */
  breakdown: ExplorerDimension[];
  filters: ExplorerFilter[];
  range: { from: IsoDate; to: IsoDate };
  compare: { from: IsoDate; to: IsoDate; mode: "previous_period" | "previous_year" | "custom" } | null;
  grain: "day" | "week" | "month";
  /** Which of the site's crawler sources the crawler metrics read (never both: C5). Default: its primary. */
  crawlerSource?: "logs" | "cloudflare";
  /** Series per metric drawn in the chart, 1–12; the rest fold into "All others" (C7). Default 7. */
  top?: number;
};

/** A series' position on each breakdown dimension; {} without a breakdown. */
export type ExplorerSeriesKey = Partial<Record<ExplorerDimension, string>>;

export type ExplorerSeries = {
  /** Stable within an answer: the metric and its key. */
  id: string;
  metric: ExplorerMetricId;
  key: ExplorerSeriesKey;
  /** Names the server knows for key values: a crawler's token, a page's path, a prompt's text, an engine, a competitor. */
  labels: Partial<Record<ExplorerDimension, string>>;
  /** "All others": every series of the metric past the chart's top N, aggregated from their rows (C7). */
  rest?: { count: number };
  /** Drawn in the chart (the top N and "All others"); the others are in the table only. */
  charted: boolean;
  source: SourceId;
  provenance: Provenance;
  qualifiers: Qualifier[];
  unit: ExplorerUnit;
  definitionVersion: string;
  points: Point[];
  compare?: { range: { from: IsoDate; to: IsoDate }; alignment: "index" | "weekday"; points: Point[] };
  total: Total;
  delta?: Delta;
  /** Filters this metric's source can't apply: the series is unfiltered by them (ignore_and_flag). */
  unsupportedFilters: ExplorerFilterDimension[];
  gaps: Gap[];
};

/** The rows behind a metric's points (the rows drawer). */
export type ExplorerRowKind = "crawler_hit" | "run" | "citation" | "mention" | "referral" | "check" | "page_score";

/** One metric as this site can use it now. */
export type ExplorerMetricInfo = {
  id: ExplorerMetricId;
  /** false: no source for it yet on this site, or no rollup in AllSight yet; `reason` says which. */
  available: boolean;
  reason?: string;
  /** The source its numbers come from; for crawler metrics, the crawler source asked for. */
  source: SourceId | null;
  provenance: Provenance;
  unit: ExplorerUnit;
  /** Dimensions its source records: it can be broken down and filtered by these. */
  dimensions: ExplorerDimension[];
  /** A dimension every series of it carries even when not asked for (a competitor's mention rate is per competitor). */
  implicit?: ExplorerDimension;
  rows: ExplorerRowKind | null;
};

export type ExplorerResponse = {
  series: ExplorerSeries[];
  /** Metrics with more series than the answer holds (100 each): how many there were. */
  truncated: { metric: ExplorerMetricId; total: number }[];
  catalog: ExplorerMetricInfo[];
  sources: SourceStatus[];
  /** The crawler sources holding data here, the primary first (the source picker). */
  crawlerSources: { source: "logs" | "cloudflare"; primary: boolean; historyFrom: IsoDate | null }[];
  /** The crawler source the crawler metrics read in this answer. */
  crawlerSource: "logs" | "cloudflare";
  ms: number;
};

/** The rows behind one point: a bucket of one series. */
export type ExplorerRowsQuery = {
  siteId: string;
  metric: ExplorerMetricId;
  /** The series' key; for "All others", {} with `exclude` holding the charted series' keys. */
  key: ExplorerSeriesKey;
  exclude?: ExplorerSeriesKey[];
  filters: ExplorerFilter[];
  /** The bucket's days, site-local. */
  from: IsoDate;
  to: IsoDate;
  crawlerSource?: "logs" | "cloudflare";
  /** From the previous page's `next`. */
  cursor?: string | null;
  /** 1–100, default 50. */
  limit?: number;
};

export type CrawlerHitRow = {
  id: string;
  /** An ISO timestamp; for Cloudflare, the start of the hour its row counts. */
  at: string;
  crawlerId: string;
  token: string;
  platform: PlatformId | null;
  verification: Verification;
  method: string | null;
  path: string;
  pageId: string;
  status: number | null;
  bytes: number | null;
  /** 1 for a logged request; Cloudflare's rows count the hour's requests for one path, user agent and status. */
  requests: number;
  userAgent: string;
  /** logs: the collector (BD widget, @allsight/next) or the cPanel archive. */
  origin: "collector" | "archive" | "cloudflare";
};

export type ExplorerRunRow = {
  runId: string;
  at: string;
  engineId: string;
  promptId: string;
  promptText: string;
  market: string;
  status: Run["status"];
  error: string | null;
  mentioned: boolean;
  cited: boolean;
};

export type ExplorerCitationRow = {
  id: string;
  runId: string;
  at: string;
  engineId: string;
  promptText: string;
  url: string;
  domain: string;
  owner: CitationOwner;
  competitor: string | null;
  rank: number;
  pageId: string | null;
};

export type ExplorerMentionRow = {
  id: string;
  runId: string;
  at: string;
  engineId: string;
  promptText: string;
  entity: string;
  kind: "brand" | "competitor";
  /** 1 = named first among the tracked brands. */
  position: number;
};

export type ReferralRow = { id: string; at: string; platform: PlatformId | null; path: string; pageId: string; status: number | null; origin: "collector" | "archive" };

export type ExplorerCheckRow = { day: IsoDate; checkId: string; title: string; area: ReadinessArea; status: CheckStatus; summary: string };

export type ExplorerScoreRow = { day: IsoDate; pageId: string; path: string; score: number | null; error: string | null };

export type ExplorerRows = (
  | { kind: "crawler_hit"; rows: CrawlerHitRow[] }
  | { kind: "run"; rows: ExplorerRunRow[] }
  | { kind: "citation"; rows: ExplorerCitationRow[] }
  | { kind: "mention"; rows: ExplorerMentionRow[] }
  | { kind: "referral"; rows: ReferralRow[] }
  | { kind: "check"; rows: ExplorerCheckRow[] }
  | { kind: "page_score"; rows: ExplorerScoreRow[] }
) & {
  /** Rows in the bucket, exact up to 100,000 (`capped` past that: "100k+"). */
  total: number;
  capped: boolean;
  next: string | null;
  source: SourceId;
  provenance: Provenance;
  /** A state metric's bucket is its last day with data: the rows are that day's. */
  day?: IsoDate;
  unsupportedFilters: ExplorerFilterDimension[];
};

/** A saved Explorer view: the Explorer's query string, kept for its owner or shared with everyone who can see the site. */
export type SavedView = {
  id: string;
  name: string;
  /** The Explorer's query string, without "?". */
  state: string;
  shared: boolean;
  owner: { name: string; isYou: boolean };
  createdAt: string;
  updatedAt: string;
  /** Its owner renames, shares and deletes it; owners and admins also delete shared ones. */
  canEdit: boolean;
  canDelete: boolean;
};

export type SavedViewList = {
  views: SavedView[];
  /** Owners, admins and specialists save views (viewers use the shared ones). */
  canSave: boolean;
};

export type SavedViewInput = { id?: string; name: string; state: string; shared: boolean };
