"use client";

import { ExternalLink, Newspaper } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Skeleton } from "@/components/ui/skeleton";
import { type NewsItem } from "@/lib/market-data/types";

interface AnalysisNewsListProps {
  symbol: string | null;
  news: NewsItem[];
  isLoading: boolean;
  error?: Error;
}

function formatPublishedAt(value: string): string {
  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    return "";
  }

  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

export function AnalysisNewsList({
  symbol,
  news,
  isLoading,
  error,
}: AnalysisNewsListProps) {
  return (
    <Card className="min-h-80 py-0 overflow-hidden">
      <CardHeader className="border-b py-4">
        <CardTitle className="flex items-center gap-2 text-base">
          <Newspaper className="size-4" />
          Recent news
        </CardTitle>
        <CardDescription>
          {symbol ? `Latest headlines for ${symbol}.` : "Select a symbol to load headlines."}
        </CardDescription>
      </CardHeader>
      <CardContent className="p-0">
        {!symbol ? (
          <div className="flex min-h-56 items-center justify-center p-6 text-center text-sm text-muted-foreground">
            Choose a symbol to review related news.
          </div>
        ) : isLoading ? (
          <div className="space-y-3 p-4" aria-label="Loading analysis news" aria-busy="true">
            {Array.from({ length: 5 }).map((_, index) => (
              <div key={index} className="space-y-2">
                <Skeleton className="h-4 w-5/6" />
                <Skeleton className="h-3 w-1/2" />
              </div>
            ))}
          </div>
        ) : error ? (
          <div className="flex min-h-56 items-center justify-center p-6 text-center text-sm text-muted-foreground" role="status">
            Failed to load news for {symbol}.
          </div>
        ) : news.length === 0 ? (
          <div className="flex min-h-56 items-center justify-center p-6 text-center text-sm text-muted-foreground" role="status">
            No recent news found for {symbol}.
          </div>
        ) : (
          <ScrollArea className="max-h-96">
            <div className="divide-y">
              {news.map((item) => (
                <a
                  key={item.uuid}
                  href={item.link}
                  target="_blank"
                  rel="noreferrer"
                  className="group block p-4 transition-colors hover:bg-accent hover:text-accent-foreground"
                >
                  <div className="flex items-start justify-between gap-3">
                    <h2 className="text-sm font-medium leading-5 group-hover:underline">
                      {item.title}
                    </h2>
                    <ExternalLink className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                  </div>
                  <p className="mt-2 text-xs text-muted-foreground">
                    {[item.publisher, formatPublishedAt(item.publishedAt)]
                      .filter(Boolean)
                      .join(" • ")}
                  </p>
                </a>
              ))}
            </div>
          </ScrollArea>
        )}
      </CardContent>
    </Card>
  );
}
