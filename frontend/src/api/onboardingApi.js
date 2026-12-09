import api from './axiosInstance';

/** State: saved goals, skills to rate (chosen from the knowledge graph), follow-ups. */
export const getOnboarding = () => api.get('/onboarding').then((r) => r.data.data);

/** Save goals and/or skill self-ratings. Body: { profile?, ratings?: [{ skill, level }] } */
export const saveAnswers = (body) => api.put('/onboarding/answers', body).then((r) => r.data.data);

/** Generate clarifying questions from discrepancies in the knowledge graph. */
export const generateFollowups = () => api.post('/onboarding/followups').then((r) => r.data.data.followups);

export const saveFollowupAnswers = (answers) =>
  api.put('/onboarding/followups', { answers }).then((r) => r.data.data.followups);

export const completeOnboarding = () => api.post('/onboarding/complete').then((r) => r.data.data);
