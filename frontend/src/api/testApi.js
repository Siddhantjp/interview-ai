import api from './axiosInstance';

/** Assessment modes and their rules (quiz, test, exam, adaptive, review). */
export const getModes = () => api.get('/test/modes').then((r) => r.data.data);

/**
 * Create an assessment. Body: { jd_id, resume_id?, mode?, count?, skills? }.
 * Returns { test_id, mode, config, questions, graph, content }.
 */
export const generateAssessment = (body) => api.post('/test/generate', body).then((r) => r.data);

/** Instant feedback for one question (quiz / review). Locks the answer. */
export const checkAnswer = (testId, index, answer) =>
  api.post(`/test/${testId}/check/${index}`, { answer }).then((r) => r.data.data);

/** Adaptive: the next question, or { done: true }. */
export const nextAdaptive = (testId) => api.post(`/test/${testId}/next`).then((r) => r.data.data);

/** Focus/paste signal during an exam (informational only). type: blur | hidden | visible | paste | copy */
export const sendTestEvent = (testId, body) => api.post(`/test/${testId}/events`, body);

export const getTestResults = (testId) => api.get(`/test/${testId}/results`);

/** Report a problem with a question in one of your tests. reason: incorrect|ambiguous|off_topic|too_easy|too_hard|other */
export const reportQuestion = (testId, index, body) => api.post(`/test/${testId}/questions/${index}/report`, body);

/** How many missed questions are due for spaced-repetition review. */
export const getReviewSummary = () => api.get('/review/summary').then((r) => r.data.data);

/** Progress of the background job writing the first test for a job description: { status, progress, result }. */
export const getPrepareStatus = (jdId) => api.get('/test/prepare', { params: { jd_id: jdId } }).then((r) => r.data.data);

/** Start writing it (no-op while one is already queued or running). */
export const startPrepare = (jdId) => api.post('/test/prepare', { jd_id: jdId }).then((r) => r.data.data);
