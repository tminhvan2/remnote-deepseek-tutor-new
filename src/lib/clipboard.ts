function copyViaExecCommand(text: string): boolean {
  if (typeof document === 'undefined' || !document.body) return false;

  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.top = '0';
  textarea.style.left = '-9999px';
  textarea.style.opacity = '0';
  textarea.style.pointerEvents = 'none';

  const activeEl = document.activeElement as HTMLElement | null;
  document.body.appendChild(textarea);

  try {
    textarea.focus({ preventScroll: true });
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    textarea.remove();
    if (activeEl && typeof activeEl.focus === 'function') {
      try {
        activeEl.focus({ preventScroll: true });
      } catch {
        // Ignore focus restore errors
      }
    }
  }
}

/**
 * Copy text reliably in both Native Mode and sandboxed RemNote iframes.
 * RemNote's sandboxed iframe omits `allow="clipboard-write"`, which blocks
 * `navigator.clipboard.writeText`, whereas synchronous `document.execCommand('copy')`
 * inside a click handler succeeds immediately while the user gesture is active.
 */
export async function copyTextReliably(
  text: string,
  preferExecCommandFirst = true
): Promise<boolean> {
  if (preferExecCommandFirst) {
    if (copyViaExecCommand(text)) {
      return true;
    }
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }

  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand
    }
  }
  return copyViaExecCommand(text);
}
