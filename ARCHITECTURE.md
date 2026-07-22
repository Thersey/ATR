# Architecture — Ask the Rider

This file is updated at the end of each phase. It is meant to be learned from, not admired.

---

## Phase 1 — Ingestion + Retrieval

### What was built

A local pipeline that turns a folder of PDF tech documents into searchable text pieces, then lets you ask a question from the command line and see which pieces came back.

There are four moving parts:

1. **Postgres + pgvector (the filing cabinet)**  
   A database running in Docker. Each stored piece of text is a *chunk*: a short passage plus metadata (which act, which file, which page) and an *embedding* (a list of numbers that represent meaning). There is also a keyword index (`tsvector`) so we can search by exact words later.

2. **Ingest (`npm run ingest`)**  
   Reads every PDF in `corpus/`. Looks up that filename in `corpus/manifest.yaml` for metadata (act name, document type, year). If the file is not in the manifest, it is skipped on purpose — we never invent metadata. Text is extracted page by page with `pdf-parse`, split into overlapping token windows with a real tokenizer (`js-tiktoken`, `cl100k_base`), embedded with OpenAI, then written to the database. Re-running ingest wipes the table and rebuilds it from scratch so the cabinet stays consistent.

3. **Retrieve (`lib/retrieve.ts`)**  
   Turns a question into an embedding, finds the closest chunks (vector search). Optionally, if `hybridSearch` is on in `config.ts`, it also runs a keyword search and merges the two ranked lists with *reciprocal rank fusion* (RRF): a simple formula that rewards documents that rank well in either list.

4. **Ask CLI (`npm run ask -- "…" --retrieve-only`)**  
   Prints the retrieved chunks with scores and metadata so you can eyeball whether retrieval is sane before any answering model is involved.

Low-text PDFs (scans, garbage layouts) are not auto-“fixed.” Ingest prints a **quality warning** when average characters per page fall below a threshold. That warning report is the first error-analysis artifact; parser changes wait for human review.

### Decisions that mattered

1. **Real token chunking, not character guesses.**  
   Chunk size experiments only mean something if “512 tokens” is the same unit the embedding model was trained around. `js-tiktoken` with `cl100k_base` keeps that honest.

2. **Manifest is the only source of metadata.**  
   Skipping unknown files is annoying in the short run and correct in the long run. Guessing act names would poison hybrid search tests that depend on exact proper nouns.

3. **Hybrid search is config-gated and fuse-ranked.**  
   Vector search catches paraphrase; keyword search catches rare names and exact phrases. RRF merges them without needing a learned reranker (reranking is out of scope forever).

### What could go wrong

| Piece | Failure mode | What it looks like |
|-------|----------------|--------------------|
| PDF parse | Scanned or weird PDFs yield almost no text | Quality warnings; retrieval returns empty or junk passages |
| Chunking | Chunks too big/small or overlap wrong | Answers cite the wrong page, or split a fact across chunks |
| Embeddings / API keys | Missing `OPENAI_API_KEY` or rate limits | Ingest crashes mid-batch; DB may be empty after wipe |
| Manifest | Filename mismatch (`Rider.pdf` vs `rider.pdf`) | File skipped; you think it ingested |
| Hybrid search | Keyword query matches nothing | Code falls back to vector-only for that query |
| Docker DB | Desktop not running / wrong `DATABASE_URL` | Connection refused on ingest or ask |

### Tunables

Everything experiment-worthy lives in `config.ts` (`chunkSize`, `chunkOverlap`, `topK`, `hybridSearch`, models, `minCharsPerPage`, etc.). Change config, re-ingest if chunking changed, then re-ask.

### Not built yet (later phases)

Generation with citations and structured refusals, the web UI, trace logging, and the eval harness. Phase 1 stops at “can I pull the right passages?”

---

*Phase 2+ sections will be appended below after review.*
