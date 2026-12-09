// Writes a new key-encryption key file for the credentials vault, if there
// isn't one:
//   npm run keygen -w server
//
// The file is CREDENTIALS_KEK_FILE (default server/var/credentials.kek, which
// git ignores), mode 600: readable only by the user the server runs as
// (05 §1.1). It never overwrites a key: secrets encrypted with it would be
// lost. Rotation (a second, higher version, then a rewrap) comes later.

import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { kekFile } from "./config.ts";

const file = kekFile();
if (existsSync(file)) {
  console.log(`${file} exists: keeping it.`);
} else {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const header = "# AllSight credentials key-encryption key. Keep it out of .env and backups of .env.\n";
  writeFileSync(file, `${header}1 ${randomBytes(32).toString("base64")}\n`, { mode: 0o600, flag: "wx" });
  console.log(`wrote ${file}`);
}
