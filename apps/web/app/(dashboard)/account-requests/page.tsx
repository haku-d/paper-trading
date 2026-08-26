import { notFound, redirect } from "next/navigation";

import { auth } from "@/auth";
import {
  AccountRequestsTable,
  type AccountRequestRow,
} from "@/components/admin/AccountRequestsTable";
import { isAdminEmail } from "@/lib/auth/admin";
import { prisma } from "@/lib/db";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
type AccountRequestRecord = Omit<
  AccountRequestRow,
  "requestedAt" | "updatedAt" | "reviewedAt"
> & {
  requestedAt: Date;
  updatedAt: Date;
  reviewedAt: Date | null;
};

export default async function AccountRequestsPage() {
  const session = await auth();
  if (!session?.user) {
    redirect("/login");
  }

  if (!isAdminEmail(session.user.email)) {
    notFound();
  }

  const [requests, pendingCount, approvedCount, rejectedCount] =
    (await Promise.all([
      prisma.accountRequest.findMany({
        orderBy: [{ requestedAt: "desc" }],
        take: 100,
        select: {
          id: true,
          email: true,
          status: true,
          requestedAt: true,
          updatedAt: true,
          reviewedAt: true,
          note: true,
        },
      }),
      prisma.accountRequest.count({ where: { status: "PENDING" } }),
      prisma.accountRequest.count({ where: { status: "APPROVED" } }),
      prisma.accountRequest.count({ where: { status: "REJECTED" } }),
    ])) as [AccountRequestRecord[], number, number, number];

  const requestRows: AccountRequestRow[] = requests.map((request) => ({
    ...request,
    requestedAt: request.requestedAt.toISOString(),
    updatedAt: request.updatedAt.toISOString(),
    reviewedAt: request.reviewedAt?.toISOString() ?? null,
  }));

  return (
    <div className="space-y-6 max-w-6xl">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">
            Account Requests
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            Review incoming requests from people who asked for manual account
            creation.
          </p>
        </div>
        <Badge variant="warning" className="w-fit">
          {pendingCount} pending
        </Badge>
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Pending</CardDescription>
            <CardTitle className="text-2xl">{pendingCount}</CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Approved</CardDescription>
            <CardTitle className="text-2xl">{approvedCount}</CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Rejected</CardDescription>
            <CardTitle className="text-2xl">{rejectedCount}</CardTitle>
          </CardHeader>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Latest requests</CardTitle>
          <CardDescription>
            Showing the 100 most recent account requests.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {requests.length === 0 ? (
            <div
              role="status"
              className="rounded-md border border-dashed p-8 text-center"
            >
              <p className="text-sm font-medium">No account requests yet</p>
              <p className="text-sm text-muted-foreground mt-1">
                New requests submitted from the registration page will appear
                here.
              </p>
            </div>
          ) : (
            <AccountRequestsTable requests={requestRows} />
          )}
        </CardContent>
      </Card>
    </div>
  );
}
