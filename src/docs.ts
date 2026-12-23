import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface Chunk {
    id: string;
    articleId: string;
    title: string;
    heading: string;
    text: string;
}

export function parseArticle(articleId: string, raw: string): Chunk[] {
    const match = raw.match(/^---\ntitle: (.+)\n---\n([\s\S]*)$/);
    if (!match) {
        throw new Error(`${articleId}: missing "title" front matter`);
    }

    const title = match[1]!.trim();
    const sections = match[2]!.split(/^## /m);
    const chunks: Chunk[] = [];

    sections.forEach((section, index) => {
        const lines = section.trim().split("\n");
        const heading = index === 0 ? "Overview" : lines.shift()!.trim();
        const text = lines.join("\n").trim();

        if (text) {
            chunks.push({ id: `${articleId}#${chunks.length + 1}`, articleId, title, heading, text });
        }
    });

    return chunks;
}

export function loadDocs(dir: string): Chunk[] {
    return readdirSync(dir)
        .filter((file) => file.endsWith(".md"))
        .sort()
        .flatMap((file) => parseArticle(file.replace(/\.md$/, ""), readFileSync(join(dir, file), "utf8")));
}
