import { getEncoding, type Tiktoken } from "js-tiktoken";
import { config } from "../config";

let encoder: Tiktoken | null = null;

function getEncoder(): Tiktoken {
  if (!encoder) encoder = getEncoding("cl100k_base");
  return encoder;
}

export function countTokens(text: string): number {
  return getEncoder().encode(text).length;
}

export type TextChunk = {
  content: string;
  /** 1-based page number of the first page contributing to this chunk. */
  pageNumber: number;
  chunkIndex: number;
};

type PageSpan = {
  pageNumber: number;
  start: number;
  end: number;
};

/**
 * Token-based sliding window over concatenated page text.
 * Tracks which page each token came from so chunks keep a pageNumber.
 */
export function chunkPages(
  pages: { pageNumber: number; text: string }[],
  chunkSize = config.chunkSize,
  chunkOverlap = config.chunkOverlap,
): TextChunk[] {
  if (chunkOverlap >= chunkSize) {
    throw new Error("chunkOverlap must be smaller than chunkSize");
  }

  const enc = getEncoder();
  const allTokens: number[] = [];
  const pageSpans: PageSpan[] = [];

  for (const page of pages) {
    const cleaned = page.text.replace(/\s+/g, " ").trim();
    if (!cleaned) continue;
    const tokens = enc.encode(cleaned);
    if (tokens.length === 0) continue;
    const start = allTokens.length;
    allTokens.push(...tokens);
    pageSpans.push({ pageNumber: page.pageNumber, start, end: allTokens.length });
  }

  if (allTokens.length === 0) return [];

  const chunks: TextChunk[] = [];
  let start = 0;
  let chunkIndex = 0;

  while (start < allTokens.length) {
    const end = Math.min(start + chunkSize, allTokens.length);
    const slice = allTokens.slice(start, end);
    const content = enc.decode(slice).trim();
    if (content) {
      chunks.push({
        content,
        pageNumber: pageNumberForTokenIndex(pageSpans, start),
        chunkIndex,
      });
      chunkIndex += 1;
    }
    if (end >= allTokens.length) break;
    start = end - chunkOverlap;
  }

  return chunks;
}

function pageNumberForTokenIndex(spans: PageSpan[], tokenIndex: number): number {
  for (const span of spans) {
    if (tokenIndex >= span.start && tokenIndex < span.end) {
      return span.pageNumber;
    }
  }
  return spans[spans.length - 1]?.pageNumber ?? 1;
}
