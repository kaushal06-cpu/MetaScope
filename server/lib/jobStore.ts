import crypto from 'node:crypto';
import Redis from 'ioredis';
import type { InspectionJobStage, InspectionJobStatus, InspectionResult } from '../../src/types/metadata';
import { config } from '../config';

type JobListener = (job: InspectionJobStatus) => void;

export interface StoredJobRecord extends InspectionJobStatus {
  ownerTokenHash?: string | null;
}

/**
 * Storage adapter contract so deployments running multiple instances can persist
 * job status in Redis via REDIS_URL while falling back gracefully to memory.
 */
export interface JobStoreAdapter {
  create(fileName: string, ownerTokenHash?: string | null): StoredJobRecord;
  get(jobId: string): StoredJobRecord | null;
  updateStage(jobId: string, stage: InspectionJobStage): void;
  complete(jobId: string, result: InspectionResult): void;
  fail(jobId: string, error: string, httpStatus?: number, code?: string): void;
  cancel(jobId: string): boolean;
  sweepExpired(): number;
}

const REDIS_KEY_PREFIX = 'metascope:job:';
const REDIS_CHANNEL_PREFIX = 'metascope:job:events:';

export function sanitizeJobForClient(job: StoredJobRecord): InspectionJobStatus {
  const { ownerTokenHash: _omit, ...publicFields } = job;
  return publicFields;
}

function stageToPercent(stage: InspectionJobStage): number {
  switch (stage) {
    case 'queued':
      return 5;
    case 'verifying':
      return 18;
    case 'extracting':
      return 45;
    case 'analyzing':
      return 74;
    case 'building':
      return 92;
    case 'done':
    case 'error':
    case 'cancelled':
      return 100;
  }
}

class MemoryJobStoreAdapter implements JobStoreAdapter {
  protected readonly jobs = new Map<string, StoredJobRecord>();
  protected readonly listeners = new Map<string, Set<JobListener>>();

  protected notify(job: StoredJobRecord): void {
    const subs = this.listeners.get(job.jobId);
    if (!subs || subs.size === 0) return;
    const sanitized = sanitizeJobForClient(job);
    for (const fn of subs) {
      try {
        fn(sanitized);
      } catch {
        // Ignore closed subscriber errors
      }
    }
  }

  create(fileName: string, ownerTokenHash: string | null = null): StoredJobRecord {
    const now = new Date().toISOString();
    const job: StoredJobRecord = {
      jobId: crypto.randomUUID(),
      status: 'pending',
      stage: 'queued',
      percent: stageToPercent('queued'),
      fileName,
      createdAt: now,
      updatedAt: now,
      ownerTokenHash,
    };
    this.jobs.set(job.jobId, job);
    return job;
  }

  get(jobId: string): StoredJobRecord | null {
    return this.jobs.get(jobId) ?? null;
  }

  updateStage(jobId: string, stage: InspectionJobStage): void {
    const job = this.jobs.get(jobId);
    if (!job || job.status === 'cancelled') return;
    job.status =
      stage === 'done'
        ? 'done'
        : stage === 'error'
          ? 'error'
          : stage === 'cancelled'
            ? 'cancelled'
            : 'running';
    job.stage = stage;
    job.percent = stageToPercent(stage);
    job.updatedAt = new Date().toISOString();
    this.notify(job);
  }

  complete(jobId: string, result: InspectionResult): void {
    const job = this.jobs.get(jobId);
    if (!job || job.status === 'cancelled') return;
    job.status = 'done';
    job.stage = 'done';
    job.percent = 100;
    job.analysisMode = result.analysisMode;
    job.result = result;
    job.updatedAt = new Date().toISOString();
    this.notify(job);
  }

  fail(jobId: string, error: string, httpStatus = 500, code?: string): void {
    const job = this.jobs.get(jobId);
    if (!job || job.status === 'cancelled') return;
    job.status = 'error';
    job.stage = 'error';
    job.percent = 100;
    job.error = error;
    job.code = code;
    job.httpStatus = httpStatus;
    job.updatedAt = new Date().toISOString();
    this.notify(job);
  }

  cancel(jobId: string): boolean {
    const job = this.jobs.get(jobId);
    if (!job) return false;
    if (job.status === 'done' || job.status === 'error' || job.status === 'cancelled') {
      return false;
    }
    job.status = 'cancelled';
    job.stage = 'cancelled';
    job.percent = 100;
    job.error = 'Inspection cancelled by user.';
    job.updatedAt = new Date().toISOString();
    this.notify(job);
    return true;
  }

  subscribe(jobId: string, listener: JobListener): () => void {
    let set = this.listeners.get(jobId);
    if (!set) {
      set = new Set();
      this.listeners.set(jobId, set);
    }
    set.add(listener);
    return () => {
      set?.delete(listener);
      if (set && set.size === 0) this.listeners.delete(jobId);
    };
  }

  sweepExpired(): number {
    const now = Date.now();
    let removed = 0;
    for (const [id, job] of this.jobs.entries()) {
      const age = now - Date.parse(job.updatedAt);
      if (age > config.jobTtlMs) {
        this.jobs.delete(id);
        this.listeners.delete(id);
        removed += 1;
      }
    }
    return removed;
  }
}

/**
 * Restart-safe write-through Redis adapter with Redis Pub/Sub event fanout so
 * GET /api/jobs/:id/events works across multiple API replicas.
 */
class RedisJobStoreAdapter extends MemoryJobStoreAdapter {
  readonly redis: Redis;
  private readonly subRedis: Redis;
  private readonly ttlSec: number;
  private readonly subscribedChannels = new Map<string, Set<JobListener>>();

  constructor(redis: Redis, subRedis: Redis, ttlMs: number) {
    super();
    this.redis = redis;
    this.subRedis = subRedis;
    this.ttlSec = Math.max(60, Math.ceil(ttlMs / 1000));

    this.subRedis.on('message', (channel: string, message: string) => {
      const subs = this.subscribedChannels.get(channel);
      if (!subs || subs.size === 0) return;
      try {
        const parsed = JSON.parse(message) as StoredJobRecord;
        this.jobs.set(parsed.jobId, parsed);
        const sanitized = sanitizeJobForClient(parsed);
        for (const fn of subs) {
          try {
            fn(sanitized);
          } catch {
            // Ignore closed subscriber errors
          }
        }
      } catch {
        // Ignore malformed pub/sub payloads
      }
    });
  }

  private persistAndPublish(job: StoredJobRecord): void {
    const key = `${REDIS_KEY_PREFIX}${job.jobId}`;
    const channel = `${REDIS_CHANNEL_PREFIX}${job.jobId}`;
    const payload = JSON.stringify(job);
    void this.redis
      .set(key, payload, 'EX', this.ttlSec)
      .then(() => this.redis.publish(channel, payload))
      .catch((err) => {
        console.warn('[JobStore] Redis write/publish failed:', err instanceof Error ? err.message : err);
      });
  }

  override create(fileName: string, ownerTokenHash: string | null = null): StoredJobRecord {
    const job = super.create(fileName, ownerTokenHash);
    this.persistAndPublish(job);
    return job;
  }

  override updateStage(jobId: string, stage: InspectionJobStage): void {
    super.updateStage(jobId, stage);
    const job = this.jobs.get(jobId);
    if (job) this.persistAndPublish(job);
  }

  override complete(jobId: string, result: InspectionResult): void {
    super.complete(jobId, result);
    const job = this.jobs.get(jobId);
    if (job) this.persistAndPublish(job);
  }

  override fail(jobId: string, error: string, httpStatus = 500, code?: string): void {
    super.fail(jobId, error, httpStatus, code);
    const job = this.jobs.get(jobId);
    if (job) this.persistAndPublish(job);
  }

  override cancel(jobId: string): boolean {
    const ok = super.cancel(jobId);
    const job = this.jobs.get(jobId);
    if (ok && job) this.persistAndPublish(job);
    return ok;
  }

  override subscribe(jobId: string, listener: JobListener): () => void {
    const channel = `${REDIS_CHANNEL_PREFIX}${jobId}`;
    let set = this.subscribedChannels.get(channel);
    const needsSubscribe = !set;
    if (!set) {
      set = new Set();
      this.subscribedChannels.set(channel, set);
    }
    set.add(listener);

    if (needsSubscribe) {
      void this.subRedis.subscribe(channel).catch((err) => {
        console.warn('[JobStore] Redis subscribe failed:', err instanceof Error ? err.message : err);
      });
    }

    // Keep local in-memory listener so single-instance publishes deliver immediately too
    const unsubLocal = super.subscribe(jobId, listener);

    return () => {
      unsubLocal();
      const active = this.subscribedChannels.get(channel);
      if (!active) return;
      active.delete(listener);
      if (active.size === 0) {
        this.subscribedChannels.delete(channel);
        void this.subRedis.unsubscribe(channel).catch(() => {});
      }
    };
  }

  async getAsync(jobId: string): Promise<StoredJobRecord | null> {
    try {
      const raw = await this.redis.get(`${REDIS_KEY_PREFIX}${jobId}`);
      if (raw) {
        const parsed = JSON.parse(raw) as StoredJobRecord;
        this.jobs.set(jobId, parsed);
        return parsed;
      }
    } catch {
      // Fallback to local cache on transient Redis error
    }
    return this.jobs.get(jobId) ?? null;
  }

  async close(): Promise<void> {
    try {
      await this.subRedis.quit();
    } catch {
      this.subRedis.disconnect();
    }
    try {
      await this.redis.quit();
    } catch {
      this.redis.disconnect();
    }
  }
}

let activeAdapter: MemoryJobStoreAdapter = new MemoryJobStoreAdapter();
let activeMode: 'memory' | 'redis' = 'memory';

export function getJobStoreMode(): 'memory' | 'redis' {
  return activeMode;
}

/**
 * Exposes the active Redis client when connected so rate limiters and upload
 * quotas share the same connection pool without creating extra sockets.
 */
export function getSharedRedisClient(): Redis | null {
  return activeAdapter instanceof RedisJobStoreAdapter ? activeAdapter.redis : null;
}

export async function initJobStore(): Promise<'memory' | 'redis'> {
  if (!config.redisUrl) {
    if (config.isProduction) {
      console.warn(
        '[MetaScope] REDIS_URL is not set — job store, rate limits, and upload quotas are per-instance in memory and reset on restart.'
      );
    }
    activeMode = 'memory';
    return activeMode;
  }

  let client: Redis | null = null;
  let subClient: Redis | null = null;
  try {
    client = new Redis(config.redisUrl, {
      lazyConnect: true,
      maxRetriesPerRequest: 2,
      connectTimeout: 4000,
      enableReadyCheck: true,
    });
    subClient = client.duplicate({
      lazyConnect: true,
      maxRetriesPerRequest: 2,
      connectTimeout: 4000,
      enableReadyCheck: true,
    });
    client.on('error', (err) => {
      console.warn('[JobStore] Redis client error:', err instanceof Error ? err.message : err);
    });
    subClient.on('error', (err) => {
      console.warn('[JobStore] Redis pub/sub error:', err instanceof Error ? err.message : err);
    });
    await client.connect();
    await subClient.connect();
    await client.ping();
    activeAdapter = new RedisJobStoreAdapter(client, subClient, config.jobTtlMs);
    activeMode = 'redis';
    console.log('[JobStore] Connected to Redis job store & pub/sub.');
  } catch (err) {
    for (const c of [subClient, client]) {
      if (c) {
        try {
          c.disconnect();
        } catch {
          // Ignore disconnect error
        }
      }
    }
    console.warn(
      `[JobStore] Could not connect to REDIS_URL (${err instanceof Error ? err.message : 'unknown error'}). Falling back to in-memory job store.`
    );
    activeAdapter = new MemoryJobStoreAdapter();
    activeMode = 'memory';
  }
  return activeMode;
}

export async function closeJobStore(): Promise<void> {
  if (activeAdapter instanceof RedisJobStoreAdapter) {
    await activeAdapter.close();
  }
}

export function createJob(fileName: string, ownerTokenHash: string | null = null): StoredJobRecord {
  return activeAdapter.create(fileName, ownerTokenHash);
}

export function updateJobStage(jobId: string, stage: InspectionJobStage): void {
  activeAdapter.updateStage(jobId, stage);
}

export function completeJob(jobId: string, result: InspectionResult): void {
  activeAdapter.complete(jobId, result);
}

export function failJob(jobId: string, error: string, httpStatus = 500, code?: string): void {
  activeAdapter.fail(jobId, error, httpStatus, code);
}

export function cancelJob(jobId: string): boolean {
  return activeAdapter.cancel(jobId);
}

export function getJob(jobId: string): StoredJobRecord | null {
  return activeAdapter.get(jobId);
}

export async function getJobAsync(jobId: string): Promise<StoredJobRecord | null> {
  if (activeAdapter instanceof RedisJobStoreAdapter) {
    return activeAdapter.getAsync(jobId);
  }
  return activeAdapter.get(jobId);
}

export function subscribeToJob(jobId: string, listener: JobListener): () => void {
  return activeAdapter.subscribe(jobId, listener);
}

export function sweepExpiredJobs(): number {
  return activeAdapter.sweepExpired();
}
