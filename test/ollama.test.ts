import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { loadDocs } from "../src/docs.ts";
import { OllamaModel } from "../src/models.ts";
import { OllamaClient } from "../src/ollama.ts";
import { Bm25Retriever, EmbeddingRetriever, HybridRetriever } from "../src/retriever.ts";
import { SearchIndex } from "../src/search.ts";

type Handler = (path: string, body: Record<string, unknown>) => { status?: number; body: unknown };

function fakeOllama(handler: Handler) {
    const requests: { path: string; body: Record<string, unknown> }[] = [];
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
        const path = new URL(String(input)).pathname;
        const body = JSON.parse(String(init?.body ?? "{}"));
        requests.push({ path, body });
        const { status = 200, body: response } = handler(path, body);
        return new Response(JSON.stringify(response), { status });
    }) as typeof fetch;
    return { client: new OllamaClient("http://localhost:11434", fetchImpl), requests };
}

// A tiny fake embedding: one dimension per keyword, enough to test ranking.
const KEYWORDS = ["backup", "restore", "checkout", "payment", "billing", "refund"];
const embedText = (text: string) => KEYWORDS.map((word) => (text.toLowerCase().includes(word) ? 1 : 0.01));

const chunks = loadDocs("docs");

describe("OllamaClient", () => {
    it("requests structured output with thinking off and temperature 0", async () => {
        const { client, requests } = fakeOllama(() => ({ body: { message: { content: "{}" }, prompt_eval_count: 12, eval_count: 3 } }));
        const result = await client.chat("qwen3:8b", [{ role: "user", content: "hi" }], { type: "object" });

        assert.equal(requests[0]?.path, "/api/chat");
        assert.deepEqual(requests[0]?.body.format, { type: "object" });
        assert.equal(requests[0]?.body.think, false);
        assert.equal(requests[0]?.body.stream, false);
        assert.deepEqual(result.usage, { input_tokens: 12, output_tokens: 3 });
    });

    it("explains a missing model", async () => {
        const { client } = fakeOllama(() => ({ status: 404, body: { error: 'model "qwen3:8b" not found, try pulling it first' } }));
        await assert.rejects(client.chat("qwen3:8b", [], {}), /not found, try pulling it first/);
    });

    it("says when Ollama isn't running", async () => {
        const client = new OllamaClient("http://localhost:11434", (async () => {
            throw new Error("connect ECONNREFUSED");
        }) as typeof fetch);
        await assert.rejects(client.embed("nomic-embed-text", ["x"]), /Is Ollama running\?/);
    });
});

describe("OllamaModel", () => {
    it("parses the JSON answer", async () => {
        const answer = { answer: "Kept 30 days.", sources: ["backups#1"], escalate: false };
        const { client } = fakeOllama(() => ({ body: { message: { content: JSON.stringify(answer) } } }));
        const output = await new OllamaModel(client).generate("system", "user", {});
        assert.deepEqual(output.output, answer);
    });

    it("returns no output for text that isn't JSON, so the answer escalates", async () => {
        const { client } = fakeOllama(() => ({ body: { message: { content: "Sure! Here is the answer" } } }));
        assert.equal((await new OllamaModel(client).generate("system", "user", {})).output, undefined);
    });
});

describe("retrievers", () => {
    const embeddings = () => fakeOllama((_path, body) => ({
        body: { embeddings: (body.input as string[]).map(embedText) },
    }));

    it("embedding search ranks the matching article first and uses nomic prefixes", async () => {
        const { client, requests } = embeddings();
        const retriever = await new EmbeddingRetriever(chunks, client).init();
        const { hits } = await retriever.search("how do I restore a backup", 3);

        assert.equal(hits[0]?.chunk.articleId, "backups");
        assert.ok((requests[0]?.body.input as string[])[0]!.startsWith("search_document: "));
        assert.ok((requests[1]?.body.input as string[])[0]!.startsWith("search_query: "));
    });

    it("hybrid search merges both rankings and is confident if either one is", async () => {
        const { client } = embeddings();
        const embedding = await new EmbeddingRetriever(chunks, client).init();
        const hybrid = new HybridRetriever(new Bm25Retriever(new SearchIndex(chunks)), embedding);

        const result = await hybrid.search("customers get a payment error at checkout", 4);
        assert.equal(result.hits[0]?.chunk.articleId, "woocommerce-checkout");
        assert.equal(result.confident, true);
    });
});
