import type Redis from 'ioredis';
import type { IncrementResponse, Options, Store } from 'express-rate-limit';

/**
 * Minimal ioredis-backed Store compatible with express-rate-limit v8 so
 * rate limits stay shared across multiple API replicas when REDIS_URL is set.
 * Falls back cleanly to in-memory counters if Redis errors transiently.
 */
export class RedisRateLimitStore implements Store {
  readonly prefix: string;
  readonly localKeys = false;
  private windowMs = 60_000;
  private readonly getRedis: () => Redis | null;

  constructor(prefix: string, getRedis: () => Redis | null) {
    this.prefix = prefix;
    this.getRedis = getRedis;
  }

  init(options: Options): void {
    this.windowMs = options.windowMs;
  }

  private fullKey(key: string): string {
    return `metascope:rl:${this.prefix}:${key}`;
  }

  async increment(key: string): Promise<IncrementResponse> {
    const client = this.getRedis();
    if (!client) {
      return {
        totalHits: 1,
        resetTime: new Date(Date.now() + this.windowMs),
      };
    }

    const rKey = this.fullKey(key);
    const script = `
      local current = redis.call("INCR", KEYS[1])
      if current == 1 then
        redis.call("PEXPIRE", KEYS[1], ARGV[1])
      end
      local pttl = redis.call("PTTL", KEYS[1])
      if pttl < 0 then
        redis.call("PEXPIRE", KEYS[1], ARGV[1])
        pttl = tonumber(ARGV[1])
      end
      return { current, pttl }
    `;
    const res = (await client.eval(script, 1, rKey, String(this.windowMs))) as [number, number];
    const totalHits = Number(res[0] ?? 1);
    const pttl = Number(res[1] ?? this.windowMs);
    return {
      totalHits,
      resetTime: new Date(Date.now() + Math.max(0, pttl)),
    };
  }

  async decrement(key: string): Promise<void> {
    const client = this.getRedis();
    if (!client) return;
    try {
      const rKey = this.fullKey(key);
      const next = await client.decr(rKey);
      if (next <= 0) {
        await client.del(rKey);
      }
    } catch {
      // Ignore transient Redis decrement failures
    }
  }

  async resetKey(key: string): Promise<void> {
    const client = this.getRedis();
    if (!client) return;
    try {
      await client.del(this.fullKey(key));
    } catch {
      // Ignore transient Redis reset failures
    }
  }
}

/**
 * Shared dynamic store wrapper that uses Redis when connected and falls back
 * transparently to an in-memory fixed-window counter when REDIS_URL is absent.
 */
export class HybridRateLimitStore implements Store {
  readonly prefix: string;
  readonly localKeys = true;
  private windowMs = 60_000;
  private readonly redisStore: RedisRateLimitStore;
  private readonly getRedis: () => Redis | null;
  private readonly memory = new Map<string, { hits: number; resetAt: number }>();

  constructor(prefix: string, getRedis: () => Redis | null) {
    this.prefix = prefix;
    this.getRedis = getRedis;
    this.redisStore = new RedisRateLimitStore(prefix, getRedis);
  }

  init(options: Options): void {
    this.windowMs = options.windowMs;
    this.redisStore.init(options);
  }

  private cleanupExpired(now: number): void {
    if (this.memory.size < 2000) return;
    for (const [k, v] of this.memory.entries()) {
      if (v.resetAt <= now) this.memory.delete(k);
    }
  }

  async increment(key: string): Promise<IncrementResponse> {
    const client = this.getRedis();
    if (client) {
      try {
        return await this.redisStore.increment(key);
      } catch {
        // Fallback to local counter on transient Redis failure
      }
    }

    const now = Date.now();
    this.cleanupExpired(now);
    const existing = this.memory.get(key);
    if (!existing || existing.resetAt <= now) {
      const entry = { hits: 1, resetAt: now + this.windowMs };
      this.memory.set(key, entry);
      return { totalHits: 1, resetTime: new Date(entry.resetAt) };
    }
    existing.hits += 1;
    return { totalHits: existing.hits, resetTime: new Date(existing.resetAt) };
  }

  async decrement(key: string): Promise<void> {
    const client = this.getRedis();
    if (client) {
      await this.redisStore.decrement(key);
      return;
    }
    const existing = this.memory.get(key);
    if (!existing) return;
    existing.hits = Math.max(0, existing.hits - 1);
    if (existing.hits === 0) this.memory.delete(key);
  }

  async resetKey(key: string): Promise<void> {
    const client = this.getRedis();
    if (client) {
      await this.redisStore.resetKey(key);
      return;
    }
    this.memory.delete(key);
  }
}
