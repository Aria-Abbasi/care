import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { getAdminSystemHealth } from "@/lib/systemHealth";
import SystemHealthDashboard from "@/components/admin/SystemHealthDashboard";

export const dynamic = "force-dynamic";

export default async function SystemHealthPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login?expired=1");
  if (user.role !== "ADMIN") redirect(user.role === "NURSE" ? "/nurse/timeline" : "/dashboard");

  const initialData = await getAdminSystemHealth(user.id);
  return <SystemHealthDashboard initialData={initialData} />;
}
