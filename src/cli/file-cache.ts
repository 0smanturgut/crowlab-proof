import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { CacheStore } from "../coingecko/client";

/**
 * A response cache on disk (default `.cache/coingecko`, git-ignored), so a rebuild does not spend
 * the rate limit again. Files are named by a hash of the endpoint; the key is never part of it.
 */
export function fileCache(dir: string, now: () => number = Date.now): CacheStore {
  const file = (key: string) => join(dir, `${createHash("sha256").update(key).digest("hex")}.json`);
  return {
    async get(key) {
      try {
        const { expires, value } = JSON.parse(await readFile(file(key), "utf8")) as {
          expires: number;
          value: string;
        };
        return expires > now() ? value : null;
      } catch {
        return null;
      }
    },
    async put(key, value, ttlS) {
      await mkdir(dir, { recursive: true });
      await writeFile(file(key), JSON.stringify({ expires: now() + ttlS * 1000, value }));
    },
  };
}
