import type { Prisma } from "@prisma/client";
import type { AuthUser } from "@/lib/session";

export class TaskLinkError extends Error {
  constructor(message: string, readonly status = 409) {
    super(message);
  }
}

// Call from inside the mutation transaction so links and permissions are read
// from the same snapshot as the records being changed.
export async function resolveTaskLinks(tx: Prisma.TransactionClient, id: string, user: AuthUser) {
  const taskLog = await tx.taskLog.findUnique({ where: { id } });
  if (!taskLog) throw new TaskLinkError("لاگ مورد نظر یافت نشد", 404);
  if (user.role !== "ADMIN" && taskLog.nurseId !== user.id && taskLog.startedById !== user.id) {
    throw new TaskLinkError("اجازه تغییر این ثبت را ندارید", 403);
  }

  const sessions = await tx.dvtSession.findMany({
    where: { OR: [{ taskLogId: id }, ...(taskLog.timerId ? [{ timerId: taskLog.timerId }] : [])] },
  });
  const session = sessions[0] ?? null;
  if (sessions.length > 1 || (session?.taskLogId && session.taskLogId !== id) ||
      (session?.timerId && taskLog.timerId && session.timerId !== taskLog.timerId)) {
    throw new TaskLinkError("ارتباط جلسه با فعالیت ناسازگار است.");
  }

  // Only the top-level JSON key identifies a task. Legacy free text, malformed
  // JSON, other properties and substrings are never evidence of a link.
  const refs = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM VitalLog WHERE nurseId = ${taskLog.nurseId}
    AND CASE WHEN json_valid(extraData) THEN json_extract(extraData, '$.taskLogId') END = ${id}
    LIMIT 2`;
  const vitalId = session?.vitalLogId ?? refs[0]?.id;
  if (refs.length > 1 || (refs.length && refs[0].id !== vitalId)) {
    throw new TaskLinkError("ارتباط سنجش با فعالیت مبهم است.");
  }
  const vital = vitalId ? await tx.vitalLog.findUnique({ where: { id: vitalId } }) : null;
  if (vitalId && (!vital || vital.nurseId !== taskLog.nurseId ||
      ((taskLog.timerId || session) && vital.type !== "dvt_timer"))) {
    throw new TaskLinkError("ارتباط سنجش با فعالیت ناسازگار است.");
  }
  if (vital) {
    const owner = await tx.dvtSession.findUnique({ where: { vitalLogId: vital.id }, select: { id: true } });
    if (owner && owner.id !== session?.id) throw new TaskLinkError("سنجش به جلسه دیگری متصل است.");
    if (vital.extraData) {
      let meta;
      try { meta = JSON.parse(vital.extraData); } catch { /* legacy text */ }
      if ((meta?.taskLogId != null && meta.taskLogId !== id) ||
          (meta?.timerId != null && meta.timerId !== (taskLog.timerId ?? session?.timerId))) {
        throw new TaskLinkError("شناسه ثبت سنجش ناسازگار است.");
      }
    }
  }
  return { taskLog, session, vital };
}
