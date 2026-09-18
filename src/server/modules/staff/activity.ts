import "server-only";
import type { EventSubjectType, Prisma } from "@/generated/prisma/client";
import { db } from "@/server/db";
import { eventActor, type Actor } from "./actor";

export const ACTIVITY_PAGE_SIZE = 50;

export type ActivityFilters = {
  subjectType?: EventSubjectType;
  /** A staff user id, or "system" for events without a person (checkout, jobs, webhooks). */
  userId?: string;
  from?: Date;
  /** Exclusive upper bound. */
  to?: Date;
  page: number;
};

export type ActivityRow = {
  id: string;
  subjectType: EventSubjectType;
  subjectId: string;
  action: string;
  message: string;
  createdAt: Date;
  userId: string | null;
  userName: string | null;
  /**
   * Who did it, told apart: a staff member, an app (the campaign sender, the storefront review
   * form, an Admin API token), or nobody. `userId`/`userName` stay as they are — they only ever
   * describe the staff case, which is why an app row used to arrive here indistinguishable from a
   * checkout or cron write.
   */
  actor: Actor;
};

/** The store's activity log (every subject type), newest first. */
export async function listActivity(storeId: string, filters: ActivityFilters): Promise<{ rows: ActivityRow[]; total: number; page: number; pageSize: number }> {
  const where: Prisma.EventWhereInput = { storeId, deletedAt: null };
  if (filters.subjectType) where.subjectType = filters.subjectType;
  if (filters.userId === "system") where.userId = null;
  else if (filters.userId) where.userId = filters.userId;
  if (filters.from || filters.to) where.createdAt = { ...(filters.from ? { gte: filters.from } : {}), ...(filters.to ? { lt: filters.to } : {}) };

  const total = await db.event.count({ where });
  const pages = Math.max(1, Math.ceil(total / ACTIVITY_PAGE_SIZE));
  const page = Math.min(Math.max(1, Math.floor(filters.page) || 1), pages);
  const events = await db.event.findMany({
    where,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    skip: (page - 1) * ACTIVITY_PAGE_SIZE,
    take: ACTIVITY_PAGE_SIZE,
    select: { id: true, subjectType: true, subjectId: true, action: true, message: true, createdAt: true, userId: true, attributeToApp: true, appTitle: true },
  });
  const userIds = [...new Set(events.map((e) => e.userId).filter((id): id is string => Boolean(id)))];
  const users = userIds.length ? await db.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } }) : [];
  const names = new Map(users.map((u) => [u.id, u.name]));
  return {
    rows: events.map(({ attributeToApp, appTitle, ...e }) => {
      const userName = e.userId ? (names.get(e.userId) ?? "Former staff") : null;
      return { ...e, userName, actor: eventActor({ userId: e.userId, attributeToApp, appTitle }, userName) };
    }),
    total,
    page,
    pageSize: ACTIVITY_PAGE_SIZE,
  };
}

/** People for the staff filter: current staff plus anyone else who appears in the log. */
export async function listActivityPeople(storeId: string): Promise<{ id: string; name: string }[]> {
  const [members, authors] = await Promise.all([
    db.member.findMany({ where: { organizationId: storeId }, select: { user: { select: { id: true, name: true } } } }),
    db.event.findMany({ where: { storeId, userId: { not: null } }, distinct: ["userId"], select: { userId: true } }),
  ]);
  const people = new Map(members.map((m) => [m.user.id, m.user.name]));
  const missing = authors.map((a) => a.userId).filter((id): id is string => Boolean(id) && !people.has(id!));
  if (missing.length) for (const u of await db.user.findMany({ where: { id: { in: missing } }, select: { id: true, name: true } })) people.set(u.id, u.name);
  return [...people].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
}
