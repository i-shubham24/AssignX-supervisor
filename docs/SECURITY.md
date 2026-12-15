# Supervisor Portal: security checklist

Status of each item. "Frontend" means done in this repo. "Backend" means the backend team must do it; the frontend checks are convenience, not protection, because anyone can call an API directly.

| Item | Status | What is in place, or what the backend must do |
| --- | --- | --- |
| SQL injection | Frontend done, Backend required | No query is built from strings. `scripts/security-scan.mjs` fails the build on template-literal PostgREST filters. Backend: parameterised queries and RPCs only; never interpolate user input into SQL or filter strings |
| Cross-site scripting | Frontend done | React escaping only. ESLint and the security scan block `dangerouslySetInnerHTML`, `innerHTML`, `eval`. Data-sourced links go through `safeWorkspaceHref` or `internalPath`. Strict CSP in `vercel.json` (`script-src 'self'`) |
| CSRF | Frontend + Cookie readiness | Requests use Bearer today while `assignX-backend` is cookie-upgrading, with `X-Requested-With` CSRF header path ready (`src/api/client.ts`). CSP `form-action 'self'`. Backend: move tokens to `HttpOnly; Secure; SameSite=Strict` cookies and validate CSRF header on every write |
| File uploads | Frontend done, Backend required | `checkUpload` sniffs real file type from bytes, blocks executables, SVG and HTML, size limits per use, rejects PDFs with scripts or embedded files. Snapshots are redrawn to strip metadata. Backend: repeat every check, malware-scan before the file is available, private storage, signed URLs that expire in 15 minutes |
| Broken object level authorisation | Reference done, Backend required | The demo store checks ownership on every write (a supervisor can only act on their own projects). Backend: same check in RLS or the endpoint for every object; return 404 for objects outside scope |
| Rate limiting | Frontend done, Backend required | Chat is limited to 20 messages a minute in the UI; 429 responses show a wait message. Backend: limits on auth, messages, uploads and tickets |
| JWT secrets and API keys | Frontend done | `src/lib/env.ts` refuses to boot with anything key-shaped; `secret-scan` and `dist-scan` block keys in source and bundle. Only `VITE_API_BASE_URL` belongs in frontend env. Backend: keep secrets strictly server-side; rotate any legacy keys ever committed |
| Password hashing | Backend | Staff portal sign-in uses email OTP plus TOTP (`assignX-backend` `/auth/request-code`, `/auth/verify-code`, `/auth/2fa/validate`) |
| Multi-factor auth | Frontend done, Backend required | Sign-in supports TOTP challenge (`/auth/2fa/validate`). Backend: enforce staff TOTP & role guards (`@Roles(...)`) on every portal endpoint |
| CORS | Backend required | The SPA is static. Backend: set `CORS_ORIGINS` strictly to trusted portal origins; no wildcard origins with credentials |
| Tokens in localStorage | Frontend partial, Backend required | Access/refresh tokens currently use `sessionStorage` while `assignX-backend` issues JSON tokens; `src/api/client.ts` already supports `credentials: "include"` for cookie-backed sessions. Transition to HTTP-only `Secure; SameSite=Strict` cookies and remove `sessionStorage` token storage once backend `/auth/login` and `/auth/refresh` set cookies (PRD NFR-011, SP-06) |
| Server-side permissions and RLS | Backend required | Hiding a nav item is never the control. Every endpoint must check role and ownership. Known holes in the current schema: suspended accounts can clear their own `suspended_at`; any account can open a ticket on any project and freeze its payout; two views likely lost `security_barrier`; `set-payout-method` has no role or `aal2` check |
| Webhook signatures | Backend required | Verify Razorpay and RazorpayX signatures before any state change, dedupe by event id, never advance status from a browser success |
| SSRF | Frontend done, Backend required | Working links must be https on an approved workspace host; literal IPs, internal names and custom ports are refused. Backend: same allowlist, and never fetch a user-supplied URL from the server without it |
| Source maps | Frontend done | `sourcemap: false`; `npm run check:dist` fails the release if any `.map` file or reference exists |
| Default credentials | Frontend done | Demo mode is off in production builds unless explicitly enabled, and a production demo build shows a permanent warning banner. No seeded passwords exist |
| Sensitive data in logs | Frontend done | `console.log` is banned by ESLint and the scan; error detail is logged in development only, and users see safe messages |
| Portal network boundary (NFR-025) | Infra required (SP-24) | Configure Cloudflare Access, Vercel Deployment Protection / IP allowlist, or WireGuard VPN in front of both the Supervisor Portal and `/api/portal/*` before launch |
| Preview vs Live builds (SP-23) | Done | `vercel.json` builds `npm run build:demo` for preview only; production deployments must run `npm run build:live` (`VITE_BACKEND_MODE=rest`) |

## Release gate

`npm run verify` runs typecheck, lint, secret scan, copy guard, security scan, a production build and the dist scan. Do not deploy if it fails.
