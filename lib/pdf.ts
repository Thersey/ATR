import fs from "node:fs/promises";
import { createRequire } from "node:module";
import type { PageText } from "./types";

const require = createRequire(import.meta.url);
// pdf-parse is CommonJS; load via require for reliable default export under ESM.
const pdfParse = require("pdf-parse") as (
  data: Buffer,
  options?: { pagerender?: (pageData: PdfJsPageData) => Promise<string> },
) => Promise<{ text: string; numpages: number }>;

type PdfJsPageData = {
  getTextContent: (options?: {
    normalizeWhitespace?: boolean;
    disableCombineTextItems?: boolean;
  }) => Promise<{ items: Array<{ str?: string }> }>;
};

/**
 * Extract text per page using pdf-parse's pagerender hook.
 * Side-effect accumulates pages while pdf-parse runs its normal pass.
 */
export async function extractPdfPages(filePath: string): Promise<{
  pages: PageText[];
  numPages: number;
}> {
  const buffer = await fs.readFile(filePath);
  const pages: PageText[] = [];

  async function pagerender(pageData: PdfJsPageData): Promise<string> {
    const textContent = await pageData.getTextContent({
      normalizeWhitespace: false,
      disableCombineTextItems: false,
    });
    const text = textContent.items
      .map((item) => ("str" in item && typeof item.str === "string" ? item.str : ""))
      .join(" ");
    pages.push({ pageNumber: pages.length + 1, text });
    return text;
  }

  const result = await pdfParse(buffer, { pagerender });

  // Fallback if pagerender did not fire (unusual pdf-parse builds)
  if (pages.length === 0 && result.text?.trim()) {
    pages.push({ pageNumber: 1, text: result.text });
  }

  return {
    pages,
    numPages: result.numpages || pages.length,
  };
}

export function averageCharsPerPage(pages: PageText[]): number {
  if (pages.length === 0) return 0;
  const total = pages.reduce((sum, p) => sum + p.text.replace(/\s+/g, "").length, 0);
  return total / pages.length;
}
