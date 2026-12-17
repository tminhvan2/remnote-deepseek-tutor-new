import React, { useEffect, useState } from 'react';
import { renderWidget, usePlugin, useTrackerPlugin, WidgetLocation } from '@remnote/plugin-sdk';
import { dispatchToTutor } from '../lib/dispatch';
import {
  extractContextFromCurrentSelection,
  getRecentTextSelection,
} from '../lib/extractContext';
import { STORAGE_KEYS } from '../lib/settings';
import type { ExtractedContext } from '../lib/types';

export function FloatingExplainButtonWidget() {
  const plugin = usePlugin();
  const [hovered, setHovered] = useState(false);
  const [busy, setBusy] = useState(false);

  const previewCtx = useTrackerPlugin(
    (rp) => rp.storage.getSession<ExtractedContext>(STORAGE_KEYS.FLOATING_SELECTION_CTX),
    []
  );

  useEffect(() => {
    document.documentElement.style.background = 'transparent';
    document.documentElement.style.margin = '0';
    document.documentElement.style.padding = '0';
    document.body.style.background = 'transparent';
    document.body.style.margin = '0';
    document.body.style.padding = '0';
    document.body.style.overflow = 'hidden';
  }, []);

  const handleExplain = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const freshTextCtx = await extractContextFromCurrentSelection(
        plugin,
        'FloatingExplainButton',
        { allowFocusedRemFallback: false }
      );
      const savedFloatingCtx = await plugin.storage.getSession<ExtractedContext>(
        STORAGE_KEYS.FLOATING_SELECTION_CTX
      );
      const recentTextCtx = await getRecentTextSelection(plugin, 60000);

      const ctx =
        freshTextCtx?.sourceKind === 'editor_text' && freshTextCtx.selectedText.trim()
          ? freshTextCtx
          : savedFloatingCtx?.sourceKind === 'editor_text' && savedFloatingCtx.selectedText.trim()
            ? savedFloatingCtx
            : recentTextCtx;

      if (!ctx) {
        await plugin.app.toast('Hãy bôi đen một từ hoặc cụm từ trước.');
        return;
      }

      await dispatchToTutor(plugin, ctx, 'explain');

      // Close this floating button after dispatching
      const widgetCtx = await plugin.widget
        .getWidgetContext<WidgetLocation.FloatingWidget>()
        .catch(() => undefined);
      const floatId =
        widgetCtx?.floatingWidgetId ||
        (await plugin.storage.getSession<string>(STORAGE_KEYS.FLOATING_WIDGET_ID));
      if (floatId) {
        await plugin.storage.setSession(STORAGE_KEYS.FLOATING_WIDGET_ID, undefined);
        await plugin.window.closeFloatingWidget(floatId).catch(() => undefined);
      }
    } catch (err: any) {
      await plugin.app.toast(`DeepSeek Explain lỗi: ${err?.message || 'Unknown error'}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <button
      type="button"
      onMouseDown={(e) => {
        // Prevent clearing the editor text selection before click fires
        e.preventDefault();
      }}
      onClick={handleExplain}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      disabled={busy}
      aria-label="Explain with DeepSeek"
      title={
        previewCtx?.selectedText
          ? `DeepSeek Explain: "${previewCtx.selectedText.slice(0, 60)}"`
          : 'Explain with DeepSeek AI Tutor'
      }
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: '32px',
        height: '32px',
        padding: '4px',
        margin: 0,
        borderRadius: '6px',
        border: 'none',
        backgroundColor: hovered
          ? 'var(--rn-clr-background--hovered, rgba(79, 70, 229, 0.14))'
          : 'transparent',
        cursor: busy ? 'wait' : 'pointer',
        opacity: busy ? 0.65 : 1,
        transition: 'background-color 0.12s ease, transform 0.1s ease',
        transform: hovered ? 'scale(1.06)' : 'none',
      }}
    >
      <svg
        xmlns="http://www.w3.org/2000/svg"
        width="22"
        height="22"
        viewBox="0 0 64 64"
        fill="none"
        style={{ display: 'block', flexShrink: 0 }}
      >
        <defs>
          <linearGradient id="ds-bar-bg" x1="6" y1="6" x2="58" y2="58" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#4F46E5" />
            <stop offset="100%" stopColor="#2563EB" />
          </linearGradient>
        </defs>
        <rect x="4" y="4" width="56" height="56" rx="16" fill="url(#ds-bar-bg)" />
        <path
          d="M32 15l3.6 10.4L46 29l-10.4 3.6L32 43l-3.6-10.4L18 29l10.4-3.6L32 15z"
          fill="#FFFFFF"
        />
        <circle cx="46" cy="18" r="3.5" fill="#93C5FD" />
      </svg>
    </button>
  );
}

renderWidget(FloatingExplainButtonWidget);
