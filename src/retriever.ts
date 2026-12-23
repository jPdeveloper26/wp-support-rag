import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Chunk } from "./docs.ts";
import type { OllamaClient } from "./ollama.ts";
import type { SearchHit, SearchIndex } from "./search.ts";

export interface Retrieval {
    hits: SearchHit[];
    // false when nothing found is a good enough match to answer from: the question escalates
    // without a model call.
    confident: boolean;
}

export interface Retriever {
    readonly name: string;
    search(question: string, limit: number): Promise<Retrieval>;
}

export class Bm25Retriever implements Retriever {
    readonly name = "bm25";
    private readonly index: SearchIndex;
    private readonly minScore: number;

    constructor(index: SearchIndex, minScore = 2) {
        this.index = index;
        this.minScore = minScore;
    }

    async search(question: string, limit: number): Promise<Retrieval> {
        const hits = this.index.search(question, limit);
        return { hits, confident: (hits[0]?.score ?? 0) >= this.minScore };
    }
}

function cosine(a: number[], b: number[]): number {
    let dot = 0;
    let normA = 0;
    let normB = 0;
    for (let i = 0; i < a.length; i++) {
        dot += a[i]! * b[i]!;
        normA += a[i]! * a[i]!;
        normB += b[i]! * b[i]!;
    }
    return dot / (Math.sqrt(normA) * Math.sqrt(normB) || 1);
}

const chunkText = (chunk: Chunk) => `${chunk.title}. ${chunk.heading}. ${chunk.text}`;

export class EmbeddingRetriever implements Retriever {
    readonly name = "embedding";
    private vectors: number[][] = [];
    private readonly chunks: Chunk[];
    private readonly ollama: OllamaClient;
    private readonly model: string;
    private readonly minSimilarity: number;
    private readonly cacheFile: string | undefined;

    constructor(chunks: Chunk[], ollama: OllamaClient, options: { model?: string; minSimilarity?: number; cacheFile?: string } = {}) {
        this.chunks = chunks;
        this.ollama = ollama;
        this.model = options.model ?? "nomic-embed-text";
        this.minSimilarity = options.minSimilarity ?? 0.6;
        this.cacheFile = options.cacheFile;
    }

    // nomic-embed-text expects these task prefixes on documents and queries.
    async init(): Promise<this> {
        const texts = this.chunks.map((chunk) => `search_document: ${chunkText(chunk)}`);
        const key = createHash("sha256").update(this.model + texts.join("\n")).digest("hex");

        if (this.cacheFile && existsSync(this.cacheFile)) {
            const cached = JSON.parse(readFileSync(this.cacheFile, "utf8")) as { key: string; vectors: number[][] };
            if (cached.key === key) {
                this.vectors = cached.vectors;
                return this;
            }
        }

        this.vectors = await this.ollama.embed(this.model, texts);
        if (this.cacheFile) {
            mkdirSync(dirname(this.cacheFile), { recursive: true });
            writeFileSync(this.cacheFile, JSON.stringify({ key, vectors: this.vectors }));
        }
        return this;
    }

    async search(question: string, limit: number): Promise<Retrieval> {
        if (this.vectors.length !== this.chunks.length) throw new Error("Call init() before searching.");
        const [query] = await this.ollama.embed(this.model, [`search_query: ${question}`]);

        const hits = this.chunks
            .map((chunk, i) => ({ chunk, score: cosine(query!, this.vectors[i]!) }))
            .sort((a, b) => b.score - a.score)
            .slice(0, limit);

        return { hits, confident: (hits[0]?.score ?? 0) >= this.minSimilarity };
    }
}

// Reciprocal rank fusion: combines two rankings by position, so the different score scales
// of BM25 and cosine similarity don't need to be compared.
export class HybridRetriever implements Retriever {
    readonly name = "hybrid";
    private readonly first: Retriever;
    private readonly second: Retriever;

    constructor(first: Retriever, second: Retriever) {
        this.first = first;
        this.second = second;
    }

    async search(question: string, limit: number): Promise<Retrieval> {
        const [a, b] = await Promise.all([this.first.search(question, limit * 2), this.second.search(question, limit * 2)]);
        const scores = new Map<string, SearchHit>();

        for (const result of [a, b]) {
            result.hits.forEach((hit, rank) => {
                const existing = scores.get(hit.chunk.id);
                const score = (existing?.score ?? 0) + 1 / (60 + rank + 1);
                scores.set(hit.chunk.id, { chunk: hit.chunk, score });
            });
        }

        const hits = [...scores.values()].sort((x, y) => y.score - x.score).slice(0, limit);
        return { hits, confident: a.confident || b.confident };
    }
}
