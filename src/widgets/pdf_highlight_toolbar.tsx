import React, { useEffect, useState } from 'react';
import { renderWidget, usePlugin, WidgetLocation } from '@remnote/plugin-sdk';
import '../style.css';
import '../index.css';
import { dispatchToTutor } from '../lib/dispatch';
import {
  extractContextFromCurrentSelection,
  extractContextFromRemId,
  summarizeRawArgs,
} from '../lib/extractContext';

export function PdfHighlightToolbarWidget() {
  const plugin = usePlugin();
  const [remId, setRemId] = useState<string | undefined>(undefined);
  const [hovered, setHovered] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    const init = async () => {
      try {
        const ctx = await plugin.widget.getWidgetContext<WidgetLocation.PDFHighlightToolbarLocation>();
        if (active && ctx?.remId) {
          setRemId(ctx.remId);
        }
      } catch {
        // Ignore context init errors
      }
    };
    init();
    return () => {
      active = false;
    };
  }, [plugin]);

  const handleExplainClick = async () => {
    if (busy) return;
    setBusy(true);
    try {
      // Always re-read fresh widget context at click time in case RemNote reuses the iframe.
      const freshCtx = await plugin.widget
        .getWidgetContext<WidgetLocation.PDFHighlightToolbarLocation>()
        .catch(() => undefined);
      const targetRemId = freshCtx?.remId || remId;

      let context = targetRemId
        ? await extractContextFromRemId(
            plugin,
            targetRemId,
            'PDFHighlightToolbarLocation',
            summarizeRawArgs(freshCtx)
          )
        : undefined;

      if (!context) {
        context = await extractContextFromCurrentSelection(
          plugin,
          'PDFHighlightToolbarLocation:fallback'
        );
      }

      if (!context) {
        await plugin.app.toast('Không đọc được nội dung highlight PDF hiện tại.');
        return;
      }

      await dispatchToTutor(plugin, context, 'explain');
    } catch (err: any) {
      await plugin.app.toast(`DeepSeek Explain lỗi: ${err?.message || 'Unknown error'}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ display: 'inline-flex', alignItems: 'center' }}>
      <button
        type="button"
        onClick={handleExplainClick}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        disabled={busy}
        title="Explain with DeepSeek AI Tutor"
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: '4px',
          padding: '3px 8px',
          borderRadius: '6px',
          border: hovered
            ? '1px solid rgba(79, 70, 229, 0.45)'
            : '1px solid rgba(79, 70, 229, 0.22)',
          backgroundColor: hovered ? 'rgba(79, 70, 229, 0.16)' : 'rgba(79, 70, 229, 0.08)',
          color: 'var(--rn-clr-content-primary, #1e293b)',
          fontSize: '12px',
          fontWeight: 600,
          lineHeight: 1.2,
          cursor: busy ? 'wait' : 'pointer',
          whiteSpace: 'nowrap',
          transition: 'all 0.12s ease',
        }}
      >
        <span aria-hidden="true">✨</span>
        <span>{busy ? 'Opening…' : 'DeepSeek'}</span>
      </button>
    </div>
  );
}

renderWidget(PdfHighlightToolbarWidget);
