// What a crawler that doesn't run JavaScript reads in a page's HTML (html@1):
// the title, meta tags (description, robots and per-crawler robots, Open
// Graph), the canonical link, the heading outline, schema.org structured data
// (JSON-LD blocks, microdata types), the visible text, <time> elements and
// contact links. The same reader runs on the HTML the server sends and on the
// DOM a headless browser rendered, so "readable without JavaScript" compares
// like with like.
//
// A small tag scanner, not a full HTML5 parser: it skips comments, reads
// script, style, title, textarea and noscript as raw text, and leaves the
// text of head, script, style, template, svg and noscript out of the body
// text (noscript's is kept apart: a "please enable JavaScript" there is a
// sign of a page that needs it). No CSS, so hidden elements count as text.

export const HTML_READER_VERSION = "html@1";
export const HTML_MAX_BYTES = 5 * 1024 * 1024;

export type JsonLdItem = { types: string[]; props: Record<string, unknown> };
export type JsonLdBlock = { ok: boolean; error?: string; items: JsonLdItem[] };

export type HtmlFacts = {
  lang: string | null;
  title: string | null;
  titles: number;
  /** Meta tags by name, property or http-equiv (lower case), in order. */
  metas: { name: string; content: string }[];
  canonical: string | null;
  canonicals: number;
  headings: { level: number; text: string }[];
  jsonLd: JsonLdBlock[];
  microdataTypes: string[];
  rdfaTypes: string[];
  text: string;
  words: number;
  noscriptText: string;
  scripts: number;
  scriptBytes: number;
  /** An empty <div id="root|app|__next|__nuxt"> or <app-root>: an app that renders in the browser. */
  emptyAppRoot: boolean;
  times: { datetime: string | null; text: string }[];
  dataNosnippet: number;
  links: number;
  tel: string[];
  mailto: string[];
};

const ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", lsquo: "‘", rsquo: "’", sbquo: "‚",
  ldquo: "“", rdquo: "”", bdquo: "„", hellip: "…", bull: "•", middot: "·", copy: "©", reg: "®", trade: "™", deg: "°",
  euro: "€", pound: "£", yen: "¥", cent: "¢", sect: "§", para: "¶", times: "×", divide: "÷", laquo: "«", raquo: "»",
  iexcl: "¡", iquest: "¿", aacute: "á", eacute: "é", iacute: "í", oacute: "ó", uacute: "ú", Aacute: "Á", Eacute: "É",
  Iacute: "Í", Oacute: "Ó", Uacute: "Ú", ntilde: "ñ", Ntilde: "Ñ", uuml: "ü", Uuml: "Ü", ouml: "ö", Ouml: "Ö", auml: "ä",
  Auml: "Ä", euml: "ë", iuml: "ï", szlig: "ß", agrave: "à", egrave: "è", igrave: "ì", ograve: "ò", ugrave: "ù",
  Agrave: "À", Egrave: "È", acirc: "â", ecirc: "ê", icirc: "î", ocirc: "ô", ucirc: "û", ccedil: "ç", Ccedil: "Ç",
  atilde: "ã", otilde: "õ", aring: "å", Aring: "Å", aelig: "æ", oslash: "ø", Oslash: "Ø", thinsp: " ", ensp: " ", emsp: " ",
  zwnj: "", zwj: "", shy: "",
};

export function decodeEntities(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z][a-z0-9]*);?/gi, (whole, name: string) => {
    if (name[0] === "#") {
      const code = name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[name] ?? ENTITIES[name.toLowerCase()] ?? whole;
  });
}

const ATTRIBUTE = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

function attributesOf(source: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const m of source.matchAll(ATTRIBUTE)) {
    const name = m[1]!.toLowerCase();
    if (!map.has(name)) map.set(name, decodeEntities(m[2] ?? m[3] ?? m[4] ?? ""));
  }
  return map;
}

const RAW_TEXT = new Set(["script", "style", "title", "textarea", "noscript", "xmp"]);
/** Elements whose text isn't the page's text. */
const HIDDEN_TEXT = new Set(["head", "template", "svg", "math", "iframe", "object", "select"]);
const BLOCK = new Set([
  "p", "div", "br", "li", "ul", "ol", "tr", "td", "th", "table", "section", "article", "header", "footer", "nav", "aside", "main",
  "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "pre", "dd", "dt", "dl", "figure", "figcaption", "form", "label", "button", "hr",
]);
const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);

const squash = (value: string) => value.replace(/\s+/g, " ").trim();

function jsonLdItems(value: unknown, into: JsonLdItem[], depth = 0) {
  if (depth > 8 || into.length > 200) return;
  if (Array.isArray(value)) {
    for (const v of value) jsonLdItems(v, into, depth + 1);
    return;
  }
  if (!value || typeof value !== "object") return;
  const obj = value as Record<string, unknown>;
  if (Array.isArray(obj["@graph"])) jsonLdItems(obj["@graph"], into, depth + 1);
  const raw = obj["@type"];
  const types = (Array.isArray(raw) ? raw : raw ? [raw] : []).filter((t): t is string => typeof t === "string").map((t) => t.replace(/^(https?:\/\/)?schema\.org\//i, ""));
  if (types.length) into.push({ types, props: obj });
}

export function parseJsonLd(source: string): JsonLdBlock {
  // Some CMSs wrap the JSON in an HTML comment or CDATA.
  const text = source.trim().replace(/^<!--|-->$/g, "").replace(/^\/\*<!\[CDATA\[\*\/|\/\*\]\]>\*\/$/g, "").trim();
  if (!text) return { ok: false, error: "The block is empty.", items: [] };
  try {
    const items: JsonLdItem[] = [];
    jsonLdItems(JSON.parse(text), items);
    return { ok: true, items };
  } catch (err) {
    return { ok: false, error: `Not valid JSON: ${err instanceof Error ? err.message.slice(0, 160) : "parse error"}.`, items: [] };
  }
}

export function readHtml(input: string): HtmlFacts {
  const html = input.length > HTML_MAX_BYTES ? input.slice(0, HTML_MAX_BYTES) : input;
  const facts: HtmlFacts = {
    lang: null,
    title: null,
    titles: 0,
    metas: [],
    canonical: null,
    canonicals: 0,
    headings: [],
    jsonLd: [],
    microdataTypes: [],
    rdfaTypes: [],
    text: "",
    words: 0,
    noscriptText: "",
    scripts: 0,
    scriptBytes: 0,
    emptyAppRoot: false,
    times: [],
    dataNosnippet: 0,
    links: 0,
    tel: [],
    mailto: [],
  };
  const text: string[] = [];
  const noscript: string[] = [];
  // Open elements whose text is hidden, by name, and the heading / time being read.
  const hidden: string[] = [];
  let heading: { level: number; parts: string[] } | null = null;
  let time: { datetime: string | null; parts: string[] } | null = null;
  let sawBody = false;

  const pushText = (raw: string) => {
    if (hidden.length) return;
    const value = decodeEntities(raw);
    if (heading) heading.parts.push(value);
    if (time) time.parts.push(value);
    text.push(value);
  };

  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf("<", i);
    if (lt < 0) {
      pushText(html.slice(i));
      break;
    }
    if (lt > i) pushText(html.slice(i, lt));
    if (html.startsWith("<!--", lt)) {
      const end = html.indexOf("-->", lt + 4);
      i = end < 0 ? html.length : end + 3;
      continue;
    }
    if (html[lt + 1] === "!" || html[lt + 1] === "?") {
      const end = html.indexOf(">", lt);
      i = end < 0 ? html.length : end + 1;
      continue;
    }
    const m = /^<(\/?)([a-zA-Z][a-zA-Z0-9:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/.exec(html.slice(lt, lt + 20_000));
    if (!m) {
      pushText("<");
      i = lt + 1;
      continue;
    }
    i = lt + m[0].length;
    const closing = m[1] === "/";
    const name = m[2]!.toLowerCase();

    if (closing) {
      if (HIDDEN_TEXT.has(name)) {
        const at = hidden.lastIndexOf(name);
        if (at >= 0) hidden.splice(at, 1);
      }
      if (heading && name === `h${heading.level}`) {
        const value = squash(heading.parts.join(" "));
        facts.headings.push({ level: heading.level, text: value });
        heading = null;
      }
      if (time && name === "time") {
        facts.times.push({ datetime: time.datetime, text: squash(time.parts.join(" ")) });
        time = null;
      }
      if (BLOCK.has(name)) pushText(" ");
      continue;
    }

    const attrs = attributesOf(m[3]!);
    if (name === "body") {
      sawBody = true;
      const at = hidden.lastIndexOf("head");
      if (at >= 0) hidden.splice(at, 1);
    }
    if (name === "html" && attrs.get("lang")) facts.lang = attrs.get("lang")!;
    if (attrs.has("data-nosnippet")) facts.dataNosnippet++;
    if (attrs.has("itemscope") && attrs.get("itemtype")) {
      for (const t of attrs.get("itemtype")!.split(/\s+/)) {
        const type = t.replace(/^(https?:\/\/)?schema\.org\//i, "");
        if (type && !facts.microdataTypes.includes(type)) facts.microdataTypes.push(type);
      }
    }
    if (attrs.get("typeof") && attrs.has("vocab")) {
      for (const t of attrs.get("typeof")!.split(/\s+/)) if (t && !facts.rdfaTypes.includes(t)) facts.rdfaTypes.push(t);
    }

    if (name === "meta") {
      const key = (attrs.get("name") ?? attrs.get("property") ?? attrs.get("http-equiv") ?? "").toLowerCase().trim();
      if (key) facts.metas.push({ name: key, content: squash(attrs.get("content") ?? "") });
      continue;
    }
    if (name === "link") {
      const rel = (attrs.get("rel") ?? "").toLowerCase().split(/\s+/);
      if (rel.includes("canonical")) {
        facts.canonicals++;
        facts.canonical ??= attrs.get("href")?.trim() ?? null;
      }
      continue;
    }
    if (name === "a") {
      const href = attrs.get("href")?.trim();
      if (href) {
        facts.links++;
        if (/^tel:/i.test(href)) facts.tel.push(href.slice(4).trim());
        if (/^mailto:/i.test(href)) facts.mailto.push(href.slice(7).split("?")[0]!.trim().toLowerCase());
      }
    }
    if (/^h[1-6]$/.test(name) && !heading) heading = { level: Number(name[1]), parts: [] };
    if (name === "time" && !time) time = { datetime: attrs.get("datetime") ?? null, parts: [] };
    if (name === "div" || name === "app-root") {
      const id = (attrs.get("id") ?? "").toLowerCase();
      if (name === "app-root" || ["root", "app", "__next", "__nuxt", "___gatsby", "svelte"].includes(id)) {
        const rest = html.slice(i, i + 200);
        if (/^\s*<\/(div|app-root)>/i.test(rest)) facts.emptyAppRoot = true;
      }
    }

    if (RAW_TEXT.has(name)) {
      const closer = new RegExp(`</${name}`, "ig");
      closer.lastIndex = i;
      const end = closer.exec(html)?.index ?? -1;
      const content = end < 0 ? html.slice(i) : html.slice(i, end);
      const close = end < 0 ? html.length : html.indexOf(">", end);
      i = close < 0 ? html.length : close + 1;
      if (name === "script") {
        facts.scripts++;
        facts.scriptBytes += content.length;
        if ((attrs.get("type") ?? "").toLowerCase().trim() === "application/ld+json") facts.jsonLd.push(parseJsonLd(content));
      } else if (name === "title") {
        facts.titles++;
        // An SVG's <title> isn't the page's.
        if (!hidden.includes("svg")) facts.title ??= squash(decodeEntities(content));
      } else if (name === "noscript") {
        noscript.push(decodeEntities(content.replace(/<[^>]*>/g, " ")));
      } else if (name === "textarea" && !hidden.length) {
        pushText(content);
      }
      continue;
    }
    if (HIDDEN_TEXT.has(name) && !(name === "head" && sawBody)) {
      if (!VOID.has(name) && !m[3]!.trim().endsWith("/")) hidden.push(name);
      continue;
    }
    if (BLOCK.has(name)) pushText(" ");
  }
  if (heading) facts.headings.push({ level: heading.level, text: squash(heading.parts.join(" ")) });

  facts.text = squash(text.join(""));
  facts.words = words(facts.text).length;
  facts.noscriptText = squash(noscript.join(" "));
  return facts;
}

/** The text's words, lower case: letters and digits (any script), two or more characters. */
export function words(value: string): string[] {
  return (value.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []).filter((w) => w.length >= 2);
}

/** The share of the rendered text's words that the server's HTML already has (multiset overlap). */
export function textCoverage(raw: string, rendered: string): { coverage: number; rawWords: number; renderedWords: number } {
  const counts = new Map<string, number>();
  const rawWords = words(raw);
  for (const w of rawWords) counts.set(w, (counts.get(w) ?? 0) + 1);
  const renderedWords = words(rendered);
  let shared = 0;
  for (const w of renderedWords) {
    const left = counts.get(w) ?? 0;
    if (left > 0) {
      shared++;
      counts.set(w, left - 1);
    }
  }
  return { coverage: renderedWords.length ? shared / renderedWords.length : 1, rawWords: rawWords.length, renderedWords: renderedWords.length };
}

/** A meta tag's content by name ("description", "og:title"), the first one. */
export const meta = (facts: HtmlFacts, name: string) => facts.metas.find((m) => m.name === name)?.content ?? null;
