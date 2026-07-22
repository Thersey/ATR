# SPEC.md — Ask the Rider
*Build spec for AI-assisted development. Read fully before writing code. This file is the contract.*

## What we are building

A small RAG question-answering system over live-music production documents (tech riders, stage plots, advance packets) with **passage-level citations**, **honest refusals**, and a **custom eval harness**. This is a proof/learning artifact, not a product. The UI should be plain. The eval output should be excellent.

## Hard constraints (never violate, never "improve")

- NO authentication, accounts, multi-tenancy, payments, or deployment infrastructure. Runs locally.
- NO UI polish: default styling, one page, function over form.
- NO frameworks beyond those listed in Stack. Specifically: no LangChain, no LlamaIndex. All pipeline logic is plain TypeScript so the human can read and explain every step.
- NO integration with any other codebase.
- The golden set file is HUMAN-AUTHORED. Never generate, edit, or "fix" `eval/golden.yaml` contents. Build code that reads it; never write to it.
- Work in PHASES. At the end of each phase, STOP and wait for human review. Do not begin the next phase unopposed.
- After each phase, update `ARCHITECTURE.md` with a plain-English explanation of what was built and why (see Explain-Back Artifacts).

## Stack (decided; do not relitigate)

- **Language:** TypeScript throughout. Node 20+.
- **App:** Next.js (App Router), single page + API routes. Plain default styling.
- **LLM calls:** Vercel AI SDK. Generation + judging: Anthropic API (claude-sonnet-4-6). Embeddings: OpenAI `text-embedding-3-small`.
- **Store:** Postgres + pgvector via `docker-compose.yml`. One `chunks` table with embedding column and a `tsvector` column for keyword search.
- **PDF parsing:** `pdf-parse` (or `unstructured` CLI if quality demands; flag before switching).
- **Config:** single `config.ts` exporting all tunables: `chunkSize`, `chunkOverlap`, `topK`, `hybridSearch` (bool), `embeddingModel`, `generationModel`, `judgeModel`, `temperature`. Every tunable used by the eval harness must come from here so experiments are config diffs.
- **Secrets:** `.env.local` (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `DATABASE_URL`).

## Repository layout

```
ask-the-rider/
  corpus/            # human-curated PDFs (gitignored if large)
  ingest/            # phase 1: parse -> chunk -> embed -> store
  lib/               # retrieval, generation, shared types
  app/               # phase 2: minimal UI + API route
  eval/
    golden.yaml      # HUMAN-AUTHORED. Read-only for AI.
    harness.ts       # phase 3
    runs/            # timestamped results + config snapshots + traces
  ARCHITECTURE.md    # updated every phase
  SPEC.md            # this file
```

---

## Phase 1 — Ingestion + Retrieval (CLI only, no UI)

Build:
1. `ingest/run.ts` CLI: reads every PDF in `corpus/`, extracts text per page, chunks by `chunkSize`/`chunkOverlap` (token-based), stores chunks with metadata: `{ actName, docType, year, filename, pageNumber, chunkIndex }`. Metadata comes from a human-maintained `corpus/manifest.yaml` mapping filename -> metadata; if a file is missing from the manifest, warn and skip (do not guess metadata).
2. Embedding of each chunk on ingest; upsert into pgvector. Re-running ingest wipes and rebuilds (idempotent).
3. `lib/retrieve.ts`: given a query string, return top-K chunks. Two modes per config: vector-only (cosine) and hybrid (vector + Postgres full-text, merged via reciprocal rank fusion). Return chunks with full metadata and similarity scores.
4. A tiny CLI, `npm run ask -- "question here" --retrieve-only`, printing retrieved chunks + scores + metadata for manual inspection.

Definition of done: human can run ingest on 15-20 PDFs, query from CLI, and see sensible chunks with page numbers. **STOP. Await review.**

## Phase 2 — Generation, Citations, Refusal (+ minimal UI)

Build:
1. `lib/answer.ts`: takes question -> retrieves -> builds a grounded prompt containing ONLY the retrieved chunks -> generates an answer. Prompt rules: answer strictly from provided context; every claim cites its chunk; if the context does not contain the answer, say so plainly and cite nothing. Refusal is a success state, not an error.
2. Response shape: `{ answer, citations: [{ chunkId, filename, pageNumber, quotedPassage }], retrievedChunks }`. Citations point at the specific passage, not just the document.
3. Single-page UI: question input, answer with inline citation markers, expandable panel showing each cited passage, and a collapsed **debug panel listing ALL retrieved chunks with scores** (this panel is load-bearing for error analysis; do not omit it).
4. Trace logging: every question logs `{ timestamp, question, config snapshot, retrieved chunk ids + scores, prompt, answer, latency, token counts }` as one JSONL line in `eval/runs/traces.jsonl`.

Definition of done: three in-corpus questions answered with correct citations; one out-of-corpus question refused cleanly. **STOP. Await review.**

## Phase 3 — Eval Harness

Golden set schema (human will author; build the reader/validator only):
```yaml
- id: q001
  question: "..."
  answerable: true          # false = corpus cannot answer; correct behavior is refusal
  expected_answer: "..."     # omit when answerable: false
  source_files: ["x.pdf"]   # files containing the answer
  source_passage: "..."      # the passage that grounds the expected answer
  category: easy | multi-hop | proper-noun | ambiguous | unanswerable
```

Build `eval/harness.ts` (`npm run eval`):
1. **Retrieval metric — recall@K:** for each answerable question, did any top-K retrieved chunk come from a `source_files` document AND overlap the `source_passage` (normalized substring/token-overlap match)? Report overall and per-category.
2. **Generation metrics** via LLM-as-judge (separate call, judge model from config, temperature 0):
   - *Faithfulness:* is every claim in the answer supported by the retrieved chunks shown to the model? (Judge sees answer + retrieved chunks ONLY — not the expected answer.) 1-5 scale + one-line justification.
   - *Correctness:* does the answer match `expected_answer`? (Judge sees answer + expected answer.) Yes/partial/no.
   - *Refusal accuracy:* for `answerable: false`, did the system refuse? Boolean, no judge needed if refusal is structurally detectable; otherwise judge.
   Keeping faithfulness and correctness as SEPARATE judged dimensions is intentional (correct-but-unfaithful detection). Do not merge them.
3. **Output:** one run = one directory `eval/runs/<timestamp>/` containing `config.json` (snapshot), `results.csv` (per-question), `summary.md` (metric table overall + per-category), and per-question traces. Also print the summary table to stdout.
4. **Comparison:** `npm run eval:compare -- <runA> <runB>` prints a side-by-side metric table and lists every question whose result changed between runs (regression detector).

Definition of done: full run against the human-authored golden set produces baseline numbers and a readable summary. **STOP. Await review. The human runs all experiments; do not auto-tune anything.**

## Phase 4 (stretch, only on explicit human instruction) — Perturbation test

`npm run eval:perturb -- <questionId>`: clone a question's top source chunk, alter one stated fact in the cloned text (human supplies the altered text), re-run that question against the perturbed context, and report whether the answer tracked the change. Detects correct-but-unfaithful behavior.

## Explain-Back Artifacts

After every phase, `ARCHITECTURE.md` gets a section written in plain English, no jargon without a one-line definition, covering: what was built, the 2-3 decisions that mattered, and what could go wrong with each component. Write it so a smart non-engineer could re-explain it. The human will be quizzed on this file; write it to be learned from, not to impress.

## Out of scope forever (do not suggest)
Reranking, conversation memory, streaming UI, multi-corpus support, user feedback buttons, deployment, Advance integration. If the human asks for any of these, remind them of this section once, then comply.
