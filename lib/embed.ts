import { embed, embedMany } from "ai";
import { openai } from "@ai-sdk/openai";
import { config as loadEnv } from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "../config";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
loadEnv({ path: path.join(root, ".env.local") });

function requireOpenAIKey(): void {
  if (!process.env.OPENAI_API_KEY) {
    throw new Error(
      "OPENAI_API_KEY is not set. Copy .env.local.example to .env.local and fill it in.",
    );
  }
}

function embeddingModel() {
  return openai.embedding(config.embeddingModel);
}

export async function embedText(text: string): Promise<number[]> {
  requireOpenAIKey();
  const { embedding } = await embed({
    model: embeddingModel(),
    value: text,
  });
  return embedding;
}

/** Batch embed; OpenAI accepts many inputs per call. */
export async function embedTexts(texts: string[]): Promise<number[][]> {
  requireOpenAIKey();
  if (texts.length === 0) return [];
  const { embeddings } = await embedMany({
    model: embeddingModel(),
    values: texts,
  });
  return embeddings;
}

/** pgvector literal: '[0.1,0.2,...]' */
export function toVectorLiteral(embedding: number[]): string {
  return `[${embedding.join(",")}]`;
}
