import { prisma } from "@/lib/db";
import { decrypt, encrypt } from "@/lib/crypto";

const OPENAI_PROVIDER = "OPENAI" as const;
const DEFAULT_OPENAI_MODEL = "gpt-4o-mini";
const DEFAULT_OPENAI_API_BASE_URL = "https://api.openai.com/v1";
const OPENAI_REQUEST_TIMEOUT_MS = 10_000;

export interface AiCredentialStatus {
  provider: typeof OPENAI_PROVIDER;
  connected: boolean;
  isEnabled: boolean;
  model: string | null;
  apiBaseUrl: string;
  lastValidatedAt: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface DecryptedOpenAiCredential {
  provider: typeof OPENAI_PROVIDER;
  apiKey: string;
  model: string;
  apiBaseUrl: string;
  isEnabled: boolean;
}

interface OpenAiCredentialRecord {
  id: string;
  userId: string;
  provider: typeof OPENAI_PROVIDER;
  encryptedApiKey: string;
  model: string | null;
  apiBaseUrl: string | null;
  isEnabled: boolean;
  lastValidatedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

interface AiCredentialDelegate {
  findUnique(args: Record<string, unknown>): Promise<OpenAiCredentialRecord | null>;
  upsert(args: Record<string, unknown>): Promise<OpenAiCredentialRecord>;
  deleteMany(args: Record<string, unknown>): Promise<{ count: number }>;
  update(args: Record<string, unknown>): Promise<OpenAiCredentialRecord>;
}

const aiCredentialStore = (prisma as unknown as {
  userAiProviderCredential: AiCredentialDelegate;
}).userAiProviderCredential;

function toStatus(credential: OpenAiCredentialRecord | null): AiCredentialStatus {
  if (!credential) {
    return {
      provider: OPENAI_PROVIDER,
      connected: false,
      isEnabled: false,
      model: null,
      apiBaseUrl: DEFAULT_OPENAI_API_BASE_URL,
      lastValidatedAt: null,
      createdAt: null,
      updatedAt: null,
    };
  }

  return {
    provider: OPENAI_PROVIDER,
    connected: true,
    isEnabled: credential.isEnabled,
    model: credential.model,
    apiBaseUrl: credential.apiBaseUrl ?? DEFAULT_OPENAI_API_BASE_URL,
    lastValidatedAt: credential.lastValidatedAt?.toISOString() ?? null,
    createdAt: credential.createdAt.toISOString(),
    updatedAt: credential.updatedAt.toISOString(),
  };
}

export function getDefaultOpenAiModel(): string {
  return process.env.OPENAI_MODEL?.trim() || DEFAULT_OPENAI_MODEL;
}

export function getDefaultOpenAiApiBaseUrl(): string {
  return process.env.OPENAI_API_BASE_URL?.trim().replace(/\/$/, "") || DEFAULT_OPENAI_API_BASE_URL;
}

export function buildOpenAiCompatibleUrl(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/$/, "")}/${path.replace(/^\/+/, "")}`;
}

export async function getOpenAiCredentialStatus(
  userId: string,
): Promise<AiCredentialStatus> {
  const credential = await aiCredentialStore.findUnique({
    where: {
      userId_provider: {
        userId,
        provider: OPENAI_PROVIDER,
      },
    },
  });

  return toStatus(credential as OpenAiCredentialRecord | null);
}

export async function saveOpenAiCredential(input: {
  userId: string;
  apiKey: string;
  model?: string;
  apiBaseUrl?: string;
}): Promise<AiCredentialStatus> {
  const encryptedApiKey = await encrypt(input.apiKey);
  const model = input.model?.trim() || null;
  const apiBaseUrl = input.apiBaseUrl?.trim() || getDefaultOpenAiApiBaseUrl();

  const credential = await aiCredentialStore.upsert({
    where: {
      userId_provider: {
        userId: input.userId,
        provider: OPENAI_PROVIDER,
      },
    },
    create: {
      userId: input.userId,
      provider: OPENAI_PROVIDER,
      encryptedApiKey,
      model,
      apiBaseUrl,
      isEnabled: true,
      lastValidatedAt: null,
    },
    update: {
      encryptedApiKey,
      model,
      apiBaseUrl,
      isEnabled: true,
      lastValidatedAt: null,
    },
  });

  return toStatus(credential as OpenAiCredentialRecord);
}

export async function updateOpenAiCredentialSettings(input: {
  userId: string;
  model?: string | null;
  apiBaseUrl?: string | null;
}): Promise<AiCredentialStatus | null> {
  const existing = await aiCredentialStore.findUnique({
    where: {
      userId_provider: {
        userId: input.userId,
        provider: OPENAI_PROVIDER,
      },
    },
  });

  if (!existing) return null;

  const data: Record<string, unknown> = { lastValidatedAt: null };
  if (input.model !== undefined) {
    data.model = input.model?.trim() || null;
  }
  if (input.apiBaseUrl !== undefined) {
    data.apiBaseUrl = input.apiBaseUrl?.trim() || getDefaultOpenAiApiBaseUrl();
  }

  const credential = await aiCredentialStore.update({
    where: { id: existing.id },
    data,
  });

  return toStatus(credential as OpenAiCredentialRecord);
}

export async function disconnectOpenAiCredential(userId: string): Promise<boolean> {
  const result = await aiCredentialStore.deleteMany({
    where: { userId, provider: OPENAI_PROVIDER },
  });

  return result.count > 0;
}

export async function getDecryptedOpenAiCredential(
  userId: string,
): Promise<DecryptedOpenAiCredential | null> {
  const credential = await aiCredentialStore.findUnique({
    where: {
      userId_provider: {
        userId,
        provider: OPENAI_PROVIDER,
      },
    },
  });

  if (!credential || !credential.isEnabled) return null;

  return {
    provider: OPENAI_PROVIDER,
    apiKey: await decrypt(credential.encryptedApiKey),
    model: credential.model?.trim() || getDefaultOpenAiModel(),
    apiBaseUrl: credential.apiBaseUrl ?? getDefaultOpenAiApiBaseUrl(),
    isEnabled: credential.isEnabled,
  };
}

export async function validateOpenAiApiKey(input: {
  apiKey: string;
  model?: string;
  apiBaseUrl?: string;
}): Promise<{ ok: boolean; error?: string }> {
  const model = input.model?.trim() || getDefaultOpenAiModel();
  const apiBaseUrl = input.apiBaseUrl?.trim() || getDefaultOpenAiApiBaseUrl();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), OPENAI_REQUEST_TIMEOUT_MS);

  try {
    const response = await fetch(buildOpenAiCompatibleUrl(apiBaseUrl, "chat/completions"), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${input.apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages: [{ role: "user", content: "Reply with OK." }],
        max_tokens: 1,
      }),
      signal: controller.signal,
    });

    if (response.ok) return { ok: true };

    if (response.status === 401) {
      return { ok: false, error: "OpenAI rejected the API key." };
    }

    if (response.status === 403) {
      return { ok: false, error: `OpenAI rejected access to model \"${model}\" for this key.` };
    }

    if (response.status === 404) {
      return { ok: false, error: `OpenAI-compatible chat endpoint or model \"${model}\" was not found.` };
    }

    if (response.status === 429) {
      return { ok: false, error: "OpenAI rate limit or quota was reached while testing the credential." };
    }

    return { ok: false, error: "OpenAI credential validation failed." };
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      return { ok: false, error: "OpenAI credential validation timed out." };
    }

    return { ok: false, error: "Unable to reach OpenAI for credential validation." };
  } finally {
    clearTimeout(timeout);
  }
}

export async function testStoredOpenAiCredential(userId: string): Promise<{
  ok: boolean;
  status?: AiCredentialStatus;
  error?: string;
}> {
  const credential = await aiCredentialStore.findUnique({
    where: {
      userId_provider: {
        userId,
        provider: OPENAI_PROVIDER,
      },
    },
  });

  if (!credential || !credential.isEnabled) {
    return { ok: false, error: "OpenAI credential is not connected." };
  }

  const apiKey = await decrypt(credential.encryptedApiKey);
  const validation = await validateOpenAiApiKey({
    apiKey,
    model: credential.model ?? undefined,
    apiBaseUrl: credential.apiBaseUrl ?? undefined,
  });

  if (!validation.ok) return validation;

  const updated = await aiCredentialStore.update({
    where: { id: credential.id },
    data: { lastValidatedAt: new Date(), isEnabled: true },
  });

  return { ok: true, status: toStatus(updated as OpenAiCredentialRecord) };
}
