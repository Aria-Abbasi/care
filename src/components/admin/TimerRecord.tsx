import { formatJalaliDateTime, toPersianDigits } from "@/lib/jalali";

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
  return (
    <div className="space-y-1 text-xs leading-6 break-words">
      <strong>{event.taskTitle} · {legLabel(event.legSide)}</strong>
      <p>شروع {formatJalaliDateTime(event.startedAt)} · {event.starterName}</p>
      {event.action !== "START" && (
        <p>{event.action === "UNDO" ? "بازگردانی ثبت" : event.action === "CANCEL" ? "لغو" : "پایان"} {formatJalaliDateTime(event.createdAt)} · {event.actorName}
          {seconds != null && <> · {toPersianDigits(Math.floor(seconds / 60))} دقیقه و {toPersianDigits(seconds % 60)} ثانیه</>}
        </p>
      )}
      {event.currentSeconds != null && event.durationSeconds !== event.currentSeconds && (
        <p>مدت اصلاح شده است. مدت اولیه هنگام پایان {toPersianDigits(event.durationSeconds)} ثانیه بود.</p>
      )}
      {event.emergencyReason && <p>علت شروع بدون عکس‌ — {event.emergencyReason}</p>}
      {event.undone && <p className="font-bold text-amber-700">ثبت انجام فعالیت بازگردانی شده است.</p>}
    </div>
  );
}
