"use client";

import { SessionProvider } from "next-auth/react";
import { NotificationStream } from "@/components/NotificationStream";

export function Providers({ children }: { children: React.ReactNode }) {
  return (
    <SessionProvider>
      {children}
      <NotificationStream />
    </SessionProvider>
  );
}
