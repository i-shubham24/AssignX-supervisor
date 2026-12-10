# Payments: where the backend plan and the portal disagree

Compared on 2026-12-07 against `nitin612/assignX-backend`, `docs/payments/PAYMENT_FLOW_SPEC.md` at commit `828bb41`.
PAY-00 to PAY-04 are done there. PAY-05 onward (ledger, payouts, refunds, TDS) are not started, so now is the cheap time to settle these.

## 1. Product decisions the backend plan does not have yet

The project manager decided this on 2026-12-01. The portal already works this way.

| # | Decision | What the backend plan says today | What it needs |
| --- | --- | --- | --- |
| D1 | Every project splits **33% supervisor, 33% doers, 34% AssignX**, on the full quote | Supervisor pay is out of scope ("supervisor payroll", spec section 2). No supervisor payout exists | A supervisor payout per project (same queue, same RazorpayX flow) and `POST /portal/projects/:id/pay-supervisor` |
| D2 | The 33% doer share is a **pool**. All doer payouts on a project together must fit inside it | No limit on `payoutAmountInr` | Reject an offer with 422 when it would go over the pool |
| D3 | **INR only** for now | 7 currencies with FX at capture (section 2, rule M3, Q10, Q11, Q19) | Keep the currency table, but accept only INR in quotes and payment intents for V1. Q10, Q11 and Q19 can wait |
| D4 | Credits come out of AssignX's 34%, not out of the supervisor or doer share | Not stated | Split on the full quote before credits |
| D5 | Margin = quote in INR - supervisor 33% - the larger of (doer payouts, doer pool) - credits - gateway fees. Reserve is 10% of that | Q9 formula has no supervisor share | Use the formula on the left for `marginInr` and the reserve (PAY-22) |

Rounding the portal uses (same as the old database): doer and supervisor shares are floored, and AssignX gets the remainder, so the three always add up to the quote.

## 2. Endpoint differences

Paths below drop the `/api/v1` prefix. The portal sends snake_case bodies; see `BACKEND-ALIGNMENT.md` item 3.

| Portal calls | Backend plan | Who changes |
| --- | --- | --- |
| `GET /portal/queues/disbursement` | Same path | Nobody. The queue should return one item per project with the doer lines and the supervisor line (`DisbursementItem` in `src/types/domain.ts`) |
| `POST /portal/payouts/:id/execute`, where `:id` is the project-doer id | Same path, but `:id` is the payout id | Portal, once the queue returns payout ids |
| Retry a failed payout by calling `execute` again | `POST /portal/payouts/:id/retry` | Portal (small change) |
| `POST /portal/projects/:id/pay-supervisor` | Missing | Backend (decision D1) |
| `GET /portal/payouts/attention`: failed transfers, stuck refunds, reserves | Missing. The plan only has alerts and scheduled jobs | Backend: add a read endpoint, or the portal builds it from the queue (`FAILED`) and `GET /portal/refunds?status=PROCESSING` |
| `POST /portal/refunds/:id/liability`, one decision per refund | `POST /portal/projects/:id/liability`, a list with one decision per doer | Portal: move to the backend's shape, which is better for projects with several doers |
| `POST /portal/tickets/:id/recommend-refund` | `POST /portal/refunds` with `{ projectId, ticketId, kind, amountMinor, reason }` | Portal |
| `POST /portal/refunds/:id/resolve-stuck`, a manual "it went through / it did not" | A reconciliation job every 15 minutes | Backend: keep the manual button as a fallback for when the job cannot decide |
| No reject button | `POST /portal/refunds/:id/reject` | Portal: add the button |
| `GET /portal/ledger`, everything | `GET /portal/ledger?projectId=` | Portal: send the filter |
| No screens | Disputes, TDS certificate upload | Portal, after V1 |

## 3. Tax

- **TDS threshold:** the portal now uses Rs 50,000 a year (section 194J limit from FY 2025-26), the same as the backend default. It was Rs 30,000.
- **Still open (backend Q4):** 194J at 10% or 194C for doers. Needs the CA.
- **New with D1:** which section and rate apply to the supervisor's 33%. Needs the CA.
- **Step-up 2FA on execute (backend Q13):** the portal does not ask for a code before a payout or refund yet. It needs a code prompt as soon as the backend starts requiring one.
- **Manual click per payout (backend Q25):** matches the portal.

## 4. Questions to send

To the product manager:
1. Is the supervisor's 33% paid per project through RazorpayX like doers, or collected and paid monthly?
2. When a project is fully refunded, does the supervisor still get anything?
3. If doers are paid less than the 33% pool, who keeps the rest: AssignX, or the supervisor?

To the CA:
1. Doers: 194J or 194C?
2. Supervisors: which section and rate?
