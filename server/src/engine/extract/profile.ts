// The analysis profile an answer is scored against (04 §5.2 core.analysis_profiles):
// an immutable snapshot of the site's hosts, its brands and the tracked
// competitors, each with aliases and domains. The next wave builds it from the
// database; extraction only reads it.

export type Alias = {
  text: string;
  /** Match case exactly (default: case-insensitive). */
  exactCase?: boolean;
  /** Also match "Acme's" / "Acme’s" (default true). */
  allowPossessive?: boolean;
  /** Also match "Acmes" / "Acmees" (default false). */
  allowPlural?: boolean;
  /** A common word ("Apple", "Notion"): matches stay `unverified` until a judge decides (02 §4.3). */
  ambiguous?: boolean;
};

export type TrackedEntity = {
  id: string;
  name: string;
  /**
   * Extra names. The entity's name is matched too, as a plain alias, unless it
   * is listed here (e.g. to mark "Notion" ambiguous).
   */
  aliases: Alias[];
  /** Registrable domains, e.g. "acme.com". Match in text and own citations. */
  domains: string[];
};

export type AnalysisProfile = {
  id: string;
  /** The site's hostnames (site_hosts). www and the apex are treated as one. */
  siteHosts: string[];
  brands: TrackedEntity[];
  competitors: TrackedEntity[];
};

export type EntityKind = "brand" | "competitor";
