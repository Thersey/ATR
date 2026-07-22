import { config } from "../config";
import { getPool } from "./db";
import { embedText, toVectorLiteral } from "./embed";
import type { DocType, RetrievedChunk } from "./types";

type ChunkRow = {
  id: string;
  content: string;
  act_name: string;
  doc_type: string;
  year: number | null;
  filename: string;
  page_number: number;
  chunk_index: number;
  score: number;
};

function rowToRetrieved(row: ChunkRow): RetrievedChunk {
  return {
    id: row.id,
    content: row.content,
    actName: row.act_name,
    docType: row.doc_type as DocType,
    year: row.year,
    filename: row.filename,
    pageNumber: row.page_number,
    chunkIndex: row.chunk_index,
    score: Number(row.score),
  };
}

/**
 * Retrieve top-K chunks for a query.
 * Mode comes from config.hybridSearch (vector-only vs hybrid RRF).
 */
export async function retrieve(
  query: string,
  options?: { topK?: number; hybridSearch?: boolean },
): Promise<RetrievedChunk[]> {
  const topK = options?.topK ?? config.topK;
  const hybrid = options?.hybridSearch ?? config.hybridSearch;

  if (hybrid) {
    return retrieveHybrid(query, topK);
  }
  return retrieveVector(query, topK);
}

async function retrieveVector(query: string, topK: number): Promise<RetrievedChunk[]> {
  const embedding = await embedText(query);
  const pool = getPool();
  const result = await pool.query<ChunkRow>(
    `
    SELECT
      id,
      content,
      act_name,
      doc_type,
      year,
      filename,
      page_number,
      chunk_index,
      1 - (embedding <=> $1::vector) AS score
    FROM chunks
    ORDER BY embedding <=> $1::vector
    LIMIT $2
    `,
    [toVectorLiteral(embedding), topK],
  );
  return result.rows.map(rowToRetrieved);
}

/**
 * Hybrid = vector ranking + Postgres full-text ranking, fused with
 * Reciprocal Rank Fusion (RRF): score(d) = Σ 1 / (k + rank_i(d)).
 */
async function retrieveHybrid(query: string, topK: number): Promise<RetrievedChunk[]> {
  const embedding = await embedText(query);
  const pool = getPool();
  // Fetch a wider candidate pool from each channel, then fuse.
  const candidateLimit = Math.max(topK * 4, 20);
  const rrfK = config.rrfK;

  const vectorResult = await pool.query<{ id: string }>(
    `
    SELECT id
    FROM chunks
    ORDER BY embedding <=> $1::vector
    LIMIT $2
    `,
    [toVectorLiteral(embedding), candidateLimit],
  );

  const keywordResult = await pool.query<{ id: string }>(
    `
    SELECT id
    FROM chunks
    WHERE tsv @@ plainto_tsquery('english', $1)
    ORDER BY ts_rank_cd(tsv, plainto_tsquery('english', $1)) DESC
    LIMIT $2
    `,
    [query, candidateLimit],
  );

  const rrfScores = new Map<string, number>();
  vectorResult.rows.forEach((row, index) => {
    const rank = index + 1;
    rrfScores.set(row.id, (rrfScores.get(row.id) ?? 0) + 1 / (rrfK + rank));
  });
  keywordResult.rows.forEach((row, index) => {
    const rank = index + 1;
    rrfScores.set(row.id, (rrfScores.get(row.id) ?? 0) + 1 / (rrfK + rank));
  });

  if (rrfScores.size === 0) {
    // Keyword channel empty (common for weird proper nouns) — fall back to vector.
    return retrieveVector(query, topK);
  }

  const topIds = [...rrfScores.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, topK);

  const ids = topIds.map(([id]) => id);
  const meta = await pool.query<Omit<ChunkRow, "score">>(
    `
    SELECT
      id,
      content,
      act_name,
      doc_type,
      year,
      filename,
      page_number,
      chunk_index
    FROM chunks
    WHERE id = ANY($1::text[])
    `,
    [ids],
  );

  const byId = new Map(meta.rows.map((row) => [row.id, row]));
  const retrieved: RetrievedChunk[] = [];
  for (const [id, score] of topIds) {
    const row = byId.get(id);
    if (!row) continue;
    retrieved.push(
      rowToRetrieved({
        ...row,
        score,
      }),
    );
  }
  return retrieved;
}
