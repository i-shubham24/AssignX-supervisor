# Prompt: make Dolancer PRD-compliant

Copy everything below the line into a new Antigravity chat opened on your local Dolancer checkout (`github.com/i-shubham24/Dolancer`, branch `main`). If `D:\Dolancer` has uncommitted work, commit or stash it first. Attach the PRD PDF (`AssignExperts-Platform-PRD-v1.pdf`) to the same chat.

---

You are fixing **Dolancer**, the doer (expert) web app, so it complies with the attached PRD. Read this whole brief and the audit at the end before changing code.

## Context

Assign Experts runs a managed service. Clients submit work on **AssignX**; a coordinator quotes one fixed price; the client pays; a supervisor picks a vetted doer through **Dolancer**, gives them a company-owned workspace (the working link), quality-checks the work and delivers it. Internal staff use the **Supervisor Portal** (QQD, Supervisors, Support); the founder uses **AdminX**. Dolancer is a separate brand on its own domain, but it openly says it is operated by Assign Experts Private Limited (PRD 2.6, 10.1).

Two absolute rules (PRD 2.6, BR-001):
- **A doer never learns anything about the client**: no name, email, phone, company or identifying detail, on any screen, message, file or notification.
- A doer never sees the client's price or the company margin. Doers see only their own fixed payout.

Not in scope: academic work (assignments, essays, coursework, exams) and cyber security (PRD 3.2). Don't market to students for coursework.

Backend: `github.com/nitin612/assignX-backend` (NestJS 11 + Prisma + PostgreSQL + Socket.IO, prefix `/api/v1`, Swagger at `/api/v1/docs`). It belongs to another team: **never edit it.** The `Dolancer-backend` repo is empty; ignore it. Most `/doer/*` endpoints don't exist yet: the backend's own audit, `documentation/backend-audit/backend-tickets.md`, has them as tickets DO-001 to DO-013 with proposed shapes, plus AUTH-002 (doer registration). Build against those shapes. Backend facts:
- Global `ValidationPipe` with `whitelist` and `forbidNonWhitelisted`: an undeclared field is a 400.
- Chat messages come back with a nested `sender: { role, label, isOwn }`, not flat fields.
- `POST /auth/register` accepts a `role`; never send anything but the doer path, and ask the backend to remove role selection.

## Decisions that override the PRD (keep these)

- **Revenue split per project: 33% supervisor, 33% doer pool, 34% AssignX** on the full quote. The doer pool is shared by all doers on a project. This replaces the PRD's level-based doer cut (35/45/55%). Levels still exist for ranking, priority and trust, but they don't change the percentage. The public "How the money works" section should say doers get a fixed payout from a 33% pool, agreed before they accept; never show client prices.
- **INR only.** Doer payouts were always INR; remove any copy that says country sets currency.
- **TDS 194J: 10% on cumulative financial-year payments over ₹50,000** (the threshold went up from ₹30,000 from FY 2025-26). Fix every "₹30,000" in the copy.

## Rules that apply everywhere

- Only users with the doer role may sign in. A client or staff account gets a plain "This account can't be used on Dolancer" message. The same email or phone can't be both a client and a doer.
- Sign-up per PRD 10.2: name, email, phone, date of birth (18+), fields and sub-categories, experience tier, portfolio or links; email OTP. Verification is non-blocking until the first offer (PRD 10.3): government photo ID (not a selfie), PAN, payout method (bank or UPI, saved, not just checked). PAN is required before any payout.
- Offers show only: category, sub-category, brief (client details stripped), attachments, deadline, the doer's fixed payout, the supervisor's first name. Accepting reconfirms IP assignment and confidentiality. Max 3 active projects.
- The working link is set by the supervisor, read-only for the doer, and gates Start. (Open question below about BR-011.)
- Progress is a stage note the doer posts, per PRD 10.5, not a free percent slider.
- Payout records show gross, TDS and net, per payout and in exports. TDS certificates per quarter in Earnings. Copy promises payout within 24 hours of client approval, or after 14 days of client silence.
- Training is optional for offers; never label modules "Required".
- Referral link is read at sign-up; the bonus is ₹100 to ₹200, configurable (never a hard-coded ₹500).
- Availability: Available, Busy, Away, with auto-busy at the project cap.
- Chat: doers are "Expert" to the client, see the supervisor as "Supervisor", and never see the client's name. Messages with contact details are held, and the doer is told in plain words why.
- No fake stats, testimonials or university names on the public site.
- Legal pages (PRD 23): name Assign Experts Private Limited as operator; IP passes on creation of the work, not on payout; record Terms consent with version and time.
- Plain, short, human copy. No em dashes, no emojis, never "escrow".
- Tokens: keep the access token in memory, not sessionStorage (NFR-011); list cookie sessions as a backend ask.
- Accessibility (PRD 20.3): WCAG 2.1 AA, keyboard, focus, reduced motion, 44px targets, text on status pills.
- Analytics (PRD 21.4): Dolancer has its own property, no PII in events. Implement the doer events (doer_signup_completed, verification_submitted, offer_received, offer_accepted, offer_declined, work_started, work_submitted, payout_received, level_up, training_completed) behind a `track()` wrapper with a no-op default, and fix the privacy policy to match.

## Open questions to raise with me, not decide yourself

- PRD BR-011 and AC-04 say `working_link` must never appear in doer responses, but PRD 10.5 needs the doer to open it. Default: the doer gets the link only for their own active project, through a dedicated endpoint.
- Keep authenticator 2FA and Google sign-in for doers, or email OTP only?

## How to work

1. Read the audit below and PRD sections 2, 3, 4, 10, 13, 14.5, 15, 16, 17, 19, 20, 21.4, 22, 23, 24. Then send me a plan ordered by severity, and wait for my OK.
2. First fix the P0 items that need **no backend**: the chat sender mapping (DL-07), the ₹50,000 tax copy (DL-15), the operator line and money section (DL-22), the fake landing-page figures and academic angle (DL-23), the legal pages (DL-25).
3. Then the rest of the P0s against the backend ticket shapes, then P1, then P2.
4. For anything blocked by the backend: build it against the ticket shape, keep demo mode working, show a clear "not available yet" state in live mode (never a fake success), and list the ask in `docs/BACKEND-ASKS.md` with the exact request and response.
5. Add a minimal test setup (Vitest) and tests for: chat ownership mapping, TDS on cumulative FY payments over ₹50,000, role gate at sign-in, no client fields in offer and project types, and a copy check (no em dashes, no "escrow", no ₹30,000).
6. After each group: typecheck, lint, build, tests, and check the changed screens in the browser at 375px, 768px and 1440px.
7. Commit only when I ask. Never edit the backend, AssignX, the Supervisor Portal or other repos.

## The audit (2026-12-15)

Audited: clone of `i-shubham24/Dolancer` at `6d939ff` ("migrate to NestJS/Socket.IO API"), read-only. Backend: `nitin612/assignX-backend` clone. PRD line numbers below refer to a text extract of the PDF; go by the section numbers. App paths are relative to the Dolancer repo root.

## 1. Verdict

The demo-mode UI covers most of PRD §10 (dashboard-first onboarding, offers with fixed INR payout, working-link gate, submit flow, earnings, training, referrals, tickets) and gets several hard rules right (no escrow wording, no client identity or price on any screen, training optional for offers, supervisor-only working link). It is **not launchable in live mode**: sign-up cannot complete against the backend, any client account can sign in, chat shows every message as someone else's, status/notification/ticket contracts do not match the backend, the KYC flow collects a selfie instead of a government photo ID and never saves payout details, and the legal pages and public site miss the PRD §10.1/§23 disclosures (operator, IP assignment, payout timing) while showing fabricated stats and testimonials. Nearly every `/doer/*` endpoint the app calls does not exist in the backend yet (tickets DO-001 to DO-013).

## 2. App facts for a coding agent

**Stack** (`package.json`): React 19.2.3, React DOM 19.2.3, Vite ^7.1.5, TypeScript ~5.9.2, Tailwind CSS ^4.1.13 (`@tailwindcss/vite`), TanStack Query ^5.90.2, React Router DOM ^7.9.1 (`createBrowserRouter`), Zustand ^5.0.8, socket.io-client ^4.8.4, zod ^3.25.76, framer-motion, Radix (dialog, slot, switch), sonner (toasts), lucide-react, qrcode. Node >= 22. ESLint 9 flat config. No test runner, no CI workflow in the repo.

**Layout** (`src/`):
- `features/<area>/` with `api.ts` (data access, demo branch first), `queries.ts` (TanStack hooks) and pages: `auth` (SignInPage, CountryOnboardingPage, MfaGate, AuthCallbackPage), `dashboard` (DashboardPage with Tasks/Earnings tabs, AvailabilityToggle, StatCards, FinanceCards, OffersCard, UpNextCard), `home` (SetupDashboard, `steps.ts` readiness + StageGate locks, GuidelinesPage), `pool` (offers board, ClaimDrawer accept/decline), `work` (WorkPage, WorkbenchPage, WorkingLinkCard, LifecycleActions), `chat` + `messages` (internal channel), `earnings`, `payouts` (methods, history, CSV), `verification` (KYC wizard), `skills` (fields/sub-categories, `catalog.ts`), `training` (modules + quiz), `referrals`, `profile` (level, portfolio, 2FA), `tickets`, `notifications`, `calendar` (extra scope: reminders, ICS), `marketing` (public site, `legal-documents.ts`, `content.ts`), `admin` (hidden).
- `lib/`: `api-client.ts` (fetch wrapper, bearer token, single-flight refresh), `env.ts`, `realtime.ts` (Socket.IO), `demo-data.ts` + `demo-auth.ts` (in-memory sample world), `paise.ts`, `status.ts` (status copy and workbench gates), `input-safety.ts` (contact-detail pre-check, file sniffing), `fy.ts`, `datetime.ts` (browser timezone).
- `stores/` Zustand (availability, onboarding guidelines tick, chat read state, reminders, local custom skills, popups, UI). `types/database.ts` (status unions), `types/domain.ts`.
- `routes/index.tsx`: public routes under `MarketingLayout` (`/`, `/how-it-works`, `/contact`, `/legal/:kind`); auth under `AuthLayout` (`/sign-in`, `/sign-up`, `/auth/callback`, `/onboarding/country`); app under `ProtectedRoute` + `AppShell` (`/dashboard`, `/work`, `/work/:id`, `/messages/:threadId?`, `/calendar`, `/pool`, `/payouts`, `/verification`, `/skills`, `/training`, `/training/:id`, `/notifications`, `/profile`, `/refer`, `/tickets`, `/tickets/:id`, `/guidelines`, `/admin`). `StageGate` locks pages per `home/steps.ts:146-158`.

**API layer and demo mode**: `env.ts` sets `demoMode = VITE_DEMO_MODE !== "false"`, so **demo is the default**; live mode requires `VITE_API_BASE_URL` (https in prod) and derives the Socket.IO origin by stripping `/api/v1`. Every `features/*/api.ts` function starts with `if (isDemo()) return demoRespond(...)`. Live calls go to `api.get/post/...` in `lib/api-client.ts`, which adds `Authorization: Bearer`, `credentials: "include"`, retries once after `/auth/refresh` on 401, and throws `ApiError(status, message, code)`.

**Auth**: email OTP (`POST /auth/request-code` with `purpose: DOLANCER_SIGNUP | LOGIN`, `POST /auth/verify-code`), tokens kept in `sessionStorage` key `dolancer.auth.session` (`api-client.ts:36`). Country/name/DOB step at `/onboarding/country` (`CountryOnboardingPage.tsx`). Optional TOTP 2FA (`/auth/2fa/setup|enable|validate`) behind `MfaGate`. Google button calls `/auth/social` (backend returns 501). Cloudflare Turnstile widget when `VITE_TURNSTILE_SITE_KEY` is set.

**Realtime**: `lib/realtime.ts` connects to `${socketOrigin}/chat` with `auth.token`, `chat:join`/`chat:leave {projectId}`, listens for `message:new|updated|removed` (backend emits these) and `notification:new`, `offer:new|withdrawn|expired`, `doer-project:updated` (backend does not emit these).

**Scripts**: `dev` (port 3000), `dev:demo`, `build` (`tsc -b && vite build`), `build:demo`, `preview`, `typecheck`, `lint`, `check:secrets`, `check:copy` (bans "escrow" and em/en dashes), `verify`.

**Env var names** (`.env.example`): `VITE_DEMO_MODE`, `VITE_API_BASE_URL`, `VITE_TURNSTILE_SITE_KEY`.

**Hosting**: `vercel.json` SPA rewrite plus HSTS, CSP, nosniff, Referrer-Policy, X-Frame-Options.

**Backend reality**: controllers exist for `auth`, `users/me`, `work` (client), `tickets` (list/create/get), `notifications`, `projects/:id/(internal-)messages` + chat attachments, `portal/messages/held`, payments. **None** of these exist: `/doer/*` (profile, readiness, availability, offers, pool, projects, earnings, payout-methods, verification, training, level, portfolio, referrals), `/config/categories`, `/public/legal/:kind`, `/public/contact`, `POST /tickets/:id/messages`, `DELETE /auth/2fa`.

## 3. Compliance by PRD section

Legend: Done / Partial / Missing / Contradicts. "Live" means the behaviour against the real backend.

**Clearly done (one line each)**
- No pending-approval wall; onboarding lands on `/dashboard` (PRD 1760, FR-DO-001 2022): `routes/index.tsx:132-135`, `ProtectedRoute.tsx:9-14`.
- Readiness checklist on the dashboard (1772-1789): `home/steps.ts`, `home/SetupDashboard.tsx`.
- Training never gates offers (FR-DO-007 2042): `steps.ts:97-108` (optional), `dashboard/api.ts:74-98` (`unlocked` = KYC + skills).
- Working link supervisor-provided and read-only; Start blocked until present (1874-1877, FR-DO-012 2054): `lib/status.ts:59-74`, `work/WorkingLinkCard.tsx`, `LifecycleActions.tsx:77-86`.
- Offer shows exact INR payout "before tax", never client price or identity (1849-1861, FR-DO-011 2052): `pool/PoolCard.tsx:58-63`, `ClaimDrawer.tsx:136-138`, `pool/api.ts:15-54` maps only payout/brief.
- Decline with optional reason, no penalty (1866): `ClaimDrawer.tsx:234-255`, `pool/api.ts:160-182`.
- Two-step accept that restates confidentiality, sends `acceptIpAndConfidentiality` + `termsVersion` for direct offers (1863, FR-DO-018 per-project half): `ClaimDrawer.tsx:219-233`, `pool/api.ts:134-138`.
- Three-project cap shown and blocks accept in UI (FR-DO-008 2045): `pool/PoolPage.tsx:61-65`, `stores/useAvailabilityStore.ts:37-41`.
- Submission moves work to supervisor review; chat files do not count (1888): `LifecycleActions.tsx:146-222`, `work/api.ts:174-189`.
- Multi-doer "Your part" and part-submitted state (1884): `ClaimDrawer.tsx:166-171`, `LifecycleActions.tsx:182-191`.
- No "escrow" anywhere (FR-DO-017 2067, 1955): grep clean; enforced by `scripts/copy-guard.mjs:18`.
- Deadlines in the doer's local timezone (1853): `lib/datetime.ts:12-47`.
- Client-side contact-detail pre-check before send (13.4): `lib/input-safety.ts:52-67`, `Conversation.tsx:146-147`.
- Available / Pending / Lifetime balances and FY filter on payouts (1929-1935): `payouts/PayoutsPage.tsx:254-255,338-345`, `lib/fy.ts`.
- Referral bonus only after first approved project in copy (FR-DO-016 2064): `ReferPage.tsx:98`, `legal-documents.ts:115`.
- Level ladder 10/30 projects at 4.0 shown with what remains (1897-1925, FR-DO-015): `profile/ProfilePage.tsx:52-57,316-357` (but see DL-19).
- Status pills carry text labels (NFR-032); reduced-motion respected in animated parts (NFR-040): `lib/status.ts:12-23`, `useReducedMotion` across features.
- Security headers (NFR-019): `vercel.json`.

### §10 Dolancer

| Area | PRD | Status | Evidence |
|---|---|---|---|
| Operated-by disclosure | 1690-1691, 1711 | **Missing** | "Assign Experts" appears nowhere in `src/`. `marketing/content.ts:142-148` sets `company: "Dolancer"`, used as operator in `legal-documents.ts:36`. DL-22 |
| Public site hero / categories / four steps / why different / FAQ | 1693-1711 | Partial | Present in `marketing/*`. FAQ covers pay, payout, volume, levels (`content.ts:90-130`) but not tax or timing. |
| "How the money works" section | 1707, 1713-1731 | **Missing** | No section on the landing or how-it-works page. Must now state the approved 33% doer pool. DL-22 |
| Verification "what we ask for and why" | 1709 | Contradicts | FAQ says "a government photo ID, a photo of you" (`content.ts:119`); app actually collects PAN + selfie. DL-05 |
| No category rate card | 1733 | Done | `content.ts:92-94` "no fixed rate list". |
| Onboarding step 1: name, email, phone, DOB | 1742 | Partial | Name + DOB at `CountryOnboardingPage.tsx:44-100`; phone not collected (optional WhatsApp only, line 168-180); DOB validated then dropped (line 89-90). DL-03 |
| Step 2: email OTP | 1744 | Partial (live broken) | `auth/api.ts:21-83`; verify never sends `purpose`, and a new email gets no tokens from the backend. DL-01 |
| Step 3: fields, sub-categories, years, experience tier | 1746-1766 | Missing at onboarding | Skills page exists but is locked until KYC is approved (`steps.ts:85-96,111-125`); no years or tier anywhere. DL-03 |
| Step 4: portfolio, at least one item, links/PDF/images/docs | 1754, 1768 | Partial | Profile has link-only samples, optional (`ProfilePage.tsx:81-113,409-461`). DL-03 |
| Step 5: terms incl. IP assignment + confidentiality | 1757, FR-DO-018 2069 | Partial | Generic Terms + Privacy ticks (`SignInPage.tsx:255-263`), not recorded server-side; Terms text does not assign IP on creation. DL-04 |
| 18+ (FR-DO-003 2028) | 1769 | Partial | Tick at sign-up + DOB check client-side (`CountryOnboardingPage.tsx:63-76`); never sent to server. DL-03 |
| Cross-surface block (FR-DO-002 2025) | 2025 | **Contradicts** | Any existing account (client, staff) can sign in; no role check (`ProtectedRoute.tsx:9-14`, `AuthProvider.tsx:104`). DL-02 |
| Dashboard areas: projects, earnings, verification, training, level, referrals, profile | 1776-1789 | Done / Partial | All exist; TDS statements missing (DL-16). Earnings tab `DashboardPage.tsx:82,158-163`. |
| Availability: Available / Busy / Away / Auto-busy, no Available at cap | 1791-1801 | **Contradicts** | Binary on/off (`useAvailabilityStore.ts:43-66`, `dashboard/api.ts:30-38`), toggle allowed at cap (`AvailabilityToggle.tsx:50-53`). DL-10 |
| Verification: PAN + government photo ID + bank or UPI (FR-DO-004 2035) | 1807 | **Contradicts** | Selfie uploaded as `photo_id` with `photoIdType: "selfie"` (`verification/api.ts:104-114`); bank only in the wizard (`VerificationPage.tsx:311-317`); payout details only `/check`ed, never saved (`verification/api.ts:94-102`). DL-05, DL-06 |
| Verification states incl. Suspended (read-only) and Removed | 1830-1838 | Missing | No suspended/removed handling anywhere (grep). DL-21 |
| PAN hash + delete within 30 days (FR-DO-005) | 1824-1828 | Backend only | Disclosed in privacy `legal-documents.ts:216`; backend PRT-014. |
| No offers until verified (FR-DO-006 2040) | 1830 | Partial | UI blocks accept and hides `/pool` until KYC + skills (`PoolPage.tsx:44,61-62`, `steps.ts:153`); server enforcement missing (DO-007). |
| Offer: discipline + sub-category | 1849 | Partial | Category only (`pool/api.ts:41-42`). DL-11 |
| Offer: brief and attachments, redacted | 1851 | Partial | Brief shown (`ClaimDrawer.tsx:173-205`); no attachments; redaction is server-side (PRT-005). DL-11 |
| Offer: supervisor first name | 1857 | Missing | Not in DTO or UI. DL-11 |
| Offer: expires after 2 hours | 1859 | Partial | Shows `offerExpiresAt` if sent (`ClaimDrawer.tsx:157-161`); no live expiry events (DL-29). |
| Accept reconfirms terms (per project) | 1863 | Partial | Direct offers yes; open-pool claim sends `{}` (`pool/api.ts:139-141`). DL-12 |
| Progress: simple stage note | 1879 | **Contradicts** | Percentage slider posted as `{progressPct}` to `/stage-note` (`LifecycleActions.tsx:46-76`, `work/api.ts:191-210`). DL-13 |
| Internal chat screened | 1882 | Partial (live broken) | Ownership mapping and held-state mapping wrong. DL-07, DL-08 |
| Multi-doer: discipline + doer code | 1884 | Partial | `doerCode` from backend is dropped (`chat/api.ts:103-116`). DL-35 |
| Levels shown, progression both conditions (FR-DO-015) | 1897-1925 | Partial | Count read from `ratingCount` ("completed reviews") not completed projects (`ProfilePage.tsx:70-77,336-338`). DL-19 |
| Earnings: available, pending, lifetime | 1929-1935 | Done | `PayoutsPage.tsx:338-345`. |
| Pending explained plainly; 24h after approval; 14-day silent release | 1937-1941, 1955, FR-DO-013 | Partial | Label only "Pending Payout (delivered, awaiting approval)" (`PayoutsPage.tsx:341`); legal says no fixed days (`legal-documents.ts:358`). DL-17 |
| TDS 194J on cumulative FY, gross/TDS/net on **every** payout record (FR-DO-014) | 1945, 1951-1953 | Partial | Totals split, but each payout row shows one "before tax" figure (`PayoutsPage.tsx:420-422`; `payouts/api.ts:146` maps gross only). Copy threshold wrong (₹30,000). DL-15, DL-16 |
| Quarterly TDS certificate download | 1947 | Missing | `fetchTdsCertificates` defined (`earnings/api.ts:113-117`) but never used. DL-16 |
| Per-FY earnings statement | 1949 | Partial | Client-built CSV of gross only, all years (`PayoutsPage.tsx:70-87`); server statement fn unused (`earnings/api.ts:106-111`). DL-16 |
| Training: browsable, optional, project-specific requirement, text/video/files/quiz | 1958-1983 | Partial / Contradicts framing | Core modules labelled "Required" (`training/CourseCard.tsx:89,120`, `TrainingPage.tsx:27,150`, `LessonPage.tsx:139`); no project-specific requirement; text + quiz only. DL-20 |
| Referrals: ₹100-200, referrer only, after first approved project, name-derived code, history | 1985-1996 | Partial | Fallback bonus ₹500 (`ReferPage.tsx:59,75`); `?ref=` link is never read at sign-up (no `ref` handling in `SignInPage.tsx`); history shown. DL-18 |
| Ratings: own average and per-project ratings | 2000-2010 | Partial | Average only; no per-project rating anywhere in `features/work`. DL-19 |
| Conduct consequences | 2012-2016 | Done (copy) | `legal-documents.ts:135-149`. |
| Profile: editable fields, sub-categories, portfolio, availability | 1789 | Partial | Fields locked behind KYC (DL-03); portfolio link-only. |
| Support | 4318-4339, §11.3 | Partial | Tickets + contact form exist; payload mismatch with backend; subjects differ. DL-26 |

### §23 Dolancer legal pages

| Item | PRD | Status | Evidence |
|---|---|---|---|
| Operator named as Assign Experts Private Limited | 4142, 4219, 4330 | **Contradicts** | Operator rendered as "Dolancer, India" (`content.ts:146-147`, `legal-documents.ts:36`). |
| Privacy: what we collect (DOB, PAN card, government photo ID, payout, work, comms, technical) | 4145-4155 | Partial | Lists "a photo of you, a photo of your PAN card", no government photo ID, no DOB (`legal-documents.ts:187-196`). |
| PAN hash retention purpose | 4167-4171 | Done | `legal-documents.ts:216`. |
| AI screening, held and reviewed by a human supervisor | 4173-4177 | Partial | "may be checked, including by automated means" only (`legal-documents.ts:127,210`). |
| What clients see (name, location, contact, level, pay) | 4179-4182 | Partial | Says name, contact, documents only (`legal-documents.ts:208`). |
| Retention: payment/tax 8 years | 4194-4197 | Partial | "period that tax law requires" (`legal-documents.ts:251`). |
| Grievance officer | 4200-4203 | Done | `legal-documents.ts:405-427`. |
| Children 18+ | 4209 | Done | `legal-documents.ts:266-268`. |
| Terms: independent contractor | 4227-4231 | Done | `legal-documents.ts:119-121`. |
| Terms: verification PAN + government photo ID + payout | 4237-4239 | Contradicts | "government photo identity document, a photo of you" (`legal-documents.ts:76`), app collects PAN + selfie. |
| Terms: max three active projects | 4248 | Partial | "limit shown in your dashboard" (`legal-documents.ts:83`). |
| Terms: IP assigned to Assign Experts on creation, moral rights waived, originality warranty, no portfolio use | 4257-4262 | **Contradicts** | "When the payout for a project is released, you transfer the rights in the final deliverables" (`legal-documents.ts:131`); no moral-rights waiver; ClaimDrawer repeats "transfer deliverable rights upon payout" (`ClaimDrawer.tsx:223`). |
| Terms: anonymity incl. not disclosing that you work through Dolancer, immediate removal | 4264-4268 | Partial | `legal-documents.ts:123-127` covers contact/identity, not the full list or the sanction. |
| Terms: payment within 24h of approval; supervisor releases after 14 days | 4270-4275 | **Contradicts** | "approval period ends without a response" and "does not promise a fixed number of days" (`legal-documents.ts:101,358`). |
| Terms: share 35% to 55% by level | 4275 | Approved deviation | Replace with the 33% doer-pool statement (section 6). App currently says nothing. |
| Terms: refund for deficient work may reduce payout, with reason and right to respond | 4277-4283 | Partial | Hold reasons listed (`legal-documents.ts:374-383`), no right to respond. |
| Terms: removal still pays cleared balance; PAN hash | 4293-4296 | Partial | "completed and approved work stays payable" (`legal-documents.ts:149`); PAN hash only in privacy. |
| Terms: referral after join + verification + first project | 4298-4302 | Done | `legal-documents.ts:113-117`. |
| Terms: liability cap | 4305-4309 | Done | `legal-documents.ts:155-159`. |
| Terms: governing law India, courts of [city], Punjab | 4311-4312 | Partial | "courts with jurisdiction in India" (`legal-documents.ts:167`, `content.ts:147`). |
| Contact: WhatsApp, email, grievance, 24x7, company + registered office + CIN | 4320-4331 | Partial | Email, grievance, 24x7 present (`content.ts:142-148`); no WhatsApp, no company/address/CIN. |
| Contact form subjects (7 listed), prefill, project reference | 4333-4336 | Partial | 4 categories (`tickets/api.ts:4-9`); signed-in path opens a ticket; no project reference picker. |
| Legal docs marked draft | 4136-4137 | Note | `legal-documents.ts:29` "draft-2026-10-11" (fine, but must be finalised before launch). |

### Doer-facing parts of §13 to §16, §19 to §22, §24

| Item | PRD | Status | Evidence |
|---|---|---|---|
| Own vs other message, labels | 13.3, FR-CH-013 2808 | **Broken (live)** | `chat/api.ts:103-110` reads `authorId/senderId/senderLabel/senderRole`; backend sends `sender {role,label,isOwn,doerCode}` (`be/src/modules/chat/chat.serializer.ts:45-55`). `Conversation.tsx:178` `mine = authorId === user.id` is always false. DL-07 |
| Expert's own held message shows explicit reason | 2732-2733 | Contradicts | Backend returns `status: "blocked"` for the doer's own held message; app maps blocked to `removed` (`chat/api.ts:83-85`) and shows "Your supervisor removed it" (`Conversation.tsx:226-228`); `sending` (PENDING) shown as delivered. DL-08 |
| Composer 4000 chars, Enter rules, attachments, closed banner | 2754-2765 | Done | `Conversation.tsx` (limit and Enter handling), `chat/api.ts:182-214`. |
| Read receipts and typing out of scope | 3.2 | Done | none present. |
| Payout only after approval / 14-day release, 24h | 14, BR-019 | Copy partial | DL-17. |
| TDS cumulative FY (FR-PO-002 3000) | 3000 | Backend | Frontend displays server figures. |
| PAN before payout (FR-PO-003) | 3002 | Partial | Payouts locked until KYC (`steps.ts:155`). |
| Doer referral bonus (FR-CR-007) | 3080 | Partial | DL-18. |
| Doer notification matrix: in-app, email, push for offer, expiring, link ready, message, revision, approved, payout, level, verification, referral | 3131-3148 | Partial | In-app list with templates (`notifications/api.ts:6-21`) but live mapping empty (DL-09); no web push, no preferences (DL-30). |
| No payout/margin in notifications (FR-NT-005) | 3191 | Done (doer side shows own payout only in app UI) | templates contain no amounts. |
| BR-001 no client identity to doer | 3695-3697 | Done in UI | No client fields mapped anywhere; demo content clean (one demo doer phone `demo-data.ts:428` is the doer's own). Server redaction PRT-005. |
| BR-011 internal fields absent from doer responses | 3705-3706 | Backend | Note: PRD lists `working_link` as never in doer responses (also AC-04, 4351-4354), which contradicts 10.5 (1874). Needs a PRD clarification; the app needs the link. |
| NFR-011 tokens in httpOnly cookies, never script-accessible storage | 3836-3838 | **Contradicts** | `api-client.ts:36,90-103` (sessionStorage); backend returns tokens in the body and sets no cookies. DL-27 |
| NFR-017 rate limiting on auth | 3847 | Partial | Client cooldown + 5-send cap (`SignInPage.tsx:55-68`); Turnstile token never sent to the server (`sendEmailOtp` has no token arg, `auth/api.ts:21-33`). DL-38 |
| NFR-030 to NFR-040 accessibility | 3863-3874 | Mostly done | Labels, roles, focus outlines, Radix dialogs with focus trap, aria-live on errors, reduced motion. Not checked with axe/Lighthouse. |
| §21.4 doer analytics events, separate property, no PII | 4015-4030, 3936-3940 | **Missing** | No analytics code; privacy policy states "runs no advertising or analytics trackers" (`legal-documents.ts:178`). DL-31 |
| §22 legal set | 4053-4133 | Partial | Five Dolancer docs exist (`legal-pages.ts`); see §23 table. |
| AC cross-surface block | 4385-4387 | Contradicts | DL-02. |
| AC age gate | 4389-4390 | Partial | client-side only. DL-03 |
| AC TDS correctness (gross, TDS, net) | 4400-4403 | Partial | DL-16. |
| AC concurrency cap, one slot per multi-doer project | 4405-4406 | UI only | server DO-007. |
| AC working-link gate | 4408 | Done | `status.ts:59-74`. |
| AC no blocking approval screen | 4410-4411 | Done | see clearly-done list. |
| AC deadline across timezones | 4462-4464 | Done | browser timezone formatting. |

## 4. Gap table

Severity: P0 blocks launch, P1 needed for V1, P2 polish. "Backend" refers to tickets in `be/documentation/backend-audit/backend-tickets.md`.

| ID | PRD ref | PRD requirement | Current state (file:line) | Sev | Fix | Backend needed? |
|---|---|---|---|---|---|---|
| DL-01 | 1742-1744, FR-DO-001/002/003 | Doer can sign up with email OTP and land in the dashboard | `auth/api.ts:44-52` verifies without `purpose`, so a `DOLANCER_SIGNUP` code fails the backend lookup; for a new email the backend returns `{userExists:false}` with no tokens and the app throws "Could not complete sign-in". No registration call exists. Live sign-up is impossible. | P0 | Send `purpose` on verify; on `userExists:false` collect name/phone/DOB/terms/ref and call a doer signup endpoint that returns tokens. | Yes: AUTH-002 / DO-001 (OTP doer signup creating user + `doer_profiles`, DOB, phone, terms version, referral code). `/auth/register` needs a password today. |
| DL-02 | FR-DO-002 2025, AC 4385 | Block doer use of an email/phone that is a client or internal user | `ProtectedRoute.tsx:9-14` deliberately skips role checks; `AuthProvider.tsx:104` passes any role. Backend verify-code issues tokens to any existing user. A client signs into Dolancer with a LOGIN code. | P0 | After verify, require `role === "DOER"`; otherwise sign out and show a clear message with a support route. | Yes: verify-code must accept an expected portal/role and refuse (AUTH-002); `check-identity` exists for the pre-check. |
| DL-03 | 1742-1769, FR-DO-003 | Onboarding collects phone, DOB (stored, 18+), fields, sub-categories, years, tier, at least one portfolio item (links/PDF/images/docs) | Phone not collected (WhatsApp optional, `CountryOnboardingPage.tsx:168-180`); DOB dropped (`:89-90`); skills locked until KYC approved (`steps.ts:85-96,111-125`); no years or tier; portfolio optional, link-only (`ProfilePage.tsx:81-113`). | P0 | Add onboarding steps for phone, fields/sub-categories, years + tier, and portfolio (link or file) before the dashboard; never lock Skills behind KYC. | Yes: DO-001 (profile fields, DOB), DO-002 (portfolio items + uploads), SUB-001 (taxonomy). |
| DL-04 | 1757, FR-DO-018 2069, 4257-4262 | Accept IP assignment and confidentiality at signup, recorded; reconfirm per project | Generic Terms/Privacy ticks (`SignInPage.tsx:255-263`) not sent to the server; Terms assign rights only on payout (`legal-documents.ts:129-133`); ClaimDrawer "transfer deliverable rights upon payout" (`ClaimDrawer.tsx:223`). | P0 | Add an explicit IP-assignment + confidentiality consent, send terms version at signup, and rewrite Terms §14 and the accept copy to assignment on creation with moral-rights waiver. | Yes: DO-001 writes `termsAcceptedVersion`; DO-007 writes `ProjectDoer.termsAcceptedAt`. |
| DL-05 | 1807, FR-DO-004 2035 | Verification: PAN card + government photo ID | Selfie sent as `photo_id` with `photoIdType: "selfie"` (`verification/api.ts:104-114`, `VerificationPage.tsx:311-317`); terms, privacy and FAQ describe "a photo of you" (`legal-documents.ts:76,191`, `content.ts:119`). | P0 | Replace the selfie with a government photo ID upload (type picker: Aadhaar, passport, driving licence, voter ID); fix all copy. | Yes: DO-005 (selfie needs a product decision, C-12). |
| DL-06 | 1807, FR-DO-004 | Bank account or UPI entered and kept as payout details | Wizard is bank-only and only calls `/doer/payout-methods/check`; the account is never saved (`verification/api.ts:94-102`). Phone is saved as WhatsApp (`VerificationPage.tsx:306`). | P0 | Offer UPI or bank in the wizard and create the payout method (`POST /doer/payout-methods`) as part of submission. | Yes: DO-006. |
| DL-07 | 13.3, FR-CH-013 2808 | Own messages on the right, others labelled (Supervisor, discipline + doer code) | `chat/api.ts:103-116` maps flat `authorId/senderId/senderLabel/senderRole`; backend sends `sender {role,label,isOwn,doerCode}` (`chat.serializer.ts:45-55`); `Conversation.tsx:178` uses `authorId === user.id`, so in live mode every message is "someone else's" with no label. Confirmed. | P0 | Map `sender.isOwn`, `sender.label`, `sender.role`, `sender.doerCode`; key `mine` off `isOwn`; also handle socket payloads with the same shape. | No. |
| DL-08 | 2732-2746 | Doer's own held message shows blocked with reason; removed fades out | `normalizeState` maps `blocked` to `removed` (`chat/api.ts:83-85`) and the UI says "Your supervisor removed it" (`Conversation.tsx:226-228`); `sending` treated as delivered; `sendMessage` isHeld ignores `sending` (`:176`). | P1 | Map `blocked` to held with `heldReason`, `sending` to pending, and fade on `message:removed`. | No. |
| DL-09 | 3131-3148 | In-app notifications for doer events | `notifications/api.ts:60-71` reads `items`, `templateType`, `readAt`, `deepLink`; backend returns `{notifications, unreadCount}` with `title`, `message`, `isRead`, `actionRoute` (`be notifications.service.ts:39-45`, schema 288-302). Live list is always empty. | P1 | Map the backend shape (or agree a doer DTO) and use `unreadCount`. | Yes for doer templates and events: NT-001. Mapping fix is frontend. |
| DL-10 | 1791-1801 | Available / Busy / Away / Auto-busy; cannot set Available at cap | Boolean `available` (`useAvailabilityStore.ts:43-66`, `dashboard/api.ts:30-38`); toggle enabled at cap (`AvailabilityToggle.tsx:50-53`). Backend enum is `AVAILABLE/BUSY/AWAY`. | P1 | Three-state control with auto-busy display and the cap shown as the reason Available is disabled. | Yes: DO-003. |
| DL-11 | 1849-1857 | Offer shows sub-category, redacted attachments, supervisor first name | DTO lacks all three (`pool/api.ts:15-54`); drawer shows category only (`ClaimDrawer.tsx:115-117`). | P1 | Add the fields to `PoolOffer` and render them. | Yes: DO-007, PRT-005. |
| DL-12 | 1863, FR-DO-018 | Reconfirm IP + confidentiality for every project joined | Open-pool claim posts `{}` (`pool/api.ts:139-141`); demo cannot decline (`:161-163`). | P0 | Send the same acceptance payload on claim; show the same confirm step. | Yes: DO-008. |
| DL-13 | 1879 | Progress is a simple stage note | Percentage slider sent as `{progressPct}` to `/stage-note` (`LifecycleActions.tsx:46-76`, `work/api.ts:191-210`). | P1 | Replace with a short text stage note (optional stage picker), keep percent out of the contract. | Yes: DO-009. |
| DL-14 | 6.x statuses, 17 data model | Doer project statuses follow the backend enums | App expects lowercase `doerStatus` values `not_started/submitted/changes_requested/awaiting_client` (`types/database.ts:5-25`, `work/api.ts:36-56`) and defaults to `paid`; backend has `ProjectStatus` (`DRAFT..COMPLETED`) and `ProjectDoerStatus` (`OFFERED/ACCEPTED/DECLINED/EXPIRED/REMOVED/COMPLETED`) in uppercase. Verification (`pending/approved` vs `UNVERIFIED/SUBMITTED/VERIFIED/REJECTED`) and tickets (`open` vs `Open`) differ too. | P0 | Build the mapping layer to the backend enums (per the follow-backend rule) and drop the client-side `paid` default. | Yes: DO-009 must publish the doer project DTO; DO-005 for verification. |
| DL-15 | 1945 | Correct TDS description | "10% over ₹30,000" at `dashboard/StatCards.tsx:273`, `payouts/PayoutsPage.tsx:337`, `pool/ClaimDrawer.tsx:138`. The 194J threshold is ₹50,000 from FY 2025-26. Confirmed. | P0 | Change to ₹50,000, ideally read from server config, and say "on total payments in the financial year". | No (optional config endpoint). |
| DL-16 | 1945-1953, FR-DO-014, AC 4400 | Gross, TDS and net on every payout record; quarterly TDS certificate; per-FY statement | Payout rows show one gross "before tax" figure (`PayoutsPage.tsx:420-422`; `payouts/api.ts:146`); CSV has gross only (`:70-87`); `fetchTdsCertificates` and `fetchEarningsStatementCsv` unused (`earnings/api.ts:106-117`). | P0 | Add gross/TDS/net to `Payout` and each row and CSV; add a certificates list and a per-FY server statement download. | Yes: DO-010, PO-001. |
| DL-17 | 1937-1941, 1955, FR-DO-013 | Plain explanation of Pending; 24h after approval; 14-day silent release | Label only (`PayoutsPage.tsx:341`); legal says no fixed number of days (`legal-documents.ts:358`) and "approval period" (`:101`). | P1 | Add a one-line explainer ("clears within 24 hours of approval, or 14 days after delivery if the client is silent") in earnings and legal. | No. |
| DL-18 | 1985-1996, FR-DO-016 | ₹100-200 bonus from config; invite link attributes signups | Fallback bonus ₹500 (`ReferPage.tsx:59,75`; demo `demo-data.ts:654`); `?ref=` from the share link (`ReferPage.tsx:77`) is never read at sign-up. | P1 | Remove the fallback (hide the amount until loaded); persist `ref` through sign-up and send it. | Yes: DO-012, AUTH-002 (`referralCode` at signup). |
| DL-19 | 1897-1925, 2008 | Progression on completed projects + rating; per-project ratings visible | Count comes from `ratingCount` and reads "completed reviews" (`ProfilePage.tsx:70-77,336-338`); no per-project rating in `features/work`. | P1 | Use `completedProjects` for the ladder; show each project's rating on closed work. | Yes: DO-011, PRJ-008. |
| DL-20 | 1958-1983, FR-DO-007 | Training optional by default; project-specific requirement framed as project requirement; text, video, files, quiz | Core modules tagged "Required" (`CourseCard.tsx:89,120`, `TrainingPage.tsx:27,150`, `LessonPage.tsx:139`); no per-project requirement; text + quiz only. | P1 | Rename to "Recommended"; add "Needed for <project>" chips from the project; render video embeds and files. | Yes: DO-013, PRT-013. |
| DL-21 | 1830-1838 | Suspended: read-only dashboard, no offers; Removed: access revoked | No handling (grep for suspend finds none in app code). | P1 | Read account state from `/auth/me` and render read-only mode or a removal notice. | Yes: DO-005 / AX-005. |
| DL-22 | 1690-1731, 1711 | Operated-by disclosure on site and footer; "How the money works" section | No "Assign Experts" in `src/`; `content.ts:146`; no money section on the landing page. | P0 | Add operator line to footer and legal; add the money section stating the approved 33% doer pool and what the rest covers, without a category rate card. | No. |
| DL-23 | Consumer law, 3.2 (academic out of scope) | No fabricated proof; no academic positioning | Landing shows "2,400+ Active Dolancers, ₹8 Cr+ paid, 12,000 briefs, 48h average release" (`NetworkNumbers.tsx:18-55`, rendered `LandingPage.tsx:56`) and named "scholar" testimonials citing real universities and academic work (`TestimonialsSection.tsx:30-120`, `LandingPage.tsx:63`). Pre-launch these cannot be true; "48h" also contradicts 24h payouts. | P0 | Remove both sections until real, consented data exists (`content.ts:132-138` already has an empty `TESTIMONIALS`). | No. |
| DL-24 | 3.2, 3.3 | Academic work removed from the business; PRD categories | "Academic writing" in the skill list (`skills/catalog.ts:37`); "Something Else" area absent. | P1 | Remove the skill; align areas with PRD 3.3 slugs from config. | No (see DL-37). |
| DL-25 | 4134-4339 | Legal pages per §23 | See §23 table: operator, verification documents, IP assignment, payout timing, AI screening with human review, what clients see, 8-year retention, Punjab courts, WhatsApp/CIN/registered office, removal payout and PAN hash, right to respond on withheld payouts. `legal-documents.ts:36,76,101,127,131,191,208,210,251,358`, `content.ts:142-148`. | P0 | Redraft `legal-documents.ts` from §23 (keep extras like Allowed Work), fill placeholders, bump versions. | No (optional `/public/legal/:kind` later). |
| DL-26 | 4333-4336, §11.3 tickets | Contact form subjects, prefill, project reference; tickets work live | Only 4 categories (`tickets/api.ts:4-9`); create posts `{subject, category, body}` but backend requires `issueType` + `description` (`be tickets/dto/create-ticket.dto.ts`), so live creation fails; `POST /tickets/:id/messages` and `/public/contact` do not exist. | P1 | Use the 7 PRD subjects, send `issueType/description/projectId`, add a project picker. | Yes: ticket replies endpoint, public contact endpoint (SUP-001). |
| DL-27 | NFR-011 3836-3838 | Session tokens in httpOnly cookies | Access and refresh tokens in `sessionStorage` (`api-client.ts:36,90-103`). | P1 | Move to cookie auth once the backend sets cookies; drop token storage. | Yes: backend sets httpOnly refresh/access cookies (AUTH-005/006 area). |
| DL-28 | 3.1 (passwordless OTP), C-3 | 2FA and Google only if kept | `/auth/2fa/validate` needs `email` + `tempToken` but app sends only `code` (`auth/api.ts:302-306`); `DELETE /auth/2fa` does not exist (`:330`); OTP login never returns a 2FA challenge, so `MfaGate` never shows; Google returns 501 but the button is shown (`SignInPage.tsx:338-353`). | P1 | Hide Google and the 2FA settings until product decides (C-3), or align payloads with the backend. | Yes if kept: 2FA on the OTP path, disable endpoint, social login. |
| DL-29 | 16.3, FR-PR-011 | Live offers, expiries, status changes | App listens for `offer:new|withdrawn|expired`, `notification:new`, `doer-project:updated` (`realtime.ts:17-25`); backend emits only chat events. | P1 | Keep listeners; add polling fallback for offers until events exist. | Yes: NT-001, PRJ-011. |
| DL-30 | 3091-3100, 3131-3148, FR-NT-002 | Web push and per-channel opt-outs | No service worker or push; no notification preferences UI (backend has `/users/me/notification-preferences`). | P1 | Add preferences page (email, push) and web push subscription. | Partly: preferences exist; push delivery NT-001. |
| DL-31 | 21.4 4019-4030, 3936-3940 | Doer events in a separate Dolancer analytics property, no PII | No analytics; privacy says none (`legal-documents.ts:178,240-244`). | P1 | Add the 11 events with banded properties behind consent; update the privacy policy first. | No. |
| DL-32 | Approved deviation (INR only) | Doer payouts INR via RazorpayX to Indian bank/UPI | Country picker offers 8 countries and says country "sets your currency" (`CountryOnboardingPage.tsx:21-30,118-119,192`). | P1 | Product decision: India-only doers, or keep country for timezone only and say payouts are in INR to an Indian account. | No (decision). |
| DL-33 | 1786-1789, 1830 | Unverified doers have full dashboard access and can edit profile | StageGate locks Skills, Payouts, Messages until approval and Verification until guidelines are read (`steps.ts:146-158,182-197`). | P2 | Lock only offer acceptance; keep pages open with empty states. | No. |
| DL-34 | 4.x (AdminX separate) | No admin surface in the doer app | Hidden `/admin` route (`routes/index.tsx:191-192`), role check `role !== "admin"` vs backend `ADMIN` (`AdminPage.tsx:54`). | P2 | Delete the route and page. | No. |
| DL-35 | 1884, FR-CH-013 | Other doers shown as discipline + doer code | `doerCode` dropped by the mapper (`chat/api.ts:103-116`). | P2 | Show `label · doerCode` for other experts (fold into DL-07). | No. |
| DL-36 | NFR-021, AC-04 | Automated checks on response shapes and flows | No test runner, no CI in the repo (`package.json` scripts). | P2 | Add Vitest for mappers (chat, work, payouts) and Playwright smoke in demo mode; GitHub Actions `npm run verify`. | No. |
| DL-37 | 3.3 DEV note | Category slugs and sub-categories from configuration | App calls `/config/categories` (`skills/api.ts:40`), which does not exist; backend has `/work/categories` on the 9-value `WorkCategory` enum (not PRD 3.3). | P1 | Point to the agreed config endpoint and use slugs. | Yes: SUB-001. |
| DL-38 | NFR-017 | Bot protection on auth enforced server-side | Turnstile token is collected but never sent (`SignInPage.tsx:47-54`, `auth/api.ts:21-33`). | P2 | Send the token with `request-code` once the backend verifies it, or remove the widget. | Yes if kept. |
| DL-39 | 1866 | Decline works everywhere | Demo decline always rejected (`pool/api.ts:161-163`). | P2 | Implement demo decline. | No. |

**Counts**: P0 14 (DL-01, 02, 03, 04, 05, 06, 07, 12, 14, 15, 16, 22, 23, 25), P1 19, P2 6. Total 39. Of the P0s, DL-07, DL-15, DL-22, DL-23 and DL-25 are frontend-only.

## 5. Platform rules it breaks

- **Client identity leaks to doers (BR-001)**: none found in UI. No client name, email, company or price field is mapped in any doer DTO (`pool/api.ts`, `work/api.ts`, `chat/api.ts`); backend chat labels clients "Client". Redaction of briefs and attachments is server work (PRT-005). Demo briefs checked for emails, domains, phones and company suffixes: clean.
- **Doer sees margin or quote**: no. Only `payoutInrMinor` is shown, labelled "before tax". The public site has no rate card (good) but also lacks the required money explanation (DL-22).
- **Contact-detail screening**: client-side pre-check exists (`input-safety.ts:52-67`) and server screening exists; the held/blocked state is rendered wrongly (DL-08) and ownership is broken (DL-07).
- **"Escrow" wording**: clean, and guarded by `scripts/copy-guard.mjs`. Payouts policy §6 explains funds sit in a company account (`legal-documents.ts:385-387`).
- **Categories vs PRD 3.3**: skill areas match the 7 named PRD categories (`skills/catalog.ts:20-245`) but include "Academic writing" (out of scope by 3.2) and omit "Something Else". Backend enum is a different 9-value set (C-4). Testimonials push academic positioning (DL-23, DL-24).
- **Statuses**: app status vocabulary (`draft/claimed/quoted/paid/...`, `not_started/changes_requested/awaiting_client`) does not exist in the backend; verification and ticket enums differ (DL-14). "paid" is shown as "Ready to start" (`status.ts:17`), which is fine as copy.
- **Copy**: tax threshold wrong (DL-15); Terms say rights transfer on payout (DL-04); "Required" training (DL-20); country "sets your currency" against INR-only (DL-32); referral ₹500 fallback (DL-18); "48h average release" stat (DL-23); verification copy says selfie (DL-05). Copy is otherwise plain and short, no em dashes (guarded).
- **Accessibility**: generally good (labels, roles, Radix focus traps, aria-live errors, text on every pill, reduced motion). Not verified with axe or Lighthouse; the Google button and decorative images should be re-checked for contrast and alt text in a tool pass.
- **Analytics events**: none implemented (DL-31); privacy policy currently promises no analytics, so adding §21.4 events needs a policy update and consent first.
- **Session security**: tokens in sessionStorage (DL-27), any role can sign in (DL-02).

## 6. Approved deviations (not gaps)

The PM fixed the split at **33% supervisor / 33% doer pool shared by all doers on a project / 34% AssignX**, and quotes are INR only (doer payouts were always INR). Where the PRD differs:

- §10.1 "How the money works" (1713-1731): "doers earn 35 to 55 percent depending on level", "Level 3 doers earn 55 percent", "payment processing across seven currencies". Publish the 33% pool instead, and drop the seven-currency line.
- §10.6 Levels table "Cut" column 35/45/55% and the 55% cap (1897-1925): levels stay for progression, ratings and offer priority, not pay share.
- §23.2 Terms "Payment" (4275): "Your share of project value rises with your level, from 35 percent at Level 1 to 55 percent at Level 3". Replace with the pool statement.
- §6/§14 multi-currency client quotes and FX (AC-27 4428-4430): client side only; doers remain INR.

The app currently states none of the old percentages, so nothing needs removing; the new statement must be added (DL-22, DL-25).
