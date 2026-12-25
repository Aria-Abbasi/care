import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import BackupPanel from "@/components/admin/BackupPanel";

export default async function BackupsPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login?expired=1");
  if (user.role !== "ADMIN") redirect(user.role === "NURSE" ? "/nurse/timeline" : "/dashboard");
  return <BackupPanel />;
}
