import { prisma } from "@/lib/prisma";
import type { Prisma } from "@prisma/client";

// Resolve identities in batches. Never infer a link from timestamps or names.
export async function timerHistory(where: Prisma.TimerEventWhereInput) {
  const events = await prisma.timerEvent.findMany({
    where,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
  const ids = events.flatMap(e => e.starterId ? [e.actorId, e.starterId] : [e.actorId]);
  const users = await prisma.user.findMany({
    where: { id: { in: [...new Set(ids)] } },
    select: { id: true, fullName: true },
  });
  const names = new Map(users.map(u => [u.id, u.fullName]));
  const tasks = await prisma.taskLog.findMany({
    where: { id: { in: events.flatMap(e => e.taskLogId ? [e.taskLogId] : []) } },
    select: { id: true, durationSeconds: true },
  });
  const current = new Map(tasks.map(t => [t.id, t.durationSeconds]));
  return events.map(e => ({
    ...e,
    undone: (e.action === "STOP" || e.action === "RECOVER") && !!e.taskLogId && !current.has(e.taskLogId),
    currentSeconds: (e.action === "STOP" || e.action === "RECOVER") && e.taskLogId ? current.get(e.taskLogId) : undefined,
    starterName: e.starterId ? names.get(e.starterId) || "نامشخص" : "نامشخص",
    actorName: names.get(e.actorId) || "نامشخص",
  }));
}
