// Compiles endpoint answers against the UI's own types (lib/data/types.ts):
// each JSON answer is written into a TypeScript file as a literal of its
// lib/data type and compiled with the web app's settings. Object literals are
// checked exactly: a wrong union member, a missing field, an extra one or a
// null where a number belongs is a diagnostic. contract.test.ts and the
// section endpoints' tests use it.

import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";
import { REPO_ROOT } from "../config.ts";

/** name: a valid identifier; type: a lib/data/types.ts type expression ("PagesResult", "FacetValue[]", "Run | null"). */
export type Answer = { name: string; type: string; value: unknown };

/** The compiler's complaints, one line each with the file and line; empty when every answer fits its type. */
export function compileAgainstUi(answers: Answer[]): { file: string; diagnostics: string[] } {
  const lines = [`import type * as T from ${JSON.stringify(join(REPO_ROOT, "lib/data/types"))};`, ""];
  for (const a of answers) {
    const type = a.type.replace(/\b([A-Z]\w*)\b/g, "T.$1");
    lines.push(`export const ${a.name}: ${type} = ${JSON.stringify(a.value, null, 1)};`, "");
  }
  const dir = mkdtempSync(join(tmpdir(), "gatekeeper-contract-"));
  const file = join(dir, "answers.ts");
  writeFileSync(file, lines.join("\n"));
  const program = ts.createProgram([file], {
    strict: true,
    noEmit: true,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    skipLibCheck: true,
    types: [],
    baseUrl: REPO_ROOT,
    paths: { "@/*": ["./*"] },
  });
  const diagnostics = ts.getPreEmitDiagnostics(program).map((d) => {
    const where = d.file && d.start !== undefined ? d.file.getLineAndCharacterOfPosition(d.start) : null;
    return `${d.file?.fileName ?? ""}${where ? `:${where.line + 1}` : ""} ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`;
  });
  return { file, diagnostics };
}
