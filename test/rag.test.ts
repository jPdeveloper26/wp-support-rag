import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ESCALATION_MESSAGE, answerQuestion } from "../src/answer.ts";
import { loadDocs, parseArticle } from "../src/docs.ts";
import type { AnswerModel, ModelOutput } from "../src/models.ts";
import { Bm25Retriever } from "../src/retriever.ts";
import { SearchIndex, tokenize } from "../src/search.ts";
import { gradeAnswer, gradeRetrieval } from "../evals/grade.ts";

const index = new SearchIndex(loadDocs("docs"));
const retriever = new Bm25Retriever(index);

function fakeModel(output: unknown, refused = false) {
    const calls: { system: string; user: string }[] = [];
    const model: AnswerModel = {
        name: "fake",
        generate: async (system, user): Promise<ModelOutput> => {
            calls.push({ system, user });
            return { output, refused, usage: { input_tokens: 500, output_tokens: 80 } };
        },
    };
    return { model, calls };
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
        const { model, calls } = fakeModel({});
        const result = await answerQuestion("What's the weather like?", { model, retriever });
        assert.equal(result.escalate, true);
        assert.equal(result.calledModel, false);
        assert.equal(calls.length, 0);
    });

    it("sends the retrieved excerpts and returns a cited answer", async () => {
        const { model, calls } = fakeModel({ answer: "Backups are kept for 30 days.", sources: ["backups#1"], escalate: false });
        const result = await answerQuestion("How long are backups kept?", { model, retriever });
        assert.equal(result.escalate, false);
        assert.deepEqual(result.sources, ["backups#1"]);
        assert.match(calls[0]!.user, /<excerpt id="backups#1"/);
    });

    it("escalates when the model cites an excerpt it was never given", async () => {
        const { model } = fakeModel({ answer: "Made up.", sources: ["pricing#1"], escalate: false });
        const result = await answerQuestion("How long are backups kept?", { model, retriever });
        assert.equal(result.escalate, true);
        assert.equal(result.answer, ESCALATION_MESSAGE);
    });

    it("escalates when the model answers without citing anything", async () => {
        const { model } = fakeModel({ answer: "Probably 30 days.", sources: [], escalate: false });
        assert.equal((await answerQuestion("How long are backups kept?", { model, retriever })).escalate, true);
    });

    it("escalates on a refusal or output that doesn't match the schema", async () => {
        assert.equal((await answerQuestion("How long are backups kept?", { model: fakeModel({}, true).model, retriever })).escalate, true);
        assert.equal((await answerQuestion("How long are backups kept?", { model: fakeModel({ answer: 42 }).model, retriever })).escalate, true);
        assert.equal((await answerQuestion("How long are backups kept?", { model: fakeModel(undefined).model, retriever })).escalate, true);
    });

    it("rejects an empty question", async () => {
        await assert.rejects(answerQuestion("  ", { model: fakeModel({}).model, retriever }), /empty/);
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
