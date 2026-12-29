import React, { useCallback, useEffect, useRef, useState } from 'react';
import { renderWidget, usePlugin, useTrackerPlugin } from '@remnote/plugin-sdk';
import '../style.css';
import '../index.css';
import { MarkdownContent } from '../components/MarkdownContent';
import { copyTextReliably } from '../lib/clipboard';
import { shouldConsumeIncomingRequest } from '../lib/dispatchHelpers';
import {
  buildActionPrompt,
  buildConversationMessages,
  parseFlashcardsFromResponse,
  streamDeepSeekChat,
} from '../lib/deepseek';
import { resolveBestSelectionContext } from '../lib/extractContext';
import { saveExplanationToRemNote, saveFlashcardToRemNote } from '../lib/flashcard';
import { loadDeepSeekSettings, STORAGE_KEYS } from '../lib/settings';
import type {
  DeepSeekSettings,
  ExtractedContext,
  FlashcardDraft,
  FlashcardTargetMode,
  TutorAction,
  TutorChatMessage,
  TutorHistoryItem,
  TutorRequestPayload,
} from '../lib/types';

const ACTION_LABELS: Record<TutorAction, string> = {
  explain: 'Giải thích',
  explain_deeper: 'Explain deeper',
  examples: 'Examples',
  quiz: 'Quiz me',
  flashcard: 'Create flashcard',
  chat: 'Chat',
};

const MAX_HISTORY_ITEMS = 20;

function formatSourceBadge(ctx: ExtractedContext): string {
  switch (ctx.sourceKind) {
    case 'pdf_highlight':
      return ctx.pageNumber ? `📄 PDF Highlight · p.${ctx.pageNumber}` : '📄 PDF Highlight';
    case 'pdf_area_highlight':
      return ctx.pageNumber
        ? `🖼️ PDF Area Highlight · p.${ctx.pageNumber}`
        : '🖼️ PDF Area Highlight';
    case 'html_highlight':
      return '🌐 Reader Highlight';
    case 'editor_text':
      return '📝 Editor Selection';
    case 'editor_rem':
      return '📝 Rem';
    case 'manual':
    default:
      return '✏️ Manual Input';
  }
}

export function DeepSeekTutorWidget() {
  const plugin = usePlugin();

  const [settings, setSettings] = useState<DeepSeekSettings | null>(null);
  const [context, setContext] = useState<ExtractedContext | null>(null);
  const [messages, setMessages] = useState<TutorChatMessage[]>([]);
  const [flashcards, setFlashcards] = useState<FlashcardDraft[]>([]);
  const [flashcardTarget, setFlashcardTarget] = useState<FlashcardTargetMode>('source_rem');
  const [history, setHistory] = useState<TutorHistoryItem[]>([]);

  const [isStreaming, setIsStreaming] = useState(false);
  const [streamingAction, setStreamingAction] = useState<TutorAction | null>(null);
  const [chatInput, setChatInput] = useState('');
  const [manualInput, setManualInput] = useState('');
  const [expandedContext, setExpandedContext] = useState(false);
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const [showKeyPanel, setShowKeyPanel] = useState(false);
  const [showHistoryPanel, setShowHistoryPanel] = useState(false);
  const [localKeyDraft, setLocalKeyDraft] = useState('');
  const [testingKey, setTestingKey] = useState(false);
  const [keyTestMessage, setKeyTestMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [savingCardId, setSavingCardId] = useState<string | null>(null);
  const [savingMsgId, setSavingMsgId] = useState<string | null>(null);
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const lastHandledRequestIdRef = useRef<number>(0);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const activeSessionIdRef = useRef<string>('');
  const isIframe = typeof window !== 'undefined' && window.self !== window.top;

  useEffect(() => {
    if (!isIframe) return;
    document.documentElement.style.height = '100%';
    document.documentElement.style.overflow = 'hidden';
    document.body.style.height = '100%';
    document.body.style.overflow = 'hidden';
    const rootEl = document.body.firstElementChild as HTMLElement | null;
    if (rootEl) {
      rootEl.style.height = '100%';
    }
  }, [isIframe]);

  // Reactively watch incoming requests dispatched from Editor / PDF Highlight triggers
  const activeRequest = useTrackerPlugin(
    (reactivePlugin) =>
      reactivePlugin.storage.getSession<TutorRequestPayload>(STORAGE_KEYS.ACTIVE_REQUEST),
    []
  );

  const refreshSettings = useCallback(async () => {
    const loaded = await loadDeepSeekSettings(plugin);
    setSettings(loaded);
    setFlashcardTarget(loaded.flashcardTargetMode);
    if (loaded.apiKeySource === 'local') {
      setLocalKeyDraft(loaded.apiKey);
    }
    return loaded;
  }, [plugin]);

  // Load settings & local history on mount
  useEffect(() => {
    refreshSettings();
    plugin.storage
      .getLocal<TutorHistoryItem[]>(STORAGE_KEYS.HISTORY)
      .then((saved) => {
        if (Array.isArray(saved)) setHistory(saved);
      })
      .catch(() => undefined);

    return () => {
      abortRef.current?.abort();
    };
  }, [plugin, refreshSettings]);

  const persistHistory = useCallback(
    (
      ctx: ExtractedContext,
      nextMessages: TutorChatMessage[],
      nextFlashcards: FlashcardDraft[]
    ) => {
      if (!ctx.selectedText.trim()) return;
      const sessionId = activeSessionIdRef.current || `sess_${Date.now()}`;
      activeSessionIdRef.current = sessionId;

      setHistory((prev) => {
        const updatedItem: TutorHistoryItem = {
          id: sessionId,
          context: ctx,
          messages: nextMessages,
          flashcards: nextFlashcards,
          updatedAt: Date.now(),
        };
        const merged = [updatedItem, ...prev.filter((item) => item.id !== sessionId)].slice(
          0,
          MAX_HISTORY_ITEMS
        );
        plugin.storage.setLocal(STORAGE_KEYS.HISTORY, merged).catch(() => undefined);
        return merged;
      });
    },
    [plugin]
  );

  const runTutorAction = useCallback(
    async (
      action: TutorAction,
      targetContext: ExtractedContext,
      currentMessages: TutorChatMessage[],
      customUserText?: string
    ) => {
      if (!targetContext.selectedText.trim()) {
        await plugin.app.toast('Không có nội dung văn bản để giải thích.');
        return;
      }

      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      const promptText =
        action === 'chat' && customUserText
          ? customUserText.trim()
          : buildActionPrompt(action, targetContext);

      const userLabel =
        action === 'chat' && customUserText
          ? customUserText.trim()
          : ACTION_LABELS[action];

      const now = Date.now();
      const userMsg: TutorChatMessage = {
        id: `u_${now}_${Math.floor(Math.random() * 1000)}`,
        role: 'user',
        action,
        label: userLabel,
        content: promptText,
        createdAt: now,
      };

      const assistantId = `a_${now + 1}_${Math.floor(Math.random() * 1000)}`;
      const placeholderAssistant: TutorChatMessage = {
        id: assistantId,
        role: 'assistant',
        action,
        content: '',
        reasoning: '',
        createdAt: now + 1,
      };

      // For initial explain, start a clean thread; for follow-ups, append.
      const baseMessages =
        action === 'explain' && currentMessages.length === 0 ? [] : currentMessages;

      // Flashcard generation renders directly in the Flashcard Builder cards rather than cluttering chat with raw JSON
      const showInChat = action !== 'flashcard';
      const nextThread = showInChat
        ? [...baseMessages, userMsg, placeholderAssistant]
        : baseMessages;

      if (showInChat) {
        setMessages(nextThread);
      }

      setIsStreaming(true);
      setStreamingAction(action);

      let accContent = '';
      let accReasoning = '';

      try {
        const freshSettings = await refreshSettings();
        if (controller.signal.aborted) return;

        const apiMessages = buildConversationMessages(
          freshSettings,
          targetContext,
          baseMessages,
          promptText
        );

        const result = await streamDeepSeekChat({
          settings: freshSettings,
          messages: apiMessages,
          signal: controller.signal,
          onDelta: ({ content, reasoning }) => {
            if (content) accContent += content;
            if (reasoning) accReasoning += reasoning;

            if (showInChat) {
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantId
                    ? { ...m, content: accContent, reasoning: accReasoning }
                    : m
                )
              );
            }
          },
        });

        const finalContent = (result.content || accContent).trim();
        const finalReasoning = (result.reasoning || accReasoning).trim();

        if (!finalContent && !finalReasoning) {
          throw new Error('DeepSeek trả về nội dung rỗng. Vui lòng thử lại.');
        }

        if (action === 'flashcard') {
          const parsedDrafts = parseFlashcardsFromResponse(finalContent);
          if (parsedDrafts.length > 0) {
            setFlashcards((prev) => {
              const merged = [...parsedDrafts, ...prev];
              persistHistory(targetContext, baseMessages, merged);
              return merged;
            });
            await plugin.app.toast(`Đã tạo ${parsedDrafts.length} flashcard nháp — kiểm tra và lưu vào RemNote.`);
          } else {
            // Fallback: show raw response in chat so nothing is lost
            const fallbackMsg: TutorChatMessage = {
              id: assistantId,
              role: 'assistant',
              action: 'flashcard',
              content: finalContent || 'Không phân tích được flashcard từ phản hồi AI.',
              reasoning: finalReasoning,
              createdAt: Date.now(),
            };
            const updated = [...baseMessages, userMsg, fallbackMsg];
            setMessages(updated);
            persistHistory(targetContext, updated, flashcards);
          }
        } else {
          const finalMessages = nextThread.map((m) =>
            m.id === assistantId
              ? { ...m, content: finalContent, reasoning: finalReasoning }
              : m
          );
          setMessages(finalMessages);
          persistHistory(targetContext, finalMessages, flashcards);
        }
      } catch (err: any) {
        if (err?.name === 'AbortError' || controller.signal.aborted) {
          // Clean up empty aborted placeholder instead of leaving infinite spinner
          if (showInChat && !accContent.trim()) {
            setMessages((prev) =>
              prev.filter((m) => m.id !== assistantId && m.id !== userMsg.id)
            );
          }
          return;
        }
        console.error('[DeepSeek Tutor] Action failed:', action, err);
        const errMsg = err?.message || 'Lỗi không xác định khi gọi DeepSeek API.';
        if (showInChat) {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantId ? { ...m, error: errMsg } : m
            )
          );
        } else {
          await plugin.app.toast(errMsg);
        }
        if (errMsg.includes('API Key')) {
          setShowKeyPanel(true);
        }
      } finally {
        if (abortRef.current === controller) {
          setIsStreaming(false);
          setStreamingAction(null);
        }
      }
    },
    [flashcards, persistHistory, plugin, refreshSettings]
  );

  // Handle incoming trigger payloads (Editor selection, PDF Highlight toolbar/menu, commands).
  // Consume & clear ACTIVE_REQUEST immediately and ignore stale (>15s) or already-consumed
  // requests so manually clicking the DeepSeek Tutor sidebar icon never auto-calls the API.
  useEffect(() => {
    if (!activeRequest || activeRequest.requestId === lastHandledRequestIdRef.current) {
      return;
    }

    let cancelled = false;
    (async () => {
      const lastConsumedId = await plugin.storage
        .getSession<number>(STORAGE_KEYS.LAST_CONSUMED_REQUEST_ID)
        .catch(() => undefined);

      if (cancelled) return;

      const shouldRun = shouldConsumeIncomingRequest(
        activeRequest,
        lastHandledRequestIdRef.current,
        lastConsumedId,
        Date.now()
      );

      lastHandledRequestIdRef.current = activeRequest.requestId;

      if (!shouldRun) {
        // Clear any leftover stale request silently without calling the API
        await plugin.storage.setSession(STORAGE_KEYS.ACTIVE_REQUEST, null).catch(() => undefined);
        return;
      }

      // Mark consumed & clear BEFORE calling API so closing/reopening sidebar never replays it
      await Promise.all([
        plugin.storage
          .setSession(STORAGE_KEYS.LAST_CONSUMED_REQUEST_ID, activeRequest.requestId)
          .catch(() => undefined),
        plugin.storage.setSession(STORAGE_KEYS.ACTIVE_REQUEST, null).catch(() => undefined),
      ]);

      if (cancelled) return;

      activeSessionIdRef.current = `sess_${activeRequest.requestId}`;
      setShowHistoryPanel(false);
      setContext(activeRequest.context);
      setMessages([]);
      setFlashcards([]);
      setExpandedContext(false);

      if (activeRequest.context.isAreaHighlight || !activeRequest.context.selectedText.trim()) {
        setManualInput('');
        return;
      }

      runTutorAction(activeRequest.action, activeRequest.context, []);
    })();

    return () => {
      cancelled = true;
    };
  }, [activeRequest, plugin, runTutorAction]);

  // Keep latest message visible while streaming without scrolling RemNote's outer sidebar container
  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container) return;
    container.scrollTo({ top: container.scrollHeight, behavior: 'smooth' });
  }, [messages.length, isStreaming]);

  const handleCaptureFromEditor = async () => {
    const extracted = await resolveBestSelectionContext(plugin, 'SidebarCaptureButton', {
      allowFocusedRemFallback: true,
      recentMaxAgeMs: 12000,
    });
    if (!extracted || !extracted.selectedText.trim()) {
      await plugin.app.toast('Chưa có văn bản hoặc Rem nào đang được chọn.');
      return;
    }
    activeSessionIdRef.current = `sess_${Date.now()}`;
    setContext(extracted);
    setMessages([]);
    setFlashcards([]);
    setShowHistoryPanel(false);
    await runTutorAction('explain', extracted, []);
  };

  const handleManualExplain = async () => {
    const trimmed = manualInput.trim();
    if (!trimmed) return;
    const manualCtx: ExtractedContext = {
      sourceKind: context?.isAreaHighlight ? 'pdf_area_highlight' : 'manual',
      selectedText: trimmed,
      sourceTitle: context?.sourceTitle,
      sourceRemId: context?.sourceRemId,
      pageNumber: context?.pageNumber,
      diagnostics: {
        trigger: context?.isAreaHighlight ? 'ManualTextForAreaHighlight' : 'ManualInput',
        remId: context?.sourceRemId,
      },
    };
    activeSessionIdRef.current = `sess_${Date.now()}`;
    setContext(manualCtx);
    setMessages([]);
    setFlashcards([]);
    setManualInput('');
    await runTutorAction('explain', manualCtx, []);
  };

  const handleSendChat = async () => {
    const trimmed = chatInput.trim();
    if (!trimmed || !context || isStreaming) return;
    setChatInput('');
    await runTutorAction('chat', context, messages, trimmed);
  };

  const handleSaveLocalApiKey = async () => {
    const trimmed = localKeyDraft.trim();
    await plugin.storage.setLocal(STORAGE_KEYS.LOCAL_API_KEY, trimmed);
    const updated = await refreshSettings();
    setKeyTestMessage({
      ok: true,
      text: trimmed
        ? 'Đã lưu API Key cục bộ trên thiết bị này (không đồng bộ cloud).'
        : updated.apiKeySource === 'settings'
          ? 'Đã xóa key cục bộ. Đang dùng key từ RemNote Plugin Settings.'
          : 'Đã xóa API Key cục bộ.',
    });
  };

  const handleTestApiConnection = async () => {
    setTestingKey(true);
    setKeyTestMessage(null);
    try {
      const freshSettings = await refreshSettings();
      const keyToTest = localKeyDraft.trim() || freshSettings.apiKey;
      if (!keyToTest) {
        setKeyTestMessage({ ok: false, text: 'Vui lòng nhập DeepSeek API Key trước.' });
        return;
      }
      const result = await streamDeepSeekChat({
        settings: { ...freshSettings, apiKey: keyToTest },
        messages: [{ role: 'user', content: 'Reply with only: OK' }],
      });
      setKeyTestMessage({
        ok: true,
        text: `Kết nối thành công (${freshSettings.model}): "${result.content.trim().slice(0, 40)}"`,
      });
    } catch (err: any) {
      setKeyTestMessage({
        ok: false,
        text: err?.message || 'Kết nối thất bại.',
      });
    } finally {
      setTestingKey(false);
    }
  };

  const handleSaveCard = async (draft: FlashcardDraft) => {
    if (!settings) return;
    setSavingCardId(draft.id);
    try {
      const freshSettings = await refreshSettings();
      const saved = await saveFlashcardToRemNote(
        plugin,
        draft,
        context,
        freshSettings,
        flashcardTarget
      );
      setFlashcards((prev) =>
        prev.map((c) =>
          c.id === draft.id ? { ...c, saved: true, savedRemId: saved.remId } : c
        )
      );
      await plugin.app.toast(`✅ Đã lưu flashcard vào "${saved.parentLabel}"`);
    } catch (err: any) {
      await plugin.app.toast(`Lỗi lưu flashcard: ${err?.message || 'Unknown error'}`);
    } finally {
      setSavingCardId(null);
    }
  };

  const handleSaveAllCards = async () => {
    const unsaved = flashcards.filter((c) => !c.saved && c.front.trim() && c.back.trim());
    for (const card of unsaved) {
      await handleSaveCard(card);
    }
  };

  const handleSaveMessageToRem = async (msg: TutorChatMessage) => {
    setSavingMsgId(msg.id);
    try {
      const freshSettings = await refreshSettings();
      const saved = await saveExplanationToRemNote(
        plugin,
        msg.content,
        context,
        freshSettings,
        flashcardTarget
      );
      await plugin.app.toast(`✅ Đã lưu giải thích vào "${saved.parentLabel}"`);
    } catch (err: any) {
      await plugin.app.toast(`Lỗi lưu vào Rem: ${err?.message || 'Unknown error'}`);
    } finally {
      setSavingMsgId(null);
    }
  };

  const handleCopyText = async (text: string, msgId?: string) => {
    const ok = await copyTextReliably(text, Boolean(plugin.inSandbox ?? true));
    if (ok) {
      if (msgId) {
        setCopiedMsgId(msgId);
        setTimeout(() => {
          setCopiedMsgId((cur) => (cur === msgId ? null : cur));
        }, 1600);
      }
      await plugin.app.toast('Đã copy nội dung!');
    } else {
      await plugin.app.toast('Trình duyệt không cho phép copy tự động — hãy bôi đen và Ctrl+C.');
    }
  };

  const handleOpenRemById = async (remId: string) => {
    const rem = await plugin.rem.findOne(remId);
    if (rem) {
      await rem.openRemInContext();
    }
  };

  const hasKey = Boolean(settings?.apiKey);

  return (
    <div
      className={`ds-root flex flex-col w-full min-h-0 overflow-hidden select-text ${
        isIframe ? 'h-screen' : 'h-[calc(100vh-48px)]'
      }`}
    >
      {/* Header */}
      <div className="shrink-0 flex items-center justify-between gap-2 px-3 py-2.5 border-b ds-border">
        <div className="flex items-center gap-2 min-w-0">
          <span className="ds-accent-badge text-[10px] font-bold px-1.5 py-0.5 rounded tracking-wide shrink-0">
            AI
          </span>
          <div className="min-w-0">
            <div className="font-semibold text-[13.5px] leading-tight truncate">
              DeepSeek Tutor
            </div>
            <div className="text-[10.5px] ds-text-tertiary truncate">
              {settings?.model || 'deepseek-chat'}
              {!hasKey && ' · ⚠️ Chưa có API Key'}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={handleCaptureFromEditor}
            className="ds-icon-btn px-1.5 py-1 rounded text-[12px]"
            title="Lấy văn bản / Rem đang chọn trong Editor"
          >
            📥
          </button>
          <button
            type="button"
            onClick={() => {
              setShowHistoryPanel((v) => !v);
              setShowKeyPanel(false);
            }}
            className={`ds-icon-btn px-1.5 py-1 rounded text-[12px] ${showHistoryPanel ? 'ds-elevated' : ''}`}
            title="Lịch sử giải thích gần đây"
          >
            🕒
          </button>
          <button
            type="button"
            onClick={() => {
              setShowKeyPanel((v) => !v);
              setShowHistoryPanel(false);
              setKeyTestMessage(null);
            }}
            className={`ds-icon-btn px-1.5 py-1 rounded text-[12px] ${!hasKey ? 'text-amber-500' : ''} ${showKeyPanel ? 'ds-elevated' : ''}`}
            title="Cấu hình DeepSeek API Key (lưu cục bộ hoặc kiểm tra kết nối)"
          >
            🔑
          </button>
        </div>
      </div>

      {/* API Key Quick Setup Panel */}
      {showKeyPanel && (
        <div className="shrink-0 px-3 py-2.5 border-b ds-border ds-surface space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[12px] font-semibold">🔑 DeepSeek API Key (Device-Local)</span>
            <button
              type="button"
              onClick={() => setShowKeyPanel(false)}
              className="text-[11px] ds-text-muted hover:underline"
            >
              Đóng
            </button>
          </div>
          <p className="text-[11px] ds-text-muted leading-snug">
            Lưu tại đây sẽ giữ key trong <strong>local storage của thiết bị</strong> (không đồng bộ
            lên cloud). Bạn cũng có thể đặt trong <em>Settings → Plugins → DeepSeek Explain &amp; Tutor</em>.
          </p>
          <input
            type="password"
            value={localKeyDraft}
            onChange={(e) => setLocalKeyDraft(e.target.value)}
            placeholder="sk-..."
            className="ds-input w-full rounded-md px-2.5 py-1.5 text-[12px] font-mono"
          />
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={handleSaveLocalApiKey}
              className="ds-primary-btn text-[11.5px] font-medium px-2.5 py-1 rounded-md"
            >
              Lưu key cục bộ
            </button>
            <button
              type="button"
              onClick={handleTestApiConnection}
              disabled={testingKey}
              className="ds-chip-btn text-[11.5px] px-2.5 py-1 rounded-md"
            >
              {testingKey ? 'Đang kiểm tra…' : 'Test kết nối'}
            </button>
            <span className="text-[10.5px] ds-text-tertiary ml-auto">
              Nguồn: {settings?.apiKeySource || 'none'}
            </span>
          </div>
          {keyTestMessage && (
            <div
              className={`text-[11.5px] px-2 py-1.5 rounded ${
                keyTestMessage.ok
                  ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25'
                  : 'bg-red-500/10 text-red-600 dark:text-red-400 border border-red-500/25'
              }`}
            >
              {keyTestMessage.text}
            </div>
          )}
        </div>
      )}

      {/* Recent History Panel */}
      {showHistoryPanel && (
        <div className="shrink-0 px-3 py-2.5 border-b ds-border ds-surface max-h-[240px] overflow-y-auto space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-[12px] font-semibold">🕒 Gần đây ({history.length})</span>
            {history.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setHistory([]);
                  plugin.storage.setLocal(STORAGE_KEYS.HISTORY, []).catch(() => undefined);
                }}
                className="text-[11px] ds-text-muted hover:underline"
              >
                Xóa lịch sử
              </button>
            )}
          </div>
          {history.length === 0 ? (
            <div className="text-[11.5px] ds-text-muted py-2">
              Chưa có lịch sử giải thích nào.
            </div>
          ) : (
            history.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  activeSessionIdRef.current = item.id;
                  setContext(item.context);
                  setMessages(item.messages);
                  setFlashcards(item.flashcards);
                  setShowHistoryPanel(false);
                }}
                className="w-full text-left p-2 rounded-md ds-elevated hover:opacity-90 transition-opacity"
              >
                <div className="text-[10.5px] ds-text-tertiary flex justify-between">
                  <span>{formatSourceBadge(item.context)}</span>
                  <span>{new Date(item.updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                </div>
                <div className="text-[12px] font-medium truncate mt-0.5">
                  {item.context.selectedText}
                </div>
              </button>
            ))
          )}
        </div>
      )}

      {/* Main Scrollable Content */}
      <div
        ref={scrollContainerRef}
        className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-3 py-3 space-y-3"
      >
        {/* Missing API Key Banner */}
        {!hasKey && !showKeyPanel && (
          <div className="rounded-lg p-2.5 bg-amber-500/10 border border-amber-500/30 text-[12px] space-y-1.5">
            <div className="font-semibold">Chưa cấu hình DeepSeek API Key</div>
            <div className="ds-text-muted leading-snug">
              Thêm DeepSeek API Key để bắt đầu giải thích không tốn Remy credits.
            </div>
            <button
              type="button"
              onClick={() => setShowKeyPanel(true)}
              className="ds-primary-btn text-[11.5px] font-medium px-2.5 py-1 rounded-md"
            >
              🔑 Nhập API Key ngay
            </button>
          </div>
        )}

        {/* Active Context Card */}
        {context ? (
          <div className="ds-surface rounded-lg p-2.5 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="text-[11px] font-medium px-1.5 py-0.5 rounded ds-elevated shrink-0">
                  {formatSourceBadge(context)}
                </span>
                {context.sourceTitle && (
                  <span
                    className="text-[11px] ds-text-tertiary truncate"
                    title={context.sourceTitle}
                  >
                    {context.sourceTitle}
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => setShowDiagnostics((v) => !v)}
                className="text-[10.5px] ds-text-tertiary hover:underline shrink-0"
                title="Kiểm tra dữ liệu SDK đọc được từ Editor / PDF Highlight"
              >
                {showDiagnostics ? 'Ẩn SDK' : 'SDK'}
              </button>
            </div>

            {context.selectedText ? (
              <div>
                <div
                  className={`text-[12.5px] leading-snug italic ds-text-muted ${
                    expandedContext ? '' : 'line-clamp-3'
                  }`}
                >
                  <span className="not-italic font-medium ds-text-tertiary">Selected text: </span>
                  “{context.selectedText}”
                </div>
                {context.selectedText.length > 140 && (
                  <button
                    type="button"
                    onClick={() => setExpandedContext((v) => !v)}
                    className="text-[11px] text-indigo-500 hover:underline mt-0.5"
                  >
                    {expandedContext ? 'Thu gọn' : 'Xem đầy đủ'}
                  </button>
                )}
              </div>
            ) : context.isAreaHighlight ? (
              <div className="space-y-2 pt-1">
                <div className="text-[12px] text-amber-600 dark:text-amber-400">
                  Highlight PDF này là <strong>Area Highlight (dạng ảnh)</strong> nên không có text
                  layer. Bạn có thể dán đoạn văn bản cần giải thích bên dưới:
                </div>
                <textarea
                  rows={3}
                  value={manualInput}
                  onChange={(e) => setManualInput(e.target.value)}
                  placeholder="Dán nội dung từ vùng ảnh PDF để DeepSeek giải thích..."
                  className="ds-input w-full rounded-md p-2 text-[12px]"
                />
                <button
                  type="button"
                  onClick={handleManualExplain}
                  disabled={!manualInput.trim() || isStreaming}
                  className="ds-primary-btn text-[12px] font-medium px-3 py-1 rounded-md"
                >
                  ✨ Giải thích đoạn này
                </button>
              </div>
            ) : (
              <div className="text-[12px] ds-text-muted">
                Không trích xuất được văn bản từ Rem này. Mở mục <strong>SDK</strong> ở góc phải để
                xem chẩn đoán chi tiết.
              </div>
            )}

            {/* SDK Diagnostics Drawer (ideal for verifying PDF Highlight extraction live!) */}
            {showDiagnostics && (
              <pre className="mt-2 p-2 rounded text-[10.5px] font-mono ds-code-block overflow-x-auto leading-snug">
                {JSON.stringify(context.diagnostics, null, 2)}
              </pre>
            )}
          </div>
        ) : (
          /* Empty / Welcome State */
          <div className="ds-surface rounded-lg p-3.5 space-y-3">
            <div className="space-y-1">
              <div className="font-semibold text-[13.5px]">Xin chào! DeepSeek Tutor đã sẵn sàng</div>
              <p className="text-[12px] ds-text-muted leading-relaxed">
                Chọn văn bản trong <strong>RemNote Editor</strong> (hoặc bấm nút{' '}
                <strong>✨ DeepSeek</strong> trên thanh PDF Highlight) để giải thích ngay lập tức.
              </p>
            </div>

            <button
              type="button"
              onClick={handleCaptureFromEditor}
              className="ds-primary-btn w-full text-[12.5px] font-medium py-1.5 px-3 rounded-md"
            >
              📥 Lấy văn bản / Rem đang chọn
            </button>

            <div className="pt-2 border-t ds-border space-y-2">
              <label className="text-[11.5px] font-medium ds-text-muted block">
                Hoặc nhập / dán trực tiếp:
              </label>
              <textarea
                rows={3}
                value={manualInput}
                onChange={(e) => setManualInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                    e.preventDefault();
                    handleManualExplain();
                  }
                }}
                placeholder="Ví dụ: The word abandon means to leave someone or something behind permanently..."
                className="ds-input w-full rounded-md p-2 text-[12.5px]"
              />
              <button
                type="button"
                onClick={handleManualExplain}
                disabled={!manualInput.trim() || isStreaming}
                className="ds-chip-btn text-[12px] font-medium px-3 py-1.5 rounded-md"
              >
                ✨ Explain with DeepSeek
              </button>
            </div>
          </div>
        )}

        {/* Messages Thread */}
        {messages.map((msg) => {
          if (msg.role === 'user') {
            // Hide the initial automatic "Explain" user bubble to keep the UI clean like the mockup
            if (msg.action === 'explain' && messages[0]?.id === msg.id) {
              return null;
            }
            return (
              <div key={msg.id} className="flex justify-end">
                <div className="ds-user-bubble rounded-lg px-2.5 py-1.5 text-[12.5px] max-w-[90%]">
                  {msg.label || msg.content}
                </div>
              </div>
            );
          }

          return (
            <div key={msg.id} className="ds-assistant-bubble rounded-lg p-3 space-y-2">
              {msg.reasoning && (
                <details className="rounded-md ds-elevated px-2.5 py-1.5 text-[11.5px]">
                  <summary className="cursor-pointer font-medium ds-text-muted select-none">
                    💭 Quá trình suy luận (Reasoning)
                  </summary>
                  <div className="mt-1.5 ds-text-muted whitespace-pre-wrap leading-relaxed">
                    {msg.reasoning}
                  </div>
                </details>
              )}

              {msg.error ? (
                <div className="text-[12.5px] text-red-600 dark:text-red-400 space-y-1.5">
                  <div>⚠️ {msg.error}</div>
                  {context && (
                    <button
                      type="button"
                      onClick={() => {
                        const errIdx = messages.findIndex((m) => m.id === msg.id);
                        const prevSlice =
                          errIdx >= 1 && messages[errIdx - 1]?.role === 'user'
                            ? messages.slice(0, errIdx - 1)
                            : messages.slice(0, Math.max(0, errIdx));
                        const retryText =
                          msg.action === 'chat' && errIdx >= 1
                            ? messages[errIdx - 1]?.label || messages[errIdx - 1]?.content
                            : undefined;
                        runTutorAction(msg.action || 'explain', context, prevSlice, retryText);
                      }}
                      className="ds-chip-btn text-[11.5px] px-2 py-0.5 rounded"
                    >
                      ↻ Thử lại
                    </button>
                  )}
                </div>
              ) : msg.content ? (
                <MarkdownContent content={msg.content} />
              ) : (
                <div className="flex items-center gap-1.5 text-[12px] ds-text-muted py-1">
                  <span className="ds-typing-dot">●</span>
                  <span className="ds-typing-dot" style={{ animationDelay: '0.2s' }}>●</span>
                  <span className="ds-typing-dot" style={{ animationDelay: '0.4s' }}>●</span>
                  <span className="ml-1">DeepSeek đang suy nghĩ…</span>
                </div>
              )}

              {msg.content && !msg.error && !isStreaming && (
                <div className="flex items-center gap-2 pt-1.5 border-t ds-border text-[11px] ds-text-tertiary">
                  <button
                    type="button"
                    onClick={() => handleCopyText(msg.content, msg.id)}
                    className="hover:underline"
                  >
                    {copiedMsgId === msg.id ? '✅ Copied' : '📋 Copy'}
                  </button>
                  <button
                    type="button"
                    disabled={savingMsgId === msg.id}
                    onClick={() => handleSaveMessageToRem(msg)}
                    className="hover:underline"
                  >
                    {savingMsgId === msg.id ? 'Đang lưu…' : '💾 Save to Rem'}
                  </button>
                </div>
              )}
            </div>
          );
        })}

        {/* Quick Action Chips (matching mockup: Explain deeper · Examples · Quiz me · Create flashcard) */}
        {context && context.selectedText.trim() && (
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              disabled={isStreaming}
              onClick={() => runTutorAction('explain_deeper', context, messages)}
              className="ds-chip-btn text-[12px] font-medium px-2.5 py-1 rounded-full transition-colors"
            >
              Explain deeper
            </button>
            <button
              type="button"
              disabled={isStreaming}
              onClick={() => runTutorAction('examples', context, messages)}
              className="ds-chip-btn text-[12px] font-medium px-2.5 py-1 rounded-full transition-colors"
            >
              Examples
            </button>
            <button
              type="button"
              disabled={isStreaming}
              onClick={() => runTutorAction('quiz', context, messages)}
              className="ds-chip-btn text-[12px] font-medium px-2.5 py-1 rounded-full transition-colors"
            >
              Quiz me
            </button>
            <button
              type="button"
              disabled={isStreaming}
              onClick={() => runTutorAction('flashcard', context, messages)}
              className="ds-chip-btn text-[12px] font-medium px-2.5 py-1 rounded-full transition-colors"
            >
              {isStreaming && streamingAction === 'flashcard'
                ? '⏳ Creating…'
                : '⚡ Create flashcard'}
            </button>
          </div>
        )}

        {/* Interactive Flashcard Drafts Section */}
        {flashcards.length > 0 && (
          <div className="ds-surface rounded-lg p-2.5 space-y-2.5">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="font-semibold text-[12.5px]">
                🗂️ Flashcards ({flashcards.length})
              </div>
              <div className="flex items-center gap-1.5">
                <select
                  value={flashcardTarget}
                  onChange={(e) => setFlashcardTarget(e.target.value as FlashcardTargetMode)}
                  className="ds-input text-[11px] rounded px-1.5 py-0.5"
                  title="Vị trí lưu flashcard trong RemNote"
                >
                  <option value="source_rem">Dưới Rem nguồn</option>
                  <option value="inbox_rem">
                    Inbox ({settings?.flashcardInboxName || 'DeepSeek Flashcards'})
                  </option>
                  <option value="focused_rem">Rem đang focus</option>
                </select>
                {flashcards.some((c) => !c.saved) && (
                  <button
                    type="button"
                    onClick={handleSaveAllCards}
                    disabled={savingCardId !== null}
                    className="ds-primary-btn text-[11px] font-medium px-2 py-0.5 rounded"
                  >
                    Save All
                  </button>
                )}
              </div>
            </div>

            {flashcards.map((card) => (
              <div key={card.id} className="ds-elevated rounded-md p-2 space-y-1.5">
                <div>
                  <label className="text-[10.5px] ds-text-tertiary block mb-0.5">Front</label>
                  <input
                    type="text"
                    value={card.front}
                    disabled={card.saved}
                    onChange={(e) =>
                      setFlashcards((prev) =>
                        prev.map((c) => (c.id === card.id ? { ...c, front: e.target.value } : c))
                      )
                    }
                    className="ds-input w-full rounded px-2 py-1 text-[12px]"
                  />
                </div>
                <div>
                  <label className="text-[10.5px] ds-text-tertiary block mb-0.5">Back</label>
                  <textarea
                    rows={2}
                    value={card.back}
                    disabled={card.saved}
                    onChange={(e) =>
                      setFlashcards((prev) =>
                        prev.map((c) => (c.id === card.id ? { ...c, back: e.target.value } : c))
                      )
                    }
                    className="ds-input w-full rounded px-2 py-1 text-[12px]"
                  />
                </div>
                {card.extra !== undefined && (
                  <div>
                    <label className="text-[10.5px] ds-text-tertiary block mb-0.5">
                      Extra Card Detail
                    </label>
                    <input
                      type="text"
                      value={card.extra}
                      disabled={card.saved}
                      onChange={(e) =>
                        setFlashcards((prev) =>
                          prev.map((c) => (c.id === card.id ? { ...c, extra: e.target.value } : c))
                        )
                      }
                      className="ds-input w-full rounded px-2 py-1 text-[11.5px]"
                    />
                  </div>
                )}

                <div className="flex items-center justify-between gap-2 pt-1">
                  <button
                    type="button"
                    disabled={card.saved}
                    onClick={() =>
                      setFlashcards((prev) =>
                        prev.map((c) =>
                          c.id === card.id
                            ? { ...c, direction: c.direction === 'both' ? 'forward' : 'both' }
                            : c
                        )
                      )
                    }
                    className="text-[11px] ds-chip-btn px-2 py-0.5 rounded"
                    title="Chuyển hướng ôn tập flashcard"
                  >
                    {card.direction === 'both' ? '↔ 2 chiều' : '→ 1 chiều'}
                  </button>

                  <div className="flex items-center gap-1.5">
                    {!card.saved ? (
                      <>
                        <button
                          type="button"
                          onClick={() =>
                            setFlashcards((prev) => prev.filter((c) => c.id !== card.id))
                          }
                          className="text-[11px] ds-text-tertiary hover:underline px-1"
                        >
                          Xóa
                        </button>
                        <button
                          type="button"
                          disabled={
                            savingCardId === card.id || !card.front.trim() || !card.back.trim()
                          }
                          onClick={() => handleSaveCard(card)}
                          className="ds-primary-btn text-[11.5px] font-medium px-2.5 py-0.5 rounded"
                        >
                          {savingCardId === card.id ? 'Đang lưu…' : '+ Save to RemNote'}
                        </button>
                      </>
                    ) : (
                      <div className="flex items-center gap-2 text-[11.5px] text-emerald-600 dark:text-emerald-400 font-medium">
                        <span>✅ Đã lưu</span>
                        {card.savedRemId && (
                          <button
                            type="button"
                            onClick={() => handleOpenRemById(card.savedRemId!)}
                            className="underline"
                          >
                            Mở Rem
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}

        <div ref={messagesEndRef} />
      </div>

      {/* Footer Chat Input */}
      {context && context.selectedText.trim() && (
        <div className="shrink-0 p-2.5 border-t ds-border ds-surface">
          {isStreaming && (
            <div className="flex justify-end mb-1.5">
              <button
                type="button"
                onClick={() => abortRef.current?.abort()}
                className="text-[11px] px-2 py-0.5 rounded bg-red-500/10 border border-red-500/30 text-red-600 dark:text-red-400"
              >
                ⏹ Dừng trả lời
              </button>
            </div>
          )}
          <div className="flex items-end gap-1.5">
            <textarea
              rows={1}
              value={chatInput}
              onChange={(e) => setChatInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  handleSendChat();
                }
              }}
              placeholder="Hỏi thêm DeepSeek Tutor... (Enter để gửi)"
              className="ds-input flex-1 rounded-md px-2.5 py-1.5 text-[12.5px] resize-none max-h-[96px]"
            />
            <button
              type="button"
              onClick={handleSendChat}
              disabled={!chatInput.trim() || isStreaming}
              className="ds-primary-btn px-3 py-1.5 rounded-md text-[12px] font-medium shrink-0"
            >
              Gửi
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

renderWidget(DeepSeekTutorWidget);
