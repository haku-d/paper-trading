"use client";

import { SessionProvider } from "next-auth/react";
import { NotificationStream } from "@/components/NotificationStream";
import { ThemeProvider } from "@/components/theme/ThemeProvider";

export function Providers({ children }: { children: React.ReactNode }) {
  return (
    <ThemeProvider>
      <SessionProvider>
        {children}
        <NotificationStream />
      </SessionProvider>
    </ThemeProvider>
  );
}
