export const DOC_TYPES = [
  "tech_rider",
  "stage_plot",
  "input_list",
  "advance_pack",
  "venue_spec",
  "other",
] as const;

export type DocType = (typeof DOC_TYPES)[number];

/** Manifest entry (YAML / snake_case on disk). */
export type ManifestEntry = {
  act_name: string;
  doc_type: DocType;
  year: number | null;
};

export type Manifest = {
  files: Record<string, ManifestEntry>;
};

/** In-memory / API chunk shape (camelCase). */
export type ChunkMetadata = {
  actName: string;
  docType: DocType;
  year: number | null;
  filename: string;
  pageNumber: number;
  chunkIndex: number;
};

export type Chunk = ChunkMetadata & {
  id: string;
  content: string;
};

export type RetrievedChunk = Chunk & {
  /** Higher is better. Vector mode: cosine similarity. Hybrid: RRF score. */
  score: number;
};

export type PageText = {
  pageNumber: number;
  text: string;
};
