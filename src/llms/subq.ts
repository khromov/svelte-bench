import OpenAI from "openai";
import type { ChatCompletionMessageParam } from "openai/resources/chat/completions";
import { DEFAULT_SYSTEM_PROMPT, DEFAULT_SYSTEM_PROMPT_WITH_CONTEXT } from "../utils/prompt";
import type { LLMProvider } from "./index";

const SAVANT_MODEL = "subq-savant-1.4";

function safeAPIError(error: unknown): never {
  if (!(error instanceof OpenAI.APIError)) throw error;
  const { status } = error;
  const safe = Object.assign(
    new Error(status ? `SubQ request failed (HTTP ${status})` : "SubQ API connection failed"),
    { status },
  );
  if (
    error.headers?.get("x-should-retry") === "false" ||
    (status !== undefined && status >= 400 && status < 500 && status !== 429)
  ) {
    safe.name = "NonRetryableError";
  }
  throw safe;
}

export class SubQProvider implements LLMProvider {
  readonly name = "SubQ";
  readonly fixedTemperature = 1;
  private readonly client: OpenAI;

  constructor(private readonly modelId = SAVANT_MODEL) {
    const apiKey = process.env.SUBQ_API_KEY;
    if (!apiKey) throw new Error("SUBQ_API_KEY environment variable is required");
    this.client = new OpenAI({
      baseURL: "https://api.subq.ai/v1",
      apiKey,
      organization: null,
      project: null,
      timeout: 5 * 60 * 1000,
      maxRetries: 0, // Benchmark generation already provides bounded retries.
    });
  }

  async generateCode(prompt: string, _temperature?: number, contextContent?: string): Promise<string> {
    const messages: ChatCompletionMessageParam[] = [
      { role: "system", content: contextContent ? DEFAULT_SYSTEM_PROMPT_WITH_CONTEXT : DEFAULT_SYSTEM_PROMPT },
    ];
    if (contextContent) messages.push({ role: "user", content: contextContent });
    messages.push({ role: "user", content: prompt });

    try {
      const completion = await this.client.chat.completions.create({
        model: this.modelId,
        messages,
        max_tokens: 16384,
        // Savant only supports temperature 1. The service applies it by default.
      });
      const choice = completion.choices[0];
      const content = choice?.message?.content;
      if (content?.trim()) return content;

      const error = new Error(
        choice?.finish_reason === "length"
          ? "SubQ exhausted the output budget before returning an answer"
          : "SubQ returned no answer text",
      );
      // Another completion could incur another charge, without fixing the budget.
      error.name = "NonRetryableError";
      throw error;
    } catch (error) {
      safeAPIError(error);
    }
  }

  async getModels(): Promise<string[]> {
    try {
      const { data } = await this.client.models.list();
      return data.map(({ id }) => id).filter((id) => /^subq-savant-\d+(\.\d+)+$/.test(id));
    } catch (error) {
      safeAPIError(error);
    }
  }

  getModelIdentifier(): string {
    return this.modelId;
  }
}
