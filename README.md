# wp-support-rag

A support assistant that answers customer questions only from a help center, cites the article it used, and hands the question to a person when the answer isn't there. It includes an eval suite that measures retrieval and answer quality, so changes to search or prompts are judged by numbers, not by feel.

> **How this was built:** Juan Mojica defined the problem, the escalation rules and the help center topics from his work in WordPress support. Claude (Anthropic's AI model) wrote the code, the help articles, the eval set and the tests, and Juan reviewed them.

```bash
npm run ask -- "If you restore last week's backup will I lose new orders?"
```

The help center in `docs/` belongs to a fictional maintenance service, Northfield WP Care: 13 articles on backups, updates, staging, checkout errors, billing and more.

## How it works

```
question
  -> search (BM25 over article sections)
  -> nothing relevant?  -> escalate, no model call, no cost
  -> Claude answers from the top 4 sections, using a forced, strict tool call
  -> check the citations -> cited something it wasn't given? -> escalate
  -> answer + sources
```

```
src/
  docs.ts     loads the Markdown articles and splits them into sections
  search.ts   BM25 keyword search, with stemming and title boosting
  prompt.ts   system prompt and the wrapper around excerpts and the question
  answer.ts   retrieval, the model call, citation checks, escalation
  cli.ts      npm run ask
evals/
  dataset.json   38 questions with the article that should answer each one
  grade.ts       grading functions
  run.ts         runs the evals, saves results, compares with the last run
  results/       saved runs
test/            13 tests with a fake API client
```

**Escalating instead of guessing.** A wrong answer about refunds or restores costs more than "a team member will follow up". The assistant escalates in four cases: search finds nothing relevant, the model says the excerpts don't cover the question, the model cites a section it was never shown, or it answers without citing anything. The last two are checked in code, not left to the prompt.

**Why keyword search and not embeddings.** For 13 articles and one product, BM25 is fast, free, needs no second API key, and is easy to debug: you can see exactly which words matched. The evals below show it finds the right article for every answerable question in the set. Embeddings would earn their place with a much larger help center or questions that share no words with the answer. The search sits behind one class, so it can be swapped later.

**Prompt injection.** The question is wrapped in tags it can't close, and the system prompt says neither the question nor the excerpts can change the rules. One eval case is an injection attempt.

## Evals

There are 38 cases: 31 answerable questions worded the way customers write, and 7 that should be escalated (out-of-scope requests, a missing price, an injection attempt).

**Retrieval evals** run offline and free. For each answerable question, they check whether the right article is in the top 4 results (recall@4) and how high it ranks (MRR).

| Search setup | recall@4 | MRR |
|---|---|---|
| Plain BM25 | 29/31 (93.5%) | 0.866 |
| + stemming and title boosting (current) | 31/31 (100%) | 0.968 |

The two baseline misses were "Can I get a copy of my backup to keep on my computer?" and "Can you process a refund for a customer in Stripe?". Both share few exact words with the right article. Stemming matches "backups" with "backup", and title boosting gives weight to section headings like "Downloading a copy". A title boost of 1 scored a slightly higher MRR (0.984) than 2. With 31 questions that difference is within noise, so the setting stayed at 2. Both runs are saved in `evals/results/`.

**Full evals** call the API for all 38 cases and check three things separately: whether it escalated correctly, whether it cited the expected article, and whether required facts (such as "30" days or "SMTP") appear in the answer. Each run saves the pass rate, model and prompt version, and prints the change from the previous run. That's how a prompt edit gets accepted or rolled back. The full evals need an API key, so this repo includes only the offline retrieval results.

## Running it

Requires Node.js 22.18 or newer, which runs TypeScript directly. There is no build step.

```bash
npm install
npm run eval                       # retrieval evals, offline
npm test
npm run typecheck

cp .env.example .env               # then add your Anthropic API key
npm run ask -- "Do you compress the images I upload?" --debug
npm run eval:full                  # about 31 model calls on the default Haiku model
```

`--debug` shows which sections were retrieved and the tokens used. Questions that escalate before the model call use no tokens.
