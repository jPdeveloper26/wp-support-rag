import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { answerQuestion } from "../src/answer.ts";
import { PROMPT_VERSION } from "../src/prompt.ts";
import { DEFAULT_SEARCH, type SearchOptions } from "../src/search.ts";
import { createModel, createRetriever, loadEnv } from "../src/setup.ts";
import { type EvalCase, gradeAnswer, gradeRetrieval } from "./grade.ts";

const RESULTS_DIR = "evals/results";

const { values } = parseArgs({
    options: {
        mode: { type: "string", default: "retrieval" },
        provider: { type: "string", default: "ollama" },
        model: { type: "string" },
        search: { type: "string", default: "bm25" },
        "no-stem": { type: "boolean", default: false },
        "title-boost": { type: "string" },
        label: { type: "string", default: "" },
    },
});

const bm25Options: SearchOptions = {
    stem: values["no-stem"] ? false : DEFAULT_SEARCH.stem,
    titleBoost: values["title-boost"] !== undefined ? Number(values["title-boost"]) : DEFAULT_SEARCH.titleBoost,
};

const cases: EvalCase[] = JSON.parse(readFileSync("evals/dataset.json", "utf8"));
const percent = (n: number, d: number) => (d === 0 ? 0 : Math.round((n / d) * 1000) / 10);

function previousRun(mode: string, search: string): { passRate: number; file: string } | null {
    if (!existsSync(RESULTS_DIR)) return null;
    const runs = readdirSync(RESULTS_DIR)
        .filter((f) => f.startsWith(`${mode}-`))
        .sort()
        .map((file) => ({ file, data: JSON.parse(readFileSync(`${RESULTS_DIR}/${file}`, "utf8")) }))
        .filter((run) => (run.data.searchMode ?? "bm25") === search);
    const last = runs.at(-1);
    return last ? { passRate: last.data.passRate, file: last.file } : null;
}

async function main() {
    loadEnv();
    const mode = values.mode;
    if (mode !== "retrieval" && mode !== "full") throw new Error('--mode must be "retrieval" or "full"');

    const retriever = await createRetriever(values.search, bm25Options);
    const model = mode === "full" ? createModel(values.provider, values.model) : null;
    const searchInfo = values.search === "embedding" ? "embedding" : `${values.search} ${JSON.stringify(bm25Options)}`;

    console.log(`${mode} eval, ${cases.length} cases, search ${searchInfo}${model ? `, ${model.name}, prompt ${PROMPT_VERSION}` : ""}\n`);

    let passRate: number;
    let details: Record<string, unknown>;

    if (mode === "retrieval") {
        const answerable = cases.filter((c) => !c.expect_escalate);
        const rows = [];
        for (const c of answerable) {
            const { hits } = await retriever.search(c.question, 4);
            rows.push({ id: c.id, ...gradeRetrieval(c, hits.map((h) => h.chunk.id)) });
        }

        let gated = 0;
        for (const c of cases.filter((x) => x.expect_escalate)) {
            if (!(await retriever.search(c.question, 4)).confident) gated++;
        }

        const hits = rows.filter((r) => r.hit).length;
        const mrr = rows.reduce((sum, r) => sum + (r.rank ? 1 / r.rank : 0), 0) / rows.length;
        for (const row of rows.filter((r) => !r.hit)) console.log(`  miss  ${row.id}`);
        console.log(`\nrecall@4 ${hits}/${rows.length} (${percent(hits, rows.length)}%), MRR ${mrr.toFixed(3)}`);
        console.log(`out-of-scope questions stopped before the model: ${gated}/${cases.length - answerable.length}`);

        passRate = percent(hits, rows.length);
        details = { mrr: Number(mrr.toFixed(3)), gatedOutOfScope: gated, rows };
    } else {
        const rows = [];
        const usage = { input_tokens: 0, output_tokens: 0 };
        const started = Date.now();

        for (const c of cases) {
            const result = await answerQuestion(c.question, { model: model!, retriever });
            const checks = gradeAnswer(c, result);
            const pass = checks.every((check) => check.pass);
            usage.input_tokens += result.usage.input_tokens;
            usage.output_tokens += result.usage.output_tokens;
            rows.push({ id: c.id, pass, checks, answer: result.answer, sources: result.sources });
            const failed = checks.filter((x) => !x.pass).map((x) => x.detail ?? x.name).join("; ");
            console.log(`  ${pass ? "pass" : "FAIL"}  ${c.id}${pass ? "" : `  (${failed})`}`);
        }

        const passed = rows.filter((r) => r.pass).length;
        const seconds = Math.round((Date.now() - started) / 1000);
        console.log(`\npassed ${passed}/${rows.length} (${percent(passed, rows.length)}%) in ${seconds}s, tokens ${usage.input_tokens} in / ${usage.output_tokens} out`);

        passRate = percent(passed, rows.length);
        details = { seconds, usage, rows };
    }

    const before = previousRun(mode, values.search);
    if (before) {
        const delta = Math.round((passRate - before.passRate) * 10) / 10;
        console.log(`previous ${values.search} run ${before.passRate}% (${before.file}), change ${delta >= 0 ? "+" : ""}${delta} points`);
    }

    mkdirSync(RESULTS_DIR, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const file = `${RESULTS_DIR}/${mode}-${stamp}.json`;
    writeFileSync(file, JSON.stringify({
        mode, label: values.label, date: new Date().toISOString(), passRate,
        searchMode: values.search,
        search: values.search === "embedding" ? null : bm25Options,
        model: model?.name ?? null,
        promptVersion: mode === "full" ? PROMPT_VERSION : null,
        ...details,
    }, null, 2) + "\n");
    console.log(`saved ${file}`);
}

main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
});
