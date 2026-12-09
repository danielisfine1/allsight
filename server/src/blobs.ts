// Object storage for raw bytes (03 §9, 04 §3): provider responses and run
// envelopes, too big and too cold for Postgres, which keeps each object's
// key, size and SHA-256. Content-addressed: the key ends in the SHA-256 of
// the bytes as received, and every key starts with clients/<client_id>/, so a
// client's objects can be deleted by prefix (04 §15). Stored gzipped.
//
// Behind a small interface so production can swap the filesystem for
// Cloudflare R2 (D16 condition 5) without touching callers; only the
// filesystem driver exists so far (BLOB_DRIVER=fs, BLOB_DIR).

import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { blobStore } from "./config.ts";

export type StoredBlob = { key: string; sha256: Buffer; bytes: number };

export type BlobStore = {
  /** Stores the bytes under clients/<clientId>/<kind>/…, gzipped; storing the same bytes again is a no-op. */
  put(clientId: string, kind: string, body: Buffer | string, extension: string): Promise<StoredBlob>;
  get(key: string): Promise<Buffer>;
  /** Deletes every object of a client: its whole clients/<clientId>/ prefix (04 §15). */
  deleteClient(clientId: string): Promise<void>;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const KIND = /^[a-z][a-z0-9-]*$/;

export function fileBlobStore(root: string): BlobStore {
  const path = (key: string) => {
    if (key.includes("..") || !key.startsWith("clients/")) throw new Error(`Bad blob key ${key}.`);
    return join(root, key);
  };
  return {
    async put(clientId, kind, body, extension) {
      if (!UUID.test(clientId) || !KIND.test(kind) || !KIND.test(extension)) throw new Error("Bad blob key parts.");
      const bytes = typeof body === "string" ? Buffer.from(body, "utf8") : body;
      const sha256 = createHash("sha256").update(bytes).digest();
      const hex = sha256.toString("hex");
      const key = `clients/${clientId}/${kind}/${hex.slice(0, 2)}/${hex}.${extension}.gz`;
      const file = path(key);
      await mkdir(dirname(file), { recursive: true });
      // Write then rename, so a reader never sees half an object.
      const temp = `${file}.${process.pid}.tmp`;
      await writeFile(temp, gzipSync(bytes));
      await rename(temp, file);
      return { key, sha256, bytes: bytes.length };
    },
    async get(key) {
      return gunzipSync(await readFile(path(key)));
    },
    async deleteClient(clientId) {
      if (!UUID.test(clientId)) throw new Error("Bad client id.");
      await rm(join(root, "clients", clientId), { recursive: true, force: true });
    },
  };
}

let store: BlobStore | undefined;

export function blobs(): BlobStore {
  store ??= fileBlobStore(blobStore().dir);
  return store;
}
