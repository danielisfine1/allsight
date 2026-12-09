import "server-only";

// allsight.io and self-hosted copies run the same code (D29). ALLSIGHT_HOSTED=1
// marks the hosted service: "/" shows the product page with pricing. Empty
// (every self-hosted copy): "/" is a plain sign-in page, with no prices.

export function isHostedEdition(): boolean {
  return process.env.ALLSIGHT_HOSTED === "1";
}

/** The public repository the home page links to; null hides the code links and the pop-up. */
export function publicRepoUrl(): string | null {
  const url = process.env.ALLSIGHT_REPO_URL?.trim();
  return url && url.startsWith("https://") ? url : null;
}
