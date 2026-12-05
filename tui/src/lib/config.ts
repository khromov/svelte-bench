import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** The repository root: two levels above `tui/src/lib`. */
export const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

/** Ollama runs locally and needs no key: its "key" is the host URL instead. */
export const OLLAMA_ENV_KEY = "OLLAMA_HOST";
export const ZAI_CODING_PROVIDER_KEY = "zai-coding";
export const DEFAULT_OLLAMA_HOST = "http://127.0.0.1:11434";

export interface Provider {
  /** Display name. */
  name: string;
  /** The environment variable holding its key. */
  envKey: string;
  /** Identifies the provider for validation and model discovery; usually the env key. */
  key: string;
  /** The provider id the benchmark's `DEBUG_PROVIDER` takes. */
  id: string;
}

const PROVIDERS: Omit<Provider, "key">[] = [
  { name: "OpenAI", envKey: "OPENAI_API_KEY", id: "openai" },
  { name: "Anthropic", envKey: "ANTHROPIC_API_KEY", id: "anthropic" },
  { name: "Google (Gemini)", envKey: "GOOGLE_API_KEY", id: "google" },
  { name: "OpenRouter", envKey: "OPENROUTER_API_KEY", id: "openrouter" },
  { name: "Groq", envKey: "GROQ_API_KEY", id: "groq" },
  { name: "DeepSeek", envKey: "DEEPSEEK_API_KEY", id: "deepseek" },
  { name: "xAI (Grok)", envKey: "XAI_API_KEY", id: "xai" },
  { name: "Mistral", envKey: "MISTRAL_API_KEY", id: "mistral" },
  { name: "Cohere", envKey: "COHERE_API_KEY", id: "cohere" },
  { name: "Fireworks", envKey: "FIREWORKS_API_KEY", id: "fireworks" },
  { name: "Meta", envKey: "META_API_KEY", id: "meta" },
  { name: "MiniMax", envKey: "MINIMAX_API_KEY", id: "minimax" },
  { name: "Cursor", envKey: "CURSOR_API_KEY", id: "cursor" },
  { name: "SubQ", envKey: "SUBQ_API_KEY", id: "subq" },
  { name: "Reflection", envKey: "REFLECTION_API_KEY", id: "reflection" },
  { name: "Qwen", envKey: "QWEN_API_KEY", id: "qwen" },
  { name: "Thinking Machines Tinker", envKey: "TM_TINKER_API_KEY", id: "tinker" },
  { name: "Moonshot", envKey: "MOONSHOT_API_KEY", id: "moonshot" },
  { name: "Ollama (local)", envKey: OLLAMA_ENV_KEY, id: "ollama" },
  { name: "Z.ai", envKey: "Z_AI_API_KEY", id: "zai" },
];

/** Every supported provider, sorted by name. */
export function allProviders(): Provider[] {
  const providers: Provider[] = PROVIDERS.map((provider) => ({ ...provider, key: provider.envKey }));
  // Z.ai's Coding Plan shares the Z.ai key but has its own endpoint and catalog.
  providers.push({
    name: "Z.ai (Coding Plan)",
    envKey: "Z_AI_API_KEY",
    key: ZAI_CODING_PROVIDER_KEY,
    id: "zai-coding",
  });
  return providers.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
}

export function requiresApiKey(provider: Provider): boolean {
  return provider.envKey !== OLLAMA_ENV_KEY;
}

export interface Config {
  /** `*_API_KEY` values from `.env`. */
  apiKeys: Record<string, string>;
  ollamaHost: string;
}

export function envPath(root = projectRoot): string {
  return join(root, ".env");
}

/** Reads `KEY=value` lines, skipping comments, blank lines and surrounding quotes. */
export function parseEnv(source: string): Map<string, string> {
  const values = new Map<string, string>();
  for (const raw of source.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const at = line.indexOf("=");
    if (at <= 0) continue;
    const key = line
      .slice(0, at)
      .replace(/^export\s+/, "")
      .trim();
    let value = line.slice(at + 1).trim();
    if (value.length >= 2 && (value[0] === '"' || value[0] === "'") && value.at(-1) === value[0]) {
      value = value.slice(1, -1);
    }
    values.set(key, value);
  }
  return values;
}

export function loadConfig(path = envPath()): Config {
  const config: Config = { apiKeys: {}, ollamaHost: "" };
  if (!existsSync(path)) return config;
  for (const [key, value] of parseEnv(readFileSync(path, "utf8"))) {
    if (key.endsWith("_API_KEY")) config.apiKeys[key] = value;
    if (key === OLLAMA_ENV_KEY) config.ollamaHost = value;
  }
  return config;
}

/**
 * Writes keys into `.env`, updating lines in place so the file's order and comments survive,
 * and appending keys it doesn't have yet.
 */
export function saveApiKeys(keys: Record<string, string>, path = envPath()): void {
  const source = existsSync(path) ? readFileSync(path, "utf8") : "# SvelteBench configuration\n";
  const pending = new Map(Object.entries(keys).filter(([, value]) => value !== ""));
  const lines = source.split("\n").map((line) => {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line);
    const key = match?.[1];
    if (key && pending.has(key)) {
      const value = pending.get(key) ?? "";
      pending.delete(key);
      return `${key}=${value}`;
    }
    return line;
  });
  while (lines.length && lines.at(-1) === "") lines.pop();
  for (const [key, value] of pending) lines.push(`${key}=${value}`);
  writeFileSync(path, `${lines.join("\n")}\n`, { mode: 0o600 });
}

/**
 * The key the benchmark would use for a provider. Ollama's is its host: the real environment
 * wins over `.env`, as dotenv never overrides it, then the default local host.
 */
export function apiKeyFor(config: Config, provider: Provider, env: NodeJS.ProcessEnv = process.env): string {
  if (provider.envKey === OLLAMA_ENV_KEY) {
    return env[OLLAMA_ENV_KEY] || config.ollamaHost || DEFAULT_OLLAMA_HOST;
  }
  const key = config.apiKeys[provider.envKey] || env[provider.envKey] || "";
  // GEMINI_API_KEY is the legacy name the CLI and .env.example use.
  if (!key && provider.envKey === "GOOGLE_API_KEY") {
    return config.apiKeys.GEMINI_API_KEY || env.GEMINI_API_KEY || "";
  }
  return key;
}

/** Replaces every occurrence of a secret in a message. */
export function redact(message: string, secret: string): string {
  return secret ? message.replaceAll(secret, "[redacted]") : message;
}
