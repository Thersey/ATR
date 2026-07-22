import fs from "node:fs/promises";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { config } from "../config";
import { chunkPages } from "../lib/chunk";
import { closePool, getPool, projectRoot } from "../lib/db";
import { embedTexts, toVectorLiteral } from "../lib/embed";
import { averageCharsPerPage, extractPdfPages } from "../lib/pdf";
import { DOC_TYPES, type DocType, type Manifest, type ManifestEntry } from "../lib/types";

const CORPUS_DIR = path.join(projectRoot(), "corpus");
const MANIFEST_PATH = path.join(CORPUS_DIR, "manifest.yaml");
const EMBED_BATCH_SIZE = 64;

type QualityWarning = {
  filename: string;
  numPages: number;
  avgCharsPerPage: number;
};

function isDocType(value: unknown): value is DocType {
  return typeof value === "string" && (DOC_TYPES as readonly string[]).includes(value);
}

function validateEntry(filename: string, raw: unknown): ManifestEntry {
  if (!raw || typeof raw !== "object") {
    throw new Error(`Manifest entry for ${filename} must be an object`);
  }
  const entry = raw as Record<string, unknown>;
  if (typeof entry.act_name !== "string" || !entry.act_name.trim()) {
    throw new Error(`Manifest entry for ${filename}: act_name must be a non-empty string`);
  }
  if (!isDocType(entry.doc_type)) {
    throw new Error(
      `Manifest entry for ${filename}: doc_type must be one of ${DOC_TYPES.join(" | ")}`,
    );
  }
  if (!(entry.year === null || entry.year === undefined || Number.isInteger(entry.year))) {
    throw new Error(`Manifest entry for ${filename}: year must be an integer or null`);
  }
  return {
    act_name: entry.act_name,
    doc_type: entry.doc_type,
    year: entry.year === undefined ? null : (entry.year as number | null),
  };
}

async function loadManifest(): Promise<Manifest> {
  const text = await fs.readFile(MANIFEST_PATH, "utf8");
  const parsed = parseYaml(text) as unknown;
  if (!parsed || typeof parsed !== "object" || !("files" in parsed)) {
    throw new Error("manifest.yaml must have a top-level `files` map");
  }
  const filesRaw = (parsed as { files: unknown }).files;
  if (!filesRaw || typeof filesRaw !== "object" || Array.isArray(filesRaw)) {
    throw new Error("manifest.yaml `files` must be a map of filename -> metadata");
  }
  const files: Manifest["files"] = {};
  for (const [filename, raw] of Object.entries(filesRaw as Record<string, unknown>)) {
    files[filename] = validateEntry(filename, raw);
  }
  return { files };
}

async function listPdfFiles(): Promise<string[]> {
  const entries = await fs.readdir(CORPUS_DIR, { withFileTypes: true });
  return entries
    .filter((e) => e.isFile() && e.name.toLowerCase().endsWith(".pdf"))
    .map((e) => e.name)
    .sort();
}

function chunkId(filename: string, chunkIndex: number): string {
  return `${filename}::${chunkIndex}`;
}

async function wipeChunks(): Promise<void> {
  const pool = getPool();
  await pool.query("TRUNCATE TABLE chunks");
}

async function insertChunks(
  rows: Array<{
    id: string;
    content: string;
    embedding: number[];
    act_name: string;
    doc_type: DocType;
    year: number | null;
    filename: string;
    page_number: number;
    chunk_index: number;
  }>,
): Promise<void> {
  if (rows.length === 0) return;
  const pool = getPool();

  // Parameterized multi-row insert
  const values: unknown[] = [];
  const placeholders: string[] = [];
  let i = 1;
  for (const row of rows) {
    placeholders.push(
      `($${i++}, $${i++}, $${i++}::vector, $${i++}, $${i++}, $${i++}, $${i++}, $${i++}, $${i++})`,
    );
    values.push(
      row.id,
      row.content,
      toVectorLiteral(row.embedding),
      row.act_name,
      row.doc_type,
      row.year,
      row.filename,
      row.page_number,
      row.chunk_index,
    );
  }

  await pool.query(
    `
    INSERT INTO chunks (
      id, content, embedding, act_name, doc_type, year, filename, page_number, chunk_index
    ) VALUES ${placeholders.join(", ")}
    `,
    values,
  );
}

async function main(): Promise<void> {
  console.log("Ask the Rider — ingest");
  console.log(`corpus: ${CORPUS_DIR}`);
  console.log(
    `config: chunkSize=${config.chunkSize} overlap=${config.chunkOverlap} embedding=${config.embeddingModel}`,
  );

  const manifest = await loadManifest();
  const pdfs = await listPdfFiles();

  if (pdfs.length === 0) {
    console.warn("No PDFs found in corpus/. Add files and update manifest.yaml, then re-run.");
    return;
  }

  const qualityWarnings: QualityWarning[] = [];
  const skipped: string[] = [];
  type Prepared = {
    id: string;
    content: string;
    act_name: string;
    doc_type: DocType;
    year: number | null;
    filename: string;
    page_number: number;
    chunk_index: number;
  };
  const prepared: Prepared[] = [];

  for (const filename of pdfs) {
    const meta = manifest.files[filename];
    if (!meta) {
      console.warn(`SKIP (not in manifest): ${filename}`);
      skipped.push(filename);
      continue;
    }

    const filePath = path.join(CORPUS_DIR, filename);
    console.log(`\nParsing ${filename}…`);
    const { pages, numPages } = await extractPdfPages(filePath);
    const avgChars = averageCharsPerPage(pages);

    if (avgChars < config.minCharsPerPage) {
      const warning = { filename, numPages, avgCharsPerPage: Math.round(avgChars * 10) / 10 };
      qualityWarnings.push(warning);
      console.warn(
        `  WARNING: low text yield (~${warning.avgCharsPerPage} chars/page over ${numPages} pages). ` +
          `Possible scan or garbage formatting. Keeping pdf-parse for now — review at Phase 1 checkpoint.`,
      );
    } else {
      console.log(`  ${numPages} pages, ~${Math.round(avgChars)} chars/page`);
    }

    const chunks = chunkPages(pages);
    console.log(`  → ${chunks.length} chunks`);

    for (const chunk of chunks) {
      prepared.push({
        id: chunkId(filename, chunk.chunkIndex),
        content: chunk.content,
        act_name: meta.act_name,
        doc_type: meta.doc_type,
        year: meta.year,
        filename,
        page_number: chunk.pageNumber,
        chunk_index: chunk.chunkIndex,
      });
    }
  }

  console.log(`\nEmbedding ${prepared.length} chunks…`);
  const embeddings: number[][] = [];
  for (let i = 0; i < prepared.length; i += EMBED_BATCH_SIZE) {
    const batch = prepared.slice(i, i + EMBED_BATCH_SIZE);
    const batchEmbeddings = await embedTexts(batch.map((c) => c.content));
    embeddings.push(...batchEmbeddings);
    console.log(`  embedded ${Math.min(i + EMBED_BATCH_SIZE, prepared.length)} / ${prepared.length}`);
  }

  console.log("Wiping previous chunks and inserting…");
  await wipeChunks();

  const toInsert = prepared.map((row, index) => ({
    ...row,
    embedding: embeddings[index]!,
  }));

  for (let i = 0; i < toInsert.length; i += EMBED_BATCH_SIZE) {
    await insertChunks(toInsert.slice(i, i + EMBED_BATCH_SIZE));
  }

  const pool = getPool();
  const count = await pool.query<{ n: string }>("SELECT COUNT(*)::text AS n FROM chunks");
  console.log(`\nDone. Stored ${count.rows[0]?.n ?? "?"} chunks.`);

  if (skipped.length) {
    console.log(`\nSkipped (missing manifest entries): ${skipped.length}`);
    for (const name of skipped) console.log(`  - ${name}`);
  }

  if (qualityWarnings.length) {
    console.log(`\n=== PDF quality warnings (${qualityWarnings.length}) ===`);
    console.log("Average extracted characters per page below threshold.");
    console.log("Decide at Phase 1 review whether to switch parsers.\n");
    for (const w of qualityWarnings) {
      console.log(
        `  ${w.filename}: ${w.avgCharsPerPage} chars/page (pages=${w.numPages}, threshold=${config.minCharsPerPage})`,
      );
    }
  }

  await closePool();
}

main().catch(async (err) => {
  console.error(err);
  await closePool().catch(() => undefined);
  process.exit(1);
});
