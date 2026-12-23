// Minimal client for a local Ollama server (https://ollama.com), using its native REST API.

type Fetch = typeof fetch;

export const OLLAMA_URL = "http://localhost:11434";

export interface ChatMessage {
    role: "system" | "user" | "assistant";
    content: string;
}

export class OllamaClient {
    private readonly baseUrl: string;
    private readonly fetchImpl: Fetch;

    constructor(baseUrl: string = OLLAMA_URL, fetchImpl: Fetch = fetch) {
        this.baseUrl = baseUrl.replace(/\/+$/, "");
        this.fetchImpl = fetchImpl;
    }

    private async post(path: string, body: unknown, timeoutMs: number): Promise<Record<string, unknown>> {
        let response: Response;
        try {
            response = await this.fetchImpl(`${this.baseUrl}${path}`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(body),
                signal: AbortSignal.timeout(timeoutMs),
            });
        } catch (error: unknown) {
            const detail = error instanceof Error ? error.message : String(error);
            throw new Error(`Could not reach Ollama at ${this.baseUrl} (${detail}). Is Ollama running?`);
        }

        const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
        if (!response.ok) {
            const message = typeof data.error === "string" ? data.error : `HTTP ${response.status}`;
            throw new Error(`Ollama ${path} failed: ${message}`);
        }
        return data;
    }

    async embed(model: string, inputs: string[]): Promise<number[][]> {
        const data = await this.post("/api/embed", { model, input: inputs }, 120_000);
        if (!Array.isArray(data.embeddings) || data.embeddings.length !== inputs.length) {
            throw new Error(`Ollama returned no embeddings for model ${model}.`);
        }
        return data.embeddings as number[][];
    }

    // `format` takes a JSON schema, and Ollama constrains the output to match it.
    async chat(model: string, messages: ChatMessage[], format: Record<string, unknown>) {
        const data = await this.post("/api/chat", {
            model,
            messages,
            format,
            stream: false,
            think: false,
            options: { temperature: 0 },
        }, 300_000);

        const message = data.message as { content?: unknown } | undefined;
        return {
            content: typeof message?.content === "string" ? message.content : "",
            usage: {
                input_tokens: typeof data.prompt_eval_count === "number" ? data.prompt_eval_count : 0,
                output_tokens: typeof data.eval_count === "number" ? data.eval_count : 0,
            },
        };
    }
}
