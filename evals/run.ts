import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import Anthropic from "@anthropic-ai/sdk";
import { DEFAULT_MODEL, answerQuestion } from "../src/answer.ts";
import { loadDocs } from "../src/docs.ts";
import { PROMPT_VERSION } from "../src/prompt.ts";
import { DEFAULT_SEARCH, SearchIndex, type SearchOptions } from "../src/search.ts";
import { type EvalCase, gradeAnswer, gradeRetrieval } from "./grade.ts";

const RESULTS_DIR = "evals/results";

const { values } = parseArgs({
    options: {
        mode: { type: "string", default: "retrieval" },
        model: { type: "string", default: process.env.ANTHROPIC_MODEL ?? DEFAULT_MODEL },
        "no-stem": { type: "boolean", default: false },
        "title-boost": { type: "string" },
        label: { type: "string", default: "" },
    },
});

const searchOptions: SearchOptions = {
    stem: values["no-stem"] ? false : DEFAULT_SEARCH.stem,
    titleBoost: values["title-boost"] !== undefined ? Number(values["title-boost"]) : DEFAULT_SEARCH.titleBoost,
};

const cases: EvalCase[] = JSON.parse(readFileSync("evals/dataset.json", "utf8"));
const index = new SearchIndex(loadDocs("docs"), searchOptions);
const percent = (n: number, d: number) => (d === 0 ? 0 : Math.round((n / d) * 1000) / 10);

function previousRun(mode: string): { passRate: number; file: string } | null {
    if (!existsSync(RESULTS_DIR)) return null;
    const files = readdirSync(RESULTS_DIR).filter((f) => f.startsWith(`${mode}-`)).sort();
    const last = files.at(-1);
    return last ? { passRate: JSON.parse(readFileSync(`${RESULTS_DIR}/${last}`, "utf8")).passRate, file: last } : null;
}

async function runRetrieval() {
    const answerable = cases.filter((c) => !c.expect_escalate);
    const rows = answerable.map((c) => ({ id: c.id, ...gradeRetrieval(c, index.search(c.question, 4).map((h) => h.chunk.id)) }));
    const hits = rows.filter((r) => r.hit).length;
    const mrr = rows.reduce((sum, r) => sum + (r.rank ? 1 / r.rank : 0), 0) / rows.length;

    for (const row of rows.filter((r) => !r.hit)) console.log(`  miss  ${row.id}`);
    console.log(`\nrecall@4 ${hits}/${rows.length} (${percent(hits, rows.length)}%), MRR ${mrr.toFixed(3)}`);
    return { passRate: percent(hits, rows.length), details: { mrr: Number(mrr.toFixed(3)), rows } };
}

async function runFull() {
    if (existsSync(".env")) process.loadEnvFile(".env");
    if (!process.env.ANTHROPIC_API_KEY) throw new Error("Full evals call the API. Add ANTHROPIC_API_KEY to .env first.");

    const client = new Anthropic({ maxRetries: 3 });
    const rows = [];
    const usage = { input_tokens: 0, output_tokens: 0 };

    for (const c of cases) {
        const result = await answerQuestion(c.question, { client, index, model: values.model });
        const checks = gradeAnswer(c, result);
        const pass = checks.every((check) => check.pass);
        usage.input_tokens += result.usage.input_tokens;
        usage.output_tokens += result.usage.output_tokens;
        rows.push({ id: c.id, pass, checks, answer: result.answer, sources: result.sources });
        console.log(`  ${pass ? "pass" : "FAIL"}  ${c.id}${pass ? "" : `  (${checks.filter((x) => !x.pass).map((x) => x.detail ?? x.name).join("; ")})`}`);
    }

    const passed = rows.filter((r) => r.pass).length;
    console.log(`\npassed ${passed}/${rows.length} (${percent(passed, rows.length)}%), tokens ${usage.input_tokens} in / ${usage.output_tokens} out`);
    return { passRate: percent(passed, rows.length), details: { usage, rows } };
}

async function main() {
    const mode = values.mode;
    if (mode !== "retrieval" && mode !== "full") throw new Error('--mode must be "retrieval" or "full"');

    console.log(`${mode} eval, ${cases.length} cases, search ${JSON.stringify(searchOptions)}${mode === "full" ? `, model ${values.model}, prompt ${PROMPT_VERSION}` : ""}\n`);

    const before = previousRun(mode);
    const { passRate, details } = mode === "retrieval" ? await runRetrieval() : await runFull();

    if (before) {
        const delta = Math.round((passRate - before.passRate) * 10) / 10;
        console.log(`previous run ${before.passRate}% (${before.file}), change ${delta >= 0 ? "+" : ""}${delta} points`);
    }

    mkdirSync(RESULTS_DIR, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const file = `${RESULTS_DIR}/${mode}-${stamp}.json`;
    writeFileSync(file, JSON.stringify({
        mode, label: values.label, date: new Date().toISOString(), passRate,
        model: mode === "full" ? values.model : null,
        promptVersion: mode === "full" ? PROMPT_VERSION : null,
        search: searchOptions, ...details,
    }, null, 2) + "\n");
    console.log(`saved ${file}`);
}

main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
});
