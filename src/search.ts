import type { Chunk } from "./docs.ts";

export interface SearchOptions {
    stem: boolean;
    titleBoost: number;
}

export const DEFAULT_SEARCH: SearchOptions = { stem: true, titleBoost: 2 };

export interface SearchHit {
    chunk: Chunk;
    score: number;
}

const STOPWORDS = new Set(
    ("a an and are as at be by can do does for from have how i if in is it my of on or our so " +
     "that the their this to us we what when where which who why will with you your").split(" "),
);

function stemWord(word: string): string {
    for (const suffix of ["ing", "ed", "es", "ly", "s"]) {
        if (word.length > suffix.length + 3 && word.endsWith(suffix)) {
            return word.slice(0, -suffix.length);
        }
    }
    return word;
}

export function tokenize(text: string, stem: boolean): string[] {
    return text
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((word) => word.length > 1 && !STOPWORDS.has(word))
        .map((word) => (stem ? stemWord(word) : word));
}

// BM25: rewards terms that appear often in a chunk but rarely across all chunks,
// and stops long chunks from winning just because they are long.
export class SearchIndex {
    private readonly docs: { chunk: Chunk; terms: Map<string, number>; length: number }[];
    private readonly docFreq = new Map<string, number>();
    private readonly avgLength: number;
    private readonly options: SearchOptions;

    constructor(chunks: Chunk[], options: SearchOptions = DEFAULT_SEARCH) {
        this.options = options;
        this.docs = chunks.map((chunk) => {
            const titleTokens = tokenize(`${chunk.title} ${chunk.heading}`, options.stem);
            const tokens = [...tokenize(chunk.text, options.stem)];
            for (let i = 0; i < options.titleBoost; i++) tokens.push(...titleTokens);

            const terms = new Map<string, number>();
            for (const token of tokens) terms.set(token, (terms.get(token) ?? 0) + 1);
            for (const term of terms.keys()) this.docFreq.set(term, (this.docFreq.get(term) ?? 0) + 1);

            return { chunk, terms, length: tokens.length };
        });
        this.avgLength = this.docs.reduce((sum, doc) => sum + doc.length, 0) / Math.max(this.docs.length, 1);
    }

    search(query: string, limit = 4): SearchHit[] {
        const k1 = 1.2;
        const b = 0.75;
        const total = this.docs.length;
        const queryTerms = [...new Set(tokenize(query, this.options.stem))];

        return this.docs
            .map((doc) => {
                let score = 0;
                for (const term of queryTerms) {
                    const freq = doc.terms.get(term);
                    if (!freq) continue;
                    const df = this.docFreq.get(term) ?? 0;
                    const idf = Math.log(1 + (total - df + 0.5) / (df + 0.5));
                    score += idf * (freq * (k1 + 1)) / (freq + k1 * (1 - b + b * doc.length / this.avgLength));
                }
                return { chunk: doc.chunk, score };
            })
            .filter((hit) => hit.score > 0)
            .sort((a, b) => b.score - a.score)
            .slice(0, limit);
    }
}
