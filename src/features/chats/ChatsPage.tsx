import { useMemo, useState } from "react";
import { MessageSquareText, Search } from "lucide-react";
import { useInbox } from "@/api/hooks";
import { PageHeader, Panel, Segmented } from "@/components/portal/kit";
import { QueueTable } from "@/components/portal/QueueTable";
import { Code } from "@/components/portal/pills";
import { Input } from "@/components/ui/field";
import { Ago } from "@/features/projects/cells";
import { chatRows, filterChatRows, type ChatFilter, type ChatRow } from "@/lib/chat-list";

/**
 * Every chat this person is in, straight from GET /chat/inbox. The server scopes the list
 * (a supervisor gets their own projects; QQD, Support and Admin get what they may read), so
 * this page works before the project queues (PRT-001) exist.
 */
export default function ChatsPage() {
  const { data, isLoading, error, refetch } = useInbox();
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<ChatFilter>("all");
  const all = useMemo(() => chatRows(data), [data]);
  const rows = useMemo(() => filterChatRows(all, q, filter), [all, q, filter]);
  const unreadRows = all.filter((r) => r.unread > 0).length;

  return (
    <>
      <PageHeader title="Chats" sub="Every project chat you can open. Newest first." />
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="relative w-full sm:w-72">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-3" aria-hidden="true" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Code, title or message" className="pl-9" aria-label="Search chats" />
        </div>
        <Segmented
          aria-label="Show"
          value={filter}
          onChange={setFilter}
          options={[
            { value: "all", label: "All", count: all.length },
            { value: "unread", label: "Unread", count: unreadRows },
          ]}
        />
      </div>
      <Panel padded={false}>
        <QueueTable
          caption="Chats"
          rows={isLoading ? undefined : rows}
          loading={isLoading}
          error={error}
          onRetry={() => void refetch()}
          rowKey={(r) => r.projectId}
          href={(r) => `/projects/${r.projectId}`}
          empty={{
            icon: <MessageSquareText className="h-5 w-5" aria-hidden="true" />,
            title: filter === "unread" ? "Nothing unread" : q ? "No chats match" : "No chats yet",
            body: filter === "all" && !q ? "Projects you can see appear here once they exist." : undefined,
          }}
          columns={[
            { key: "p", header: "Project", cell: (r) => <ProjectChatCell r={r} /> },
            { key: "n", header: "Unread", width: "190px", cell: (r) => <UnreadCell r={r} /> },
            { key: "t", hideOnMobile: true, header: "Last message", width: "130px", sort: (r) => r.lastAt ?? "", cell: (r) => <Ago at={r.lastAt} /> },
          ]}
        />
      </Panel>
    </>
  );
}

function ProjectChatCell({ r }: { r: ChatRow }) {
  return (
    <div className="min-w-0">
      <div className="flex items-center gap-2">
        <Code className="shrink-0 whitespace-nowrap">{r.code}</Code>
        {r.title ? <span className={`truncate ${r.unread > 0 ? "font-medium text-ink" : "text-ink"}`}>{r.title}</span> : null}
      </div>
      <p className="mt-0.5 truncate text-[13px] text-ink-muted">
        {r.lastPreview ? (
          <>
            {r.lastSender ? <span className="text-ink-2">{r.lastSender}: </span> : null}
            {r.lastPreview}
            {r.lastChannel === "internal" ? <span className="text-ink-3"> · Doer chat</span> : null}
          </>
        ) : (
          <span className="text-ink-3">No messages yet</span>
        )}
      </p>
    </div>
  );
}

function UnreadCell({ r }: { r: ChatRow }) {
  if (r.unread === 0) return <span className="text-[13px] text-ink-3">All read</span>;
  return (
    <div className="flex flex-wrap gap-1.5 whitespace-nowrap text-[12px] font-medium">
      {r.unreadClient > 0 ? <span className="rounded-full bg-primary-light px-2 py-0.5 text-primary-ink">Client {r.unreadClient}</span> : null}
      {r.unreadInternal > 0 ? <span className="rounded-full bg-primary-light px-2 py-0.5 text-primary-ink">Doer {r.unreadInternal}</span> : null}
    </div>
  );
}
