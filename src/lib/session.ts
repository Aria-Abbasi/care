import { SignJWT } from "jose/jwt/sign";
import { jwtVerify } from "jose/jwt/verify";

// This module is also imported by Edge middleware. Keep Prisma in auth.ts.
export interface AuthUser {
  id: string;
  username: string;
  fullName: string;
  role: "ADMIN" | "NURSE" | "VIEWER";
}

function signingKey() {
  const value = process.env.JWT_SECRET?.trim();
  if (!value || value.length < 32 || /super-secret-care-key|change-in-production/i.test(value)) {
    throw new Error("Configure a unique JWT_SECRET of at least 32 characters");
  }
  return new TextEncoder().encode(value);
}

export async function signToken(user: AuthUser, updatedAt?: Date): Promise<string> {
  const { id, username, fullName, role } = user;
  return new SignJWT({ id, username, fullName, role, issuedMs: Date.now(), version: updatedAt?.getTime() })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer("care")
    .setAudience("care-web")
    .setIssuedAt()
    .setExpirationTime("30d")
    .sign(signingKey());
}

export async function readSession(token: string) {
  try {
    const { payload } = await jwtVerify(token, signingKey(), {
      algorithms: ["HS256"], issuer: "care", audience: "care-web", maxTokenAge: "30d",
      requiredClaims: ["iat", "exp", "issuedMs"],
    });
    const { id, username, fullName, role, issuedMs, version } = payload;
    if (typeof id !== "string" || !id || typeof username !== "string" || !username ||
        typeof fullName !== "string" || typeof issuedMs !== "number" ||
        (version !== undefined && typeof version !== "number") ||
        (role !== "ADMIN" && role !== "VIEWER" && role !== "NURSE")) return null;
    const user: AuthUser = { id, username, fullName, role };
    return { user, issuedMs, version };
  } catch {
    return null;
  }
}

export async function verifyToken(token: string): Promise<AuthUser | null> {
  return (await readSession(token))?.user ?? null;
}
