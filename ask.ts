/**
 * Tiny CLI for manual retrieval inspection.
 *
 *   npm run ask -- "what is the monitor mix?" --retrieve-only
 */
import { config } from "./config";
import { closePool } from "./lib/db";
import { retrieve } from "./lib/retrieve";

function printUsage(): void {
  console.log(`Usage:
  npm run ask -- "<question>" --retrieve-only

Prints top-K retrieved chunks with scores and metadata.
Retrieval mode comes from config.ts (hybridSearch=${config.hybridSearch}, topK=${config.topK}).
`);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const retrieveOnly = args.includes("--retrieve-only");
  const questionParts = args.filter((a) => a !== "--retrieve-only");
  const question = questionParts.join(" ").trim();

  if (!question || !retrieveOnly) {
    printUsage();
    if (question && !retrieveOnly) {
      console.error(
        "Phase 1 only supports --retrieve-only. Generation arrives in Phase 2.",
      );
    }
    process.exit(1);
  }

  console.log(`Question: ${question}`);
  console.log(
    `Mode: ${config.hybridSearch ? "hybrid (vector + full-text RRF)" : "vector-only"} | topK=${config.topK}\n`,
  );

  const chunks = await retrieve(question);

  if (chunks.length === 0) {
    console.log("No chunks returned. Is the database ingested?");
    await closePool();
    return;
  }

  for (const [i, chunk] of chunks.entries()) {
    console.log("─".repeat(72));
    console.log(`#${i + 1}  score=${chunk.score.toFixed(4)}  id=${chunk.id}`);
    console.log(
      `file=${chunk.filename}  page=${chunk.pageNumber}  chunkIndex=${chunk.chunkIndex}`,
    );
    console.log(
      `act=${chunk.actName}  doc_type=${chunk.docType}  year=${chunk.year ?? "null"}`,
    );
    console.log("");
    console.log(chunk.content);
    console.log("");
  }
  console.log("─".repeat(72));
  console.log(`Returned ${chunks.length} chunk(s).`);

  await closePool();
}

main().catch(async (err) => {
  console.error(err);
  await closePool().catch(() => undefined);
  process.exit(1);
});
