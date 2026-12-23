import { z } from 'zod';
import { JobRegistry, jobRegistry } from '../services/jobs/job-registry.js';
import { presentCancelBrief, presentJobListItem, presentJobResult, presentJobStatus } from './job-presenter.js';

export const DUPLICATE_POLL_WINDOW_MS = 30000;

export const getJobStatusSchema = z.object({ job_id: z.string().min(1).optional() });
export const getJobResultSchema = z.object({
  job_id: z.string().min(1),
  wait_sec: z.number().min(0).max(50).optional().default(25),
  task_index: z.number().int().min(0).optional().describe('Return only this task for delegate_parallel jobs.'),
  refetch: z.boolean().optional().default(false).describe('Return the full result even if recently fetched.'),
});
export const cancelJobSchema = z.object({ job_id: z.string().min(1) });

const response = (value: unknown, isError = false) => ({ isError, content: [{ type: 'text' as const, text: JSON.stringify(value) }] });
const missing = (id: string) => response({ error: `Unknown or expired job: ${id}. Jobs are retained for 7 days; use get_job_status to list this server's jobs.` }, true);

const defaultPollCache = new Map<string, number>();

export interface GetJobResultOptions {
  now?: () => number;
  pollCache?: Map<string, number>;
}

export function handleGetJobStatus(input: z.infer<typeof getJobStatusSchema>, registry = jobRegistry) {
  if (input.job_id) {
    const job = registry.get(input.job_id);
    if (!job) return missing(input.job_id);
    return response(presentJobStatus(job));
  }
  return response(registry.list().map(presentJobListItem));
}

export async function handleGetJobResult(
  input: z.input<typeof getJobResultSchema>,
  registry: JobRegistry = jobRegistry,
  options: GetJobResultOptions = {}
) {
  const parsed = getJobResultSchema.parse(input);
  const job = await registry.wait(parsed.job_id, parsed.wait_sec);
  if (!job) return missing(parsed.job_id);

  const now = options.now ?? Date.now;
  const pollCache = options.pollCache ?? defaultPollCache;
  const isFinished = job.status !== 'running' && job.status !== 'cancelling';
  const cacheKey = `${parsed.job_id}:${parsed.task_index ?? 'all'}`;

  if (isFinished && !parsed.refetch) {
    const lastDelivered = pollCache.get(cacheKey);
    if (lastDelivered !== undefined) {
      const elapsedMs = now() - lastDelivered;
      if (elapsedMs >= 0 && elapsedMs < DUPLICATE_POLL_WINDOW_MS) {
        const brief = presentJobStatus(job);
        brief.note = `Full result was already returned ${Math.floor(elapsedMs / 1000)} s ago; pass refetch=true to get it again.`;
        return response(brief);
      }
    }
  }

  const presented = presentJobResult(job, parsed.task_index);
  if (isFinished && !presented.isError) {
    for (const [key, at] of pollCache) if (now() - at >= DUPLICATE_POLL_WINDOW_MS) pollCache.delete(key);
    pollCache.set(cacheKey, now());
  }
  return response(presented.payload, !!presented.isError);
}

export async function handleCancelJob(input: z.infer<typeof cancelJobSchema>, registry = jobRegistry) {
  const job = await registry.cancel(input.job_id);
  if (!job) return missing(input.job_id);
  return response(presentCancelBrief(job), job.status === 'running' && !!job.note);
}
