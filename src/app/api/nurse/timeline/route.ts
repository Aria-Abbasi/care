import { vitalSummary, type CardVital } from "@/lib/vitalNotes";
import { digestiveText, type DigestiveRecord } from "@/lib/digestiveNotes";
import { occurrencesForDay } from "@/lib/occurrences";
import { displayMeal } from "@/lib/mealEngine";
import { listTimers } from "@/lib/timers";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getUserFromRequest } from "@/lib/auth";
import { tehranMoment } from "@/lib/jalali";

// A completion log may only be attached to an occurrence within this window.
const MAX_MATCH_MINUTES = 90;
export async function GET(request: NextRequest) {
  try {
    const user = await getUserFromRequest(request);
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    // Single Tehran timestamp prevents split-midnight day boundary drift.
    const tehranNow = tehranMoment();
    const startOfDay = tehranNow.clone().startOf("day").toDate();
    const endOfDay = tehranNow.clone().endOf("day").toDate();

    // Fetch active schedules
    const schedules = (await prisma.schedule.findMany({
      where: { isActive: true },
      include: {
        medication: {
          select: {
            isActive: true, boxNumber: true,
            instructions: true,
            timeConstraints: true,
            stockCount: true,
            doctorOrderNotes: true,
          },
        },
        prescription: {
          select: {
            isActive: true, medicationId: true, doctorName: true,
            notes: true,
          },
        },
      },
      orderBy: { targetTime: "asc" },
    })).filter(s => (!s.medicationId || s.medication?.isActive) && (!s.prescription || (s.prescription.isActive && s.prescription.medicationId === s.medicationId)));

    // Fetch meal reference slots for dynamic meal-relative timings
    const mealSlots = await prisma.mealTimeSlot.findMany({
      where: { isActive: true },
    });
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

    const [linkedVitals, photos, starters] = await Promise.all([
      // Match historical notes only by the explicit task link and actor, never by time or title.
      prisma.$queryRaw<(DigestiveRecord & CardVital & {taskId: string})[]>`
        SELECT t.id AS taskId, v.type, v.bowelGrade, v.laxativeGiven, v.extraData, v.valueText, v.valueNum, v.systolic, v.diastolic, v.mealTag
        FROM VitalLog v JOIN TaskLog t ON t.nurseId = v.nurseId AND t.id =
          CASE WHEN json_valid(v.extraData) THEN json_extract(v.extraData, '$.taskLogId') END
        WHERE t.completedAt BETWEEN ${startOfDay} AND ${endOfDay}
        GROUP BY t.id HAVING count(*) = 1`,
      prisma.clinicalNote.findMany({
        where: { taskLogId: { in: taskLogs.map(log => log.id) }, deletedAt: null, photoUrl: { not: null } },
        select: { taskLogId: true, photoUrl: true, noteText: true, timerId: true },
      }),
      prisma.user.findMany({
        where: { id: { in: taskLogs.flatMap(log => log.startedById ? [log.startedById] : []) } },
        select: { id: true, fullName: true },
      }),
    ]);
    const vitalById = new Map(linkedVitals.map(v => [v.taskId, v]));
    const photosById = new Map(photos.map(p => [p.taskLogId, p]));
    const cardNotes = (log: typeof taskLogs[number] | null) => {
      const vital = log && vitalById.get(log.id);
      const digestive = vital && (vital.type === "bowel_movement" || vital.type === "laxative");
      const text = vital && (digestive ? digestiveText(vital, undefined, log?.notes) : vitalSummary(vital, log?.notes));
      const photo = log && photosById.get(log.id);
      return {
        notes: text?.summary ?? log?.notes ?? null,
        digestiveNote: digestive ? text?.note : undefined,
        vitalNote: vital && !digestive && vital.type !== "dvt_timer" ? text?.note : undefined,
        measurement: vital ? { type: vital.type, valueNum: vital.valueNum, systolic: vital.systolic, diastolic: vital.diastolic } : null,
        startPhotoNote: log?.timerId && photo?.timerId === log.timerId
          ? photo.noteText.replace(/^تصویر پای (?:چپ|راست) پیش از شروع مراقبت DVT(?:\r?\n|$)/, "").trim() : null,
        emergencyReason: log?.emergencyReason ?? null,
        isRestock: Boolean(log?.restockHistoryId),
      };
    };
    const names = new Map(starters.map(user => [user.id, user.fullName]));
    const details = (log: typeof taskLogs[number] | null) => ({
      ...cardNotes(log),
      photoUrl: photosById.get(log?.id ?? "")?.photoUrl ?? null,
      starterName: names.get(log?.startedById ?? "") ?? null,
      legSide: log?.legSide ?? null,
      durationSeconds: log?.durationSeconds ?? null,
      startedAt: log?.startedAt ? log.startedAt.toISOString() : null,
      timerId: log?.timerId ?? null,
      recoveredAt: log?.recoveredAt ? log.recoveredAt.toISOString() : null,
      recoveryReason: log?.recoveryReason ?? null,
    });

    // Compute today's scheduled occurrences based on interval and date range
    const activeTimers = await listTimers();
    const mappedSchedules: any[] = [];
    const skippedSchedules: any[] = [];
    const usedLogIds = new Set<string>();

    for (const s of schedules) {
      const unit = s.intervalUnit || "DAYS";
      const meal = displayMeal(s, mealSlots);
      const mealRelativeLabel = meal?.label ?? null;
      const validOccurrences = occurrencesForDay(s, meal?.targetTime ?? s.targetTime, tehranNow.toDate());

      const isDvtSchedule =
        s.vitalType === "dvt_care" ||
        s.vitalType === "dvt_timer" ||
        s.category === "dvt_care" ||
        s.itemType === "dvt_care";
      const expandBothLegs = isDvtSchedule && s.legSide === "both";

      // Match each log to the *nearest* occurrence (max 90 minutes apart)
      // instead of first-log-to-first-occurrence, so out-of-order completions
      // on 6/8/12-hour schedules line up with the right slot.
      // When a DVT schedule targets "both" legs, create independent right and left
      // slots per occurrence so completing one leg never hides or blocks the other.
      const occurrenceEntries: Array<{
        timeStr: string;
        legSlot: "right" | "left" | null;
        index: number;
        dateMs: number;
        matchedLog: any;
      }> = [];
      for (const timeStr of validOccurrences) {
        const [occH, occM] = timeStr.split(":").map(Number);
        const occurrenceDate = tehranNow
          .clone()
          .hour(occH || 0)
          .minute(occM || 0)
          .second(0)
          .millisecond(0)
          .toDate();
        const slots: Array<"right" | "left" | null> = expandBothLegs ? ["right", "left"] : [null];
        for (const legSlot of slots) {
          occurrenceEntries.push({
            timeStr,
            legSlot,
            index: occurrenceEntries.length,
            dateMs: occurrenceDate.getTime(),
            matchedLog: null,
          });
        }
      }

      if (occurrenceEntries.length > 0) {
        const availableLogs = taskLogs.filter(
          (tl) => tl.scheduleId === s.id && !usedLogIds.has(tl.id) && (!tl.startedAt || tl.startedAt >= startOfDay)
        );
        const matchedOccurrences = new Set<number>();
        const matchedLogsInSchedule = new Set<string>();

        const matchesLeg = (tl: typeof taskLogs[number], legSlot: "right" | "left" | null) => {
          if (!legSlot) return true;
          const logLeg = tl.legSide;
          return logLeg === legSlot;
        };

        // Exact-slot pass (runs BEFORE the proximity pairs): a log that names the
        // occurrence it belongs to closes exactly that slot, no matter how far
        // from its scheduled time the nurse tapped it (applies to medications,
        // vitals, notes, DVT, and routines).
        const exactMatchedLogIds = new Set<string>();
        for (const occ of occurrenceEntries) {
          if (matchedOccurrences.has(occ.index)) continue;
          const exactLog = availableLogs.find(
            (tl) =>
              (tl.occurrenceTime === occ.timeStr || unit !== "HOURS") &&
              matchesLeg(tl, occ.legSlot) &&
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
            if (log.occurrenceTime) continue;
            if (!matchesLeg(log, occ.legSlot)) continue;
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
        const activeTimer = !matchedLog && isDvtSchedule && activeTimers.find(timer =>
          timer.scheduleId === s.id &&
          new Date(timer.startTime) >= startOfDay &&
          new Date(timer.startTime) <= endOfDay &&
          (!occ.legSlot || timer.legSide === occ.legSlot) &&
          (unit !== "HOURS" || timer.occurrenceTime === occ.timeStr)
        );
        const recordedTarget = matchedLog?.occurrenceTime || (activeTimer && activeTimer.occurrenceTime);
        const targetTime = recordedTarget || occ.timeStr;
        const baseId = validOccurrences.length > 1 ? `${s.id}_${occ.timeStr.replace(":", "")}` : s.id;
        const itemId = occ.legSlot ? `${baseId}_${occ.legSlot}` : baseId;
        const baseItem = {
          id: itemId,
          scheduleId: s.id,
          title: matchedLog?.taskTitle || (activeTimer && activeTimer.taskTitle) ||
            (occ.legSlot ? `${s.title} (${occ.legSlot === "left" ? "پای چپ" : "پای راست"})` : s.title),
          targetTime,
          category: s.category,
          itemType: s.itemType,
          mealRelation: s.mealRelation,
          medication: s.medication,
          prescription: s.prescription,
          requiresNote: s.requiresNote || false,
          vitalType: s.vitalType || null,
          targetLegSide: occ.legSlot || s.legSide || null,
          ...details(matchedLog),
          rulesJson: meal?.rulesJson ?? s.rulesJson,
          mealRelativeLabel: targetTime === occ.timeStr ? mealRelativeLabel : null,
          completedAt: matchedLog?.completedAt || null,
          completedBy: matchedLog?.nurse?.fullName || null,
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
        hourCycle: "h23",
      }).formatToParts(d);
      const h = timeParts.find((p) => p.type === "hour")?.value || "00";
      const m = timeParts.find((p) => p.type === "minute")?.value || "00";
      const timeStr = `${h}:${m}`;

      // Detect vitalType for adhoc / bedside quick tasks (use explicit DVT fields before title heuristics)
      let detectedVitalType: string | null = vitalById.get(tl.id)?.type ?? null;
      const t = tl.taskTitle;
      if (detectedVitalType) { /* Prefer the explicitly linked measurement. */ } else if (tl.timerId || tl.legSide || tl.durationSeconds != null || t.includes("DVT") || t.includes("بالا بردن پا") || t.includes("dvt_timer")) {
        detectedVitalType = "dvt_timer";
      } else if (t.includes("قند خون") || t.includes("blood_sugar")) {
        detectedVitalType = "blood_sugar";
      } else if (t.includes("فشار خون") || t.includes("blood_pressure")) {
        detectedVitalType = "blood_pressure";
      } else if (t.includes("مصرف مایعات") || t.includes("آب") || t.includes("water_intake")) {
        detectedVitalType = "water_intake";
      } else if (t.includes("تخلیه ادرار") || t.includes("ادرار") || t.includes("urine_output")) {
        detectedVitalType = "urine_output";
      } else if (t.includes("کارکرد روده") || t.includes("اجابت مزاج")) {
        detectedVitalType = "bowel_movement";
      } else if (t.includes("ملین")) {
        detectedVitalType = "laxative";
      }

      const unusedLogItem = {
        ...details(tl),
        id: `adhoc_${tl.id}`,
        scheduleId: tl.scheduleId || null,
        occurrenceTime: tl.occurrenceTime || null,
        title: tl.taskTitle.replace("[موردی] ", ""),
        targetTime: tl.occurrenceTime || timeStr,
        category: detectedVitalType ? "vital" : "routine",
        itemType: "routine_task",
        vitalType: detectedVitalType,
        isCompleted: tl.status === "DONE",
        completedAt: tl.completedAt.toISOString(),
        completedBy: tl.nurse?.fullName || "پرستار",
        status: tl.status || "DONE",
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
        notes: cardNotes(tl).notes,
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
      activeTimer: activeTimers[0] ?? null,
      activeTimers,
      stats: {
        waterCount: todayVitals.filter(v => v.type === "water_intake" && v.valueNum != null).length,
        urineCount: todayVitals.filter(v => v.type === "urine_output" && v.valueNum != null).length,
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
