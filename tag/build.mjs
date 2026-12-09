// Builds the tag: tag/src/tag.js → tag/dist/tag.js, which the collector
// serves at GET /v1/tag.js (server/src/tag/script.ts). No dependencies: the
// source is written so that dropping comment lines and indentation is all the
// minifying it needs (no string or regular expression spans a line, and
// statements end with semicolons). gzip on the wire does the rest.
//
//   node tag/build.mjs          writes tag/dist/tag.js
//   node tag/build.mjs --check  fails when tag/dist/tag.js is out of date
//
// The dist file is committed, so a deploy and a dev collector need no build
// step; server/src/tag/script.test.ts fails when it doesn't match the source.

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
export const SOURCE = join(here, "src", "tag.js");
export const DIST = join(here, "dist", "tag.js");

/** The built script from the source text: the /*! banner, then the code without comments or indentation. */
export function buildTag(source) {
  const out = [];
  let inBlock = false;
  for (const raw of source.split("\n")) {
    const line = raw.trim();
    if (inBlock) {
      if (line.includes("*/")) inBlock = false;
      continue;
    }
    if (line.startsWith("/*!")) {
      out.push(line);
      continue;
    }
    if (line.startsWith("/*")) {
      inBlock = !line.includes("*/");
      continue;
    }
    if (!line || line.startsWith("//")) continue;
    out.push(line);
  }
  return `${out.join("\n")}\n`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const built = buildTag(readFileSync(SOURCE, "utf8"));
  if (process.argv.includes("--check")) {
    let current = "";
    try {
      current = readFileSync(DIST, "utf8");
    } catch {
      // missing: out of date
    }
    if (current !== built) {
      console.error("tag/dist/tag.js is out of date: run node tag/build.mjs");
      process.exit(1);
    }
    console.log(`tag/dist/tag.js is current (${built.length} bytes).`);
  } else {
    mkdirSync(dirname(DIST), { recursive: true });
    writeFileSync(DIST, built);
    console.log(`wrote tag/dist/tag.js (${built.length} bytes)`);
  }
}
