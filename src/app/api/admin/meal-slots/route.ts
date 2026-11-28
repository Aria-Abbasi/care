import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getUserFromRequest } from "@/lib/auth";

const DEFAULT_MEAL_SLOTS = [
  { name: "BREAKFAST", labelFa: "ناشتا / صبحانه", defaultTime: "07:00", order: 1 },
  { name: "MORNING_SNACK", labelFa: "میان‌وعده صبح", defaultTime: "10:00", order: 2 },
  { name: "LUNCH", labelFa: "ناهار", defaultTime: "12:30", order: 3 },
  { name: "AFTERNOON_SNACK", labelFa: "میان‌وعده عصر", defaultTime: "16:00", order: 4 },
  { name: "DINNER", labelFa: "شام", defaultTime: "19:00", order: 5 },
  { name: "BEDTIME", labelFa: "قبل خواب", defaultTime: "20:00", order: 6 },
];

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
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code === "P2025") {
      return { status: 404, error: "وعده غذایی مورد نظر یافت نشد" };
    }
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

    let slots = await prisma.mealTimeSlot.findMany({
      orderBy: { order: "asc" },
    });

    if (slots.length === 0) {
      // Auto-seed default meal slots
      for (const item of DEFAULT_MEAL_SLOTS) {
        await prisma.mealTimeSlot.upsert({
          where: { name: item.name },
          update: {},
          create: {
            name: item.name,
            labelFa: item.labelFa,
            defaultTime: item.defaultTime,
            order: item.order,
            isActive: true,
          },
        });
      }
      slots = await prisma.mealTimeSlot.findMany({
        orderBy: { order: "asc" },
      });
    }

    return NextResponse.json({ slots });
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

    const slot = await prisma.mealTimeSlot.upsert({
      where: { name: slotName },
      update: {
        labelFa,
        defaultTime,
        order,
        isActive,
      },
      create: {
        name: slotName,
        labelFa,
        defaultTime,
        order,
        isActive,
      },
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
        const errors: { id?: string; status: number; error: string }[] = [];

        for (const rawItem of body.slots as unknown[]) {
          if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) {
            errors.push({ status: 400, error: "یکی از وعده‌های ارسالی نامعتبر است" });
            continue;
          }

          const item = rawItem as Record<string, unknown>;
          const itemId = toTrimmedString(item.id) ?? undefined;
          const labelFa = toTrimmedString(item.labelFa);
          const defaultTime = toValidTime(item.defaultTime);

          try {
            if (itemId) {
              if (!labelFa) {
                errors.push({ id: itemId, status: 400, error: "عنوان وعده غذایی نمی‌تواند خالی باشد" });
                continue;
              }
              if (!defaultTime) {
                errors.push({ id: itemId, status: 400, error: "ساعت وعده باید در قالب HH:MM وارد شود" });
                continue;
              }
              await tx.mealTimeSlot.update({
                where: { id: itemId },
                data: {
                  labelFa,
                  defaultTime,
                  order: toOrder(item.order),
                  isActive: typeof item.isActive === "boolean" ? item.isActive : undefined,
                },
              });
            } else if (labelFa && defaultTime) {
              const slotName =
                toTrimmedString(item.name) ??
                `SLOT_${Date.now()}_${Math.random().toString(36).substring(2, 6).toUpperCase()}`;
              await tx.mealTimeSlot.create({
                data: {
                  name: slotName,
                  labelFa,
                  defaultTime,
                  order: toOrder(item.order) ?? 0,
                  isActive: typeof item.isActive === "boolean" ? item.isActive : true,
                },
              });
            } else {
              errors.push({
                id: itemId,
                status: 400,
                error: "برای ایجاد وعده جدید، عنوان و ساعت الزامی است",
              });
            }
          } catch (itemError) {
            const mapped = statusFromPrismaError(itemError);
            if (mapped) {
              errors.push({ id: itemId, status: mapped.status, error: mapped.error });
            } else {
              console.error("Meal slots bulk item error:", itemError);
              errors.push({ id: itemId, status: 500, error: "خطا در ذخیره این وعده غذایی" });
            }
          }
        }

        const slots = await tx.mealTimeSlot.findMany({ orderBy: { order: "asc" } });
        return { slots, errors };
      });

      return NextResponse.json(result, { status: result.errors.length > 0 ? 207 : 200 });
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

    const slot = await prisma.mealTimeSlot.update({
      where: { id },
      data,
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

    await prisma.mealTimeSlot.delete({
      where: { id },
    });

    return NextResponse.json({ success: true });
  } catch (error) {
    const mapped = statusFromPrismaError(error);
    if (mapped) {
      return NextResponse.json({ error: mapped.error }, { status: mapped.status });
    }
    console.error("Meal slots DELETE error:", error);
    return NextResponse.json({ error: "خطا در حذف وعده غذایی" }, { status: 500 });
  }
}
