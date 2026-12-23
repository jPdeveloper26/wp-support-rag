import { existsSync } from "node:fs";
import { parseArgs } from "node:util";
import Anthropic from "@anthropic-ai/sdk";
import { DEFAULT_MODEL, answerQuestion } from "./answer.ts";
import { loadDocs } from "./docs.ts";
import { SearchIndex } from "./search.ts";

async function main(): Promise<void> {
    const { values, positionals } = parseArgs({
        allowPositionals: true,
        options: {
            model: { type: "string", default: process.env.ANTHROPIC_MODEL ?? DEFAULT_MODEL },
            debug: { type: "boolean", default: false },
        },
    });

    const question = positionals.join(" ");
    if (!question.trim()) {
        throw new Error('Usage: npm run ask -- "How long are backups kept?" [--debug]');
    }

    if (existsSync(".env")) process.loadEnvFile(".env");
    if (!process.env.ANTHROPIC_API_KEY) {
        throw new Error("ANTHROPIC_API_KEY is not set. Copy .env.example to .env and add your key.");
    }

    const index = new SearchIndex(loadDocs("docs"));
    const result = await answerQuestion(question, { client: new Anthropic({ maxRetries: 3 }), index, model: values.model });

    console.log(result.answer);
    console.log(result.sources.length ? `\nSources: ${result.sources.join(", ")}` : "");
    if (result.escalate) console.log("(escalated to a team member)");

    if (values.debug) {
        console.error(`\nretrieved: ${result.retrieved.join(", ") || "none"}`);
        console.error(`model called: ${result.calledModel}, tokens ${result.usage.input_tokens} in / ${result.usage.output_tokens} out`);
    }
}

main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : "An unknown error occurred.");
    process.exitCode = 1;
});
