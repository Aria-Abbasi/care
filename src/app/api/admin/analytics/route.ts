import { digestiveText, isDigestive } from "@/lib/digestiveNotes";
import { vitalMetadata, vitalSummary } from "@/lib/vitalNotes";
import { NextRequest, NextResponse } from "next/server";
import { timerHistory } from "@/lib/photoHistory";
import { prisma } from "@/lib/prisma";
import { getUserFromRequest } from "@/lib/auth";
import { buildDvtSummary, resolveTehranDateRange } from "@/lib/dvt";
import { formatJalaliDate, formatJalaliDateTime, toPersianDigits, tehranMoment } from "@/lib/jalali";

export async function GET(request: NextRequest) {
  try {
    const user = await getUserFromRequest(request);
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    if (user.role !== "ADMIN" && user.role !== "VIEWER") {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const { searchParams } = new URL(request.url);
    const rawRange = searchParams.get("range");
    const fromParam = searchParams.get("from");
    const toParam = searchParams.get("to");

    const rangeSpec = resolveTehranDateRange(rawRange, fromParam, toParam, "7d");
    const range = rangeSpec.range;
    const report = searchParams.get("report") === "1";
    const now = new Date();
    const startDate = rangeSpec.startDate;
    const endDate = rangeSpec.endDate;

    // 1. KPI: Last Bowel Movement & Hours Elapsed
    const lastBowel = await prisma.vitalLog.findFirst({
      where: {
        type: "bowel_movement",
        recordedAt: { lte: now },
      },
      orderBy: { recordedAt: "desc" },
      select: { recordedAt: true, bowelGrade: true, laxativeGiven: true, valueText: true },
    });

    let hoursSinceLastBowel = 0;
    if (lastBowel) {
      hoursSinceLastBowel = Math.max(
        0,
        Math.round((now.getTime() - new Date(lastBowel.recordedAt).getTime()) / (1000 * 60 * 60))
      );
    }

    // 2. Vitals in selected timeframe + canonical DVT summary
    const [vitals, dvtSummary] = await Promise.all([
      prisma.vitalLog.findMany({
        where: {
          recordedAt: {
            gte: startDate,
            lte: endDate,
          },
        },
        orderBy: { recordedAt: "asc" },
      }),
      buildDvtSummary({ range: rawRange || range, from: fromParam, to: toParam }),
    ]);

    // 3. Fluid Balance Chart
    let fluidBalanceChart: Array<{ date: string; jalaliDate: string; intake: number; output: number }> = [];

    if (range === "today" || range === "yesterday") {
      // Group by 2-hour intervals for single-day presets
      const hourlyMap: { [slot: string]: { date: string; jalaliDate: string; intake: number; output: number } } = {};
      const slots = ["06:00", "08:00", "10:00", "12:00", "14:00", "16:00", "18:00", "20:00", "22:00"];
      slots.forEach((s) => {
        hourlyMap[s] = { date: s, jalaliDate: toPersianDigits(s), intake: 0, output: 0 };
      });

      vitals.forEach((v) => {
        const timeStr = tehranMoment(v.recordedAt).locale("en").format("HH:mm");
        const hour = parseInt(timeStr.slice(0, 2), 10);
        let nearestSlot = "06:00";
        if (hour >= 21) nearestSlot = "22:00";
        else if (hour >= 19) nearestSlot = "20:00";
        else if (hour >= 17) nearestSlot = "18:00";
        else if (hour >= 15) nearestSlot = "16:00";
        else if (hour >= 13) nearestSlot = "14:00";
        else if (hour >= 11) nearestSlot = "12:00";
        else if (hour >= 9) nearestSlot = "10:00";
        else if (hour >= 7) nearestSlot = "08:00";

        if (v.type === "water_intake" && v.valueNum) {
          hourlyMap[nearestSlot].intake += Math.round(v.valueNum);
        } else if (v.type === "urine_output" && v.valueNum) {
          hourlyMap[nearestSlot].output += Math.round(v.valueNum);
        }
      });
      fluidBalanceChart = Object.values(hourlyMap);
    } else {
      // Group by day for 7d, 30d, all, custom
      const dayMap: { [day: string]: { date: string; jalaliDate: string; intake: number; output: number } } = {};
      vitals.forEach((v) => {
        const dayKey = tehranMoment(v.recordedAt).locale("en").format("YYYY-MM-DD");
        if (!dayMap[dayKey]) {
          const jDate = tehranMoment(v.recordedAt).locale("fa").format("jMM/jDD");
          dayMap[dayKey] = { date: dayKey, jalaliDate: toPersianDigits(jDate), intake: 0, output: 0 };
        }
        if (v.type === "water_intake" && v.valueNum) {
          dayMap[dayKey].intake += Math.round(v.valueNum);
        } else if (v.type === "urine_output" && v.valueNum) {
          dayMap[dayKey].output += Math.round(v.valueNum);
        }
      });
      fluidBalanceChart = Object.values(dayMap).sort((a, b) => a.date.localeCompare(b.date));
      if (range === "all" && fluidBalanceChart.length > 30) {
        // Take latest 30 points for readability
        fluidBalanceChart = fluidBalanceChart.slice(-30);
      }
    }

    // 4. Blood Glucose Series in timeframe
    const glucoseLogs = vitals.filter((v) => v.type === "blood_sugar" && v.valueNum);
    const glucoseChart = glucoseLogs.map((g) => ({
      id: g.id,
      date: g.recordedAt.toISOString(),
      jalaliTime: toPersianDigits(
        tehranMoment(g.recordedAt)
          .locale("fa")
          .format(range === "today" || range === "yesterday" ? "HH:mm" : "jMM/jDD HH:mm")
      ),
      value: g.valueNum,
      mealTag: g.mealTag || "random",
      isSpike: (g.valueNum || 0) > 180,
      isHypo: (g.valueNum || 0) < 70,
    }));

    const glucoseAvg = glucoseLogs.length > 0
      ? Math.round(glucoseLogs.reduce((s, g) => s + (g.valueNum || 0), 0) / glucoseLogs.length)
      : 0;
    const glucoseSpikesCount = glucoseLogs.filter((g) => (g.valueNum || 0) > 180).length;
    const glucoseHypoCount = glucoseLogs.filter((g) => (g.valueNum || 0) < 70).length;

    // 5. DVT & Leg Elevation Stats in timeframe (canonical DvtSession-backed with per-leg fields)
    const dvtChart = dvtSummary.dailyChart.map((day) => ({
      dateIso: day.dateIso,
      jalaliDate: day.jalaliDate,
      totalMinutes: day.combinedMinutes,
      rightMinutes: day.rightMinutes,
      leftMinutes: day.leftMinutes,
      unknownMinutes: day.unknownMinutes,
      combinedMinutes: day.combinedMinutes,
      uniqueMinutes: day.uniqueMinutes,
      rightSeconds: day.rightSeconds,
      leftSeconds: day.leftSeconds,
      unknownSeconds: day.unknownSeconds,
      rightCount: day.rightCount,
      leftCount: day.leftCount,
      unknownCount: day.unknownCount,
      totalCount: day.totalCount,
    }));

    // DVT Circumference measurements
    const dvtMeasurements = vitals
      .filter((v) => v.type === "dvt_measurement" && v.valueNum)
      .map((m) => {
        let extra: { legSide?: string; site?: string; notes?: string } = {};
        if (m.extraData) {
          try {
            const parsed = JSON.parse(m.extraData);
            if (parsed && typeof parsed === "object") extra = parsed;
          } catch {
            // ignore malformed extraData
          }
        }
        return {
          id: m.id,
          date: m.recordedAt.toISOString(),
          jalaliDate: formatJalaliDate(m.recordedAt),
          jalaliDateTime: formatJalaliDateTime(m.recordedAt),
          value: m.valueNum,
          desc: m.valueText,
          legSide: extra.legSide ?? null,
          site: extra.site ?? "calf",
          notes: extra.notes ?? null,
        };
      });

    // 6. Comparative Clinical Photos
    const clinicalPhotos = await prisma.clinicalNote.findMany({
      where: {
        photoUrl: { not: null },
        deletedAt: null,
        createdAt: { gte: report ? startDate : undefined, lte: endDate },
      },
      orderBy: { createdAt: "desc" },
      take: report ? undefined : 8,
      select: {
        id: true,
        category: true,
        legSide: true,
        timerId: true,
        noteText: true,
        photoUrl: true,
        createdAt: true,
      },
    });

    const events = await timerHistory(report
      ? { createdAt: { gte: startDate, lte: endDate } }
      : { timerId: { in: clinicalPhotos.flatMap(n => n.timerId ? [n.timerId] : []) } });
    const byTimer = new Map(events.slice().reverse().map(e => [e.timerId, e]));
    const photos = report ? await prisma.clinicalNote.findMany({
      where: { timerId: { in: events.map(e => e.timerId) }, deletedAt: null },
      select: { timerId: true, photoUrl: true },
    }) : [];
    const urls = new Map(photos.map(n => [n.timerId, n.photoUrl]));
    const timerEvents = report ? events.map(e => ({
      ...e,
      photoUrl: urls.get(e.timerId) ?? null,
    })) : undefined;

    // Link only exact task IDs and matching actors, never infer historical links.
    const taskLogs = await prisma.taskLog.findMany({
      where: { completedAt: { gte: startDate, lte: endDate } },
      orderBy: [{ completedAt: "desc" }, { id: "asc" }],
      include: { nurse: { select: { fullName: true } } },
    });
    const tasksById = new Map(taskLogs.map(task => [task.id, task]));
    const vitalByTask = new Map<string, (typeof vitals)[number] | null>();
    for (const vital of vitals) {
      const id = vitalMetadata(vital).taskLogId;
      if (typeof id !== "string" || tasksById.get(id)?.nurseId !== vital.nurseId) continue;
      vitalByTask.set(id, vitalByTask.has(id) ? null : vital);
    }
    const activityLogs = report ? taskLogs.map(task => {
      const vital = vitalByTask.get(task.id);
      return { id: task.id, title: task.taskTitle, date: task.completedAt,
        status: task.status, nurse: task.nurse.fullName,
        notes: vital ? (isDigestive(vital.type) ? digestiveText(vital, undefined, task.notes).summary : vitalSummary(vital, task.notes).summary) : task.notes };
    }) : undefined;
    // 7. Laxative timeline & bowel reactions
    const bowelTimeline = vitals
      .filter((v) => v.type === "bowel_movement" || v.type === "laxative")
      .map((b) => {
        const id = vitalMetadata(b).taskLogId;
        const task = typeof id === "string" && vitalByTask.get(id)?.id === b.id ? tasksById.get(id) : undefined;
        return {
        id: b.id,
        type: b.type,
        date: b.recordedAt.toISOString(),
        jalaliDateTime: formatJalaliDateTime(b.recordedAt),
        text: digestiveText(b, undefined, task?.notes).summary,
        grade: b.bowelGrade,
        laxative: b.laxativeGiven,
      }; });

    // 8. Period Totals
    const totalIntake = vitals
      .filter((v) => v.type === "water_intake" && v.valueNum)
      .reduce((sum, v) => sum + (v.valueNum || 0), 0);

    const totalOutput = vitals
      .filter((v) => v.type === "urine_output" && v.valueNum)
      .reduce((sum, v) => sum + (v.valueNum || 0), 0);

    const retentionRisk = totalIntake > 1000 && totalOutput < totalIntake * 0.45;

    // 9. Medication Purchases / Restock Logs for Reports
    // Exclude negative stock adjustments (both new STOCK_ADJUSTED entries and
    // any legacy RESTOCKED entries whose detailsJson.amount is negative).
    const purchases = await prisma.medicationHistory.findMany({
      where: {
        actionType: "RESTOCKED",
        createdAt: { gte: startDate, lte: endDate },
      },
      orderBy: { createdAt: "desc" },
    });

    const medicationPurchases = purchases
      .map((p) => {
        let details: any = null;
        try {
          if (p.detailsJson) details = JSON.parse(p.detailsJson);
        } catch {}
        const rawAmount = details?.amount;
        const parsedAmount =
          rawAmount !== undefined && rawAmount !== null && rawAmount !== ""
            ? Number(rawAmount)
            : null;
        if (parsedAmount !== null && Number.isFinite(parsedAmount) && parsedAmount < 0) {
          return null;
        }
        return {
          id: p.id,
          medicationName: p.medicationName,
          description: p.description,
          doctorName: p.doctorName || details?.doctorName || null,
          pharmacy: details?.pharmacy || null,
          purchaseDate: details?.date || null,
          amount: parsedAmount ?? null,
          notes: details?.notes || null,
          performedBy: p.performedBy,
          createdAt: p.createdAt.toISOString(),
        };
      })
      .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
      ;

    const medicationHistory = report ? await prisma.medicationHistory.findMany({
      where: { createdAt: { gte: startDate, lte: endDate } }, orderBy: { createdAt: "desc" },
      select: { id: true, actionType: true, medicationName: true, description: true, createdAt: true, doctorName: true },
    }) : undefined;
    return NextResponse.json({
      activityLogs,
      medicationHistory,
      range,
      fromIso: rangeSpec.fromIso,
      toIso: rangeSpec.toIso,
      kpi: {
        hoursSinceLastBowel,
        lastBowelDate: lastBowel?.recordedAt,
        lastBowelGrade: lastBowel?.bowelGrade,
        bowelAlert: hoursSinceLastBowel > 36,
        intakeCount: vitals.filter(v => v.type === "water_intake" && v.valueNum != null).length,
        outputCount: vitals.filter(v => v.type === "urine_output" && v.valueNum != null).length,
        todayIntake: Math.round(totalIntake),
        todayOutput: Math.round(totalOutput),
        retentionRisk,
        glucoseAvg,
        glucoseSpikesCount,
        glucoseHypoCount,
        totalDvtMinutes: dvtSummary.combined.minutes,
        uniqueDvtMinutes: dvtSummary.uniquePatientMinutes,
      },
      fluidBalanceChart,
      glucoseChart,
      dvtChart,
      dvtSummary,
      dvtMeasurements,
      bowelTimeline,
      timerEvents,
      clinicalPhotos: clinicalPhotos.map(n => ({
        ...n,
        execution: n.timerId ? byTimer.get(n.timerId) : null,
      })),
      medicationPurchases,
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    console.error("Analytics API error:", error);
    return NextResponse.json({ error: "Failed to load analytics" }, { status: 500 });
  }
}
