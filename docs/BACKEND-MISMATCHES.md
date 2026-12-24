# Backend main (78eb657): bugs and mismatches

Found while wiring AssignX, Dolancer, the Supervisor Portal and AdminX to `assignX-backend` main and testing them live (2026-12-24). This list does not include routes that aren't built yet.

## Bugs

1. **`GET /work/requests/:idOrCode` returns 500 when given a project code** (e.g. `AX-70DA5B`). `work.service` puts the code into an `OR [{ id }]` filter on the uuid column, and PostgreSQL rejects it. Fix: only add the `id` condition when the value is a UUID.
2. **Fake records for every new account.** `notifications.service` creates four demo notifications ("Arjun Mehta", milestones, a GST invoice) for any account that has none, staff included. `tickets.service` creates a demo ticket for any account with no tickets. Users see them as real. Move them to seed or demo data only.

## Security

3. **`POST /auth/verify-code` skips 2FA.** It issues tokens even when the account has two-factor on, Founder and Admin included. It should return the same `{ requires2FA, tempToken }` challenge that `/auth/login` does.
4. **`verify-code` has no role check.** A client or doer email gets a full session from the staff or admin sign-in page. Proposed: an optional `expectedRoles` on `request-code` and `verify-code`, refused before any token is issued.

## Mismatches with the frontends

5. `/users/me/notification-preferences` is `@Roles(CLIENT)`, so doers and staff get a 403. Doers send `{ email, push }`.
6. `RegisterDto` rejects these doer sign-up fields with a 400: `whatsappE164`, `country`, `termsVersion`, `privacyVersion`, `referralCode`, IP/confidentiality consent. The data is lost today.
7. `RequestCodeDto` has no captcha field (e.g. `captchaToken`), so the captcha is off.
8. `/auth/refresh` and `/auth/logout` require `{ refreshToken }` in the body, and no cookie is set. The spec asks for HttpOnly cookies plus CSRF, which would need an empty body to be accepted.
9. `verifyCode` and `JwtAuthGuard` reject suspended users, so a suspended doer never reaches the read-only view the app has.
10. `GET /portal/messages/held` returns `total` but no cursor or page, so only the oldest 100 can be read.
11. Missing socket events: `offer:new`, `offer:withdrawn`, `offer:expired`, and a doer-side project change event (working link, payout). The apps poll for now.
12. Dev setup: CORS defaults to `localhost:3000` only (the apps also run on 3200, 3300 and 5173). In development the backend won't start without Razorpay and payment-encryption keys.

## Product decisions needed

- **Working link timing:** the PRD needs the working link before an offer is sent. PRT-004 has no link field, and PRT-006 sets it after acceptance.
- **QC scores:** originality and AI-score percentages have no field in the QC body (PRT-008).
