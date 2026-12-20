import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getUserFromRequest, hashPassword } from "@/lib/auth";

export async function GET(request: NextRequest) {
  try {
    const user = await getUserFromRequest(request);
    if (!user || user.role !== "ADMIN") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const users = await prisma.user.findMany({
      select: {
        id: true,
        username: true,
        fullName: true,
        role: true,
        isActive: true,
        createdAt: true,
      },
      orderBy: { createdAt: "asc" },
    });

    return NextResponse.json({ users });
  } catch (error) {
    console.error("Users error:", error);
    return NextResponse.json({ error: "Failed to fetch users" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const user = await getUserFromRequest(request);
    if (!user || user.role !== "ADMIN") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = (await request.json().catch(() => null)) ?? {};
    const { username, password, fullName, role = "NURSE" } = body;

    if (typeof username !== "string" || !username.trim() || typeof fullName !== "string" || !fullName.trim() || typeof password !== "string" || !password.trim() || !["ADMIN","NURSE","VIEWER"].includes(role)) {
      return NextResponse.json(
        { error: "نام کاربری، رمز عبور و نام کامل الزامی است" },
        { status: 400 }
      );
    }

    if (password.trim().length < 4) {
      return NextResponse.json({ error: "رمز عبور باید حداقل ۴ کاراکتر باشد" }, { status: 400 });
    }
    const existing = await prisma.user.findUnique({
      where: { username: username.trim().toLowerCase() },
    });
    if (existing) {
      return NextResponse.json(
        { error: "این نام کاربری قبلاً ثبت شده است" },
        { status: 400 }
      );
    }

    const passwordHash = await hashPassword(password);
    const newUser = await prisma.user.create({
      data: {
        username: username.trim().toLowerCase(),
        passwordHash,
        fullName: fullName.trim(),
        role: ["ADMIN", "NURSE", "VIEWER"].includes(role) ? role : "NURSE",
        isActive: true,
      },
      select: {
        id: true,
        username: true,
        fullName: true,
        role: true,
        isActive: true,
      },
    });

    return NextResponse.json({ success: true, user: newUser });
  } catch (error) {
    console.error("Create user error:", error);
    return NextResponse.json({ error: "Failed to create user" }, { status: 500 });
  }
}

export async function PUT(request: NextRequest) {
  try {
    const user = await getUserFromRequest(request);
    if (!user || user.role !== "ADMIN") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = (await request.json().catch(() => null)) ?? {};
    const { id, fullName, password, isActive, role } = body;

    if (typeof id !== "string" || !id.trim() ||
        (fullName !== undefined && (typeof fullName !== "string" || !fullName.trim())) ||
        (role !== undefined && !["ADMIN","NURSE","VIEWER"].includes(role)) ||
        (isActive !== undefined && typeof isActive !== "boolean")) {
      return NextResponse.json({ error: "اطلاعات کاربر نامعتبر است" }, { status: 400 });
    }

    const dataToUpdate: any = {};
    if (fullName) dataToUpdate.fullName = fullName.trim();
    if (isActive !== undefined) dataToUpdate.isActive = Boolean(isActive);
    if (role && ["ADMIN", "NURSE", "VIEWER"].includes(role)) {
      dataToUpdate.role = role;
    }
    if (password !== undefined) {
      if (typeof password !== "string" || password.trim().length < 4) {
        return NextResponse.json({ error: "رمز عبور جدید باید حداقل ۴ کاراکتر باشد" }, { status: 400 });
      }
      dataToUpdate.passwordHash = await hashPassword(password);
    }

    const updated = await prisma.$transaction(async tx => {
      const target = await tx.user.findUnique({where:{id}});
      if (!target) return "missing";
      if (target.role === "ADMIN" && target.isActive &&
          (isActive === false || (role !== undefined && role !== "ADMIN"))) {
        const remaining = await tx.user.count({where:{role:"ADMIN",isActive:true,id:{not:id}}});
        if (!remaining) return "last";
      }
      return tx.user.update({
      where: { id },
      data: dataToUpdate,
      select: {
        id: true,
        username: true,
        fullName: true,
        role: true,
        isActive: true,
      },
      });
    });
    if (updated === "missing") return NextResponse.json({error:"کاربر یافت نشد"}, {status:404});
    if (updated === "last") return NextResponse.json({error:"حداقل یک مدیر فعال باید باقی بماند."}, {status:409});
    return NextResponse.json({ success: true, user: updated });
  } catch (error) {
    console.error("Update user error:", error);
    return NextResponse.json({ error: "Failed to update user" }, { status: 500 });
  }
}
