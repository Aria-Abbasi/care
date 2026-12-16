import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getUserFromRequest } from "@/lib/auth";
import { getTehranTodayStart, getTehranTodayEnd, tehranMoment, isScheduleActiveOnDay } from "@/lib/jalali";

// A completion log may only be attached to an occurrence within this window.
const MAX_MATCH_MINUTES = 90;
// A leg-elevation timer older than this is stale and must not keep running.
const MAX_DVT_SECONDS = 4 * 60 * 60;
const DVT_TIMER_TYPES = ["dvt_care", "dvt_timer"];

export async function GET(request: NextRequest) {
  try {
    const user = await getUserFromRequest(request);
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const startOfDay = getTehranTodayStart();
    const endOfDay = getTehranTodayEnd();

    // Fetch active schedules
    const schedules = await prisma.schedule.findMany({
      where: { isActive: true },
      include: {
        medication: {
          select: {
            boxNumber: true,
            instructions: true,
            timeConstraints: true,
            stockCount: true,
            doctorOrderNotes: true,
          },
        },
        prescription: {
          select: {
            doctorName: true,
            notes: true,
          },
        },
      },
      orderBy: { targetTime: "asc" },
    });

    // Fetch meal reference slots for dynamic meal-relative timings
    const mealSlots = await prisma.mealTimeSlot.findMany({
      where: { isActive: true },
    });
    const mealSlotsMap = new Map<string, string>();
    const mealSlotsLowerMap = new Map<string, string>();
    mealSlots.forEach((slot) => {
      mealSlotsMap.set(slot.name, slot.defaultTime);
      mealSlotsLowerMap.set(slot.name.toLowerCase(), slot.defaultTime);
    });
    const defaultMealTimes: Record<string, string> = {
      BREAKFAST: "07:00",
      MORNING_SNACK: "10:00",
      LUNCH: "12:30",
      AFTERNOON_SNACK: "16:00",
      DINNER: "19:00",
      BEDTIME: "20:00",
    };

    // Fetch today's task logs (both scheduled and ad-hoc)
    const taskLogs = await prisma.taskLog.findMany({
      where: {
        completedAt: {
          gte: startOfDay,
          lte: endOfDay,
        },
      },
      include: {
        nurse: {
          select: { fullName: true },
        },
      },
      orderBy: { completedAt: "asc" },
    });

    // Compute today's scheduled occurrences based on interval and date range
    const mappedSchedules: any[] = [];
    const skippedSchedules: any[] = [];
    const usedLogIds = new Set<string>();

    for (const s of schedules) {
      // 0. Check days of week
      if (!isScheduleActiveOnDay(s.daysOfWeek)) {
        continue; // Not active today
      }

      // 1. Check end date
      if (s.endDate && new Date(s.endDate).getTime() < startOfDay.getTime()) {
        continue; // Expired
      }

      // 2. Check start date
      const scheduleStart = s.startDate ? new Date(s.startDate) : startOfDay;
      if (scheduleStart.getTime() > endOfDay.getTime()) {
        continue; // Future task, hasn't started yet
      }

      const unit = s.intervalUnit || "DAYS";
      const val = s.intervalValue || 1;
      let targetTime = s.targetTime || "08:00";
      let mealRelativeLabel: string | null = null;

      // Handle meal-relative scheduling from rulesJson
      if (s.rulesJson) {
        try {
          const rules = JSON.parse(s.rulesJson);
          if (rules.timingMode === "MEAL_RELATIVE" && rules.mealSlot) {
            const slotKey = String(rules.mealSlot).trim();
            const baseTime =
              mealSlotsMap.get(slotKey) ||
              mealSlotsLowerMap.get(slotKey.toLowerCase()) ||
              defaultMealTimes[slotKey.toUpperCase()] ||
              "12:30";
            const [bH, bM] = baseTime.split(":").map(Number);
            const offset = Number(rules.offsetMinutes) || 0;
            let totalM = (bH * 60 + (bM || 0));
            if (rules.relation === "AFTER") {
              totalM += offset;
            } else if (rules.relation === "BEFORE") {
              totalM -= offset;
            }
            totalM = ((totalM % 1440) + 1440) % 1440;
            const finalH = Math.floor(totalM / 60);
            const finalM = totalM % 60;
            targetTime = `${String(finalH).padStart(2, "0")}:${String(finalM).padStart(2, "0")}`;
            if (rules.label) {
              mealRelativeLabel = rules.label;
            } else {
              const slotObj =
                mealSlots.find((ms) => ms.name === slotKey) ||
                mealSlots.find((ms) => ms.name.toLowerCase() === slotKey.toLowerCase());
              const slotLabel = slotObj?.labelFa || slotKey;
              if (rules.relation === "WITH") {
                mealRelativeLabel = `همراه با ${slotLabel}`;
              } else {
                const prefix = rules.relation === "BEFORE" ? "قبل از" : "بعد از";
                const h = Math.floor(offset / 60);
                const m = offset % 60;
                let dur = "";
                if (h > 0 && m > 0) dur = `${h} ساعت و ${m} دقیقه`;
                else if (h > 0) dur = `${h} ساعت`;
                else if (m > 0) dur = `${m} دقیقه`;
                mealRelativeLabel = dur ? `${dur} ${prefix} ${slotLabel}` : `${prefix} ${slotLabel}`;
              }
            }
          }
        } catch {
          // ignore parsing error
        }
      }

      let occurrencesToday: string[] = [];

      if (unit === "ONCE") {
        if (scheduleStart.getTime() >= startOfDay.getTime() && scheduleStart.getTime() <= endOfDay.getTime()) {
          occurrencesToday.push(targetTime);
        }
      } else if (unit === "HOURS") {
        // Sub-daily intervals (e.g. every 4, 6, 8, 12 hours). Occurrences are
        // anchored to the schedule's own targetTime (08:00 + 6h ->
        // 02:00/08:00/14:00/20:00) instead of restarting at midnight and
        // dropping the target minutes.
        const [baseH, baseM] = targetTime.split(":").map(Number);
        const intervalHours = Math.max(1, Math.round(Number(val) || 1));
        const stepMinutes = intervalHours * 60;
        const baseMinutes = (baseH || 0) * 60 + (baseM || 0);
        const firstMinutes = ((baseMinutes % stepMinutes) + stepMinutes) % stepMinutes;
        for (let mins = firstMinutes; mins < 1440; mins += stepMinutes) {
          occurrencesToday.push(
            `${String(Math.floor(mins / 60)).padStart(2, "0")}:${String(mins % 60).padStart(2, "0")}`
          );
        }
      } else if (unit === "DAYS") {
        if (val === 1) {
          occurrencesToday.push(targetTime);
        } else {
          const startDayEpoch = tehranMoment(scheduleStart).startOf("day").valueOf();
          const todayEpoch = startOfDay.getTime();
          const diffDays = Math.round((todayEpoch - startDayEpoch) / 86400000);
          if (diffDays >= 0 && diffDays % val === 0) {
            occurrencesToday.push(targetTime);
          }
        }
      } else if (unit === "WEEKS") {
        const startDayEpoch = tehranMoment(scheduleStart).startOf("day").valueOf();
        const todayEpoch = startOfDay.getTime();
        const diffDays = Math.round((todayEpoch - startDayEpoch) / 86400000);
        if (diffDays >= 0 && diffDays % 7 === 0 && Math.floor(diffDays / 7) % val === 0) {
          occurrencesToday.push(targetTime);
        }
      } else {
        occurrencesToday.push(targetTime);
      }

      // Filter occurrences today by exact startDate and endDate timestamp
      const validOccurrences = occurrencesToday.filter((timeStr) => {
        const [occH, occM] = timeStr.split(":").map(Number);
        const occurrenceDate = tehranMoment().hour(occH || 0).minute(occM || 0).second(0).millisecond(0).toDate();
        if (s.startDate && occurrenceDate.getTime() < new Date(s.startDate).getTime()) {
          return false;
        }
        if (s.endDate && occurrenceDate.getTime() > new Date(s.endDate).getTime()) {
          return false;
        }
        return true;
      });

      // Match each log to the *nearest* occurrence (max 90 minutes apart)
      // instead of first-log-to-first-occurrence, so out-of-order completions
      // on 6/8/12-hour schedules line up with the right slot.
      const occurrenceEntries = validOccurrences.map((timeStr, index) => {
        const [occH, occM] = timeStr.split(":").map(Number);
        const occurrenceDate = tehranMoment()
          .hour(occH || 0)
          .minute(occM || 0)
          .second(0)
          .millisecond(0)
          .toDate();
        return { timeStr, index, dateMs: occurrenceDate.getTime(), matchedLog: null as any };
      });

      if (occurrenceEntries.length > 0) {
        const availableLogs = taskLogs.filter(
          (tl) => tl.scheduleId === s.id && !usedLogIds.has(tl.id)
        );
        const matchedOccurrences = new Set<number>();
        const matchedLogsInSchedule = new Set<string>();

        // Exact-slot pass (runs BEFORE the proximity pairs): a log that names the
        // occurrence it belongs to closes exactly that slot, no matter how far
        // from its scheduled time the nurse tapped it (applies to medications,
        // vitals, notes, DVT, and routines).
        const exactMatchedLogIds = new Set<string>();
        for (const occ of occurrenceEntries) {
          if (matchedOccurrences.has(occ.index)) continue;
          const exactLog = availableLogs.find(
            (tl) =>
              tl.occurrenceTime === occ.timeStr &&
              !exactMatchedLogIds.has(tl.id) &&
              !matchedLogsInSchedule.has(tl.id)
          );
          if (!exactLog) continue;
          exactMatchedLogIds.add(exactLog.id);
          matchedOccurrences.add(occ.index);
          matchedLogsInSchedule.add(exactLog.id);
          occ.matchedLog = exactLog;
          usedLogIds.add(exactLog.id);
        }

        // Remaining logs fall through to the nearest-occurrence heuristic below.
        const candidatePairs: Array<{ occIndex: number; log: any; diffMinutes: number }> = [];
        for (const occ of occurrenceEntries) {
          for (const log of availableLogs) {
            const diffMinutes =
              Math.abs(new Date(log.completedAt).getTime() - occ.dateMs) / 60000;
            if (diffMinutes <= MAX_MATCH_MINUTES) {
              candidatePairs.push({ occIndex: occ.index, log, diffMinutes });
            }
          }
        }
        candidatePairs.sort((a, b) => a.diffMinutes - b.diffMinutes);
        for (const pair of candidatePairs) {
          if (matchedOccurrences.has(pair.occIndex) || matchedLogsInSchedule.has(pair.log.id)) {
            continue;
          }
          matchedOccurrences.add(pair.occIndex);
          matchedLogsInSchedule.add(pair.log.id);
          occurrenceEntries[pair.occIndex].matchedLog = pair.log;
          usedLogIds.add(pair.log.id);
        }
      }

      // Add each occurrence. SKIPPED/REFUSED logs are surfaced in a separate
      // list and never counted as completed work.
      for (const occ of occurrenceEntries) {
        const matchedLog: any = occ.matchedLog;
        const baseItem = {
          id: occurrenceEntries.length > 1 ? `${s.id}_${occ.timeStr.replace(":", "")}` : s.id,
          scheduleId: s.id,
          title: s.title,
          targetTime: occ.timeStr,
          category: s.category,
          itemType: s.itemType,
          mealRelation: s.mealRelation,
          medication: s.medication,
          prescription: s.prescription,
          requiresNote: s.requiresNote || false,
          vitalType: s.vitalType || null,
          rulesJson: s.rulesJson || null,
          mealRelativeLabel: mealRelativeLabel || null,
          completedAt: matchedLog?.completedAt || null,
          completedBy: matchedLog?.nurse?.fullName || null,
          notes: matchedLog?.notes || null,
          taskLogId: matchedLog?.id || null,
          isOffSchedule: Boolean(matchedLog?.isOffSchedule),
          offScheduleMinutes: matchedLog?.offScheduleMinutes ?? null,
        };

        if (matchedLog && (matchedLog.status === "SKIPPED" || matchedLog.status === "REFUSED")) {
          skippedSchedules.push({ ...baseItem, status: matchedLog.status });
          continue;
        }

        mappedSchedules.push({
          ...baseItem,
          isCompleted: matchedLog?.status === "DONE",
          status: matchedLog?.status || "PENDING",
        });
      }
    }

    // Include unscheduled and bedside quick-action completed logs in mappedSchedules
    const unusedLogs = taskLogs.filter((tl) => !usedLogIds.has(tl.id));
    for (const tl of unusedLogs) {
      const d = new Date(tl.completedAt);
      const timeParts = new Intl.DateTimeFormat("en-US", {
        timeZone: "Asia/Tehran",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      }).formatToParts(d);
      const h = timeParts.find((p) => p.type === "hour")?.value || "00";
      const m = timeParts.find((p) => p.type === "minute")?.value || "00";
      const timeStr = `${h}:${m}`;

      // Detect vitalType for adhoc / bedside quick tasks
      let detectedVitalType: string | null = null;
      const t = tl.taskTitle;
      if (t.includes("قند خون") || t.includes("blood_sugar")) {
        detectedVitalType = "blood_sugar";
      } else if (t.includes("فشار خون") || t.includes("blood_pressure")) {
        detectedVitalType = "blood_pressure";
      } else if (t.includes("مصرف مایعات") || t.includes("آب") || t.includes("water_intake")) {
        detectedVitalType = "water_intake";
      } else if (t.includes("تخلیه ادرار") || t.includes("ادرار") || t.includes("urine_output")) {
        detectedVitalType = "urine_output";
      } else if (t.includes("DVT") || t.includes("بالا بردن پا") || t.includes("dvt_timer")) {
        detectedVitalType = "dvt_timer";
      } else if (t.includes("کارکرد روده") || t.includes("اجابت مزاج")) {
        detectedVitalType = "bowel_movement";
      } else if (t.includes("ملین")) {
        detectedVitalType = "laxative";
      }

      const unusedLogItem = {
        id: `adhoc_${tl.id}`,
        scheduleId: tl.scheduleId || null,
        title: tl.taskTitle.replace("[موردی] ", ""),
        targetTime: timeStr,
        category: detectedVitalType ? "vital" : "routine",
        itemType: "routine_task",
        vitalType: detectedVitalType,
        isCompleted: tl.status === "DONE",
        completedAt: tl.completedAt.toISOString(),
        completedBy: tl.nurse?.fullName || "پرستار",
        status: tl.status || "DONE",
        notes: tl.notes || null,
        taskLogId: tl.id,
      };

      // Skipped/refused bedside logs must not inflate completion counts.
      if (tl.status === "SKIPPED" || tl.status === "REFUSED") {
        skippedSchedules.push(unusedLogItem);
      } else {
        mappedSchedules.push(unusedLogItem);
      }
    }

    // Sort all occurrences chronologically
    mappedSchedules.sort((a, b) => a.targetTime.localeCompare(b.targetTime));
    skippedSchedules.sort((a, b) => String(a.targetTime).localeCompare(String(b.targetTime)));

    // Ad-hoc tasks logged today (tasks registered via ad-hoc quick action)
    const adhocTasks = taskLogs
      .filter(
        (tl) =>
          (tl.taskTitle.startsWith("[موردی]") || !tl.scheduleId) && tl.status === "DONE"
      )
      .map((tl) => ({
        id: tl.id,
        title: tl.taskTitle.replace("[موردی] ", ""),
        completedAt: tl.completedAt,
        completedBy: tl.nurse?.fullName || "پرستار",
        status: tl.status,
        notes: tl.notes,
      }));

    // Today's summary vitals metrics
    const todayVitals = await prisma.vitalLog.findMany({
      where: {
        recordedAt: {
          gte: startOfDay,
          lte: endOfDay,
        },
      },
      select: {
        type: true,
        valueNum: true,
        recordedAt: true,
      },
    });

    const waterToday = todayVitals
      .filter((v) => v.type === "water_intake" && v.valueNum)
      .reduce((sum, v) => sum + (v.valueNum || 0), 0);

    const urineToday = todayVitals
      .filter((v) => v.type === "urine_output" && v.valueNum)
      .reduce((sum, v) => sum + (v.valueNum || 0), 0);

    const lastSugar = await prisma.vitalLog.findFirst({
      where: { type: "blood_sugar", valueNum: { not: null }, recordedAt: { lte: new Date() } },
      orderBy: { recordedAt: "desc" },
      select: { valueNum: true, recordedAt: true, mealTag: true },
    });

    const lastBowel = await prisma.vitalLog.findFirst({
      where: { type: "bowel_movement", recordedAt: { lte: new Date() } },
      orderBy: { recordedAt: "desc" },
      select: { recordedAt: true, bowelGrade: true, laxativeGiven: true },
    });

    // Only this nurse's own timer is shown, and a timer older than the 4h cap
    // is dropped instead of being reported as still running.
    const activeDvt = await prisma.activeTimer.findFirst({
      where: { nurseId: user.id, timerType: { in: DVT_TIMER_TYPES } },
      orderBy: { createdAt: "desc" },
    });

    let activeTimer = null;
    if (activeDvt) {
      const rawElapsed = Math.floor(
        (Date.now() - new Date(activeDvt.startTime).getTime()) / 1000
      );
      if (rawElapsed > MAX_DVT_SECONDS) {
        await prisma.activeTimer.deleteMany({
          where: { id: activeDvt.id, nurseId: user.id },
        });
      } else {
        activeTimer = {
          id: activeDvt.id,
          timerType: activeDvt.timerType,
          startTime: activeDvt.startTime.toISOString(),
          scheduleId: activeDvt.scheduleId,
          taskTitle: activeDvt.taskTitle,
          nurseId: activeDvt.nurseId,
          elapsedSeconds: Math.max(0, rawElapsed),
        };
      }
    }

    // Untimed purchase tasks: active medications whose stock is at or below threshold
    const activeMedsForStock = await prisma.medication.findMany({
      where: { isActive: true },
      select: {
        id: true,
        boxNumber: true,
        nameFa: true,
        dosage: true,
        unit: true,
        stockCount: true,
        lowStockThreshold: true,
      },
      orderBy: [{ stockCount: "asc" }, { nameFa: "asc" }],
    });
    const lowStockMedications = activeMedsForStock.filter(
      (m) => m.stockCount <= m.lowStockThreshold
    );

    return NextResponse.json({
      schedules: mappedSchedules,
      skippedTasks: skippedSchedules,
      adhocTasks,
      lowStockMedications,
      activeTimer,
      stats: {
        waterToday: Math.round(waterToday),
        urineToday: Math.round(urineToday),
        lastSugar,
        lastBowel,
        skippedToday: skippedSchedules.length,
      },
    });
  } catch (error) {
    console.error("Timeline error:", error);
    return NextResponse.json({ error: "Failed to load timeline" }, { status: 500 });
  }
}
