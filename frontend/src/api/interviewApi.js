import api from './axiosInstance';

/** Start a mock interview. Body: { jd_id, resume_id?, max_questions? }. Returns the transcript/state. */
export const startInterview = (body) => api.post('/interview/start', body).then((r) => r.data.data);

/** Current transcript and state (evaluations stay hidden until the end). */
export const getInterview = (id) => api.get(`/interview/${id}`).then((r) => r.data.data);

/**
 * Answer the panel. `clientSignals` (optional): { typing_ms, edits, pasted_chars } — informational hints only.
 * Returns the updated transcript.
 */
export const sendAnswer = (id, content, clientSignals) =>
  api.post(`/interview/${id}/message`, { content, ...(clientSignals && { client_signals: clientSignals }) }).then((r) => r.data.data);

/** Retry after a failed panelist turn (your answer is already saved). */
export const continueInterview = (id) => api.post(`/interview/${id}/continue`).then((r) => r.data.data);

/** End now. Returns { status: 'completed', results } or { status: 'abandoned' } if nothing was answered. */
export const endInterview = (id) => api.post(`/interview/${id}/end`).then((r) => r.data.data);

export const getInterviewResults = (id) => api.get(`/interview/${id}/results`).then((r) => r.data.data);

export const listInterviews = () => api.get('/interview').then((r) => r.data.data);
