import {
  AppEvents,
  declareIndexPlugin,
  GlobalEvent,
  PluginCommandMenuLocation,
  SelectionType,
  type ReactRNPlugin,
  WidgetLocation,
} from '@remnote/plugin-sdk';
import '../style.css';
import '../index.css';
import { dispatchToTutor } from '../lib/dispatch';
import {
  extractContextFromCurrentSelection,
  extractContextFromRemId,
  extractRemIdFromArgs,
  resolveBestSelectionContext,
  saveLastTextSelection,
  summarizeRawArgs,
} from '../lib/extractContext';
import {
  mountNativeSelectedTextBarButton,
  type NativeToolbarController,
} from '../lib/nativeToolbarButton';
import {
  getPluginIconUrl,
  getAudioIconUrl,
  registerPluginSettings,
  SETTING_IDS,
  STORAGE_KEYS,
  WIDGET_IDS,
} from '../lib/settings';
import type { TutorAction } from '../lib/types';
import {
  openTranscriptCommand,
  rememberActiveCursorRem,
  TRANSCRIPT_ACTIVE_CURSOR_KEY,
  TRANSCRIPT_RESOLUTION_KEY,
} from '../lib/transcriptRem';
import { TRANSCRIPT_REQUEST_KEY, TRANSCRIPT_WIDGET } from '../lib/transcript';

function buildFloatingExplainBarCss(): string {
  const iframeSel = `iframe[src*="widgetName=${WIDGET_IDS.FLOATING_EXPLAIN_BTN}"]`;
  const wrapperSel = `div.absolute.z-50:has(${iframeSel})`;

  return `
  ${wrapperSel} {
    background: transparent !important;
    box-shadow: none !important;
    border: none !important;
    padding: 0 !important;
    margin: 0 !important;
    width: 32px !important;
    height: 32px !important;
    overflow: visible !important;
    z-index: 9999 !important;
  }

  ${wrapperSel} iframe {
    background: transparent !important;
    border: none !important;
    width: 32px !important;
    height: 32px !important;
  }
`;
}

async function triggerFromEditorOrFocus(
  plugin: ReactRNPlugin,
  trigger: string,
  action: TutorAction
) {
  const context = await resolveBestSelectionContext(plugin, trigger, {
    allowFocusedRemFallback: true,
    recentMaxAgeMs: 10000,
  });
  if (!context || (!context.selectedText.trim() && !context.isAreaHighlight)) {
    await plugin.window.openWidgetInRightSidebar(WIDGET_IDS.TUTOR_SIDEBAR);
    await plugin.app.toast('Hãy bôi đen văn bản hoặc đặt con trỏ vào một Rem để giải thích.');
    return;
  }
  await dispatchToTutor(plugin, context, action);
}

let selectionDebounceTimer: ReturnType<typeof setTimeout> | undefined;
let activeFloatingWidgetId: string | undefined;
let floatingSyncSeq = 0;
let nativeToolbarController: NativeToolbarController | null = null;

async function closeFloatingExplainButton(plugin: ReactRNPlugin) {
  const storedId =
    activeFloatingWidgetId ||
    (await plugin.storage.getSession<string>(STORAGE_KEYS.FLOATING_WIDGET_ID).catch(() => undefined));
  activeFloatingWidgetId = undefined;
  await plugin.storage.setSession(STORAGE_KEYS.FLOATING_WIDGET_ID, undefined).catch(() => undefined);
  if (storedId) {
    await plugin.window.closeFloatingWidget(storedId).catch(() => undefined);
  }
}

async function captureLiveTextSelectionIfAny(plugin: ReactRNPlugin) {
  const sel = await plugin.editor.getSelection().catch(() => undefined);
  if (!sel || sel.type !== SelectionType.Text) {
    return undefined;
  }
  if (
    sel.range &&
    typeof sel.range.start === 'number' &&
    typeof sel.range.end === 'number' &&
    sel.range.start === sel.range.end
  ) {
    return undefined;
  }
  const extracted = await extractContextFromCurrentSelection(
    plugin,
    'EditorSelectionChanged',
    { allowFocusedRemFallback: false }
  );
  if (extracted?.sourceKind === 'editor_text' && extracted.selectedText.trim()) {
    await saveLastTextSelection(plugin, extracted);
    await plugin.storage.setSession(STORAGE_KEYS.FLOATING_SELECTION_CTX, extracted);
    return extracted;
  }
  return undefined;
}

async function syncFloatingExplainButton(plugin: ReactRNPlugin) {
  // In Native Mode, the icon is already injected directly inside [data-cy="selected-text-menu"]
  if (plugin.isNative && nativeToolbarController) {
    await closeFloatingExplainButton(plugin);
    return;
  }

  const mySeq = ++floatingSyncSeq;

  const enabled =
    (await plugin.settings.getSetting<boolean>(SETTING_IDS.SHOW_FLOATING_BUTTON)) ?? true;
  if (mySeq !== floatingSyncSeq) return;
  if (!enabled) {
    await closeFloatingExplainButton(plugin);
    return;
  }

  const extracted = await captureLiveTextSelectionIfAny(plugin);
  if (mySeq !== floatingSyncSeq) return;
  if (!extracted) {
    await closeFloatingExplainButton(plugin);
    return;
  }

  const caret = await plugin.editor.getCaretPosition().catch(() => undefined);
  if (mySeq !== floatingSyncSeq) return;

  const hasValidRect = Boolean(caret && (caret.top > 0 || caret.left > 0));
  const top = hasValidRect
    ? caret!.top >= 92
      ? Math.round(caret!.top - 84)
      : Math.round((caret!.bottom || caret!.top + 24) + 52)
    : 80;
  const left = hasValidRect ? Math.max(12, Math.round(caret!.left)) : 120;
  const position = { top, left };

  const existingId =
    activeFloatingWidgetId ||
    (await plugin.storage.getSession<string>(STORAGE_KEYS.FLOATING_WIDGET_ID).catch(() => undefined));
  if (mySeq !== floatingSyncSeq) return;

  const stillOpen =
    !!existingId && (await plugin.window.isFloatingWidgetOpen(existingId).catch(() => false));
  if (mySeq !== floatingSyncSeq) return;

  if (stillOpen && existingId) {
    activeFloatingWidgetId = existingId;
    await plugin.window.setFloatingWidgetPosition(existingId, position).catch(() => undefined);
    return;
  }

  const newId = await plugin.window.openFloatingWidget(
    WIDGET_IDS.FLOATING_EXPLAIN_BTN,
    position,
    undefined,
    true
  );

  // If another selection change superseded this open call, close the stale widget immediately
  if (mySeq !== floatingSyncSeq) {
    await plugin.window.closeFloatingWidget(newId).catch(() => undefined);
    return;
  }

  activeFloatingWidgetId = newId;
  await plugin.storage.setSession(STORAGE_KEYS.FLOATING_WIDGET_ID, newId);
}

async function onActivate(plugin: ReactRNPlugin) {
  await registerPluginSettings(plugin);
  // Clear any leftover request from a prior session so opening the sidebar starts clean
  await plugin.storage.setSession(STORAGE_KEYS.ACTIVE_REQUEST, null).catch(() => undefined);
  await plugin.storage.setSession(TRANSCRIPT_REQUEST_KEY, null).catch(() => undefined);
  await plugin.storage.setSession(TRANSCRIPT_RESOLUTION_KEY, null).catch(() => undefined);
  await plugin.storage.setSession(TRANSCRIPT_ACTIVE_CURSOR_KEY, null).catch(() => undefined);

  const iconUrl = getPluginIconUrl(plugin);
  await plugin.app.registerWidget(TRANSCRIPT_WIDGET, WidgetLocation.RightSidebar, {
    dimensions: { height: 'auto', width: '100%' },
    widgetTabIcon: getAudioIconUrl(),
    widgetTabTitle: 'Audio & Dictation',
  });
  await plugin.app.registerCommand({
    id: 'deepseek-transcript',
    name: 'DeepSeek: Transcribe Audio',
    description: 'Transcribe embedded audio in this Rem or the previous sibling and insert the transcript below.',
    quickCode: 'deepseek-transcript',
    keywords: 'audio transcript transcription speech recognition',
    action: () => openTranscriptCommand(plugin, 'transcribe'),
  });
  await plugin.app.registerCommand({
    id: 'deepseek-dictation',
    name: 'DeepSeek: Practice Audio Dictation',
    description: 'Practice words, phrases or sentences from an existing audio transcript. Does not call the API.',
    quickCode: 'deepseek-dictation',
    keywords: 'audio listening dictation typing timestamp',
    action: () => openTranscriptCommand(plugin, 'practice'),
  });

  // 1. Shared DeepSeek AI Tutor panel in the Right Sidebar
  await plugin.app.registerWidget(WIDGET_IDS.TUTOR_SIDEBAR, WidgetLocation.RightSidebar, {
    dimensions: { height: 'auto', width: '100%' },
    widgetTabIcon: iconUrl,
    widgetTabTitle: 'DeepSeek Tutor',
  });

  // 2. Editor text selection popup widget ("SelectedTextMenu" — under ⚙️ on the bar)
  await plugin.app.registerWidget(WIDGET_IDS.SELECTED_TEXT_MENU, WidgetLocation.SelectedTextMenu, {
    dimensions: { height: 'auto', width: '100%' },
    widgetTabIcon: iconUrl,
    widgetTabTitle: 'DeepSeek',
  });

  // 3. Inject icon directly inside [data-cy="selected-text-menu"] right next to the Book icon
  //    when running in Native Mode (requestNative: true); fall back to FloatingWidget if sandboxed.
  nativeToolbarController = mountNativeSelectedTextBarButton(plugin);
  console.info(
    '[DeepSeek Tutor] Activated',
    { isNative: plugin.isNative, inSandbox: plugin.inSandbox, nativeBarMounted: Boolean(nativeToolbarController) }
  );

  await plugin.app.registerWidget(WIDGET_IDS.FLOATING_EXPLAIN_BTN, WidgetLocation.FloatingWidget, {
    dimensions: { height: 32, width: 32 },
  });
  await plugin.app.registerCSS('deepseek-floating-explain-anchor', buildFloatingExplainBarCss());

  plugin.event.addListener(AppEvents.EditorSelectionChanged, undefined, () => {
    // Capture the exact highlighted text and active cursor Rem immediately (no debounce)
    // so fast clicks into any plugin iframe never lose editor context.
    captureLiveTextSelectionIfAny(plugin).catch(() => undefined);
    rememberActiveCursorRem(plugin).catch(() => undefined);

    if (selectionDebounceTimer) {
      clearTimeout(selectionDebounceTimer);
    }
    selectionDebounceTimer = setTimeout(() => {
      syncFloatingExplainButton(plugin).catch(() => undefined);
    }, 120);
  });

  plugin.event.addListener(AppEvents.FocusedRemChange, undefined, () => {
    rememberActiveCursorRem(plugin).catch(() => undefined);
  });

  plugin.event.addListener(GlobalEvent.URLChange, undefined, () => {
    closeFloatingExplainButton(plugin).catch(() => undefined);
  });

  // 4. PDF Highlight floating toolbar button ("PDFHighlightToolbarLocation")
  await plugin.app.registerWidget(
    WIDGET_IDS.PDF_HIGHLIGHT_TOOLBAR,
    WidgetLocation.PDFHighlightToolbarLocation,
    {
      dimensions: { height: 'auto', width: 'auto' },
    }
  );

  // 5. PDF Highlight popup menu item ("PDFHighlightPopupLocation")
  await plugin.app.registerMenuItem({
    id: 'deepseek-explain-pdf-highlight',
    name: 'Explain with DeepSeek',
    location: PluginCommandMenuLocation.PDFHighlightPopupLocation,
    iconUrl,
    action: async (args: unknown) => {
      const rawArgsSummary = summarizeRawArgs(args);
      const remId = extractRemIdFromArgs(args);

      let context = remId
        ? await extractContextFromRemId(
            plugin,
            remId,
            'PDFHighlightPopupLocation',
            rawArgsSummary
          )
        : undefined;

      if (!context) {
        context = await extractContextFromCurrentSelection(
          plugin,
          'PDFHighlightPopupLocation:fallback'
        );
      }

      if (!context) {
        await plugin.window.openWidgetInRightSidebar(WIDGET_IDS.TUTOR_SIDEBAR);
        await plugin.app.toast(
          `Không đọc được Rem từ PDF Highlight menu (args: ${rawArgsSummary}).`
        );
        return;
      }

      await dispatchToTutor(plugin, context, 'explain');
    },
  });

  // 6. PDF Reader menu item ("ReaderMenu")
  await plugin.app.registerMenuItem({
    id: 'deepseek-open-from-reader-menu',
    name: 'DeepSeek AI Tutor',
    location: PluginCommandMenuLocation.ReaderMenu,
    iconUrl,
    action: async (args: unknown) => {
      const remId = extractRemIdFromArgs(args);
      const context = remId
        ? await extractContextFromRemId(plugin, remId, 'ReaderMenu', summarizeRawArgs(args))
        : await extractContextFromCurrentSelection(plugin, 'ReaderMenu');

      if (context && context.selectedText.trim()) {
        await dispatchToTutor(plugin, context, 'explain');
      } else {
        await plugin.window.openWidgetInRightSidebar(WIDGET_IDS.TUTOR_SIDEBAR);
      }
    },
  });

  // 7. Editor & Omnibar commands
  await plugin.app.registerCommand({
    id: 'deepseek-explain-selection',
    name: 'Explain with DeepSeek',
    description: 'Explain selected text, selected Rem(s), or the focused Rem using DeepSeek AI.',
    keywords: 'deepseek ai explain tutor translate',
    quickCode: 'ds',
    action: async () => {
      await triggerFromEditorOrFocus(plugin, 'Command:Explain', 'explain');
    },
  });

  await plugin.app.registerCommand({
    id: 'deepseek-create-flashcard',
    name: 'DeepSeek: Create Flashcard from Selection',
    description: 'Generate editable RemNote flashcards from the current selection or Rem.',
    keywords: 'deepseek ai flashcard card create',
    quickCode: 'dsfc',
    action: async () => {
      await triggerFromEditorOrFocus(plugin, 'Command:Flashcard', 'flashcard');
    },
  });

  await plugin.app.registerCommand({
    id: 'deepseek-open-tutor',
    name: 'Open DeepSeek Tutor Sidebar',
    description: 'Open the DeepSeek AI Tutor panel in the right sidebar.',
    keywords: 'deepseek ai tutor sidebar chat',
    action: async () => {
      await plugin.window.openWidgetInRightSidebar(WIDGET_IDS.TUTOR_SIDEBAR);
    },
  });
}

async function onDeactivate(plugin: ReactRNPlugin) {
  if (selectionDebounceTimer) {
    clearTimeout(selectionDebounceTimer);
  }
  nativeToolbarController?.disconnect();
  nativeToolbarController = null;
  await closeFloatingExplainButton(plugin);
}

declareIndexPlugin(onActivate, onDeactivate);
