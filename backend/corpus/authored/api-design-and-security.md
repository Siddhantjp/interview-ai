# API Design and Application Security Fundamentals

## REST API design

REST is an architectural style in which resources are identified by URLs and manipulated with the standard HTTP methods.

### Resources and methods

- Use nouns for resources (`/orders/42`), not verbs.
- `GET` reads and must be safe (no side effects); `POST` creates or triggers an action; `PUT` replaces; `PATCH` partially updates; `DELETE` removes.
- `GET`, `PUT` and `DELETE` are **idempotent**: repeating the request has the same effect as sending it once. `POST` is not, so for operations that must not be repeated (payments), accept a client-supplied **idempotency key**.

### Status codes

Use codes that tell clients what to do: 200 OK, 201 Created, 204 No Content, 400 Bad Request, 401 Unauthorized (not authenticated), 403 Forbidden (authenticated but not allowed), 404 Not Found, 409 Conflict, 422 Unprocessable Content, 429 Too Many Requests, 500 and 503 for server problems.

### Errors, pagination and versioning

- Return a consistent error body with a machine-readable code, a human-readable message and a request identifier.
- Paginate collections. Cursor (keyset) pagination is stable under inserts and efficient; offset pagination is simpler but slows on deep pages and can skip or repeat items.
- Plan for evolution: add fields without breaking clients, deprecate before removing, and version the API (in the path or a header) when a breaking change is unavoidable.
- Support filtering, sorting and partial responses where clients need them.

### Reliability

Set timeouts, support retries safely through idempotency, rate limit clients, and document limits.

## Authentication and authorisation

**Authentication** establishes who the caller is; **authorisation** decides what they may do. They are different checks, and every request needs both.

### Passwords

Never store passwords in plain text or with a fast hash. Use a slow, salted password hashing function designed for the purpose (argon2, bcrypt or scrypt). Rate limit login attempts and avoid revealing whether an account exists.

### Sessions and tokens

- **Server sessions** store state on the server and send an opaque identifier in a cookie.
- **JSON Web Tokens (JWT)** are signed tokens carrying claims; the server verifies the signature and expiry without a lookup. They are hard to revoke before expiry, so keep access tokens short-lived and pair them with refresh tokens that can be rotated and revoked. Always verify the signature, the algorithm, the issuer and the expiry.
- Cookies should be `HttpOnly` (not readable by scripts), `Secure` (HTTPS only) and `SameSite` to reduce cross-site request risk.

### OAuth 2.0 and OpenID Connect

OAuth 2.0 lets a user grant an application limited access to their resources without sharing a password. In the authorization code flow the app redirects the user to the authorisation server, receives a short-lived code, and exchanges it for tokens; public clients use PKCE to prevent code interception. OAuth is about delegated authorisation; OpenID Connect adds a standard layer for authentication (an ID token).

## Common vulnerabilities

- **Injection (SQL injection)**: untrusted input becomes part of a query. Prevent with parameterised queries, never string concatenation.
- **Cross-site scripting (XSS)**: attacker script runs in a victim's browser. Prevent by escaping output for its context, using a content security policy, and avoiding unsafe HTML insertion.
- **Cross-site request forgery (CSRF)**: a malicious site causes a victim's browser to send an authenticated request. Prevent with SameSite cookies and anti-forgery tokens.
- **Broken access control**: missing ownership or role checks, for example changing an identifier in a URL to read another user's record. Check authorisation on the server for every object access.
- **Server-side request forgery (SSRF)**: the server is tricked into fetching internal resources. Validate and restrict outbound destinations.
- **Sensitive data exposure**: use TLS in transit, encrypt sensitive data at rest, and do not log secrets.
- **Security misconfiguration and vulnerable dependencies**: keep dependencies updated and defaults hardened.

## Secure design principles

- **Least privilege**: grant the minimum access needed.
- **Defence in depth**: layer controls so one failure is not fatal.
- **Fail closed**: when a check cannot be made, deny.
- **Validate input and encode output**; never trust the client.
- **Keep secrets out of code** and rotate them.
- **Log security events** and monitor them.
