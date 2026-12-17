import type { RichTextInterface } from '@remnote/plugin-sdk';

export interface ParsedPdfHighlightData {
  text?: string;
  textBefore?: string;
  textAfter?: string;
  imageUrl?: string;
  pageNumber?: number;
}

/**
 * Pure helper: extract a RemId from unknown menu/widget callback arguments.
 */
export function extractRemIdFromArgs(args: unknown): string | undefined {
  if (!args) return undefined;
  if (typeof args === 'string') {
    const trimmed = args.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (typeof args === 'object') {
    const record = args as Record<string, unknown>;
    if (typeof record.remId === 'string' && record.remId.trim()) {
      return record.remId.trim();
    }
    if (typeof record.highlightRemId === 'string' && record.highlightRemId.trim()) {
      return record.highlightRemId.trim();
    }
    if (
      record.rem &&
      typeof record.rem === 'object' &&
      typeof (record.rem as Record<string, unknown>)._id === 'string'
    ) {
      return ((record.rem as Record<string, unknown>)._id as string).trim();
    }
    if (
      Array.isArray(record.remIds) &&
      typeof record.remIds[0] === 'string' &&
      record.remIds[0].trim()
    ) {
      return record.remIds[0].trim();
    }
  }
  return undefined;
}

/**
 * Pure helper: safely summarize callback arguments for live SDK diagnostics.
 */
export function summarizeRawArgs(args: unknown): string {
  if (args === undefined) return 'undefined';
  if (args === null) return 'null';
  if (typeof args === 'string') return `string(${args.slice(0, 60)})`;
  if (typeof args === 'object') {
    try {
      return JSON.stringify(args).slice(0, 240);
    } catch {
      return `object(keys=${Object.keys(args as object).join(',')})`;
    }
  }
  return String(args);
}

/**
 * Pure helper: parse the JSON stored inside RemNote's PDFHighlight / HTMLHighlight `Data` slot.
 */
export function parsePdfHighlightData(raw: string | undefined | null): ParsedPdfHighlightData {
  if (!raw || typeof raw !== 'string') return {};
  const trimmed = raw.trim();
  if (!trimmed) return {};
  try {
    const parsed = JSON.parse(trimmed) as Record<string, any>;
    const content = parsed?.content ?? {};
    const position = parsed?.position ?? {};
    const pageNumber =
      typeof position?.pageNumber === 'number'
        ? position.pageNumber
        : typeof position?.boundingRect?.pageNumber === 'number'
          ? position.boundingRect.pageNumber
          : undefined;

    return {
      text: typeof content?.text === 'string' ? content.text.trim() : undefined,
      textBefore: typeof content?.textBefore === 'string' ? content.textBefore.trim() : undefined,
      textAfter: typeof content?.textAfter === 'string' ? content.textAfter.trim() : undefined,
      imageUrl: typeof content?.imageUrl === 'string' ? content.imageUrl.trim() : undefined,
      pageNumber,
    };
  } catch {
    return {};
  }
}

/**
 * Pure helper: check whether a RichText array represents an image-only highlight.
 */
export function hasImageRichTextElement(richText: RichTextInterface | undefined): boolean {
  if (!Array.isArray(richText)) return false;
  return richText.some(
    (el) => typeof el === 'object' && el !== null && (el as Record<string, unknown>).i === 'i'
  );
}

/**
 * Pure helper: build a clean surrounding context string from textBefore + core + textAfter.
 */
export function buildSurroundingSnippet(
  coreText: string,
  textBefore?: string,
  textAfter?: string,
  maxLength = 700
): string | undefined {
  const before = (textBefore || '').trim();
  const after = (textAfter || '').trim();
  if (!before && !after) return undefined;

  const combined = [before, coreText.trim(), after].filter(Boolean).join(' ').replace(/\s+/g, ' ');
  if (combined.length <= maxLength) return combined;
  return `${combined.slice(0, maxLength - 1)}…`;
}
