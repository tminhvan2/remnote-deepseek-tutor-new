import React, { useEffect, useRef, useState } from 'react';
import { renderWidget, SelectionType, usePlugin, useTrackerPlugin } from '@remnote/plugin-sdk';
import '../style.css';
import '../index.css';
import { MarkdownContent } from '../components/MarkdownContent';
import { buildActionPrompt, buildConversationMessages, streamDeepSeekChat } from '../lib/deepseek';
import { dispatchToTutor } from '../lib/dispatch';
import { resolveBestSelectionContext } from '../lib/extractContext';
import { loadDeepSeekSettings, SETTING_IDS } from '../lib/settings';
import type { ExtractedContext, TutorAction } from '../lib/types';

export function SelectedTextExplainWidget() {
  const plugin = usePlugin();
  const [context, setContext] = useState<ExtractedContext | null>(null);
  const [quickAnswer, setQuickAnswer] = useState<string>('');
  const [quickError, setQuickError] = useState<string>('');
  const [loadingQuick, setLoadingQuick] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const lastAutoExplainedRef = useRef<string>('');

  // Reactively watch selected text in RemNote Editor
  const selectionSnapshot = useTrackerPlugin(async (reactivePlugin) => {
    const sel = await reactivePlugin.editor.getSelection();
    if (!sel) return null;
    if (sel.type === SelectionType.Text) {
      const text = await reactivePlugin.richText.toString(sel.richText);
      return { remId: sel.remId, text: text.trim() };
    }
    return null;
  }, []);

  const streamExplain = async (activeCtx: ExtractedContext) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setLoadingQuick(true);
    setQuickAnswer('');
    setQuickError('');

    try {
      const settings = await loadDeepSeekSettings(plugin);
      const prompt = buildActionPrompt('explain', activeCtx);
      const messages = buildConversationMessages(settings, activeCtx, [], prompt);

      await streamDeepSeekChat({
        settings,
        messages,
        signal: controller.signal,
        onDelta: ({ content }) => {
          if (content) {
            setQuickAnswer((prev) => prev + content);
          }
        },
      });
    } catch (err: any) {
      if (err?.name !== 'AbortError') {
        setQuickError(err?.message || 'Lỗi khi gọi DeepSeek API.');
      }
    } finally {
      setLoadingQuick(false);
    }
  };

  useEffect(() => {
    let active = true;
    const loadCtx = async () => {
      const extracted = await resolveBestSelectionContext(plugin, 'SelectedTextMenu', {
        allowFocusedRemFallback: false,
        recentMaxAgeMs: 20000,
      });
      if (!active) return;
      setContext(extracted ?? null);
      setQuickAnswer('');
      setQuickError('');

      if (extracted?.selectedText.trim()) {
        const autoExplain =
          (await plugin.settings.getSetting<boolean>(SETTING_IDS.AUTO_EXPLAIN_POPUP)) ?? true;
        const key = `${extracted.sourceRemId || ''}:${extracted.selectedText}`;
        if (autoExplain && lastAutoExplainedRef.current !== key) {
          lastAutoExplainedRef.current = key;
          await streamExplain(extracted);
        }
      }
    };
    loadCtx();
    return () => {
      active = false;
      abortRef.current?.abort();
    };
  }, [plugin, selectionSnapshot?.text, selectionSnapshot?.remId]);

  const openInSidebar = async (action: TutorAction) => {
    const activeCtx =
      context ||
      (await resolveBestSelectionContext(plugin, 'SelectedTextMenu:click', {
        allowFocusedRemFallback: false,
        recentMaxAgeMs: 20000,
      }));
    if (!activeCtx || !activeCtx.selectedText.trim()) {
      await plugin.app.toast('Hãy bôi đen một đoạn văn bản trước.');
      return;
    }
    await dispatchToTutor(plugin, activeCtx, action);
  };

  const runQuickInlineExplain = async () => {
    const activeCtx =
      context ||
      (await resolveBestSelectionContext(plugin, 'SelectedTextMenu:inline', {
        allowFocusedRemFallback: false,
        recentMaxAgeMs: 20000,
      }));
    if (!activeCtx || !activeCtx.selectedText.trim()) {
      setQuickError('Không tìm thấy văn bản đang chọn.');
      return;
    }
    await streamExplain(activeCtx);
  };

  const displayText = context?.selectedText || selectionSnapshot?.text || '';

  return (
    <div className="ds-root p-3 space-y-2.5 min-w-[290px]">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <span className="ds-accent-badge text-[10px] font-bold px-1.5 py-0.5 rounded">AI</span>
          <span className="font-semibold text-[13px]">DeepSeek Tutor</span>
        </div>
        <button
          type="button"
          onClick={() => openInSidebar('explain')}
          className="text-[11px] font-medium px-2 py-0.5 rounded ds-chip-btn"
        >
          Mở Sidebar ↗
        </button>
      </div>

      {displayText ? (
        <div className="ds-surface rounded-md px-2.5 py-1.5 text-[12px] ds-text-muted line-clamp-3">
          <span className="font-medium ds-text-tertiary">Selected: </span>
          {displayText}
        </div>
      ) : (
        <div className="ds-surface rounded-md px-2.5 py-2 text-[12px] ds-text-muted">
          Bôi đen văn bản trong Editor để giải thích bằng DeepSeek.
        </div>
      )}

      <div className="flex flex-wrap gap-1.5">
        <button
          type="button"
          onClick={runQuickInlineExplain}
          disabled={!displayText || loadingQuick}
          className="ds-primary-btn text-[12px] font-medium px-2.5 py-1 rounded-md"
        >
          {loadingQuick ? 'Đang giải thích…' : '✨ Giải thích nhanh'}
        </button>
        <button
          type="button"
          onClick={() => openInSidebar('explain')}
          disabled={!displayText}
          className="ds-chip-btn text-[12px] px-2 py-1 rounded-md"
        >
          Tutor Sidebar
        </button>
        <button
          type="button"
          onClick={() => openInSidebar('examples')}
          disabled={!displayText}
          className="ds-chip-btn text-[12px] px-2 py-1 rounded-md"
        >
          Examples
        </button>
        <button
          type="button"
          onClick={() => openInSidebar('quiz')}
          disabled={!displayText}
          className="ds-chip-btn text-[12px] px-2 py-1 rounded-md"
        >
          Quiz me
        </button>
        <button
          type="button"
          onClick={() => openInSidebar('flashcard')}
          disabled={!displayText}
          className="ds-chip-btn text-[12px] px-2 py-1 rounded-md"
        >
          Flashcard
        </button>
      </div>

      {quickError && (
        <div className="rounded-md px-2.5 py-2 text-[12px] bg-red-500/10 border border-red-500/30 text-red-600 dark:text-red-400">
          {quickError}
        </div>
      )}

      {(quickAnswer || loadingQuick) && (
        <div className="ds-surface rounded-md p-2.5 max-h-[260px] overflow-y-auto">
          {quickAnswer ? (
            <MarkdownContent content={quickAnswer} compact />
          ) : (
            <div className="text-[12px] ds-text-muted">DeepSeek đang trả lời…</div>
          )}
        </div>
      )}
    </div>
  );
}

renderWidget(SelectedTextExplainWidget);
