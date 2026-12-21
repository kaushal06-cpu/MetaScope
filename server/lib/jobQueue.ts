import { config } from '../config';

interface QueuedTask {
  jobId: string;
  controller: AbortController;
  run: (signal: AbortSignal) => Promise<void>;
  onCancel?: () => void;
  enqueuedAt: number;
}

/**
 * Concurrency-limited in-process worker pool with time budgets and AbortController cancellation.
 * Note: for multi-instance deployments, swap JobQueue + JobStore for a Redis-backed queue (e.g. BullMQ).
 */
export class JobWorkerPool {
  private readonly concurrency: number;
  private readonly queue: QueuedTask[] = [];
  private readonly active = new Map<string, QueuedTask>();

  constructor(concurrency = config.workerPoolConcurrency) {
    this.concurrency = Math.max(1, concurrency);
  }

  enqueue(jobId: string, run: (signal: AbortSignal) => Promise<void>, onCancel?: () => void): void {
    const controller = new AbortController();
    this.queue.push({ jobId, controller, run, onCancel, enqueuedAt: Date.now() });
    this.drain();
  }

  cancel(jobId: string): boolean {
    const idx = this.queue.findIndex((t) => t.jobId === jobId);
    if (idx !== -1) {
      const [task] = this.queue.splice(idx, 1);
      task.controller.abort();
      task.onCancel?.();
      return true;
    }
    const running = this.active.get(jobId);
    if (running) {
      running.controller.abort();
      running.onCancel?.();
      return true;
    }
    return false;
  }

  stats(): { queued: number; running: number; concurrency: number } {
    return {
      queued: this.queue.length,
      running: this.active.size,
      concurrency: this.concurrency,
    };
  }

  async drainAndWait(timeoutMs = 10_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while ((this.active.size > 0 || this.queue.length > 0) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  private drain(): void {
    while (this.active.size < this.concurrency && this.queue.length > 0) {
      const task = this.queue.shift()!;
      this.active.set(task.jobId, task);

      const timer = setTimeout(() => {
        task.controller.abort();
      }, config.jobTimeBudgetMs);
      timer.unref?.();

      Promise.resolve()
        .then(() => task.run(task.controller.signal))
        .catch(() => {
          // Errors are handled inside the task runner via failJob
        })
        .finally(() => {
          clearTimeout(timer);
          this.active.delete(task.jobId);
          this.drain();
        });
    }
  }
}

export const jobWorkerPool = new JobWorkerPool(config.workerPoolConcurrency);
