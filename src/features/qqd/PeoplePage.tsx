import { useState } from "react";
import { Star, UserPlus } from "lucide-react";
import { useAction, useDoers, useOperators, useWorkspaceLogins } from "@/api/hooks";
import * as api from "@/api/portal";
import { useMe } from "@/providers/session";
import { PageHeader, Panel, Segmented } from "@/components/portal/kit";
import { QueueTable } from "@/components/portal/QueueTable";
import { CategoryBadge, Code, Pill } from "@/components/portal/pills";
import { Button } from "@/components/ui/button";
import { Field, Input, Textarea } from "@/components/ui/field";
import { Dialog, DialogContent } from "@/components/ui/overlay";
import { Select } from "@/components/ui/select";
import { LoadMeter } from "@/features/overview/OverviewPage";
import { WorkspaceLoginsContent } from "./LoginsPage";
import { SEGMENTS } from "@/lib/config";
import { formatDate, formatRelative } from "@/lib/datetime";
import type { Operator } from "@/types/domain";

/** Doer and staff directory with QQD appointment and revocation (PRD 11.1 People). */
export default function PeoplePage() {
  const me = useMe();
  const [tab, setTab] = useState<"staff" | "doers" | "logins">("staff");
  const [appointOpen, setAppointOpen] = useState(false);
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [segment, setSegment] = useState<"supervisor" | "support">("supervisor");
  const [appointReason, setAppointReason] = useState("");
  const [revokeTarget, setRevokeTarget] = useState<Operator | null>(null);
  const [revokeReason, setRevokeReason] = useState("");

  const operators = useOperators();
  const doers = useDoers();
  const logins = useWorkspaceLogins();

  const appoint = useAction(
    () => api.appointOperator({ full_name: fullName, email, segment, reason: appointReason }, me.id),
    {
      success: "Staff member appointed.",
      onSuccess: () => {
        setAppointOpen(false);
        setFullName("");
        setEmail("");
        setAppointReason("");
      },
    },
  );

  const revoke = useAction(
    () => {
      if (!revokeTarget) throw new Error("Choose a staff member.");
      return api.revokeOperator(revokeTarget.id, revokeReason, me.id);
    },
    {
      success: "Staff access revoked.",
      onSuccess: () => {
        setRevokeTarget(null);
        setRevokeReason("");
      },
    },
  );

  return (
    <>
      <PageHeader
        title="People"
        sub="QQD appoints Supervisors and Support here. QQD and Admin roles are set in AdminX."
        actions={
          me.segment === "qqd" ? (
            <Button variant="primary" size="sm" onClick={() => setAppointOpen(true)}>
              <UserPlus /> Appoint staff
            </Button>
          ) : null
        }
      />
      <Segmented className="mb-4" aria-label="Directory" value={tab} onChange={setTab} options={[{ value: "staff", label: "Staff", count: operators.data?.length }, { value: "doers", label: "Doers", count: doers.data?.length }, { value: "logins", label: "Workspace logins", count: logins.data?.length }]} />
      {tab === "logins" ? (
        <WorkspaceLoginsContent showAddAction />
      ) : (
      <Panel padded={false}>
        {tab === "staff" ? (
          <QueueTable
            caption="Portal staff"
            rows={operators.data}
            loading={operators.isLoading}
            rowKey={(o) => o.id}
            empty={{ title: "No staff" }}
            columns={[
              { key: "n", header: "Name", cell: (o) => <div><div className="text-[13.5px] font-semibold">{o.full_name}</div><div className="text-[13px] text-ink-3">{o.email}</div></div>, sort: (o) => o.full_name },
              { key: "s", header: "Segment", width: "150px", cell: (o) => <span className="text-[13.5px]">{SEGMENTS[o.segment].label}{o.is_lead ? " lead" : ""}</span> },
              { key: "c", hideOnMobile: true, header: "Categories", cell: (o) => (o.categories.length ? <div className="flex flex-wrap gap-1">{o.categories.map((c) => <CategoryBadge key={c} category={c} short />)}</div> : <span className="text-[13px] text-ink-3">All</span>) },
              { key: "l", hideOnMobile: true, header: "Load", width: "170px", cell: (o) => (o.segment === "supervisor" ? <LoadMeter value={o.active_project_count} /> : <span className="text-[13px] text-ink-3">N/A</span>) },
              { key: "r", hideOnMobile: true, header: "Rating", width: "90px", cell: (o) => (o.average_rating ? <span className="flex items-center gap-1 font-semibold"><Star className="h-3.5 w-3.5 fill-warning-dot text-warning-dot" />{o.average_rating.toFixed(1)}</span> : <span className="text-ink-3">N/A</span>) },
              { key: "d", header: "Duty", width: "100px", cell: (o) => <Pill tone={o.on_duty ? "success" : "neutral"}>{o.on_duty ? "On duty" : "Off"}</Pill> },
              { key: "j", hideOnMobile: true, header: "Joined", width: "120px", cell: (o) => <span className="text-[13px] text-ink-muted">{formatDate(o.joined_at)}</span> },
              ...(me.segment === "qqd"
                ? [
                    {
                      key: "act",
                      header: "",
                      width: "90px",
                      cell: (o: Operator) =>
                        o.segment === "supervisor" || o.segment === "support" ? (
                          <Button size="xs" variant="ghost" onClick={() => setRevokeTarget(o)}>
                            Revoke
                          </Button>
                        ) : null,
                    },
                  ]
                : []),
            ]}
          />
        ) : (
          <QueueTable
            caption="Doers"
            rows={doers.data}
            loading={doers.isLoading}
            rowKey={(d) => d.id}
            href={(d) => `/doers/${d.id}`}
            empty={{ title: "No doers" }}
            columns={[
              { key: "c", hideOnMobile: true, header: "Doer", cell: (d) => <div><Code className="text-ink">{d.doer_code}</Code><div className="text-[13px] font-semibold">{d.full_name}</div></div>, sort: (d) => d.doer_code },
              { key: "f", hideOnMobile: true, header: "Disciplines", cell: (d) => <div className="flex flex-wrap gap-1">{d.fields.map((f) => <CategoryBadge key={f} category={f} short />)}</div> },
              { key: "l", hideOnMobile: true, header: "Level", width: "80px", cell: (d) => <b>L{d.level}</b>, sort: (d) => d.level },
              { key: "v", header: "Verification", width: "130px", cell: (d) => <Pill tone={d.verification_status === "verified" ? "success" : d.verification_status === "rejected" ? "danger" : "warning"}>{d.verification_status}</Pill> },
              { key: "s", header: "Account", width: "110px", cell: (d) => <Pill tone={d.status === "active" ? "neutral" : "danger"}>{d.status}</Pill> },
              { key: "a", hideOnMobile: true, header: "Last active", width: "120px", cell: (d) => <span className="text-[13px] text-ink-muted">{formatRelative(d.last_active_at)}</span> },
            ]}
          />
        )}
      </Panel>
      )}

      <Dialog open={appointOpen} onOpenChange={setAppointOpen}>
        <DialogContent
          title="Appoint staff"
          description="Only Supervisors and Support can be appointed here. Cross-surface emails are rejected."
          footer={
            <>
              <Button variant="ghost" onClick={() => setAppointOpen(false)}>Cancel</Button>
              <Button
                variant="primary"
                loading={appoint.isPending}
                disabled={fullName.trim().length < 2 || !email.includes("@") || appointReason.trim().length < 5}
                onClick={() => appoint.mutate(undefined)}
              >
                Appoint
              </Button>
            </>
          }
        >
          <div className="space-y-3">
            <Field label="Full name" required>
              {({ id }) => <Input id={id} value={fullName} onChange={(e) => setFullName(e.target.value)} autoFocus />}
            </Field>
            <Field label="Work email" required>
              {({ id }) => <Input id={id} type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@assignx.in" />}
            </Field>
            <Field label="Segment" required>
              {({ id }) => (
                <Select
                  id={id}
                  value={segment}
                  onChange={setSegment}
                  options={[
                    { value: "supervisor", label: "Supervisor" },
                    { value: "support", label: "Support" },
                  ]}
                />
              )}
            </Field>
            <Field label="Reason" required>
              {({ id }) => <Textarea id={id} rows={2} value={appointReason} onChange={(e) => setAppointReason(e.target.value)} />}
            </Field>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(revokeTarget)} onOpenChange={(v) => !v && setRevokeTarget(null)}>
        <DialogContent
          title={`Revoke ${revokeTarget?.full_name ?? "staff"}`}
          description="Revoking removes portal access immediately and logs an audit entry."
          footer={
            <>
              <Button variant="ghost" onClick={() => setRevokeTarget(null)}>Cancel</Button>
              <Button
                variant="danger"
                loading={revoke.isPending}
                disabled={revokeReason.trim().length < 5}
                onClick={() => revoke.mutate(undefined)}
              >
                Revoke access
              </Button>
            </>
          }
        >
          <Field label="Reason" required>
            {({ id }) => <Textarea id={id} rows={3} value={revokeReason} onChange={(e) => setRevokeReason(e.target.value)} autoFocus />}
          </Field>
        </DialogContent>
      </Dialog>
    </>
  );
}
