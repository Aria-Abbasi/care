import { formatJalaliDateTime } from "@/lib/jalali";
import { formatDurationFa } from "@/lib/duration";

export type TimerRecord = {
  id: string;
  taskTitle: string | null;
  action: string;
  starterName: string;
  actorName: string;
  startedAt: string;
  createdAt: string;
  durationSeconds: number | null;
  emergencyReason: string | null;
  cancelReason?: string | null;
  notes?: string | null;
  legSide: string | null;
  photoUrl?: string | null;
  undone?: boolean;
  currentSeconds?: number | null;
};

export function legLabel(side?: string | null) {
  return side === "both" ? "هر دو پا" : side === "left" ? "پای چپ" : side === "right" ? "پای راست" : "پا (سمت نامشخص)";
}

export function TimerDetails({ event }: { event: TimerRecord }) {
  const seconds = event.currentSeconds ?? event.durationSeconds;
  const actionLabel =
    event.action === "UNDO"
      ? "بازگردانی ثبت"
      : event.action === "CANCEL"
      ? "لغو بدون ثبت"
      : event.action === "RECOVER"
      ? "بازیابی‌شده از لغو تصادفی"
      : "پایان و ثبت";
  return (
    <div className="space-y-1 text-xs leading-6 break-words">
      <strong>{event.taskTitle} · {legLabel(event.legSide)}</strong>
      <p>شروع {formatJalaliDateTime(event.startedAt)} · {event.starterName}</p>
      {event.action !== "START" && (
        <p>
          {actionLabel} {formatJalaliDateTime(event.createdAt)} · {event.actorName}
          {seconds != null && <> · {formatDurationFa(seconds)}</>}
        </p>
      )}
      {event.currentSeconds != null && event.durationSeconds !== event.currentSeconds && (
        <p>مدت اصلاح شده است. مدت اولیه هنگام پایان {formatDurationFa(event.durationSeconds)} بود.</p>
      )}
      {event.cancelReason && <p className="text-rose-700 dark:text-rose-300">علت لغو — {event.cancelReason}</p>}
      {event.action === "RECOVER" && event.notes && (
        <p className="text-emerald-700 dark:text-emerald-300">یادداشت بازیابی — {event.notes}</p>
      )}
      {event.emergencyReason && <p>علت شروع بدون عکس — {event.emergencyReason}</p>}
      {event.undone && <p className="font-bold text-amber-700 dark:text-amber-300">ثبت انجام فعالیت بازگردانی شده است.</p>}
    </div>
  );
}
