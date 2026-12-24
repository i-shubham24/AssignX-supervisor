import {
  BadgeCheck,
  BookOpen,
  ClipboardCheck,
  FileText,
  FolderKanban,
  Gauge,
  HandCoins,
  Inbox,
  Landmark,
  LayoutDashboard,
  LifeBuoy,
  MessagesSquare,
  ReceiptText,
  Scale,
  ShieldAlert,
  UserPlus,
  Users,
  UsersRound,
  Search,
  ShieldCheck,
  type LucideIcon,
} from "lucide-react";
import type { Segment } from "@/types/domain";

/**
 * Navigation derives from the signed-in segment (FR-SV-001: one app, role-scoped
 * shell). Hiding nav is never the security boundary; the backend checks every call.
 */

export type BadgeKey =
  | "quotes"
  | "assignment"
  | "disbursement"
  | "refunds"
  | "verification"
  | "active"
  | "sourcing"
  | "qc"
  | "moderation"
  | "chats"
  | "onboarding"
  | "tickets"
  | "stalled"
  | "applications"
  | "quality";

export interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  badge?: BadgeKey;
  group?: string;
}

export const NAV: Record<Segment, NavItem[]> = {
  qqd: [
    { to: "/", label: "Dashboard", icon: LayoutDashboard },
    { to: "/quotes", label: "Quote queue", icon: FileText, badge: "quotes", group: "Work" },
    { to: "/assignment", label: "Assignment", icon: UserPlus, badge: "assignment", group: "Work" },
    { to: "/chats", label: "Chats", icon: MessagesSquare, badge: "chats", group: "Work" },
    { to: "/quality", label: "Quality watch", icon: ShieldCheck, badge: "quality", group: "Work" },
    { to: "/moderation", label: "Messages on hold", icon: ShieldAlert, badge: "moderation", group: "Work" },
    { to: "/projects", label: "All projects", icon: Search, group: "Work" },
    { to: "/disbursement", label: "Disbursement", icon: HandCoins, badge: "disbursement", group: "Money" },
    { to: "/refunds", label: "Refunds", icon: ReceiptText, badge: "refunds", group: "Money" },
    { to: "/ledger", label: "Ledger", icon: Landmark, group: "Money" },
    { to: "/rates", label: "Rate reference", icon: Scale, group: "Money" },
    { to: "/verification", label: "Verification", icon: BadgeCheck, badge: "verification", group: "People" },
    { to: "/people", label: "People", icon: UsersRound, group: "People" },
    { to: "/training", label: "Training", icon: BookOpen, group: "People" },
  ],
  supervisor: [
    { to: "/", label: "Dashboard", icon: LayoutDashboard },
    { to: "/active", label: "Active projects", icon: FolderKanban, badge: "active", group: "Work" },
    { to: "/sourcing", label: "Sourcing", icon: Users, badge: "sourcing", group: "Work" },
    { to: "/qc", label: "QC queue", icon: ClipboardCheck, badge: "qc", group: "Work" },
    { to: "/chats", label: "Chats", icon: MessagesSquare, badge: "chats", group: "Work" },
    { to: "/moderation", label: "Messages on hold", icon: ShieldAlert, badge: "moderation", group: "Work" },
    { to: "/doers", label: "Doer directory", icon: UsersRound, group: "Doers" },
    { to: "/onboarding", label: "Onboarding", icon: BadgeCheck, badge: "onboarding", group: "Doers" },
    { to: "/performance", label: "My performance", icon: Gauge, group: "Doers" },
  ],
  support: [
    { to: "/", label: "Dashboard", icon: LayoutDashboard },
    { to: "/tickets", label: "Tickets", icon: LifeBuoy, badge: "tickets", group: "Work" },
    { to: "/chats", label: "Chats", icon: MessagesSquare, badge: "chats", group: "Work" },
    { to: "/moderation", label: "Messages on hold", icon: ShieldAlert, badge: "moderation", group: "Work" },
    { to: "/projects", label: "All projects", icon: Inbox, group: "Work" },
  ],
};
