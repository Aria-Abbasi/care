import { redirect } from "next/navigation";

// Middleware is the primary role-aware router; this is the defensive fallback
// when the root page is rendered without the middleware redirect (e.g. static
// export, rewrites, or a direct server render).
export default function HomePage() {
  redirect("/dashboard");
}
