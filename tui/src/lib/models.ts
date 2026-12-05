import { OLLAMA_ENV_KEY, ZAI_CODING_PROVIDER_KEY } from "./config.ts";

export interface Model {
  id: string;
  name: string;
  description: string;
  /** When the provider says the model was added to its catalog; null when it doesn't. */
  addedAt: Date | null;
}

const TIMEOUT_MS = 10_000;
const CACHE_MS = 5 * 60_000;
const cache = new Map<string, { models: Model[]; expires: number }>();

const model = (id: string, name = id, description = "", addedAt: Date | null = null): Model => ({
  id,
  name: name || id,
  description,
  addedAt,
});

async function getJson(url: string, headers: Record<string, string> = {}): Promise<any> {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`API returned status ${response.status}`);
  }
  return response.json();
}

const bearer = (key: string) => ({ Authorization: `Bearer ${key}` });

/** Reject epoch placeholders, timestamps in milliseconds, and future dates. */
export function validCatalogDate(date: Date, now = new Date()): Date | null {
  const time = date.getTime();
  if (Number.isNaN(time) || time < Date.UTC(2010, 0, 1) || time > now.getTime()) return null;
  return date;
}

export function catalogTime(created: unknown): Date | null {
  return typeof created === "number" && created > 0 ? validCatalogDate(new Date(created * 1000)) : null;
}

/** Fetches a provider's models, newest first. Results are cached for five minutes. */
export async function fetchModels(providerKey: string, apiKey: string): Promise<Model[]> {
  const cached = cache.get(providerKey);
  if (cached && cached.expires > Date.now()) return cached.models;
  const models = await fetchCatalog(providerKey, apiKey);
  sortNewestFirst(models);
  cache.set(providerKey, { models, expires: Date.now() + CACHE_MS });
  return models;
}

/** Dated models first, newest to oldest; ties and undated models by reverse ID. */
export function sortNewestFirst(models: Model[]): Model[] {
  return models.sort((a, b) => {
    const at = a.addedAt?.getTime() ?? 0;
    const bt = b.addedAt?.getTime() ?? 0;
    if (at !== bt) return bt - at;
    const ai = a.id.toLowerCase();
    const bi = b.id.toLowerCase();
    return ai < bi ? 1 : ai > bi ? -1 : 0;
  });
}

async function fetchCatalog(providerKey: string, apiKey: string): Promise<Model[]> {
  switch (providerKey) {
    case "OPENAI_API_KEY":
      return parseOpenAIModels(await getJson("https://api.openai.com/v1/models", bearer(apiKey)));
    case "ANTHROPIC_API_KEY":
      return withFallback(fetchAnthropic(apiKey), ANTHROPIC_STATIC);
    case "GOOGLE_API_KEY":
      return withFallback(fetchGoogle(apiKey), GOOGLE_STATIC);
    case "OPENROUTER_API_KEY":
      return parseOpenRouterModels(await getJson("https://openrouter.ai/api/v1/models", bearer(apiKey)));
    case "GROQ_API_KEY":
      return parseDatedModels(await getJson("https://api.groq.com/openai/v1/models", bearer(apiKey)));
    case "MISTRAL_API_KEY":
      return parseDatedModels(await getJson("https://api.mistral.ai/v1/models", bearer(apiKey)));
    case "DEEPSEEK_API_KEY":
      return openAICompatible("https://api.deepseek.com/models", apiKey);
    case "XAI_API_KEY": {
      const models = parseXAIModels(await getJson("https://api.x.ai/v1/language-models", bearer(apiKey)));
      if (!models.length) throw new Error("model API returned no language models");
      return models;
    }
    case "MOONSHOT_API_KEY":
      return withFallback(openAICompatible("https://api.moonshot.ai/v1/models", apiKey), MOONSHOT_STATIC);
    case "COHERE_API_KEY":
      return fetchCohere(apiKey);
    case "FIREWORKS_API_KEY":
      return withFallback(fetchFireworks(apiKey), FIREWORKS_STATIC);
    case "Z_AI_API_KEY":
      return (await openAICompatible("https://api.z.ai/api/paas/v4/models", apiKey)).map((m) => ({
        ...m,
        description: zaiDescription(m.id),
      }));
    case ZAI_CODING_PROVIDER_KEY: {
      // The Coding Plan catalog also lists models outside the documented plan.
      const plan = new Set(["glm-5.4", "glm-5.3", "glm-5.3-flash"]);
      const models = (await openAICompatible("https://api.z.ai/api/coding/paas/v4/models", apiKey)).filter((m) =>
        plan.has(m.id),
      );
      if (!models.length) throw new Error("no Z.ai (Coding Plan) models returned");
      return models;
    }
    case "MINIMAX_API_KEY":
      return openAICompatible("https://api.minimax.io/v1/models", apiKey);
    case "META_API_KEY":
      return openAICompatible("https://api.meta.ai/v1/models", apiKey);
    case "SUBQ_API_KEY": {
      const models = (await openAICompatible("https://api.subq.ai/v1/models", apiKey)).filter((m) =>
        /^subq-savant-[0-9]+(\.[0-9]+)+$/.test(m.id),
      );
      if (!models.length) throw new Error("no versioned SubQ Savant models are available to this key");
      return models;
    }
    case "REFLECTION_API_KEY":
      return openAICompatible("https://api.reflection.ai/openai/v1/models", apiKey);
    case "QWEN_API_KEY":
      // QwenCloud has no GET /models; dates stay unknown.
      return [
        model("qwen4-max", "Qwen4 Max"),
        model("qwen3.8-max", "Qwen3.8 Max"),
        model("qwen3.8-flash", "Qwen3.8 Flash"),
        model("qwen3.7-plus", "Qwen3.7 Plus"),
      ];
    case "TM_TINKER_API_KEY":
      return fetchTinker();
    case "CURSOR_API_KEY":
      return [model("composer-1", "Composer 1")];
    case OLLAMA_ENV_KEY:
      // Ollama has no key: the host URL comes in its place.
      return fetchOllama(apiKey);
    default:
      throw new Error(`unsupported provider: ${providerKey}`);
  }
}

async function withFallback(models: Promise<Model[]>, fallback: Model[]): Promise<Model[]> {
  try {
    const result = await models;
    return result.length ? result : fallback.map((m) => ({ ...m }));
  } catch {
    return fallback.map((m) => ({ ...m }));
  }
}

export function isOpenAIChatModel(id: string): boolean {
  if (id.startsWith("gpt-image") || id.startsWith("gpt-audio")) return false;
  return ["gpt-", "o1", "o3", "o4", "chatgpt-", "ft:gpt-"].some((prefix) => id.startsWith(prefix));
}

export function parseOpenAIModels(body: any): Model[] {
  return (body?.data ?? [])
    .filter((item: any) => typeof item?.id === "string" && isOpenAIChatModel(item.id))
    .map((item: any) => model(item.id, item.id, "", catalogTime(item.created)));
}

/** OpenRouter documents `created` as when a model was added to OpenRouter. */
export function parseOpenRouterModels(body: any): Model[] {
  return (body?.data ?? [])
    .filter((item: any) => item?.id)
    .map((item: any) => model(item.id, item.name, item.description ?? "", catalogTime(item.created)));
}

function parseDatedModels(body: any): Model[] {
  return (body?.data ?? [])
    .filter((item: any) => item?.id)
    .map((item: any) => model(item.id, item.id, "", catalogTime(item.created)));
}

/** Compatible APIs don't promise `created` is kept per model, so it's left out. */
export function parseOpenAICompatibleModels(body: any): Model[] {
  return (body?.data ?? []).filter((item: any) => item?.id).map((item: any) => model(item.id));
}

async function openAICompatible(url: string, apiKey: string): Promise<Model[]> {
  const models = parseOpenAICompatibleModels(await getJson(url, bearer(apiKey)));
  if (!models.length) throw new Error("model API returned no models");
  return models;
}

export function parseXAIModels(body: any): Model[] {
  return (body?.models ?? [])
    .filter(
      (item: any) => item?.id && item.input_modalities?.includes("text") && item.output_modalities?.includes("text"),
    )
    .map((item: any) => model(item.id));
}

async function fetchAnthropic(apiKey: string): Promise<Model[]> {
  const body = await getJson("https://api.anthropic.com/v1/models?limit=1000", {
    "x-api-key": apiKey,
    "anthropic-version": "2023-06-01",
  });
  return (body?.data ?? [])
    .filter((item: any) => item?.id)
    .map((item: any) => model(item.id, item.display_name, "", validCatalogDate(new Date(item.created_at))));
}

async function fetchGoogle(apiKey: string): Promise<Model[]> {
  const body = await getJson(
    `https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000&key=${encodeURIComponent(apiKey)}`,
  );
  return (body?.models ?? [])
    .filter((item: any) => item?.supportedGenerationMethods?.includes("generateContent"))
    .map((item: any) => model(String(item.name).replace(/^models\//, ""), item.displayName, item.description ?? ""));
}

async function fetchCohere(apiKey: string): Promise<Model[]> {
  const body = await getJson("https://api.cohere.ai/v1/models?endpoint=chat&page_size=1000", bearer(apiKey));
  const models = (body?.models ?? [])
    .filter((item: any) => item?.name && !item.is_deprecated)
    .map((item: any) => model(item.name, item.name, item.description ?? ""));
  if (!models.length) throw new Error("model API returned no chat models");
  return models;
}

async function fetchFireworks(apiKey: string): Promise<Model[]> {
  const body = await getJson("https://api.fireworks.ai/inference/v1/models", bearer(apiKey));
  return (body?.data ?? [])
    .filter((item: any) => typeof item?.id === "string" && /chat|instruct/.test(item.id))
    .map((item: any) => model(item.id));
}

export function parseOllamaModels(body: any): Model[] {
  return (body?.models ?? [])
    .filter((item: any) => item?.name)
    .map((item: any) =>
      model(
        item.name,
        item.name,
        `${item.details?.parameter_size ?? ""} ${item.details?.quantization_level ?? ""}`.trim(),
      ),
    );
}

async function fetchOllama(host: string): Promise<Model[]> {
  let body: any;
  try {
    body = await getJson(`${host.replace(/\/+$/, "")}/api/tags`);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("API returned")) {
      throw new Error(`Ollama at ${host} returned ${error.message.slice(13)}`);
    }
    throw new Error(`Ollama is not reachable at ${host} (is \`ollama serve\` running?)`);
  }
  const models = parseOllamaModels(body);
  if (!models.length) {
    throw new Error(`no models installed on ${host}; pull one first, e.g. \`ollama pull gpt-oss:20b\``);
  }
  return models;
}

/** Tinker's catalogs list base models and serverless variants; only `release_date` is a date. */
async function fetchTinker(): Promise<Model[]> {
  const models: Model[] = [];
  const seen = new Set<string>();
  for (const catalog of ["models", "serverless"]) {
    let entries: any[];
    try {
      entries = await getJson(`https://tinker-docs.thinkingmachines.ai/tinker/${catalog}.json`);
    } catch (error) {
      throw new Error(`Tinker catalog: ${error instanceof Error ? error.message : String(error)}`);
    }
    for (const entry of Array.isArray(entries) ? entries : []) {
      const id = String(entry?.tinker_id ?? "").trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      let description = `${entry.context ?? ""} ${entry.type ?? ""}`.trim();
      if (catalog === "serverless") description = `${description} serverless`.trim();
      const released = entry.release_date ? validCatalogDate(new Date(entry.release_date)) : null;
      models.push(model(id, entry.name || id, description, released));
    }
  }
  if (!models.length) throw new Error("Tinker catalog returned no models");
  return models;
}

function zaiDescription(id: string): string {
  const known: Record<string, string> = {
    "glm-4.5": "GLM-4.5 flagship model",
    "glm-4.5-air": "GLM-4.5 Air (lightweight)",
    "glm-4.5-x": "GLM-4.5 X (extended)",
    "glm-4.5-airx": "GLM-4.5 AirX",
    "glm-4.5-flash": "GLM-4.5 Flash (fastest)",
    "glm-4-32b-0414-128k": "GLM-4 32B (128k context)",
  };
  return known[id] ?? (id.includes("glm-4.5") ? "GLM-4.5 model" : id.includes("glm-4") ? "GLM-4 model" : "");
}

const ANTHROPIC_STATIC = [
  model("claude-sonnet-4-5-20250929", "Claude Sonnet 4.5", "Latest flagship"),
  model("claude-3-7-sonnet-20250219", "Claude 3.7 Sonnet", "Extended context"),
  model("claude-3-5-sonnet-20241022", "Claude 3.5 Sonnet", "Balanced"),
  model("claude-3-5-haiku-20241022", "Claude 3.5 Haiku", "Fast"),
  model("claude-3-opus-20240229", "Claude 3 Opus", "Powerful"),
  model("claude-3-haiku-20240307", "Claude 3 Haiku", "Efficient"),
];

const GOOGLE_STATIC = [
  model("gemini-2.0-flash-exp", "Gemini 2.0 Flash", "Latest experimental"),
  model("gemini-2.0-flash-thinking-exp", "Gemini 2.0 Flash Thinking", "Advanced reasoning"),
  model("gemini-exp-1206", "Gemini Exp 1206", "Experimental December"),
  model("gemini-1.5-pro", "Gemini 1.5 Pro", "Most capable"),
  model("gemini-1.5-flash", "Gemini 1.5 Flash", "Fast and efficient"),
  model("gemini-1.5-flash-8b", "Gemini 1.5 Flash 8B", "Smaller and faster"),
];

const MOONSHOT_STATIC = [
  model("moonshot-v1-8k", "Moonshot v1 8K", "8K context"),
  model("moonshot-v1-32k", "Moonshot v1 32K", "32K context"),
  model("moonshot-v1-128k", "Moonshot v1 128K", "128K context"),
];

const FIREWORKS_STATIC = [
  model("accounts/fireworks/models/llama-v3p3-70b-instruct", "Llama 3.3 70B", "Latest Llama"),
  model("accounts/fireworks/models/qwen2p5-72b-instruct", "Qwen 2.5 72B", "Qwen latest"),
  model("accounts/fireworks/models/mixtral-8x22b-instruct", "Mixtral 8x22B", "MoE model"),
];
