import api from './axiosInstance';

/** Build a new report for a job description (consults the knowledge graph). Body: { jd_id, resume_id? }. */
export const generateReport = (body) => api.post('/report', body).then((r) => r.data.data);

export const listReports = () => api.get('/report').then((r) => r.data.data);

export const getReport = (id) => api.get(`/report/${id}`).then((r) => r.data.data);

/** The report as a PDF; resolves to a Blob. Authenticated, so it cannot be a plain link. */
export const downloadReportPdf = (id) => api.get(`/report/${id}/pdf`, { responseType: 'blob' }).then((r) => r.data);
