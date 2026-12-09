// Access token lives in memory only (not localStorage), so XSS can't exfiltrate a
// long-lived credential. It is re-obtained from the httpOnly refresh cookie on page load.
let accessToken = null;

export const tokenStore = {
  get: () => accessToken,
  set: (t) => {
    accessToken = t;
  },
  clear: () => {
    accessToken = null;
  },
};
