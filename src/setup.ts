import { existsSync } from "node:fs";
import Anthropic from "@anthropic-ai/sdk";
import { loadDocs } from "./docs.ts";
import { type AnswerModel, ClaudeModel, OllamaModel } from "./models.ts";
import { OLLAMA_URL, OllamaClient } from "./ollama.ts";
import { Bm25Retriever, EmbeddingRetriever, HybridRetriever, type Retriever } from "./retriever.ts";
import { DEFAULT_SEARCH, SearchIndex, type SearchOptions } from "./search.ts";

export type Provider = "claude" | "ollama";
export type SearchMode = "bm25" | "embedding" | "hybrid";

export function loadEnv(): void {
    if (existsSync(".env")) process.loadEnvFile(".env");
}

export function ollamaClient(): OllamaClient {
    return new OllamaClient(process.env.OLLAMA_URL ?? OLLAMA_URL);
}

export async function createRetriever(mode: string, bm25Options: SearchOptions = DEFAULT_SEARCH): Promise<Retriever> {
    const chunks = loadDocs("docs");
    const bm25 = new Bm25Retriever(new SearchIndex(chunks, bm25Options));
    if (mode === "bm25") return bm25;

    const embedding = await new EmbeddingRetriever(chunks, ollamaClient(), {
        model: process.env.OLLAMA_EMBED_MODEL ?? "nomic-embed-text",
        cacheFile: ".cache/embeddings.json",
    }).init();
    if (mode === "embedding") return embedding;
    if (mode === "hybrid") return new HybridRetriever(bm25, embedding);

    throw new Error(`Unknown search mode "${mode}". Use bm25, embedding or hybrid.`);
}

export function createModel(provider: string, model?: string): AnswerModel {
    if (provider === "ollama") return new OllamaModel(ollamaClient(), model ?? process.env.OLLAMA_MODEL ?? "qwen3:8b");

    if (provider === "claude") {
        if (!process.env.ANTHROPIC_API_KEY) {
            throw new Error("ANTHROPIC_API_KEY is not set. Add it to .env, or use --provider ollama.");
        }
        return new ClaudeModel(new Anthropic({ maxRetries: 3 }), model ?? process.env.ANTHROPIC_MODEL ?? "claude-haiku-5-5");
    }

    throw new Error(`Unknown provider "${provider}". Use claude or ollama.`);
}
