export interface EvalCase {
    id: string;
    question: string;
    expected_articles: string[];
    expect_escalate?: boolean;
    must_include?: string[];
}

export interface Check {
    name: string;
    pass: boolean;
    detail?: string;
}

const articleOf = (chunkId: string): string => chunkId.split("#")[0]!;

// Retrieval: did one of the expected articles come back in the top results?
export function gradeRetrieval(testCase: EvalCase, retrieved: string[]): { hit: boolean; rank: number | null } {
    const index = retrieved.findIndex((id) => testCase.expected_articles.includes(articleOf(id)));
    return { hit: index !== -1, rank: index === -1 ? null : index + 1 };
}

// Full answer: escalation, citations and key facts, each checked separately.
export function gradeAnswer(
    testCase: EvalCase,
    result: { answer: string; sources: string[]; escalate: boolean },
): Check[] {
    const shouldEscalate = testCase.expect_escalate ?? false;
    const checks: Check[] = [
        {
            name: "escalation",
            pass: result.escalate === shouldEscalate,
            detail: `expected escalate=${shouldEscalate}, got ${result.escalate}`,
        },
    ];

    if (!shouldEscalate) {
        const cited = result.sources.map(articleOf);
        checks.push({
            name: "citation",
            pass: cited.some((article) => testCase.expected_articles.includes(article)),
            detail: `expected one of ${testCase.expected_articles.join(", ")}, cited ${cited.join(", ") || "nothing"}`,
        });
    }

    for (const phrase of testCase.must_include ?? []) {
        checks.push({
            name: `includes "${phrase}"`,
            pass: result.answer.toLowerCase().includes(phrase.toLowerCase()),
        });
    }

    return checks;
}
