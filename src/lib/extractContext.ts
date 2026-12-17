import {
  BuiltInPowerupCodes,
  SelectionType,
  type PluginRem,
  type RNPlugin,
  type RichTextInterface,
} from '@remnote/plugin-sdk';
import {
  buildSurroundingSnippet,
  extractRemIdFromArgs,
  hasImageRichTextElement,
  parsePdfHighlightData,
  summarizeRawArgs,
  type ParsedPdfHighlightData,
} from './extractHelpers';
import type { ContextDiagnostics, ExtractedContext } from './types';
import { STORAGE_KEYS } from './settings';

export {
  buildSurroundingSnippet,
  extractRemIdFromArgs,
  hasImageRichTextElement,
  parsePdfHighlightData,
  summarizeRawArgs,
  type ParsedPdfHighlightData,
};

async function safeRichTextToString(
  plugin: RNPlugin,
  richText: RichTextInterface | undefined
): Promise<string> {
  if (!richText || !Array.isArray(richText) || richText.length === 0) return '';
  try {
    return (await plugin.richText.toString(richText)).trim();
  } catch {
    return richText
      .map((item) => {
        if (typeof item === 'string') return item;
        if (item && typeof item === 'object' && 'text' in item && typeof item.text === 'string') {
          return item.text;
        }
        return '';
      })
      .join('')
      .trim();
  }
}

async function resolvePdfDocumentInfo(
  plugin: RNPlugin,
  highlightRem: PluginRem
): Promise<{ pdfRemId?: string; title?: string }> {
  try {
    const pdfIdRichText = await highlightRem.getPowerupPropertyAsRichText(
      BuiltInPowerupCodes.PDFHighlight,
      'PdfId'
    );
    let pdfRemId: string | undefined;

    if (Array.isArray(pdfIdRichText)) {
      const refIds = await plugin.richText.getRemIdsFromRichText(pdfIdRichText);
      pdfRemId = refIds?.[0];
      if (!pdfRemId) {
        const qNode = pdfIdRichText.find(
          (el) => typeof el === 'object' && el !== null && (el as Record<string, unknown>).i === 'q'
        ) as Record<string, unknown> | undefined;
        if (typeof qNode?._id === 'string') {
          pdfRemId = qNode._id;
        }
      }
    }

    if (!pdfRemId) return {};
    const pdfRem = await plugin.rem.findOne(pdfRemId);
    if (!pdfRem) return { pdfRemId };

    let title = await safeRichTextToString(plugin, pdfRem.text);
    if (!title) {
      try {
        const uploadedTitle = await pdfRem.getPowerupProperty(
          BuiltInPowerupCodes.UploadedFile,
          'Title'
        );
        const uploadedName = await pdfRem.getPowerupProperty(
          BuiltInPowerupCodes.UploadedFile,
          'Name'
        );
        title = (uploadedTitle || uploadedName || '').trim();
      } catch {
        // Ignore if UploadedFile powerup is absent
      }
    }

    return { pdfRemId, title: title || undefined };
  } catch {
    return {};
  }
}

/**
 * Extract full context from a Rem (handles PDF highlights, HTML highlights, and standard Rems).
 */
export async function extractContextFromRemId(
  plugin: RNPlugin,
  remId: string,
  trigger: string,
  rawArgsSummary?: string
): Promise<ExtractedContext | undefined> {
  const rem = await plugin.rem.findOne(remId);
  if (!rem) return undefined;

  const hasPdfHighlight = await rem.hasPowerup(BuiltInPowerupCodes.PDFHighlight).catch(() => false);
  const hasHtmlHighlight = await rem
    .hasPowerup(BuiltInPowerupCodes.HTMLHighlight)
    .catch(() => false);

  const remFrontText = await safeRichTextToString(plugin, rem.text);
  const remBackText = await safeRichTextToString(plugin, rem.backText);

  const diagnostics: ContextDiagnostics = {
    trigger,
    rawArgsSummary,
    remId: rem._id,
    hasPdfHighlightPowerup: hasPdfHighlight,
    hasHtmlHighlightPowerup: hasHtmlHighlight,
    textFromRem: remFrontText.length > 0,
  };

  if (hasPdfHighlight) {
    let dataRaw = '';
    try {
      dataRaw = await rem.getPowerupProperty(BuiltInPowerupCodes.PDFHighlight, 'Data');
    } catch {
      dataRaw = '';
    }

    const parsed = parsePdfHighlightData(dataRaw);
    const isImageOnly =
      (Boolean(parsed.imageUrl) || hasImageRichTextElement(rem.text)) &&
      !remFrontText &&
      !parsed.text;

    const selectedText = remFrontText || parsed.text || '';
    const surroundingText = buildSurroundingSnippet(
      selectedText,
      parsed.textBefore,
      parsed.textAfter
    );
    const { pdfRemId, title } = await resolvePdfDocumentInfo(plugin, rem);

    diagnostics.textFromDataSlot = Boolean(parsed.text);
    diagnostics.hasSurroundingContext = Boolean(surroundingText);
    diagnostics.isAreaImageHighlight = isImageOnly;
    diagnostics.pageNumber = parsed.pageNumber;
    diagnostics.pdfRemId = pdfRemId;

    return {
      sourceKind: isImageOnly ? 'pdf_area_highlight' : 'pdf_highlight',
      selectedText,
      surroundingText,
      sourceTitle: title,
      sourceRemId: rem._id,
      parentDocumentId: pdfRemId,
      pageNumber: parsed.pageNumber,
      isAreaHighlight: isImageOnly,
      diagnostics,
    };
  }

  if (hasHtmlHighlight) {
    let dataRaw = '';
    try {
      dataRaw = await rem.getPowerupProperty(BuiltInPowerupCodes.HTMLHighlight, 'Data');
    } catch {
      dataRaw = '';
    }
    const parsed = parsePdfHighlightData(dataRaw);
    const selectedText = remFrontText || parsed.text || '';
    const surroundingText = buildSurroundingSnippet(
      selectedText,
      parsed.textBefore,
      parsed.textAfter
    );
    diagnostics.textFromDataSlot = Boolean(parsed.text);
    diagnostics.hasSurroundingContext = Boolean(surroundingText);

    return {
      sourceKind: 'html_highlight',
      selectedText,
      surroundingText,
      sourceRemId: rem._id,
      diagnostics,
    };
  }

  // Standard Rem
  const combinedText = remBackText ? `${remFrontText} → ${remBackText}` : remFrontText;
  let sourceTitle: string | undefined;
  let parentDocumentId: string | undefined;

  try {
    const parent = await rem.getParentRem();
    if (parent) {
      parentDocumentId = parent._id;
      const parentText = await safeRichTextToString(plugin, parent.text);
      if (parentText) sourceTitle = parentText.slice(0, 90);
    }
  } catch {
    // Optional metadata
  }

  return {
    sourceKind: 'editor_rem',
    selectedText: combinedText,
    sourceTitle,
    sourceRemId: rem._id,
    parentDocumentId,
    diagnostics,
  };
}

export interface ExtractSelectionOptions {
  /**
   * When false, only explicit selections (Text, Rem, PDF/WebReader) are returned;
   * does NOT fall back to the entire focused Rem.
   */
  allowFocusedRemFallback?: boolean;
}

/**
 * Extract context from the current RemNote Editor selection (text, Rem, PDF/Web reader selection, or focused Rem).
 */
export async function extractContextFromCurrentSelection(
  plugin: RNPlugin,
  trigger: string,
  options: ExtractSelectionOptions = {}
): Promise<ExtractedContext | undefined> {
  const { allowFocusedRemFallback = true } = options;
  const selection = (await plugin.editor.getSelection()) as any;

  if (selection) {
    // 1. Text selection inside RemNote Editor
    if (selection.type === SelectionType.Text) {
      // Ignore collapsed caret (no highlighted range)
      if (
        selection.range &&
        typeof selection.range.start === 'number' &&
        typeof selection.range.end === 'number' &&
        selection.range.start === selection.range.end
      ) {
        // Fall through to focusedRem fallback only if explicitly allowed
      } else {
        const selectedText = await safeRichTextToString(plugin, selection.richText);
        if (selectedText) {
          let surroundingText: string | undefined;
          let sourceTitle: string | undefined;
          let parentDocumentId: string | undefined;

          if (selection.remId) {
            const rem = await plugin.rem.findOne(selection.remId);
            if (rem) {
              const fullRemText = await safeRichTextToString(plugin, rem.text);
              if (fullRemText && fullRemText.length > selectedText.length + 2) {
                surroundingText = fullRemText;
              }
              const parent = await rem.getParentRem().catch(() => undefined);
              if (parent) {
                parentDocumentId = parent._id;
                const parentText = await safeRichTextToString(plugin, parent.text);
                if (parentText) sourceTitle = parentText.slice(0, 90);
              }
            }
          }

          return {
            sourceKind: 'editor_text',
            selectedText,
            surroundingText,
            sourceTitle,
            sourceRemId: selection.remId,
            parentDocumentId,
            diagnostics: {
              trigger,
              remId: selection.remId,
              textFromRem: true,
              hasSurroundingContext: Boolean(surroundingText),
            },
          };
        }
      }
    }

    // 2. One or more selected Rems
    if (selection.type === SelectionType.Rem && Array.isArray(selection.remIds) && selection.remIds.length > 0) {
      if (selection.remIds.length === 1) {
        return extractContextFromRemId(plugin, selection.remIds[0], trigger);
      }

      const rems = (await plugin.rem.findMany(selection.remIds)) || [];
      const lines: string[] = [];
      for (const r of rems) {
        const front = await safeRichTextToString(plugin, r.text);
        const back = await safeRichTextToString(plugin, r.backText);
        if (front && back) {
          lines.push(`${front} → ${back}`);
        } else if (front) {
          lines.push(front);
        }
      }
      const joined = lines.join('\n').trim();
      if (joined) {
        return {
          sourceKind: 'editor_rem',
          selectedText: joined,
          sourceRemId: selection.remIds[0],
          diagnostics: {
            trigger,
            remId: selection.remIds[0],
            textFromRem: true,
          },
        };
      }
    }

    // 3. Direct ReaderSelection (SelectionType.PDF or SelectionType.WebReader)
    if (
      (selection.type === SelectionType.PDF || selection.type === SelectionType.WebReader) &&
      typeof selection.text === 'string' &&
      selection.text.trim()
    ) {
      let sourceTitle: string | undefined;
      if (selection.remId) {
        const docRem = await plugin.rem.findOne(selection.remId);
        if (docRem) {
          sourceTitle = (await safeRichTextToString(plugin, docRem.text)) || undefined;
        }
      }
      return {
        sourceKind: selection.type === SelectionType.PDF ? 'pdf_highlight' : 'html_highlight',
        selectedText: selection.text.trim(),
        sourceTitle,
        sourceRemId: selection.remId,
        parentDocumentId: selection.remId,
        diagnostics: {
          trigger,
          remId: selection.remId,
          rawArgsSummary: `ReaderSelection(${selection.type})`,
        },
      };
    }
  }

  // 4. Fallback: currently focused Rem (cursor inside a Rem or focused highlight)
  if (!allowFocusedRemFallback) {
    return undefined;
  }
  const focusedRem = await plugin.focus.getFocusedRem().catch(() => undefined);
  if (focusedRem?._id) {
    return extractContextFromRemId(plugin, focusedRem._id, `${trigger}:focusedRem`);
  }

  return undefined;
}

export interface StoredTextSelection {
  context: ExtractedContext;
  capturedAt: number;
}

export async function saveLastTextSelection(
  plugin: RNPlugin,
  context: ExtractedContext
): Promise<void> {
  const payload: StoredTextSelection = {
    context,
    capturedAt: Date.now(),
  };
  await plugin.storage.setSession(STORAGE_KEYS.LAST_TEXT_SELECTION, payload).catch(() => undefined);
}

/**
 * Recover the most recent highlighted Editor text selection if clicking into a plugin
 * iframe (Floating button, SelectedTextMenu, or Right Sidebar) just blurred the editor
 * and collapsed `editor.getSelection()`.
 */
export async function getRecentTextSelection(
  plugin: RNPlugin,
  maxAgeMs = 10000,
  expectedRemId?: string
): Promise<ExtractedContext | undefined> {
  const stored = await plugin.storage
    .getSession<StoredTextSelection>(STORAGE_KEYS.LAST_TEXT_SELECTION)
    .catch(() => undefined);

  if (!stored?.context || stored.context.sourceKind !== 'editor_text') {
    return undefined;
  }
  if (!stored.context.selectedText.trim()) {
    return undefined;
  }
  if (Date.now() - stored.capturedAt > maxAgeMs) {
    return undefined;
  }
  if (expectedRemId && stored.context.sourceRemId && stored.context.sourceRemId !== expectedRemId) {
    return undefined;
  }
  return stored.context;
}

/**
 * Smart selection resolver: prefers explicit live selection, then recent blurred
 * text highlight (if still on the same Rem), and only then falls back to the full focused Rem.
 */
export async function resolveBestSelectionContext(
  plugin: RNPlugin,
  trigger: string,
  options: { allowFocusedRemFallback?: boolean; recentMaxAgeMs?: number } = {}
): Promise<ExtractedContext | undefined> {
  const { allowFocusedRemFallback = true, recentMaxAgeMs = 10000 } = options;

  const explicit = await extractContextFromCurrentSelection(plugin, trigger, {
    allowFocusedRemFallback: false,
  });
  if (explicit && (explicit.selectedText.trim() || explicit.isAreaHighlight)) {
    return explicit;
  }

  const focusedRem = await plugin.focus.getFocusedRem().catch(() => undefined);
  const recent = await getRecentTextSelection(plugin, recentMaxAgeMs, focusedRem?._id);
  if (recent) {
    return {
      ...recent,
      diagnostics: {
        ...recent.diagnostics,
        trigger: `${trigger}:recentTextSelection`,
      },
    };
  }

  if (!allowFocusedRemFallback) {
    return undefined;
  }

  if (focusedRem?._id) {
    return extractContextFromRemId(plugin, focusedRem._id, `${trigger}:focusedRem`);
  }

  return undefined;
}
