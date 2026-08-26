"use client";

import { useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { toast } from "sonner";

export default function RegisterPage() {
  const [loading, setLoading] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [email, setEmail] = useState("");

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);

    try {
      const res = await fetch("/api/v1/account-requests", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      const data = await res.json();

      if (!res.ok) {
        toast.error(data.error ?? "Request failed");
        return;
      }

      setSubmitted(true);
      toast.success("Account request submitted");
    } catch {
      toast.error("Something went wrong. Please try again.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <Card className="w-full max-w-sm">
      <CardHeader>
        <div className="flex items-center gap-2 mb-2">
          <div className="size-8 rounded-md bg-primary flex items-center justify-center">
            <span className="text-primary-foreground text-sm font-bold">PT</span>
          </div>
          <span className="font-semibold">Alpha Trader</span>
        </div>
        <CardTitle>Request an account</CardTitle>
        <CardDescription>
          New accounts are created manually by an administrator.
        </CardDescription>
      </CardHeader>
      <form onSubmit={handleSubmit}>
        <CardContent className="flex flex-col gap-4">
          {submitted ? (
            <div
              role="status"
              aria-live="polite"
              className="rounded-md border bg-muted/40 p-3 text-sm text-muted-foreground"
            >
              Your request has been received. If approved, an administrator will
              create your account and share sign-in details with you.
            </div>
          ) : (
            <>
              <div className="flex flex-col gap-2">
                <Label htmlFor="email">Email</Label>
                <Input
                  id="email"
                  type="email"
                  placeholder="you@example.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                  disabled={loading}
                />
              </div>
              <p className="text-sm text-muted-foreground">
                Enter the email address you want associated with your account.
              </p>
            </>
          )}
        </CardContent>
        <CardFooter className="flex flex-col gap-3">
          {!submitted && (
            <Button type="submit" className="w-full" disabled={loading}>
              {loading ? "Submitting request…" : "Request account"}
            </Button>
          )}
          <p className="text-sm text-muted-foreground text-center">
            Already have an account?{" "}
            <Link href="/login" className="text-primary hover:underline">
              Sign in
            </Link>
          </p>
        </CardFooter>
      </form>
    </Card>
  );
}
