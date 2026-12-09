import assert from "node:assert/strict";
import { test } from "node:test";
import { brandSchema, decisionSchema, normalizeHost, organizationSchema, slugify, tokenSchema } from "./validation";

const base = {
  title: "Added FAQ schema to /pricing",
  date: "2026-10-14",
  time: "10:30",
  category: "structured_data" as const,
  status: "done" as const,
  urls: ["/pricing"],
  platforms: [],
  prompts: [],
  endDate: "",
  description: "",
  expectedMetric: "" as const,
  expectedDirection: "up" as const,
  horizonDays: 28,
  notes: "",
};

test("a decision that's done can't be in the future, and a planned one can't be in the past", () => {
  const schema = decisionSchema("2026-10-19");
  assert.equal(schema.safeParse(base).success, true);
  const future = schema.safeParse({ ...base, date: "2026-10-25" });
  assert.equal(future.success, false);
  assert.match(future.error!.issues[0].message, /Mark it as Planned/);
  assert.equal(schema.safeParse({ ...base, status: "planned", date: "2026-10-25" }).success, true);
  assert.equal(schema.safeParse({ ...base, urls: ["pricing"] }).success, false, "paths start with a slash");
});

test("domains are normalised as typed", () => {
  assert.equal(normalizeHost(" https://www.Bakery.com/menu?x=1 "), "bakery.com");
  assert.equal(normalizeHost("blog.bakery.com:443"), "blog.bakery.com");
});

test("organization addresses and Cloudflare tokens", () => {
  assert.equal(slugify("Panadería Sol & Co"), "panaderia-sol-and-co");
  assert.equal(organizationSchema.shape.slug.safeParse("new").success, false, "reserved");
  assert.equal(organizationSchema.shape.slug.safeParse("-acme").success, false);
  assert.equal(tokenSchema.safeParse("abcdefghijklmnopqrstuvwxyz0123456789ABCD").success, true);
  assert.equal(tokenSchema.safeParse("cfut_abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJ").success, true);
  assert.equal(tokenSchema.safeParse("not a token").success, false);
});

test("onboarding needs a brand name and 3 to 5 prompts; empty prompt boxes are ignored", () => {
  const ok = brandSchema.safeParse({ brands: ["Bakery Co"], competitors: [], prompts: ["best bakery in Madrid", "sourdough bread near me", "gluten-free bakery that delivers", "", ""] });
  assert.equal(ok.success, true);
  assert.equal(ok.data?.prompts.length, 3);
  const few = brandSchema.safeParse({ brands: ["Bakery Co"], competitors: [], prompts: ["best bakery in Madrid", "", "", "", ""] });
  assert.equal(few.success, false);
  assert.match(few.error!.issues[0].message, /at least 3 prompts/);
});
