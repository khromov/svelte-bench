import { DEFAULT_SYSTEM_PROMPT, DEFAULT_SYSTEM_PROMPT_WITH_CONTEXT } from "../utils/prompt";
import type { LLMProvider } from "./index";
import { log } from "../utils/tui-events";

interface GeminiResponse {
  candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] } }[];
}

function modelPath(model: string, vertex: boolean) {
  if (model.includes("..") || /[?&]/.test(model)) {
    throw new Error("invalid model parameter");
  }
  if (!vertex) {
    return /^(models|tunedModels)\//.test(model) ? model : `models/${model}`;
  }
  if (/^(publishers|projects|models)\//.test(model)) return model;
  const [publisher, name] = model.split("/", 2);
  return name === undefined ? `publishers/google/models/${model}` : `publishers/${publisher}/models/${name}`;
}

export class GoogleGenAIProvider implements LLMProvider {
  private readonly apiKey: string;
  private readonly vertex =
    (process.env.GOOGLE_GENAI_USE_ENTERPRISE ?? process.env.GOOGLE_GENAI_USE_VERTEXAI)?.toLowerCase() === "true";
  private readonly baseUrl = this.vertex
    ? process.env.GOOGLE_VERTEX_BASE_URL || "https://aiplatform.googleapis.com"
    : process.env.GOOGLE_GEMINI_BASE_URL || "https://generativelanguage.googleapis.com";
  private modelId: string;
  name = "Google";

  constructor(modelId?: string) {
    const apiKey = process.env.GOOGLE_API_KEY || process.env.GEMINI_API_KEY;
    if (!apiKey) {
      throw new Error("GEMINI_API_KEY environment variable is required");
    }
    this.apiKey = apiKey;
    // Default to gemini-2.0-flash-exp if no model specified
    this.modelId = modelId || "gemini-2.0-flash-exp";
  }

  /**
   * Generate code from a prompt using Google Gemini
   * @param prompt The prompt to send to the LLM
   * @param temperature Optional temperature parameter for controlling randomness (defaults to the model setting)
   * @param contextContent Optional context content to include in prompts
   * @returns The generated code
   */
  async generateCode(prompt: string, temperature?: number, contextContent?: string): Promise<string> {
    try {
      log(`🤖 Generating code with Google Gemini using model: ${this.modelId} (temp: ${temperature ?? "default"})...`);

      const systemPrompt = contextContent ? DEFAULT_SYSTEM_PROMPT_WITH_CONTEXT : DEFAULT_SYSTEM_PROMPT;

      const promptWithContext = contextContent
        ? `${systemPrompt}\n\n${contextContent}\n\n${prompt}`
        : `${systemPrompt}\n\n${prompt}`;

      const version = this.vertex ? "v1beta1" : "v1";
      const path = modelPath(this.modelId, this.vertex);
      const response = await fetch(`${this.baseUrl.replace(/\/$/, "")}/${version}/${path}:generateContent`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": this.apiKey },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: promptWithContext }] }],
          generationConfig: temperature === undefined ? undefined : { temperature },
        }),
      });

      if (!response.ok) {
        const body = response.headers.get("content-type")?.includes("application/json")
          ? await response.json()
          : { error: { message: await response.text(), code: response.status, status: response.statusText } };
        throw new Error(JSON.stringify(body));
      }

      const result: GeminiResponse = await response.json();
      const parts = result.candidates?.[0]?.content?.parts ?? [];
      return parts
        .filter((part) => !part.thought && typeof part.text === "string")
        .map((part) => part.text)
        .join("");
    } catch (error) {
      console.error("Error generating code with Google Gemini:", error);
      throw new Error(`Failed to generate code: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /**
   * Get all available models for this provider
   * @returns Array of model identifiers
   */
  getModels(): string[] {
    // Return empty array since models are now dynamically validated
    return [];
  }

  /**
   * Get the model identifier that was used for generation
   * @returns The model identifier string
   */
  getModelIdentifier(): string {
    return this.modelId;
  }
}
