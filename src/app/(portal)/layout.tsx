import { redirect } from "next/navigation";
import AdminNav from "@/components/admin/AdminNav";
import { getCurrentUser } from "@/lib/auth";

export default async function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const user = await getCurrentUser();
  if (!user) {
    redirect("/login?expired=1");
  }

  return (
    <AdminNav user={{ id: user.id, fullName: user.fullName, role: user.role }}>
      {children}
    </AdminNav>
  );
}
