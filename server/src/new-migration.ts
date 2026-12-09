// Creates an empty, timestamped migration file:
//   npm run db:migrate:new -- add_products
import { writeFile } from "node:fs/promises";

const name = process.argv
  .slice(2)
  .join("_")
  .toLowerCase()
  .replace(/[^a-z0-9]+/g, "_")
  .replace(/^_+|_+$/g, "");

if (!name) {
  console.error("Usage: npm run db:migrate:new -- <name>");
  process.exit(1);
}

// YYYYMMDDHHMMSS in UTC, so files sort in the order they were written.
const stamp = new Date().toISOString().replace(/\D/g, "").slice(0, 14);
const file = `${stamp}_${name}.sql`;

await writeFile(new URL(`../../migrations/${file}`, import.meta.url), `-- ${name.replaceAll("_", " ")}\n\n`, {
  flag: "wx",
});
console.log(`created migrations/${file}`);
