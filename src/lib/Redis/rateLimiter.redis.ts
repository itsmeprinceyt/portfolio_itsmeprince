import { NextRequest } from "next/server";
import { getDBName } from "../../utils/ValueFetcher/getDBName.util";

/**
 * @description A comprehensive rate limiting system using Redis with Lua scripting
 * for atomic operations, IP detection, and configurable blocking logic.
 *
 * @overview
 * This system prevents abuse by limiting requests per IP address within a configurable
 * time window. When limits are exceeded, clients are temporarily blocked and redirected
 * to a rate limit page.
 *
 * @features
 * - Redis-backed rate limiting with atomic Lua scripts
 * - Configurable limits, windows, and blocking durations
 * - Intelligent IP detection with proxy support
 * - Request fingerprinting for clients without valid IPs
 * - Path-based exclusion system
 * - Comprehensive monitoring and logging
 * - Degraded mode when Redis is unavailable (see `degradedResponse`)
 */

export interface RateLimitResponse {
  blocked: boolean;
  retryAfter?: number;
  ip: string;
  limit: number;
  remaining: number;
  resetTime?: number;
}

export interface RateLimitConfig {
  maxRequests: number;
  windowMs: number;
  blockTimeMs: number;
  skipPaths: string[];
  trustProxy: boolean;
  prefix: string;
  enabled: boolean;
  /**
   * Rules that must not be given up on (credentials, profile update) keep this
   * `false`, which keeps them `closed` while Redis is down. Everything else
   * degrades to the in-process bucket — an outage never means "no limit".
   */
  failOpen: boolean;
  /** Explicit degraded-mode policy; overrides `failOpen` when set. */
  fallback?: RateLimitFallback;
}

/**
 * What a rule does when Redis cannot be reached at all.
 *
 * - `degraded` (default): count in this process instead of Redis, so abuse is
 *   still slowed down while a single instance cannot forget the window.
 * - `open`: let everything through — for rules whose cost of a false block is
 *   higher than the abuse (a public catalogue read).
 * - `closed`: answer 429 — for a rule that must never be unthrottled, even if a
 *   Redis outage means the whole route waits.
 */
export type RateLimitFallback = "degraded" | "open" | "closed";

/**
 * Rate Limiter Class
 * @classdesc Main rate limiter class providing IP-based request limiting with Redis backend
 *
 * @workflow
 * 1. Request received with IP detection or fingerprint generation
 * 2. Path checked against skip list
 * 3. Redis queried for current request count using atomic Lua script
 * 4. If under limit: counter incremented, request allowed
 * 5. If at/exceeded limit: block key set, request blocked with retry time
 * 6. Response with rate limit headers and blocking info
 */
export class RateLimiter {
  private static defaultConfig: RateLimitConfig = {
    maxRequests: 250,
    windowMs: 60 * 1000,
    blockTimeMs: 5 * 60 * 1000,
    skipPaths: [
      "/_next",
      "*.jpg",
      "*.jpeg",
      "*.png",
      "*.gif",
      "*.ico",
      "*.css",
      "*.js",
      "*.svg",
      "*.woff",
      "*.woff2",
      "*.ttf",
      "*.eot",
      "*.webp",
      "*.avif",
    ],
    trustProxy: true,
    prefix: `${getDBName()}:ratelimit`,
    enabled: true,
    failOpen: true,
  };

  /* ---- degraded mode ---------------------------------------------------- */

  /**
   * Per-process counters used while Redis is unreachable. Node runs a single
   * process, so a `Map` is enough: no timers, no cross-process surprises. They
   * are reset by a restart, which is acceptable — this is the fallback, not the
   * authoritative counter.
   */
  private static localBuckets = new Map<
    string,
    { count: number; blockedUntil: number; expiresAt: number }
  >();


  /** Bucket keys are `${prefix}|${ip}|${windowIndex}` — bounded by this cap. */
  private static readonly LOCAL_BUCKET_MAX_ENTRIES = 5000;

  private static getValidIp(ip: string): string | null {
    if (!ip) return null;

    const localIps = [
      "::1",
      "127.0.0.1",
      "localhost",
      "0:0:0:0:0:0:0:1",
      "::ffff:127.0.0.1",
    ];
    if (localIps.includes(ip.toLowerCase())) return null;

    const cleanIp = ip.split(":")[0];

    const ipv4Regex =
      /^(?:(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)\.){3}(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)$/;
    if (ipv4Regex.test(cleanIp)) return cleanIp;

    const ipv6Regex = /^([0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}$/;
    if (ipv6Regex.test(cleanIp)) return cleanIp;

    return null;
  }

  static getClientIp(request: NextRequest, config: RateLimitConfig): string {
    const ipHeaders = config.trustProxy
      ? [
          "cf-connecting-ip", // Cloudflare
          "x-real-ip", // Nginx, Apache
          "x-forwarded-for", // Standard proxy header
          "x-client-ip", // Custom headers
        ]
      : []; // If not trusting proxy, skip header checks

    if (config.trustProxy) {
      for (const header of ipHeaders) {
        const value = request.headers.get(header);
        if (value) {
          // Handle x-forwarded-for which can contain multiple IPs
          if (header === "x-forwarded-for") {
            const ips = value.split(",").map((ip) => ip.trim());
            // Get the first valid IP (client's original IP)
            for (const ip of ips) {
              const validIp = this.getValidIp(ip);
              if (validIp) return validIp;
            }
          } else {
            const validIp = this.getValidIp(value);
            if (validIp) return validIp;
          }
        }
      }
    }

    return this.generateFingerprint(request);
  }

  private static generateFingerprint(request: NextRequest): string {
    const components = [
      request.headers.get("user-agent") || "unknown",
      request.headers.get("accept-language") || "unknown",
      request.headers.get("accept-encoding") || "unknown",
      request.headers.get("sec-ch-ua-platform") || "unknown",
    ];

    const fingerprint = components.join("|");
    return `ip_fingerprint_${this.simpleHash(fingerprint)}`;
  }

  private static simpleHash(str: string): string {
    let hash = 0;
    for (let i = 0; i < str.length; i++) {
      const char = str.charCodeAt(i);
      hash = (hash << 5) - hash + char;
      hash = hash & hash;
    }
    return Math.abs(hash).toString(36).substring(0, 10);
  }

  private static async getRedisClient() {
    try {
      const { getRedis } = await import("./redis.config");
      const redis = getRedis();

      await redis.ping();
      return redis;
    } catch (error: unknown) {
      console.error("[RATELIMIT - FAILED] Redis connection error :", error);
      return null;
    }
  }

  /**
   * @function windowTtlMs
   * @description The expiry the Redis counter gets for one window. The Lua script
   *              passes this to `PX`, so it is **milliseconds** — dividing by
   *              1000 there would expire a 60 s window in 60 ms and silently
   *              disable the limit. Pinned by a unit test.
   *
   * @param {number} windowMs - The configured window
   * @returns {number} Whole milliseconds, never below 1
   */
  static windowTtlMs(windowMs: number): number {
    if (!Number.isFinite(windowMs) || windowMs <= 0) return 1;
    return Math.max(1, Math.ceil(windowMs));
  }

  private static getRateLimitLuaScript(): string {
    return `
      -- KEYS[1]: block key
      -- KEYS[2]: limit key
      -- ARGV[1]: current timestamp (ms)
      -- ARGV[2]: window size (ms)
      -- ARGV[5]: window size for PX (ms, from windowTtlMs)
      -- ARGV[3]: max requests
      -- ARGV[4]: block duration (ms)
      
      local blockKey = KEYS[1]
      local limitKey = KEYS[2]
      local now = tonumber(ARGV[1])
      local windowMs = tonumber(ARGV[2])
      local maxRequests = tonumber(ARGV[3])
      local blockTimeMs = tonumber(ARGV[4])
      local windowTtl = tonumber(ARGV[5])
      
      -- Check if currently blocked
      local blockedUntil = redis.call('GET', blockKey)
      if blockedUntil then
        blockedUntil = tonumber(blockedUntil)
        if now < blockedUntil then
          return {1, blockedUntil - now, maxRequests, 0, blockedUntil}
        else
          -- Block expired, clean it up
          redis.call('DEL', blockKey)
        end
      end
      
      -- Get current count and reset time (PTTL replies in milliseconds).
      local count = tonumber(redis.call('GET', limitKey) or 0)
      local ttl = redis.call('PTTL', limitKey)
      local resetTime = now + (ttl > 0 and ttl or windowMs)
      
      -- Check if limit exceeded
      if count >= maxRequests then
        -- Set block
        local newBlockUntil = now + blockTimeMs
        redis.call('SET', blockKey, newBlockUntil, 'PX', blockTimeMs)
        redis.call('DEL', limitKey)
        
        return {1, blockTimeMs, maxRequests, 0, newBlockUntil}
      end
      
      -- Increment counter. PX takes MILLISECONDS: the window arrives in ms and
      -- must stay in ms, otherwise a 60 s window expires after 60 ms.
      if count == 0 then
        redis.call('SET', limitKey, 1, 'PX', windowTtl)
      else
        redis.call('INCR', limitKey)
      end
      
      -- Update TTL if needed — PEXPIRE, also milliseconds.
      if ttl <= 0 then
        redis.call('PEXPIRE', limitKey, windowTtl)
      end
      
      local newCount = count + 1
      return {0, 0, maxRequests, maxRequests - newCount, resetTime}
    `;
  }

  static async checkRateLimit(
    request: NextRequest,
    userConfig: Partial<RateLimitConfig> = {},
  ): Promise<RateLimitResponse> {
    const config: RateLimitConfig = {
      ...this.defaultConfig,
      ...userConfig,
    };

    // Skip if rate limiting is disabled
    if (!config.enabled) {
      return {
        blocked: false,
        ip: "disabled",
        limit: config.maxRequests,
        remaining: config.maxRequests,
      };
    }

    const pathname = request.nextUrl.pathname;
    const ip = this.getClientIp(request, config);

    try {
      const redis = await this.getRedisClient();

      // Redis is unreachable — the degraded mode keeps counting here instead of
      // turning the outage into a full bypass (or a wall of 429s).
      if (!redis) {
        console.warn(
          "[RATELIMIT - DEGRADED] ➤ Redis unavailable, counting in-process",
        );
        return this.degradedResponse(ip, config, pathname);
      }

      const blockKey = `${config.prefix}:blocked:${ip}`;
      const limitKey = `${config.prefix}:limit:${ip}:${Math.floor(
        Date.now() / config.windowMs,
      )}`;

      const now = Date.now();
      const ttlMs = this.windowTtlMs(config.windowMs);
      const luaScript = this.getRateLimitLuaScript();

      // Execute atomic Lua script
      const result = (await redis.eval(
        luaScript,
        [blockKey, limitKey],
        [
          now.toString(),
          config.windowMs.toString(),
          config.maxRequests.toString(),
          config.blockTimeMs.toString(),
          ttlMs.toString(),
        ],
      )) as [number, number, number, number, number];

      const [blocked, retryMs, limit, remaining, resetTime] = result;

      const response: RateLimitResponse = {
        blocked: blocked === 1,
        ip,
        limit,
        remaining,
        resetTime,
      };

      if (blocked === 1) {
        response.retryAfter = Math.ceil(retryMs / 1000);

        // Log blocking for monitoring
        console.log(
          `[RATELIMIT - BLOCK] ➤ IP ${ip} on ${pathname} — retry after ${response.retryAfter}s`,
        );
      } else if (remaining <= 2) {
        // Warning for near-limit
        console.warn(
          `[RATELIMIT - WARN] ➤ IP ${ip} approaching limit (${config.maxRequests - remaining}/${config.maxRequests})`,
        );
      }

      return response;
    } catch (error: unknown) {
      console.error("[RATELIMIT - FAILED] Rate limit check failed :", error);
      return this.degradedResponse(ip, config, pathname);
    }
  }

  /**
   * @function degradedResponse
   * @description What a rule answers while Redis is unreachable.
   *
   *              `degraded` counts the request in `localBuckets`, using the same
   *              window, limit and block time as the Redis path, so the API keeps
   *              returning real 429s instead of having no protection at all.
   *              `open` lets the request through untouched and `closed` blocks
   *              it — both are explicit per-rule choices, never an accident.
   *
   * @param {string} ip - Client fingerprint
   * @param {RateLimitConfig} config - The rule
   * @param {string} pathname - For the log line only
   *
   * @returns {RateLimitResponse} The decision
   */
  private static degradedResponse(
    ip: string,
    config: RateLimitConfig,
    pathname: string,
  ): RateLimitResponse {
    const policy = this.fallbackPolicyFor(config);

    if (policy === "open") {
      return {
        blocked: false,
        ip,
        limit: config.maxRequests,
        remaining: config.maxRequests,
      };
    }

    if (policy === "closed") {
      return {
        blocked: true,
        retryAfter: Math.ceil(config.blockTimeMs / 1000),
        ip,
        limit: config.maxRequests,
        remaining: 0,
      };
    }

    const now = Date.now();
    const windowMs = this.windowTtlMs(config.windowMs);
    const key = `${config.prefix}|${ip}|${Math.floor(now / windowMs)}`;

    this.pruneLocalBuckets(now);

    const bucket = this.localBuckets.get(key) ?? {
      count: 0,
      blockedUntil: 0,
      expiresAt: now + windowMs,
    };

    if (bucket.blockedUntil > now) {
      return {
        blocked: true,
        retryAfter: Math.ceil((bucket.blockedUntil - now) / 1000),
        ip,
        limit: config.maxRequests,
        remaining: 0,
        resetTime: bucket.blockedUntil,
      };
    }

    bucket.count += 1;
    bucket.blockedUntil = 0;
    bucket.expiresAt = now + windowMs;

    let response: RateLimitResponse;

    if (bucket.count > config.maxRequests) {
      bucket.blockedUntil = now + config.blockTimeMs;
      bucket.expiresAt = now + config.blockTimeMs;
      response = {
        blocked: true,
        retryAfter: Math.ceil(config.blockTimeMs / 1000),
        ip,
        limit: config.maxRequests,
        remaining: 0,
        resetTime: bucket.blockedUntil,
      };
      console.warn(
        `[RATELIMIT - DEGRADED BLOCK] ➤ IP ${ip} on ${pathname} — local bucket full`,
      );
    } else {
      response = {
        blocked: false,
        ip,
        limit: config.maxRequests,
        remaining: config.maxRequests - bucket.count,
        resetTime: bucket.expiresAt,
      };
    }

    this.localBuckets.set(key, bucket);
    return response;
  }

  /**
   * The policy a rule follows while Redis is down. `failOpen` is the explicit
   * override the auth rules carry (`false` = never unthrottled); every other
   * rule degrades instead of choosing a blanket answer.
   */
  private static fallbackPolicyFor(config: RateLimitConfig): RateLimitFallback {
    if (config.fallback) return config.fallback;
    return config.failOpen ? "degraded" : "closed";
  }

  /**
   * Drops expired buckets, then the oldest ones once the map grows past its cap
   * — a flood of distinct fingerprints must not turn the fallback into a leak.
   */
  private static pruneLocalBuckets(now: number): void {
    if (this.localBuckets.size < this.LOCAL_BUCKET_MAX_ENTRIES / 2) return;

    for (const [key, bucket] of this.localBuckets) {
      if (bucket.expiresAt <= now) this.localBuckets.delete(key);
    }

    while (this.localBuckets.size > this.LOCAL_BUCKET_MAX_ENTRIES) {
      const oldest = this.localBuckets.keys().next().value;
      if (oldest === undefined) break;
      this.localBuckets.delete(oldest);
    }
  }
}

/**
 * @description Middleware function that checks rate limits and returns 429 JSON responses for blocked API requests
 *
 * @workflow
 * 1. Checks rate limit using RateLimiter.checkRateLimit()
 * 2. If blocked → Returns 429 JSON response with rate limit headers
 * 3. If allowed → Returns null with rate limit headers for response decoration
 */
export async function rateLimitMiddleware(
  request: NextRequest,
  config?: Partial<RateLimitConfig>,
): Promise<Response | null> {
  const rateLimitResult = await RateLimiter.checkRateLimit(request, config);

  if (rateLimitResult.blocked) {
    const responseBody = {
      error: "Too many requests",
      status: 429,
    };

    return new Response(JSON.stringify(responseBody), {
      status: 429,
      headers: {
        "Content-Type": "application/json",
        "Retry-After": rateLimitResult.retryAfter?.toString() || "60",
        "X-RateLimit-Limit": rateLimitResult.limit.toString(),
        "X-RateLimit-Remaining": rateLimitResult.remaining.toString(),
        "X-RateLimit-Reset": rateLimitResult.resetTime?.toString() || "",
      },
    });
  }

  const headers = new Headers();
  headers.set("X-RateLimit-Limit", rateLimitResult.limit.toString());
  headers.set("X-RateLimit-Remaining", rateLimitResult.remaining.toString());
  if (rateLimitResult.resetTime) {
    headers.set("X-RateLimit-Reset", rateLimitResult.resetTime.toString());
  }

  return null;
}
