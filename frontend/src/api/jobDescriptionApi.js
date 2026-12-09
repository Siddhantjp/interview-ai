import api from './axiosInstance';

/** Pasted text or URL. Responds 202 { jd_id, job_id }. */
export const submitJobDescription = (data) => api.post('/jobdescription', data);

/** PDF / DOCX / TXT file. Responds 202 { jd_id, job_id }. */
export const uploadJobDescriptionFile = (formData) =>
  api.post('/jobdescription/upload', formData, { headers: { 'Content-Type': 'multipart/form-data' } });

export const getJobDescription = (id) => api.get(`/jobdescription/${id}`);

/** The user's job descriptions, newest first: [{ id, role_title, company, status, created_at }]. */
export const listJobDescriptions = () => api.get('/jobdescription').then((r) => r.data.data);
