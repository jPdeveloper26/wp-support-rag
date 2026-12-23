import { parseArgs } from "node:util";
import { answerQuestion } from "./answer.ts";
import { createModel, createRetriever, loadEnv } from "./setup.ts";

async function main(): Promise<void> {
    const { values, positionals } = parseArgs({
        allowPositionals: true,
        options: {
            provider: { type: "string", default: "ollama" },
            model: { type: "string" },
            search: { type: "string", default: "bm25" },
            debug: { type: "boolean", default: false },
        },
    });

    const question = positionals.join(" ");
    if (!question.trim()) {
        throw new Error('Usage: npm run ask -- "How long are backups kept?" [--provider ollama|claude] [--search bm25|embedding|hybrid] [--debug]');
    }

    loadEnv();
    const model = createModel(values.provider, values.model);
    const retriever = await createRetriever(values.search);
    const result = await answerQuestion(question, { model, retriever });

    console.log(result.answer);
    if (result.sources.length) console.log(`\nSources: ${result.sources.join(", ")}`);
    if (result.escalate) console.log("(escalated to a team member)");

    if (values.debug) {
        console.error(`\n${model.name}, ${retriever.name} search`);
        console.error(`retrieved: ${result.retrieved.join(", ") || "none"}`);
        console.error(`model called: ${result.calledModel}, tokens ${result.usage.input_tokens} in / ${result.usage.output_tokens} out`);
    }
}

main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : "An unknown error occurred.");
    process.exitCode = 1;
});
