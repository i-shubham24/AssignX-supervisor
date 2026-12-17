/**
 * Live-mode executor for the planned portal calls in `./contract`.
 *
 * `sendTicket` sends a ticket request through the shared client (auth, refresh, CSRF,
 * timeouts, 429 handling, "not connected yet" on a missing route). `unplanned` fails a call
 * that no ticket covers without touching the network.
 */
import { call, newIdempotencyKey, type Endpoint } from "./client";
import { UNPLANNED, type TicketRequest, type UnplannedCall } from "./contract";
import { notConnectedError } from "@/lib/user-error";

const noDemo = () => undefined as never;

export function toFormData(form: NonNullable<TicketRequest["form"]>): FormData {
  const fd = new FormData();
  if (form.file) fd.append("file", form.file);
  for (const [k, v] of Object.entries(form.fields ?? {})) fd.append(k, v);
  return fd;
}

export async function sendTicket<T = unknown>(req: TicketRequest, idempotencyKey?: string): Promise<T> {
  const endpoint: Endpoint = { method: req.method, path: req.path };
  const body = req.form ? toFormData(req.form) : req.body;
  return call<T>(endpoint, noDemo, {
    ...(body !== undefined ? { body } : {}),
    ...(req.idempotent ? { idempotencyKey: idempotencyKey ?? newIdempotencyKey(req.ticket.toLowerCase()) } : {}),
  });
}

/** A portal call with no backend ticket: show "not connected yet" and never call a made-up route. */
export function unplanned(name: UnplannedCall): Promise<never> {
  void UNPLANNED[name];
  return Promise.reject(notConnectedError());
}
