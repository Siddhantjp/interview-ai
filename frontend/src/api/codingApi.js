import api from './axiosInstance';

/** The catalogue with your progress: { python_available, problems: [...] }. */
export const getCatalogue = () => api.get('/coding/problems').then((r) => r.data.data);

/** What to practise next, chosen from your knowledge graph. */
export const getRecommendations = (jdId) =>
  api.get('/coding/recommend', { params: jdId ? { jd_id: jdId } : {} }).then((r) => r.data.data);

/** Write a new, execution-verified problem. Body (all optional): { kind, skill, difficulty, jd_id }. */
export const generateProblem = (body) => api.post('/coding/generate', body).then((r) => r.data.data);

export const getProblem = (id) => api.get(`/coding/problems/${id}`).then((r) => r.data.data);

/** Run against the visible examples only (nothing is stored). */
export const runCode = (id, code) => api.post(`/coding/problems/${id}/run`, { code }).then((r) => r.data.data);

/** Run against every test, hidden ones included. Stored; a first pass is recorded in your knowledge graph. */
export const submitCode = (id, code) => api.post(`/coding/problems/${id}/submit`, { code }).then((r) => r.data.data);
