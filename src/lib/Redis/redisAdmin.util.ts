import { getDBName } from "../../utils/ValueFetcher/getDBName.util";
import { getRedis } from "./redis.config";

export interface RedisCacheKeyEntry {
  key: string;
  /** Seconds until expiry: -1 means no expiry, -2 means the key vanished. */
  ttl: number;
}

export interface RedisCacheGroupEntries {
  id: string;
  keys: RedisCacheKeyEntry[];
}

export interface RedisCacheListing {
  groups: RedisCacheGroupEntries[];
  totalKeys: number;
}

/** How many keys are scanned per SCAN call, deleted per DEL call, or TTL'd per pipeline. */
const BATCH_SIZE = 100;

/**
 * Scans every key matching a glob pattern, using SCAN batches rather than
 * KEYS so a large cache never blocks the Redis server.
 */
async function scanKeys(pattern: string): Promise<string[]> {
  const redis = getRedis();
  const keys: string[] = [];
  let cursor = "0";

  do {
    const [nextCursor, batch] = await redis.scan(cursor, {
      match: pattern,
      count: BATCH_SIZE,
    });
    cursor = String(nextCursor);
    keys.push(...batch);
  } while (cursor !== "0");

  return [...new Set(keys)].sort((a, b) => a.localeCompare(b));
}

/**
 * Derives the group an arbitrary Redis key belongs to, so every key in the
 * database lands in a section without having to pre-register its namespace.
 *
 * `${dbName}:product_variant:true:VAR_1` → `product_variant`
 * `${dbName}:ratelimit|1.2.3.4|42`      → `ratelimit`
 * Keys without any separator fall back to `other`.
 */
function namespaceOf(key: string): string {
  const dbPrefix = `${getDBName()}:`;
  const withoutDb = key.startsWith(dbPrefix) ? key.slice(dbPrefix.length) : key;
  const separatorIndex = withoutDb.search(/[:|]/);
  if (separatorIndex > 0) return withoutDb.slice(0, separatorIndex);
  if (separatorIndex === -1 && withoutDb.length > 0) return withoutDb;
  return "other";
}

/**
 * Reads remaining TTLs for a list of keys through pipelined `TTL` commands so
 * a large keyspace does not turn into one HTTP request per key.
 */
async function fetchTtls(keys: string[]): Promise<number[]> {
  const redis = getRedis();
  const ttls: number[] = [];

  for (let index = 0; index < keys.length; index += BATCH_SIZE) {
    const chunk = keys.slice(index, index + BATCH_SIZE);
    const pipeline = redis.pipeline();
    for (const key of chunk) pipeline.ttl(key);
    const values = await pipeline.exec();
    for (const value of values) ttls.push(Number(value));
  }

  return ttls;
}

/**
 * Lists every key currently stored in Redis (all environments, storefront
 * caches and operational keys alike) grouped by its namespace, together with
 * each key's remaining TTL.
 *
 * Unlike the best-effort cache helpers, this throws when Redis is unreachable
 * so the admin page can show an error instead of pretending the cache is empty.
 */
export async function listRedisCache(): Promise<RedisCacheListing> {
  const keys = await scanKeys("*");
  const ttls = await fetchTtls(keys);

  const grouped = new Map<string, RedisCacheKeyEntry[]>();
  keys.forEach((key, index) => {
    const namespace = namespaceOf(key);
    const entries = grouped.get(namespace) ?? [];
    entries.push({ key, ttl: ttls[index] ?? -2 });
    grouped.set(namespace, entries);
  });

  const groups = [...grouped.entries()]
    .map(([id, entries]) => ({ id, keys: entries }))
    .sort((a, b) => a.id.localeCompare(b.id));

  return {
    groups,
    totalKeys: keys.length,
  };
}

/**
 * Deletes every key currently stored in Redis and returns how many were
 * removed.
 *
 * Throws on a Redis failure so the caller can report it.
 */
export async function flushRedisCache(): Promise<number> {
  const redis = getRedis();
  const keys = await scanKeys("*");
  let deleted = 0;

  for (let index = 0; index < keys.length; index += BATCH_SIZE) {
    const batch = keys.slice(index, index + BATCH_SIZE);
    if (batch.length === 0) continue;
    const removed = await redis.del(...batch);
    deleted += Number(removed) || 0;
  }

  return deleted;
}
