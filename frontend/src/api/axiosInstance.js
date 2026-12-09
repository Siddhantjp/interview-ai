import axios from 'axios';
import { tokenStore } from '../auth/tokenStore';

export const baseURL = import.meta.env.VITE_API_BASE_URL || 'http://localhost:3000/api';

/**
 * Base Axios instance — all API modules import from here.
 *
 *  - Sends the in-memory access token as a Bearer header.
 *  - The refresh token lives in an httpOnly cookie (never readable from JS),
 *    hence `withCredentials`.
 *  - On a 401 caused by an expired/invalid access token, refreshes ONCE
 *    (shared by all concurrent requests) and replays the original request.
 */
const api = axios.create({
  baseURL,
  timeout: 60000,
  withCredentials: true,
  headers: { 'Content-Type': 'application/json' },
});

// Separate client for the refresh call so it can't recurse through the interceptors.
const bare = axios.create({ baseURL, timeout: 20000, withCredentials: true });

let refreshInFlight = null;

/** Single-flight refresh: concurrent callers share one network request. */
export function refreshSession() {
  if (!refreshInFlight) {
    refreshInFlight = bare
      .post('/auth/refresh')
      .then((res) => {
        tokenStore.set(res.data.data.accessToken);
        return res.data.data;
      })
      .finally(() => {
        refreshInFlight = null;
      });
  }
  return refreshInFlight;
}

api.interceptors.request.use((config) => {
  const token = tokenStore.get();
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

const REFRESHABLE = new Set(['TOKEN_EXPIRED', 'INVALID_TOKEN', 'UNAUTHORIZED']);

api.interceptors.response.use(
  (response) => response,
  async (error) => {
    const original = error.config;
    const status = error.response?.status;
    const code = error.response?.data?.error?.code;
    const isAuthCall = original?.url?.startsWith('/auth/');

    if (status === 401 && REFRESHABLE.has(code) && original && !original._retried && !isAuthCall) {
      original._retried = true;
      try {
        await refreshSession();
        original.headers.Authorization = `Bearer ${tokenStore.get()}`;
        return api(original);
      } catch {
        tokenStore.clear();
        window.dispatchEvent(new window.Event('auth:logout'));
      }
    }

    // Normalise into an Error carrying a readable message plus machine-readable code/status.
    const body = error.response?.data;
    const message =
      body?.error?.message ||
      (typeof body?.error === 'string' ? body.error : null) ||
      body?.message ||
      (error.code === 'ECONNABORTED' ? 'The request timed out. Please try again.' : null) ||
      (error.response ? 'An unexpected error occurred' : 'Cannot reach the server. Check your connection.');

    const normalized = new Error(message);
    normalized.status = status;
    normalized.code = code;
    normalized.details = body?.error?.details;
    return Promise.reject(normalized);
  }
);

export default api;
