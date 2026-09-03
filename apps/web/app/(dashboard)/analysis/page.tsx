import { AnalysisClient } from "./AnalysisClient";
import { SymbolSchema } from "@/lib/validations/common";

interface AnalysisPageProps {
  searchParams: Promise<{
    symbol?: string | string[];
  }>;
}

function parseInitialSymbol(value: string | string[] | undefined): string | null {
  const rawSymbol = Array.isArray(value) ? value[0] : value;
  if (!rawSymbol) return null;

  const parsed = SymbolSchema.safeParse(rawSymbol);
  return parsed.success ? parsed.data : null;
}

export default async function AnalysisPage({ searchParams }: AnalysisPageProps) {
  const params = await searchParams;
  const initialSymbol = parseInitialSymbol(params.symbol);

  return <AnalysisClient initialSymbol={initialSymbol} />;
}
