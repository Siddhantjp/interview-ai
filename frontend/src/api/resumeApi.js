import api from './axiosInstance';

/** Upload a PDF/DOCX resume. Responds 202 { resume_id, job_id, deduplicated }. */
export const uploadResume = (formData, onUploadProgress) =>
  api.post('/resume/upload', formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
    onUploadProgress,
  });

export const reprocessResume = (id) => api.post(`/resume/${id}/reprocess`);

export const getResume = (id) => api.get(`/resume/${id}`);

export const getStructuredResume = (id) => api.get(`/resume/${id}/structured`);

/** The resume currently reflected in the user's knowledge graph (data: null if none). */
export const getActiveResume = () => api.get('/resume/active');
