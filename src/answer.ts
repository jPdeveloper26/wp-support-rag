import { z } from "zod";
import type { AnswerModel } from "./models.ts";
import { SYSTEM_PROMPT, buildUserMessage } from "./prompt.ts";
import type { Retriever } from "./retriever.ts";

export const ESCALATION_MESSAGE = "I don't have that in our help center, so I'm passing your question to the team. Someone will follow up soon.";

const AnswerSchema = z.strictObject({
    answer: z.string().describe("The reply to the customer."),
    sources: z.array(z.string()).describe("Ids of the excerpts used, such as backups#2. Empty when escalating with no answer."),
    escalate: z.boolean().describe("true when the excerpts don't fully answer the question."),
});

const { $schema: _unused, ...answerJsonSchema } = z.toJSONSchema(AnswerSchema) as Record<string, unknown>;

export interface AnswerOptions {
    model: AnswerModel;
    retriever: Retriever;
    topK?: number;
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

    const { hits, confident } = await options.retriever.search(trimmed, options.topK ?? 4);
    const retrieved = hits.map((hit) => hit.chunk.id);
    const escalate = (usage = { input_tokens: 0, output_tokens: 0 }, calledModel = false): AnswerResult =>
        ({ answer: ESCALATION_MESSAGE, sources: [], escalate: true, retrieved, calledModel, usage });

    // Nothing relevant found: escalate without paying for a model call.
    if (hits.length === 0 || !confident) return escalate();

    const { output, refused, usage } = await options.model.generate(SYSTEM_PROMPT, buildUserMessage(trimmed, hits), answerJsonSchema);
    const parsed = AnswerSchema.safeParse(output);
    if (refused || !parsed.success) return escalate(usage, true);

    // A citation must point to an excerpt we actually sent. Anything else is made up.
    const sources = [...new Set(parsed.data.sources)];
    const invented = sources.filter((id) => !retrieved.includes(id));
    if (invented.length > 0 || (!parsed.data.escalate && sources.length === 0)) return escalate(usage, true);

    return { ...parsed.data, sources, retrieved, calledModel: true, usage };
}
