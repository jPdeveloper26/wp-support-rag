import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { SYSTEM_PROMPT, buildUserMessage } from "./prompt.ts";
import type { SearchIndex } from "./search.ts";

export const DEFAULT_MODEL = "claude-haiku-5-5";
export const ESCALATION_MESSAGE = "I don't have that in our help center, so I'm passing your question to the team. Someone will follow up soon.";

const AnswerSchema = z.strictObject({
    answer: z.string().describe("The reply to the customer."),
    sources: z.array(z.string()).describe("Ids of the excerpts used, such as backups#2. Empty when escalating with no answer."),
    escalate: z.boolean().describe("true when the excerpts don't fully answer the question."),
});

const { $schema: _unused, ...answerJsonSchema } = z.toJSONSchema(AnswerSchema) as Record<string, unknown>;

type MessagesClient = { messages: Pick<Anthropic["messages"], "create"> };

export interface AnswerOptions {
    client: MessagesClient;
    index: SearchIndex;
    model?: string;
    topK?: number;
    minScore?: number;
}

export interface AnswerResult {
    answer: string;
    sources: string[];
    escalate: boolean;
    retrieved: string[];
    calledModel: boolean;
    usage: { input_tokens: number; output_tokens: number };
}

export async function answerQuestion(question: string, options: AnswerOptions): Promise<AnswerResult> {
    const trimmed = question.trim();
    if (!trimmed) throw new Error("The question is empty.");
    if (trimmed.length > 2000) throw new Error("The question is too long (limit 2,000 characters).");

    const hits = options.index.search(trimmed, options.topK ?? 4);
    const retrieved = hits.map((hit) => hit.chunk.id);
    const noUsage = { input_tokens: 0, output_tokens: 0 };

    // Nothing relevant found: escalate without paying for a model call.
    if (hits.length === 0 || hits[0]!.score < (options.minScore ?? 2)) {
        return { answer: ESCALATION_MESSAGE, sources: [], escalate: true, retrieved, calledModel: false, usage: noUsage };
    }

    const response = await options.client.messages.create({
        model: options.model ?? DEFAULT_MODEL,
        max_tokens: 800,
        system: SYSTEM_PROMPT,
        tools: [{
            name: "submit_answer",
            description: "Submit the answer for the customer.",
            input_schema: answerJsonSchema as Anthropic.Tool.InputSchema,
            strict: true,
        }],
        tool_choice: { type: "tool", name: "submit_answer" },
        messages: [{ role: "user", content: buildUserMessage(trimmed, hits) }],
    });

    const usage = { input_tokens: response.usage.input_tokens, output_tokens: response.usage.output_tokens };
    const toolUse = response.content.find((block) => block.type === "tool_use");
    const parsed = AnswerSchema.safeParse(toolUse?.type === "tool_use" ? toolUse.input : undefined);

    if (response.stop_reason === "refusal" || !parsed.success) {
        return { answer: ESCALATION_MESSAGE, sources: [], escalate: true, retrieved, calledModel: true, usage };
    }

    // A citation must point to an excerpt we actually sent. Anything else is made up.
    const sources = [...new Set(parsed.data.sources)];
    const invented = sources.filter((id) => !retrieved.includes(id));
    if (invented.length > 0 || (!parsed.data.escalate && sources.length === 0)) {
        return { answer: ESCALATION_MESSAGE, sources: [], escalate: true, retrieved, calledModel: true, usage };
    }

    return { ...parsed.data, sources, retrieved, calledModel: true, usage };
}
