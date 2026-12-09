import type { PlatformId } from "@/lib/data/types";
import type { SitePage } from "@/lib/site-page";

// What every Answers screen works out from the page: the platforms answers
// can come from (the engines this site can run) and the ones the control
// bar's platform filter keeps.

export const PROVIDERS: Partial<Record<PlatformId, string>> = { openai: "OpenAI", anthropic: "Anthropic", perplexity: "Perplexity" };

export function answerPlatforms(p: Pick<SitePage, "capabilities" | "state">): { tested: PlatformId[]; platforms: PlatformId[] | null } {
  const tested = [...new Set(p.capabilities.engines.filter((e) => e.status === "active").map((e) => e.platform))];
  const filter = p.state.filters.find((f) => f.dim === "platform");
  const platforms = filter ? tested.filter((x) => (filter.op === "in" ? filter.values.includes(x) : !filter.values.includes(x))) : null;
  return { tested, platforms };
}
