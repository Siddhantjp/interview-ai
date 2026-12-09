import api from './axiosInstance';

/** The design problems on offer (statement and scale only). */
export const getProblems = () => api.get('/design/problems').then((r) => r.data.data);

export const listRounds = () => api.get('/design').then((r) => r.data.data);

/** Begin a round. Body (optional): { jd_id, problem }. The knowledge graph picks the problem unless you choose one. */
export const startRound = (body) => api.post('/design/start', body).then((r) => r.data.data);

export const getRound = (id) => api.get(`/design/${id}`).then((r) => r.data.data);

/** Autosave the draft: { sections, diagram }. */
export const saveRound = (id, work) => api.put(`/design/${id}`, work).then((r) => r.data.data);

/** Submit for review. Returns the finished review, or throws (the work is kept; retry with evaluateRound). */
export const submitRound = (id, work) => api.post(`/design/${id}/submit`, work).then((r) => r.data.data);

export const evaluateRound = (id) => api.post(`/design/${id}/evaluate`).then((r) => r.data.data);

export const getResults = (id) => api.get(`/design/${id}/results`).then((r) => r.data.data);
