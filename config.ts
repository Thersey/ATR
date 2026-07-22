/**
 * All experiment tunables live here. Eval harness must read from this file
 * so a run is reproducible from a config snapshot alone.
 */
export const config = {
  /** Target tokens per chunk (cl100k_base via js-tiktoken). */
  chunkSize: 512,
  /** Overlap between consecutive chunks, in tokens. */
  chunkOverlap: 64,
  /** How many chunks to return from retrieval. */
  topK: 5,
  /** false = vector-only; true = vector + full-text via RRF. */
  hybridSearch: false,
  /** OpenAI embedding model (must match tokenizer family for chunk sizing). */
  embeddingModel: "text-embedding-3-small" as const,
  /** Embedding vector size for text-embedding-3-small (default dimensions). */
  embeddingDimensions: 1536,
  /**
   * Final generation model (Phase 2 answers + production asks).
   * Kept separate from the cheap dev model used during iteration.
   */
  generationModel: "claude-sonnet-4-6" as const,
  /**
   * Cheap model for ingest sanity checks / local dev loops.
   * Phase 2 will honor useDevModel when picking the generation model.
   */
  devGenerationModel: "claude-haiku-4-5" as const,
  /** When true, generation uses devGenerationModel; eval/judge always use judgeModel. */
  useDevModel: true,
  /** LLM-as-judge model (Phase 3). Always Sonnet @ temperature 0. */
  judgeModel: "claude-sonnet-4-6" as const,
  /** Generation temperature. Judge should always use 0 regardless. */
  temperature: 0,
  /**
   * If average extracted characters per page falls below this, ingest warns.
   * Curriculum signal for scanned / garbage PDFs — do not auto-switch parsers.
   */
  minCharsPerPage: 100,
  /** RRF constant (standard default). */
  rrfK: 60,
} as const;

export type Config = typeof config;

/** Snapshot safe to log / write into eval run dirs. */
export function configSnapshot(): Config {
  return { ...config };
}
