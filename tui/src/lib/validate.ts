import { OLLAMA_ENV_KEY, ZAI_CODING_PROVIDER_KEY } from "./config.ts";

const TIMEOUT_MS = 10_000;

interface Check {
  url: (key: string) => string;
  headers?: (key: string) => Record<string, string>;
  /** Statuses that mean the key itself is wrong. */
  invalid?: number[];
}

const bearer = (key: string) => ({ Authorization: `Bearer ${key}` });
const models = (url: string): Check => ({ url: () => url, headers: bearer, invalid: [401, 403] });

/** One lightweight, model-free request per provider that tells a good key from a bad one. */
const CHECKS: Record<string, Check> = {
  OPENAI_API_KEY: models("https://api.openai.com/v1/models"),
  ANTHROPIC_API_KEY: {
    url: () => "https://api.anthropic.com/v1/models?limit=1",
    headers: (key) => ({ "x-api-key": key, "anthropic-version": "2023-06-01" }),
    invalid: [401],
  },
  GOOGLE_API_KEY: {
    url: (key) => `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(key)}`,
    invalid: [400, 401],
  },
  OPENROUTER_API_KEY: models("https://openrouter.ai/api/v1/models"),
  GROQ_API_KEY: models("https://api.groq.com/openai/v1/models"),
  DEEPSEEK_API_KEY: models("https://api.deepseek.com/models"),
  XAI_API_KEY: models("https://api.x.ai/v1/models"),
  MISTRAL_API_KEY: models("https://api.mistral.ai/v1/models"),
  COHERE_API_KEY: models("https://api.cohere.ai/v1/models"),
  FIREWORKS_API_KEY: models("https://api.fireworks.ai/inference/v1/models"),
  MINIMAX_API_KEY: models("https://api.minimax.io/v1/models"),
  META_API_KEY: models("https://api.meta.ai/v1/models"),
  SUBQ_API_KEY: models("https://api.subq.ai/v1/models"),
  REFLECTION_API_KEY: models("https://api.reflection.ai/openai/v1/models"),
  MOONSHOT_API_KEY: models("https://api.moonshot.ai/v1/models"),
  Z_AI_API_KEY: models("https://api.z.ai/api/paas/v4/models"),
  [ZAI_CODING_PROVIDER_KEY]: models("https://api.z.ai/api/coding/paas/v4/models"),
};

/** Whether a provider has an endpoint that checks a key without naming a model. */
export function supportsValidation(providerKey: string): boolean {
  return providerKey === OLLAMA_ENV_KEY || providerKey in CHECKS;
}

/** Checks a key; resolves when it works and rejects with a short reason when it doesn't. */
export async function validateApiKey(providerKey: string, apiKey: string): Promise<void> {
  if (!apiKey) throw new Error("API key is empty");
  if (providerKey === OLLAMA_ENV_KEY) return validateOllama(apiKey);
  const check = CHECKS[providerKey];
  if (!check) throw new Error(`unknown provider: ${providerKey}`);

  let response: Response;
  try {
    response = await fetch(check.url(apiKey), {
      headers: check.headers?.(apiKey),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    throw new Error(`network error: ${error instanceof Error ? error.message : String(error)}`);
  }
  await response.body?.cancel();
  if (check.invalid?.includes(response.status)) throw new Error("invalid API key");
  if (!response.ok) throw new Error(`API returned status ${response.status}`);
}

async function validateOllama(host: string): Promise<void> {
  let response: Response;
  try {
    response = await fetch(`${host.replace(/\/+$/, "")}/api/tags`, { signal: AbortSignal.timeout(3000) });
  } catch {
    throw new Error(`Ollama is not reachable at ${host} (is \`ollama serve\` running?)`);
  }
  await response.body?.cancel();
  if (!response.ok) throw new Error(`Ollama at ${host} returned status ${response.status}`);
}
