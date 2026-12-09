// The shipped patterns against the server's crawler registry, which is the
// source of truth. Skipped when the package is outside the AllSight repo.

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { AI_REFERRER_HOSTS, AI_USER_AGENT_TOKENS, AI_UTM_SOURCES, REGISTRY_VERSION } from "./patterns.js";

const registryUrl = new URL("../../../server/src/crawlers/registry.ts", import.meta.url);

type Registry = { REGISTRY_VERSION: string; CRAWLERS: Array<{ uaTokens: string[] }> };

test("the user-agent tokens are exactly the registry's", { skip: !existsSync(fileURLToPath(registryUrl)) }, async () => {
  const registry = (await import(registryUrl.href)) as Registry;
  assert.equal(REGISTRY_VERSION, registry.REGISTRY_VERSION, "a new registry version: update patterns.ts");
  const expected = registry.CRAWLERS.flatMap((crawler) => crawler.uaTokens);
  assert.deepEqual([...AI_USER_AGENT_TOKENS].sort(), [...expected].sort());
});

test("the lists have no duplicates and are lower-case where compared that way", () => {
  for (const list of [AI_USER_AGENT_TOKENS.map((t) => t.toLowerCase()), AI_REFERRER_HOSTS, AI_UTM_SOURCES]) {
    assert.equal(new Set(list).size, list.length);
  }
  for (const value of [...AI_REFERRER_HOSTS, ...AI_UTM_SOURCES]) assert.equal(value, value.toLowerCase());
});
