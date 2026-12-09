import api from './axiosInstance';

/** Sends the browser's time zone so "today" and the streak follow the user's own calendar. */
const timeZone = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
};
export const getProgress = () => api.get('/progress', { params: { tz: timeZone() } }).then((r) => r.data.data);
export const setReminders = (reminders) => api.put('/progress/preferences', { reminders }).then((r) => r.data.data);

export const listJobDescriptions = () => api.get('/jobdescription').then((r) => r.data.data);
export const compareJobs = (jd_ids) => api.post('/compare', { jd_ids }).then((r) => r.data.data);
export const getJdCoverage = (id) => api.get(`/coverage/jd/${id}`).then((r) => r.data.data);

export const getResumeFeedback = (body) => api.post('/resume-feedback', body).then((r) => r.data.data);

/** Report sharing. createShare returns the link ONCE (the server keeps only a hash). */
export const createShare = (body) => api.post('/shares', body).then((r) => r.data.data);
export const listShares = (reportId) => api.get('/shares', { params: { report_id: reportId } }).then((r) => r.data.data);
export const revokeShare = (id) => api.delete(`/shares/${id}`).then((r) => r.data.data);

/** Public (no sign-in): a report opened with its private link. */
export const getSharedReport = (token) => api.get(`/public/reports/${encodeURIComponent(token)}`).then((r) => r.data);
