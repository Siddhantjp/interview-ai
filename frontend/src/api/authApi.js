import api from './axiosInstance';

export const register = (body) => api.post('/auth/register', body);
export const login = (body) => api.post('/auth/login', body);
export const logout = () => api.post('/auth/logout');
export const getMe = () => api.get('/auth/me');
export const verifyEmail = (token) => api.post('/auth/verify-email', { token });
export const resendVerification = () => api.post('/auth/resend-verification');
export const forgotPassword = (email) => api.post('/auth/forgot-password', { email });
export const resetPassword = (token, password) => api.post('/auth/reset-password', { token, password });
export const deleteAccount = (password) => api.delete('/auth/me', { data: { password } });
export const exportAccount = () => api.get('/auth/me/export', { responseType: 'blob' });
