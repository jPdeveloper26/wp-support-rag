import type Anthropic from "@anthropic-ai/sdk";
import type { OllamaClient } from "./ollama.ts";

export interface ModelOutput {
    output: unknown;
    refused: boolean;
    usage: { input_tokens: number; output_tokens: number };
}

// One interface for every model provider. answer.ts doesn't know which one it is talking to.
export interface AnswerModel {
    readonly name: string;
    generate(system: string, user: string, schema: Record<string, unknown>): Promise<ModelOutput>;
}

type MessagesClient = { messages: Pick<Anthropic["messages"], "create"> };

export class ClaudeModel implements AnswerModel {
    readonly name: string;
    private readonly client: MessagesClient;

    constructor(client: MessagesClient, model = "claude-haiku-5-5") {
        this.client = client;
        this.name = `claude:${model}`;
    }

    async generate(system: string, user: string, schema: Record<string, unknown>): Promise<ModelOutput> {
        const response = await this.client.messages.create({
            model: this.name.slice("claude:".length),
            max_tokens: 800,
            system,
            tools: [{
                name: "submit_answer",
                description: "Submit the answer for the customer.",
                input_schema: schema as Anthropic.Tool.InputSchema,
                strict: true,
            }],
            tool_choice: { type: "tool", name: "submit_answer" },
            messages: [{ role: "user", content: user }],
        });

        const toolUse = response.content.find((block) => block.type === "tool_use");
        return {
            output: toolUse?.type === "tool_use" ? toolUse.input : undefined,
            refused: response.stop_reason === "refusal",
            usage: { input_tokens: response.usage.input_tokens, output_tokens: response.usage.output_tokens },
        };
    }
}

export class OllamaModel implements AnswerModel {
    readonly name: string;
    private readonly ollama: OllamaClient;
    private readonly model: string;

    constructor(ollama: OllamaClient, model = "qwen3:8b") {
        this.ollama = ollama;
        this.model = model;
        this.name = `ollama:${model}`;
    }

    async generate(system: string, user: string, schema: Record<string, unknown>): Promise<ModelOutput> {
        const { content, usage } = await this.ollama.chat(this.model, [
            { role: "system", content: system },
            { role: "user", content: user },
        ], schema);

        let output: unknown;
        try {
            output = JSON.parse(content);
        } catch {
            output = undefined;
        }
        return { output, refused: false, usage };
    }
}
