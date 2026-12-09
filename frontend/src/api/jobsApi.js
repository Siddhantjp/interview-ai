import api, { baseURL, refreshSession } from './axiosInstance';
import { tokenStore } from '../auth/tokenStore';

export const getJob = (id) => api.get(`/jobs/${id}`).then((r) => r.data.data);

const TERMINAL = new Set(['succeeded', 'failed']);

function toResult(job) {
  if (job.status === 'succeeded') return job;
  const err = new Error(job.error?.message || 'Processing failed. Please try again.');
  err.code = job.error?.code;
  err.job = job;
  throw err;
}

/** Fallback when streaming is unavailable: poll the job until it finishes. */
async function poll(jobId, onUpdate, signal) {
  for (;;) {
    if (signal?.aborted) throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
    const job = await getJob(jobId);
    onUpdate?.(job);
    if (TERMINAL.has(job.status)) return toResult(job);
    await new Promise((r) => setTimeout(r, 1500));
  }
}

/**
 * Follow a background job to completion, reporting progress via `onUpdate(job)`.
 * Uses Server-Sent Events over fetch (EventSource can't send an Authorization
 * header) and falls back to polling. Resolves with the finished job, or rejects
 * with an Error (code/job attached) if the job failed.
 */
export async function watchJob(jobId, onUpdate, signal) {
  const open = (token) =>
    fetch(`${baseURL}/jobs/${jobId}/events`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'text/event-stream' },
      credentials: 'include',
      signal,
    });

  let res;
  try {
    res = await open(tokenStore.get());
    if (res.status === 401) {
      await refreshSession();
      res = await open(tokenStore.get());
    }
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    return poll(jobId, onUpdate, signal);
  }
  if (!res.ok || !res.body) return poll(jobId, onUpdate, signal);

  const reader = res.body.getReader();
  const decoder = new window.TextDecoder();
  let buffer = '';
  let last = null;

  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let sep;
      while ((sep = buffer.indexOf('\n\n')) !== -1) {
        const block = buffer.slice(0, sep);
        buffer = buffer.slice(sep + 2);
        const event = /^event: (.+)$/m.exec(block)?.[1];
        const data = /^data: (.+)$/m.exec(block)?.[1];
        if (!event || !data) continue;

        const job = JSON.parse(data);
        if (event === 'progress' || event === 'done') {
          last = job;
          onUpdate?.(job);
        }
        if (event === 'done') return toResult(job);
        if (event === 'error') throw new Error(job.message || 'Job not found');
      }
    }
  } finally {
    reader.cancel().catch(() => {});
  }

  // Stream closed before a terminal event (proxy timeout, server restart): finish by polling.
  return last && TERMINAL.has(last.status) ? toResult(last) : poll(jobId, onUpdate, signal);
}
