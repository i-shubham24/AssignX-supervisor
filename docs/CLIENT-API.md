# Client API (for the AssignX client app)

How the redesigned client app talks to the backend. Built in migration `0174_client_api.sql` and the `client-checkout` Edge Function. Everything runs with the client's own Supabase session, so the database checks the caller is a client and owns the project. Another client's project answers "Project not found."

Money is integer minor units. Quotes are in INR only for now, so amounts are paise. Times are ISO 8601 UTC.

## Reading projects

```ts
const { data } = await supabase.from("projects_client").select("*").order("created_at", { ascending: false });
```

Each row has:

| Field | Meaning |
|---|---|
| `id`, `code`, `title`, `category`, `description`, `urgency`, `deadline_utc` | What the client submitted. `code` looks like `AX-001300` |
| `status` | One of the PRD's 7: `awaiting_quote`, `awaiting_payment`, `in_progress`, `in_review`, `delivered`, `completed`, `cancelled` |
| `quote_currency`, `quote_amount_minor`, `quote_expires_at`, `quote_note`, `delivery_duration_hours` | The current quote, while one is open |
| `quote_expired` | The quote has expired and can't be paid |
| `paid_revision_pending` | All 3 free revisions are used and a paid revision quote is on its way |
| `progress_pct`, `progress_label` | Progress set by the coordinator |
| `revisions_used`, `free_revisions_left`, `flags_used` | Counters for the limits below |
| `coordinator_label`, `expert_label` | What to call the people: "Coordinator" and e.g. "Software Expert". Never show real names |
| `client_rating`, `client_review_note`, `paid_at`, `delivered_at`, `approved_at`, `cancelled_at`, `cancellation_reason` | History |
| `can_pay`, `can_approve`, `can_request_changes`, `can_flag`, `can_request_requote` | Which buttons to show. Use these instead of working it out from `status` |

The client's own flags: `supabase.from("project_flags").select("*").eq("project_id", id)`.

## Actions

Call with `supabase.rpc(name, args)`. On failure, `error.message` is a short sentence you can show the client as it is.

| Action | Function and arguments | Rules |
|---|---|---|
| Submit a request | `client_submit_project({ p_title, p_category, p_description, p_deadline, p_urgency })` | Title 3 to 120 characters, description at least 20, deadline at least 1 hour away, urgency `standard`, `express` or `urgent`. Returns `{ id, code, status }` |
| Pay a quote | `POST /functions/v1/client-checkout` with `{ project_id }` | See Paying below |
| Approve | `client_approve({ p_project, p_rating?, p_review? })` | Delivered work only. Rating 1 to 5 |
| Ask for changes | `client_request_revision({ p_project, p_reason })` | Delivered work only, reason at least 10 characters. The first 3 are free. After that the result has `paid_quote_requested: true` and the work stays delivered until the client pays the extra quote |
| Raise a flag | `client_raise_flag({ p_project, p_reason, p_detail })` | While work is under way. Reason is `delay`, `quality`, `communication`, `scope_mismatch` or `other`; detail 10 to 500 characters. At most 3; the third opens a Support ticket |
| Rate | `client_rate({ p_project, p_rating, p_review? })` | After the project is complete |
| Ask for a new quote | `client_request_requote({ p_project })` | After a quote expires. The project goes back to `awaiting_quote` |

### Paying

1. `POST {SUPABASE_URL}/functions/v1/client-checkout` with the session's `Authorization: Bearer <access token>` and `{ "project_id": "..." }`.
2. The answer is `{ order_id, amount_minor, currency, key_id }`. Open Razorpay Checkout with those values.
3. Don't mark anything paid in the app. The signed `payment.captured` webhook does that, and the project moves to `in_progress`. Refresh `projects_client` (or listen with realtime).

Errors: 404 when the project isn't theirs, 409 when there is nothing to pay or the quote has expired (the message says which), 502 when Razorpay fails, 503 when payments aren't set up.

## Categories

The backend has 9 category codes (two added in migration 0176 to match the PRD). Suggested mapping from the redesign's categories:

| Client app | Backend code |
|---|---|
| Website Development, Mobile App Development | `it_software` |
| AI & Automation | `ai_automation` |
| UI/UX Design, Graphic Design | `design` |
| Video Editing | `creative_media` |
| Content Writing | `writing_content` |
| Digital Marketing | `marketing` |
| Other | `other` |

`cyber_security` and `research_business` have no match in the redesign yet. Consider adding "Cyber Security" and "Research & Business" to the client app.

## Chat

The client sees one conversation per project (PRD 13.1). Read it from the `messages_client` view:

```ts
const { data } = await supabase.from("messages_client").select("*").eq("project_id", id).order("created_at");
```

| Field | Meaning |
|---|---|
| `mine` | The client wrote it. Show on the right with no label |
| `sender` | `client`, `coordinator`, `expert`, `support` or `system` |
| `sender_label` | "Coordinator", "Design Expert", "Support", or null for the client and system notes |
| `pending` | Only on the client's own message: show it faded with "This message is being reviewed." No icon, no reason, no warning (PRD 13.5, BR-017) |

System notes (`sender: "system"`) render centred with no bubble.

**Sending:** `POST {SUPABASE_URL}/functions/v1/screen-message` with the session token and `{ "thread_id", "body" }` (max 4000 characters). Get the thread id from `threads` where `project_id` matches and `kind = 'user_supervisor'`. The answer is `{ message_id, state }`; show the message right away, faded while sending, then faded with the caption if `state` is `held`. Never show the client a warning about sharing contact details.

**Live updates:** subscribe to the private realtime channel `thread:<thread_id>` (event `INSERT`) and refetch `messages_client` when it fires. Held messages are never broadcast; an approved one arrives when a moderator approves it.

## Files

What the client can see (snapshots during the work, then the delivered files):

```ts
const { data } = await supabase.from("project_files_client").select("*").eq("project_id", id).order("created_at");
```

Each row has `id`, `kind` (`snapshot`, `deliverable`, `quality_report`), `filename`, `mime_type`, `size_bytes`, `note` (snapshots), `created_at` and `downloadable`. Delivered files can be previewed by name before approval but only download after the client approves (PRD 9.4); `downloadable` says which.

**Download:** `POST {SUPABASE_URL}/functions/v1/client-files` with `{ "file_id" }`. The answer is `{ url, filename }`, a link that works for 2 minutes. 404 means the client can't have that file (yet).

## Not covered yet

- **Milestones.** The redesign pays per milestone. The PRD and this API use one full payment per quote. Waiting on a PO decision.
- **Files in chat messages.** Not built yet.
- **Credits** at checkout. The assign-x web checkout supports them; this function charges the full quote.
- **Notifications.** Step 10. Status changes already queue the existing assign-x notifications.
