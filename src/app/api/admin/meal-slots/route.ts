import { assertMealChanges, MealTimingError, syncMeal, mealDependencies } from "@/lib/mealEngine";
import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getUserFromRequest } from "@/lib/auth";

const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

function toTrimmedString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function toValidTime(value: unknown): string | null {
  const trimmed = toTrimmedString(value);
  if (!trimmed || !TIME_PATTERN.test(trimmed)) return null;
  return trimmed;
}

function toOrder(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) ? value : undefined;
}

function statusFromPrismaError(error: unknown): { status: number; error: string } | null {
  if (error instanceof MealTimingError) return { error: error.message, status: error.status };
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code === "P2025") {
      return { status: 404, error: "وعده غذایی مورد نظر یافت نشد" };
    }
    if (error.code === "P2034") return { status: 409, error: "وعده هم‌زمان تغییر کرده است. فهرست را به‌روز کنید" };
    if (error.code === "P2002") {
      return { status: 400, error: "وعده‌ای با این شناسه از قبل وجود دارد" };
    }
  }
  return null;
}

async function readJsonBody(request: NextRequest): Promise<Record<string, unknown> | null> {
  try {
    const body = await request.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) return null;
    return body as Record<string, unknown>;
  } catch {
    return null;
  }
}

export async function GET(request: NextRequest) {
  try {
    const user = await getUserFromRequest(request);
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const slots = await prisma.mealTimeSlot.findMany({
      orderBy: { order: "asc" },
    });

    const dependencies = user.role === "ADMIN" ? await mealDependencies(prisma) : null;
    return NextResponse.json({ slots: slots.map(slot => {
      const rows = dependencies?.get(slot.name.toLowerCase()) || [];
      return { ...slot, dependencyCount: rows.length,
        dependencies: rows.map(({id, title, isActive, targetTime}) => ({id, title, isActive, targetTime})) };
    }) });
  } catch (error) {
    console.error("Meal slots GET error:", error);
    return NextResponse.json({ error: "Failed to load meal slots" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const user = await getUserFromRequest(request);
    if (!user) {
      return NextResponse.json({ error: "برای این عملیات باید وارد شوید" }, { status: 401 });
    }
    if (user.role !== "ADMIN") {
      return NextResponse.json({ error: "فقط مدیر سیستم مجاز به تغییر وعده‌های غذایی است" }, { status: 403 });
    }

    const body = await readJsonBody(request);
    if (!body) {
      return NextResponse.json({ error: "داده‌های ارسالی نامعتبر است" }, { status: 400 });
    }

    const labelFa = toTrimmedString(body.labelFa);
    if (!labelFa) {
      return NextResponse.json({ error: "عنوان وعده غذایی نمی‌تواند خالی باشد" }, { status: 400 });
    }

    const defaultTime = toValidTime(body.defaultTime);
    if (!defaultTime) {
      return NextResponse.json({ error: "ساعت وعده باید در قالب HH:MM وارد شود (مثلاً 12:30)" }, { status: 400 });
    }

    let slotName: string;
    if (body.name === undefined || body.name === null || body.name === "") {
      slotName = `SLOT_${Date.now()}_${Math.random().toString(36).substring(2, 6).toUpperCase()}`;
    } else {
      const providedName = toTrimmedString(body.name);
      if (!providedName) {
        return NextResponse.json({ error: "شناسه وعده غذایی نامعتبر است" }, { status: 400 });
      }
      slotName = providedName;
    }

    const order = toOrder(body.order) ?? 0;
    const isActive = typeof body.isActive === "boolean" ? body.isActive : true;

    const slot = await prisma.$transaction(async tx => {
      const existing = await tx.mealTimeSlot.findMany({ select: { name: true } });
      if (existing.some(row => row.name !== slotName && row.name.toLowerCase() === slotName.toLowerCase()))
        throw new MealTimingError("شناسه وعده تکراری است.");
      const row = await tx.mealTimeSlot.upsert({
        where: { name: slotName },
        update: { labelFa, defaultTime, order, isActive },
        create: { name: slotName, labelFa, defaultTime, order, isActive },
      });
      await syncMeal(tx, row);
      return row;
    });

    return NextResponse.json({ slot });
  } catch (error) {
    const mapped = statusFromPrismaError(error);
    if (mapped) {
      return NextResponse.json({ error: mapped.error }, { status: mapped.status });
    }
    console.error("Meal slots POST error:", error);
    return NextResponse.json({ error: "خطا در ذخیره وعده غذایی" }, { status: 500 });
  }
}

export async function PUT(request: NextRequest) {
  try {
    const user = await getUserFromRequest(request);
    if (!user) {
      return NextResponse.json({ error: "برای این عملیات باید وارد شوید" }, { status: 401 });
    }
    if (user.role !== "ADMIN") {
      return NextResponse.json({ error: "فقط مدیر سیستم مجاز به تغییر وعده‌های غذایی است" }, { status: 403 });
    }

    const body = await readJsonBody(request);
    if (!body) {
      return NextResponse.json({ error: "داده‌های ارسالی نامعتبر است" }, { status: 400 });
    }

    // Support bulk update of array of slots (including new ones)
    if (Array.isArray(body.slots)) {
      const result = await prisma.$transaction(async (tx) => {
        const changed = new Set<string>();
        const known = await tx.mealTimeSlot.findMany();
        const names = new Set(known.map(row => row.name.toLowerCase()));
        const seen = new Set<string>();
        for (const raw of body.slots as unknown[]) {
          if (!raw || typeof raw !== "object" || Array.isArray(raw))
            throw new MealTimingError("یکی از وعده‌های ارسالی نامعتبر است.");
          const item = raw as Record<string, unknown>;
          const id = toTrimmedString(item.id);
          const labelFa = toTrimmedString(item.labelFa);
          const defaultTime = toValidTime(item.defaultTime);
          if (!labelFa || !defaultTime) throw new MealTimingError("عنوان و ساعت معتبر برای همه وعده‌ها الزامی است.");
          if ((item.order !== undefined && toOrder(item.order) === undefined) ||
            (item.isActive !== undefined && typeof item.isActive !== "boolean"))
            throw new MealTimingError("ترتیب یا وضعیت وعده نامعتبر است.");
          const fields = { labelFa, defaultTime, order: toOrder(item.order),
            isActive: typeof item.isActive === "boolean" ? item.isActive : undefined };
          if (id) {
            if (seen.has(id)) throw new MealTimingError("وعده تکراری است.");
            seen.add(id);
            const before = known.find(row => row.id === id);
            const updated = await tx.mealTimeSlot.update({ where: { id }, data: fields });
            if (before?.labelFa !== updated.labelFa || before.defaultTime !== updated.defaultTime || before.isActive !== updated.isActive)
              await syncMeal(tx, updated, "update", changed);
          } else {
            const name = toTrimmedString(item.name) ?? `SLOT_${crypto.randomUUID()}`;
            if (names.has(name.toLowerCase())) throw new MealTimingError("شناسه وعده تکراری است.");
            names.add(name.toLowerCase());
            await tx.mealTimeSlot.create({ data: { name, ...fields } });
          }
        }
        await assertMealChanges(tx, changed);
        return tx.mealTimeSlot.findMany({ orderBy: { order: "asc" } });
      });
      return NextResponse.json({ slots: result, errors: [] });
    }

    // Single update
    const id = toTrimmedString(body.id);
    if (!id) {
      return NextResponse.json({ error: "شناسه وعده غذایی الزامی است" }, { status: 400 });
    }

    const data: Prisma.MealTimeSlotUpdateInput = {};

    if (body.labelFa !== undefined) {
      const labelFa = toTrimmedString(body.labelFa);
      if (!labelFa) {
        return NextResponse.json({ error: "عنوان وعده غذایی نمی‌تواند خالی باشد" }, { status: 400 });
      }
      data.labelFa = labelFa;
    }

    if (body.defaultTime !== undefined) {
      const defaultTime = toValidTime(body.defaultTime);
      if (!defaultTime) {
        return NextResponse.json({ error: "ساعت وعده باید در قالب HH:MM وارد شود" }, { status: 400 });
      }
      data.defaultTime = defaultTime;
    }

    if (body.order !== undefined) {
      const order = toOrder(body.order);
      if (order === undefined) {
        return NextResponse.json({ error: "ترتیب نمایش باید یک عدد صحیح باشد" }, { status: 400 });
      }
      data.order = order;
    }

    if (typeof body.isActive === "boolean") {
      data.isActive = body.isActive;
    }

    if (Object.keys(data).length === 0) {
      return NextResponse.json({ error: "داده‌ای برای ویرایش ارسال نشده است" }, { status: 400 });
    }

    const slot = await prisma.$transaction(async tx => {
      const row = await tx.mealTimeSlot.update({ where: { id }, data });
      await syncMeal(tx, row);
      return row;
    });

    return NextResponse.json({ slot });
  } catch (error) {
    const mapped = statusFromPrismaError(error);
    if (mapped) {
      return NextResponse.json({ error: mapped.error }, { status: mapped.status });
    }
    console.error("Meal slots PUT error:", error);
    return NextResponse.json({ error: "خطا در ویرایش وعده غذایی" }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const user = await getUserFromRequest(request);
    if (!user) {
      return NextResponse.json({ error: "برای این عملیات باید وارد شوید" }, { status: 401 });
    }
    if (user.role !== "ADMIN") {
      return NextResponse.json({ error: "فقط مدیر سیستم مجاز به حذف وعده‌های غذایی است" }, { status: 403 });
    }

    const { searchParams } = new URL(request.url);
    const id = searchParams.get("id")?.trim();
    if (!id) {
      return NextResponse.json({ error: "شناسه وعده غذایی الزامی است" }, { status: 400 });
    }

    const replacementId = searchParams.get("replacementId")?.trim();
    const detach = searchParams.get("detach") === "true";
    if (replacementId && (replacementId === id || detach))
      throw new MealTimingError("وعده جایگزین نامعتبر است.");
    const affected = await prisma.$transaction(async tx => {
      const slot = await tx.mealTimeSlot.findUniqueOrThrow({ where: { id } });
      const replacement = replacementId ? await tx.mealTimeSlot.findUniqueOrThrow({ where: { id: replacementId } }) : null;
      if (replacement && !replacement.isActive) throw new MealTimingError("وعده جایگزین غیرفعال است.");
      const count = await syncMeal(tx, slot, replacement ?? (detach ? "detach" : "delete"));
      await tx.mealTimeSlot.delete({ where: { id } });
      return count;
    });

    return NextResponse.json({ success: true, affected });
  } catch (error) {
    const mapped = statusFromPrismaError(error);
    if (mapped) {
      return NextResponse.json({ error: mapped.error }, { status: mapped.status });
    }
    console.error("Meal slots DELETE error:", error);
    return NextResponse.json({ error: "خطا در حذف وعده غذایی" }, { status: 500 });
  }
}
