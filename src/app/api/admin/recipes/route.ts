import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getUserFromRequest } from "@/lib/auth";

const ALLOWED_MEAL_TYPES = ["LUNCH", "DINNER", "SNACK"];

function toTrimmedString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function statusFromPrismaError(error: unknown): { status: number; error: string } | null {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code === "P2025") {
      return { status: 404, error: "دستور غذایی مورد نظر یافت نشد" };
    }
    if (error.code === "P2002") {
      return { status: 400, error: "دستور غذایی مشابه از قبل وجود دارد" };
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

    const diets = await prisma.dietRecipe.findMany({
      where: { isActive: true },
      orderBy: { createdAt: "desc" },
    });

    const smoothies = await prisma.smoothieRecipe.findMany({
      where: { isActive: true },
      orderBy: { createdAt: "desc" },
    });

    return NextResponse.json({ diets, smoothies });
  } catch (error) {
    console.error("Recipes error:", error);
    return NextResponse.json({ error: "Failed to fetch recipes" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const user = await getUserFromRequest(request);
    if (!user) {
      return NextResponse.json({ error: "برای این عملیات باید وارد شوید" }, { status: 401 });
    }
    if (user.role !== "ADMIN") {
      return NextResponse.json({ error: "فقط مدیر سیستم مجاز به افزودن دستور غذایی است" }, { status: 403 });
    }

    const body = await readJsonBody(request);
    if (!body) {
      return NextResponse.json({ error: "داده‌های ارسالی نامعتبر است" }, { status: 400 });
    }

    const { type, mealType, ingredients, instructions, description } = body;

    if (type !== "diet" && type !== "smoothie") {
      return NextResponse.json({ error: "نوع دستور غذا نامعتبر است" }, { status: 400 });
    }
    const title = toTrimmedString(body.title);
    if (!title) {
      return NextResponse.json({ error: "عنوان دستور غذا نمی‌تواند خالی باشد" }, { status: 400 });
    }

    if (type === "smoothie") {
      const smoothie = await prisma.smoothieRecipe.create({
        data: {
          title,
          ingredients: typeof ingredients === "string" ? ingredients : "",
          instructions: toTrimmedString(instructions),
        },
      });
      return NextResponse.json({ success: true, item: smoothie });
    }

    const requestedMealType =
      mealType === undefined || mealType === null || mealType === ""
        ? "LUNCH"
        : typeof mealType === "string"
          ? mealType.trim().toUpperCase()
          : null;

    if (!requestedMealType || !ALLOWED_MEAL_TYPES.includes(requestedMealType)) {
      return NextResponse.json(
        { error: "نوع وعده باید یکی از LUNCH، DINNER یا SNACK باشد" },
        { status: 400 }
      );
    }

    const diet = await prisma.dietRecipe.create({
      data: {
        mealType: requestedMealType,
        title,
        description: toTrimmedString(description),
        instructions: toTrimmedString(instructions),
      },
    });
    return NextResponse.json({ success: true, item: diet });
  } catch (error) {
    const mapped = statusFromPrismaError(error);
    if (mapped) {
      return NextResponse.json({ error: mapped.error }, { status: mapped.status });
    }
    console.error("Create recipe error:", error);
    return NextResponse.json({ error: "خطا در ثبت دستور غذایی" }, { status: 500 });
  }
}
