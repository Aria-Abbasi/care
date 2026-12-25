import { Prisma } from "@prisma/client";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getUserFromRequest, hashPassword } from "@/lib/auth";

const VALID_ROLES = new Set(["ADMIN", "NURSE", "VIEWER"]);

class LastAdminError extends Error {}
class MissingUserError extends Error {}

function authFailure(user: Awaited<ReturnType<typeof getUserFromRequest>>) {
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return NextResponse.json({ error: "Forbidden" }, { status: 403 });
}

export async function GET(request: NextRequest) {
  try {
    const user = await getUserFromRequest(request);
    if (!user || user.role !== "ADMIN") {
      return authFailure(user);
    }

    const users = await prisma.user.findMany({
      select: {
        id: true,
        username: true,
        fullName: true,
        role: true,
        isActive: true,
        createdAt: true,
        personnel: { select: { id: true } },
      },
      orderBy: { createdAt: "asc" },
    });

    return NextResponse.json(
      {
        users: users.map(({ personnel, ...rest }) => ({
          ...rest,
          hasPersonnel: Boolean(personnel),
        })),
      },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    console.error("Users error:", error);
    return NextResponse.json({ error: "Failed to fetch users" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const user = await getUserFromRequest(request);
    if (!user || user.role !== "ADMIN") {
      return authFailure(user);
    }

    const body = (await request.json().catch(() => null)) ?? {};
    const { username, password, fullName, role = "NURSE" } = body;

    if (
      typeof username !== "string" ||
      !username.trim() ||
      typeof fullName !== "string" ||
      !fullName.trim() ||
      typeof password !== "string" ||
      !password.trim() ||
      typeof role !== "string" ||
      !VALID_ROLES.has(role)
    ) {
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
        role,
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

    return NextResponse.json(
      { success: true, user: newUser },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    console.error("Create user error:", error);
    return NextResponse.json({ error: "Failed to create user" }, { status: 500 });
  }
}

export async function PUT(request: NextRequest) {
  try {
    const user = await getUserFromRequest(request);
    if (!user || user.role !== "ADMIN") {
      return authFailure(user);
    }

    const body = (await request.json().catch(() => null)) ?? {};
    const { id, fullName, password, isActive, role } = body;

    if (
      typeof id !== "string" ||
      !id.trim() ||
      (fullName !== undefined && (typeof fullName !== "string" || !fullName.trim())) ||
      (role !== undefined && (typeof role !== "string" || !VALID_ROLES.has(role))) ||
      (isActive !== undefined && typeof isActive !== "boolean")
    ) {
      return NextResponse.json({ error: "اطلاعات کاربر نامعتبر است" }, { status: 400 });
    }

    const dataToUpdate: Prisma.UserUpdateInput = {};
    if (fullName) dataToUpdate.fullName = fullName.trim();
    if (isActive !== undefined) dataToUpdate.isActive = Boolean(isActive);
    if (role && VALID_ROLES.has(role)) {
      dataToUpdate.role = role;
    }
    if (password !== undefined) {
      if (typeof password !== "string" || password.trim().length < 4) {
        return NextResponse.json(
          { error: "رمز عبور جدید باید حداقل ۴ کاراکتر باشد" },
          { status: 400 }
        );
      }
      dataToUpdate.passwordHash = await hashPassword(password);
    }

    const runUpdate = async () =>
      prisma.$transaction(async (tx) => {
        const target = await tx.user.findUnique({
          where: { id },
          include: { personnel: { select: { id: true } } },
        });
        if (!target) throw new MissingUserError();

        const roleChanged = role !== undefined && role !== target.role;
        const securityChanged =
          roleChanged ||
          password !== undefined ||
          (isActive !== undefined && isActive !== target.isActive);

        // Strictly advance updatedAt on any role/password/active mutation so
        // existing JWT sessions are immediately invalidated even within 1 ms.
        const nextUpdatedAt = securityChanged
          ? new Date(Math.max(Date.now(), target.updatedAt.getTime() + 1))
          : undefined;

        // Perform the UPDATE first to acquire SQLite's RESERVED write lock,
        // serializing concurrent admin downgrades before checking remaining count.
        const updated = await tx.user.update({
          where: { id },
          data: {
            ...dataToUpdate,
            ...(nextUpdatedAt ? { updatedAt: nextUpdatedAt } : {}),
          },
          select: {
            id: true,
            username: true,
            fullName: true,
            role: true,
            isActive: true,
          },
        });

        if (
          target.role === "ADMIN" &&
          target.isActive &&
          (!updated.isActive || updated.role !== "ADMIN")
        ) {
          const remainingAdmins = await tx.user.count({
            where: { role: "ADMIN", isActive: true },
          });
          if (remainingAdmins < 1) {
            throw new LastAdminError();
          }
        }

        if (roleChanged) {
          const changedAt = new Date();
          await tx.userRoleAudit.create({
            data: {
              actorId: user.id,
              targetUserId: target.id,
              previousRole: target.role,
              newRole: updated.role,
              createdAt: changedAt,
            },
          });
          if (target.personnel) {
            await tx.hrAudit.create({
              data: {
                personId: target.personnel.id,
                actor: user.id,
                action: "role_changed",
                target: `${target.role}->${updated.role}`,
                created: changedAt,
              },
            });
          }
          console.info(
            JSON.stringify({
              event: "user_role_changed",
              actorId: user.id,
              actorUsername: user.username,
              targetUserId: target.id,
              targetUsername: target.username,
              previousRole: target.role,
              newRole: updated.role,
              timestamp: changedAt.toISOString(),
            })
          );
        }

        return { updated, roleChanged, previousRole: target.role };
      });

    const isSqliteLockError = (err: unknown) => {
      if (err instanceof Prisma.PrismaClientKnownRequestError && (err.code === "P2034" || err.code === "P2028")) {
        return true;
      }
      const msg = err instanceof Error ? err.message : String(err ?? "");
      return /SQLITE_BUSY|database is locked/i.test(msg);
    };

    let result: Awaited<ReturnType<typeof runUpdate>> | null = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        result = await runUpdate();
        break;
      } catch (err) {
        if (isSqliteLockError(err) && attempt < 2) {
          await new Promise((resolve) => setTimeout(resolve, 25 * (attempt + 1)));
          continue;
        }
        throw err;
      }
    }

    return NextResponse.json(
      {
        success: true,
        user: result!.updated,
        roleChanged: result!.roleChanged,
        previousRole: result!.previousRole,
      },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    if (error instanceof MissingUserError) {
      return NextResponse.json({ error: "کاربر یافت نشد" }, { status: 404 });
    }
    if (error instanceof LastAdminError) {
      return NextResponse.json(
        { error: "حداقل یک مدیر فعال باید باقی بماند." },
        { status: 409 }
      );
    }
    if (
      (error instanceof Prisma.PrismaClientKnownRequestError &&
        (error.code === "P2034" || error.code === "P2028")) ||
      /SQLITE_BUSY|database is locked/i.test(error instanceof Error ? error.message : "")
    ) {
      return NextResponse.json(
        { error: "تغییر هم‌زمان سطح دسترسی تشخیص داده شد؛ لطفاً دوباره بررسی کنید." },
        { status: 409 }
      );
    }
    console.error("Update user error:", error);
    return NextResponse.json({ error: "Failed to update user" }, { status: 500 });
  }
}
