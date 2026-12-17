import bcrypt from "bcryptjs";
import { cookies } from "next/headers";
import { NextRequest } from "next/server";

import { prisma } from "./prisma";
import { readSession, type AuthUser } from "./session";
export { signToken, verifyToken, type AuthUser } from "./session";

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, 10);
}

export async function comparePassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

async function activeUser(token: string) {
  const session = await readSession(token);
  if (!session) return null;
  const { user, issuedMs, version } = session;
  const current = await prisma.user.findUnique({
    where: { id: user.id },
    select: { isActive: true, role: true, updatedAt: true, username: true, fullName: true },
  });
  if (!current?.isActive || current.role !== user.role) return null;
  const updated = current.updatedAt.getTime();
  if (version !== undefined ? version !== updated : updated > issuedMs) return null;
  return { ...user, username: current.username, fullName: current.fullName };
}

export async function getCurrentUser(): Promise<AuthUser | null> {
  try {
    const cookieStore = await cookies();
    const token = cookieStore.get("care_token")?.value;
    if (!token) return null;
    return activeUser(token);
  } catch {
    return null;
  }
}

export async function getUserFromRequest(request: NextRequest): Promise<AuthUser | null> {
  const token =
    request.cookies.get("care_token")?.value ||
    request.headers.get("Authorization")?.match(/^Bearer (\S+)$/i)?.[1];
  if (!token) return null;
  return activeUser(token);
}
