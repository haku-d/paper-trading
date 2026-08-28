import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { Sidebar } from "@/components/layout/Sidebar";
import { TopBar } from "@/components/layout/TopBar";
import { LiveModeBanner } from "@/components/layout/LiveModeBanner";
import { isAdminEmail } from "@/lib/auth/admin";

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await auth();
  if (!session?.user) {
    redirect("/login");
  }

  const isAdmin = isAdminEmail(session.user.email);

  return (
    <div className="flex h-svh overflow-hidden">
      <Sidebar showAdmin={isAdmin} />
      <div className="flex flex-1 flex-col overflow-hidden">
        <TopBar />
        <LiveModeBanner />
        <main className="flex min-h-0 flex-1 flex-col overflow-hidden p-3">
          {children}
        </main>
      </div>
    </div>
  );
}
