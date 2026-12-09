// Lets `node --test` run the TypeScript sources directly. They import each
// other as `./name.js` (what the compiled package needs); here that resolves
// to `./name.ts` when no .js file is there.
//   node --import ./test/resolve.mjs --test 'src/**/*.test.ts'
import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith(".") && specifier.endsWith(".js")) {
      try {
        return nextResolve(specifier, context);
      } catch {
        return nextResolve(`${specifier.slice(0, -3)}.ts`, context);
      }
    }
    return nextResolve(specifier, context);
  },
});
