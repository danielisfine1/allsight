// Lets `node --test` load the web app's TypeScript, which is written for the
// bundler: extensionless relative imports and the `@/` alias (tsconfig paths).
//   node --import ./lib/testing/resolve-ts.mjs --test 'lib/**/*.test.ts'
import { registerHooks } from "node:module";
import { pathToFileURL } from "node:url";

const root = pathToFileURL(`${process.cwd()}/`);

registerHooks({
  resolve(specifier, context, nextResolve) {
    const aliased = specifier.startsWith("@/") ? new URL(specifier.slice(2), root).href : specifier;
    const local = aliased !== specifier || specifier.startsWith(".");
    if (!local || /\.[cm]?[jt]sx?$/.test(aliased)) return nextResolve(aliased, context);
    for (const candidate of [`${aliased}.ts`, `${aliased}/index.ts`]) {
      try {
        return nextResolve(candidate, context);
      } catch {
        // try the next candidate
      }
    }
    return nextResolve(aliased, context);
  },
});
