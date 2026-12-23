import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type Anthropic from "@anthropic-ai/sdk";
import { ESCALATION_MESSAGE, answerQuestion } from "../src/answer.ts";
import { loadDocs, parseArticle } from "../src/docs.ts";
import { SearchIndex, tokenize } from "../src/search.ts";
import { gradeAnswer, gradeRetrieval } from "../evals/grade.ts";

const index = new SearchIndex(loadDocs("docs"));

function fakeClient(input: unknown, stopReason: Anthropic.StopReason = "tool_use") {
    const calls: unknown[] = [];
    const client = {
        messages: {
            create: async (params: unknown) => {
                calls.push(params);
                return {
                    stop_reason: stopReason,
                    content: [{ type: "tool_use", id: "t1", name: "submit_answer", input }],
                    usage: { input_tokens: 500, output_tokens: 80 },
                };
            },
        },
    };
    return { client: client as unknown as Pick<Anthropic, "messages">, calls };
}

describe("docs", () => {
    it("splits an article into one chunk per section", () => {
        const chunks = parseArticle("demo", "---\ntitle: Demo\n---\nIntro text.\n\n## First\nOne.\n\n## Second\nTwo.\n");
        assert.deepEqual(chunks.map((c) => [c.id, c.heading]), [["demo#1", "Overview"], ["demo#2", "First"], ["demo#3", "Second"]]);
    });

    it("rejects an article without a title", () => {
        assert.throws(() => parseArticle("bad", "No front matter"), /missing "title"/);
    });
});

describe("search", () => {
    it("drops stop words and stems simple suffixes", () => {
        assert.deepEqual(tokenize("How are the backups stored?", true), ["backup", "stor"]);
    });

    it("finds the right article for a paraphrased question", () => {
        assert.equal(index.search("how long do you keep backups")[0]?.chunk.articleId, "backups");
    });

    it("returns nothing for an unrelated question", () => {
        assert.deepEqual(index.search("what is the weather today"), []);
    });
});

describe("answerQuestion", () => {
    it("escalates without calling the model when nothing relevant is found", async () => {
        const { client, calls } = fakeClient({});
        const result = await answerQuestion("What's the weather like?", { client, index });
        assert.equal(result.escalate, true);
        assert.equal(result.calledModel, false);
        assert.equal(calls.length, 0);
    });

    it("returns a cited answer when the citation was retrieved", async () => {
        const { client } = fakeClient({ answer: "Backups are kept for 30 days.", sources: ["backups#1"], escalate: false });
        const result = await answerQuestion("How long are backups kept?", { client, index });
        assert.equal(result.escalate, false);
        assert.deepEqual(result.sources, ["backups#1"]);
    });

    it("escalates when the model cites an excerpt it was never given", async () => {
        const { client } = fakeClient({ answer: "Made up.", sources: ["pricing#1"], escalate: false });
        const result = await answerQuestion("How long are backups kept?", { client, index });
        assert.equal(result.escalate, true);
        assert.equal(result.answer, ESCALATION_MESSAGE);
    });

    it("escalates when the model answers without citing anything", async () => {
        const { client } = fakeClient({ answer: "Probably 30 days.", sources: [], escalate: false });
        assert.equal((await answerQuestion("How long are backups kept?", { client, index })).escalate, true);
    });

    it("escalates on a refusal or invalid output", async () => {
        const refused = fakeClient({}, "refusal");
        assert.equal((await answerQuestion("How long are backups kept?", { client: refused.client, index })).escalate, true);
        const invalid = fakeClient({ answer: 42 });
        assert.equal((await answerQuestion("How long are backups kept?", { client: invalid.client, index })).escalate, true);
    });

    it("rejects an empty question", async () => {
        const { client } = fakeClient({});
        await assert.rejects(answerQuestion("  ", { client, index }), /empty/);
    });
});

describe("grading", () => {
    const testCase = { id: "t", question: "q", expected_articles: ["backups"], must_include: ["30"] };

    it("scores retrieval by the rank of the first expected article", () => {
        assert.deepEqual(gradeRetrieval(testCase, ["billing#1", "backups#2"]), { hit: true, rank: 2 });
        assert.deepEqual(gradeRetrieval(testCase, ["billing#1"]), { hit: false, rank: null });
    });

    it("checks escalation, citation and required phrases separately", () => {
        const checks = gradeAnswer(testCase, { answer: "Kept for 30 days.", sources: ["backups#1"], escalate: false });
        assert.ok(checks.every((c) => c.pass));

        const failed = gradeAnswer(testCase, { answer: "A while.", sources: ["billing#1"], escalate: false });
        assert.deepEqual(failed.filter((c) => !c.pass).map((c) => c.name), ["citation", 'includes "30"']);
    });
});
