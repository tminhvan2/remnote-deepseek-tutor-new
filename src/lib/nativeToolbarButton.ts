import type { ReactRNPlugin } from '@remnote/plugin-sdk';
import { dispatchToTutor } from './dispatch';
import { resolveBestSelectionContext } from './extractContext';
import { SETTING_IDS } from './settings';
import type { ExtractedContext } from './types';

const INJECTED_ATTR = 'data-ds-explain-btn';
const TOOLBAR_SELECTOR = '[data-cy="selected-text-menu"]';
const BOOK_BTN_SELECTOR = '[data-cy="SelectedTextMenuButton: Explain"]';
const OMNIBAR_BTN_SELECTOR = '[data-cy="SelectedTextMenuButton: Open Omnibar"]';

function createDeepSeekSvg(): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('width', '22');
  svg.setAttribute('height', '22');
  svg.setAttribute('viewBox', '0 0 64 64');
  svg.setAttribute('fill', 'none');
  svg.style.display = 'block';
  svg.style.flexShrink = '0';

  const defs = document.createElementNS(ns, 'defs');
  const grad = document.createElementNS(ns, 'linearGradient');
  grad.setAttribute('id', 'ds-native-bar-grad');
  grad.setAttribute('x1', '6');
  grad.setAttribute('y1', '6');
  grad.setAttribute('x2', '58');
  grad.setAttribute('y2', '58');
  grad.setAttribute('gradientUnits', 'userSpaceOnUse');

  const stop1 = document.createElementNS(ns, 'stop');
  stop1.setAttribute('offset', '0%');
  stop1.setAttribute('stop-color', '#4F46E5');
  const stop2 = document.createElementNS(ns, 'stop');
  stop2.setAttribute('offset', '100%');
  stop2.setAttribute('stop-color', '#2563EB');

  grad.appendChild(stop1);
  grad.appendChild(stop2);
  defs.appendChild(grad);
  svg.appendChild(defs);

  const rect = document.createElementNS(ns, 'rect');
  rect.setAttribute('x', '4');
  rect.setAttribute('y', '4');
  rect.setAttribute('width', '56');
  rect.setAttribute('height', '56');
  rect.setAttribute('rx', '16');
  rect.setAttribute('fill', 'url(#ds-native-bar-grad)');
  svg.appendChild(rect);

  const star = document.createElementNS(ns, 'path');
  star.setAttribute(
    'd',
    'M32 15l3.6 10.4L46 29l-10.4 3.6L32 43l-3.6-10.4L18 29l10.4-3.6L32 15z'
  );
  star.setAttribute('fill', '#FFFFFF');
  svg.appendChild(star);

  const dot = document.createElementNS(ns, 'circle');
  dot.setAttribute('cx', '46');
  dot.setAttribute('cy', '18');
  dot.setAttribute('r', '3.5');
  dot.setAttribute('fill', '#93C5FD');
  svg.appendChild(dot);

  return svg;
}

function createNativeToolbarButton(plugin: ReactRNPlugin): HTMLSpanElement {
  const wrapper = document.createElement('span');
  wrapper.setAttribute('contenteditable', 'false');
  wrapper.setAttribute(INJECTED_ATTR, 'true');
  wrapper.className = 'flex';

  const btn = document.createElement('div');
  btn.setAttribute('role', 'button');
  btn.setAttribute('aria-label', 'Explain with DeepSeek');
  btn.setAttribute('title', 'Explain with DeepSeek AI Tutor');
  btn.setAttribute('data-cy', 'SelectedTextMenuButton: DeepSeek');
  btn.setAttribute('data-test', 'SelectedTextMenuButton: DeepSeek');
  btn.className =
    'hover:rn-clr-background--hovered active:bg-gray-10 active:color-gray-90 text-gray-90 border-box inline-flex p-1 leading-5 justify-center items-center rounded cursor-pointer transition-all';

  btn.appendChild(createDeepSeekSvg());
  wrapper.appendChild(btn);

  let busy = false;

  // Capture live DOM selection text before click potentially shifts focus
  let domSelectedTextSnapshot = '';
  btn.addEventListener('mousedown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    domSelectedTextSnapshot = (window.getSelection?.()?.toString() || '').trim();
  });

  btn.addEventListener('click', async (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (busy) return;
    busy = true;
    btn.style.opacity = '0.55';

    try {
      let ctx: ExtractedContext | undefined = await resolveBestSelectionContext(
        plugin,
        'SelectedTextBarNativeButton',
        { allowFocusedRemFallback: false, recentMaxAgeMs: 15000 }
      );

      if (!ctx || !ctx.selectedText.trim()) {
        const fallbackDomText =
          domSelectedTextSnapshot || (window.getSelection?.()?.toString() || '').trim();
        if (fallbackDomText) {
          const focused = await plugin.focus.getFocusedRem().catch(() => undefined);
          ctx = {
            sourceKind: 'editor_text',
            selectedText: fallbackDomText,
            sourceRemId: focused?._id,
            diagnostics: {
              trigger: 'SelectedTextBarNativeButton:domSelection',
              remId: focused?._id,
            },
          };
        }
      }

      if (!ctx || !ctx.selectedText.trim()) {
        await plugin.app.toast('Hãy bôi đen một từ hoặc cụm từ trước.');
        return;
      }

      await dispatchToTutor(plugin, ctx, 'explain');
    } catch (err: any) {
      await plugin.app.toast(`DeepSeek Explain lỗi: ${err?.message || 'Unknown error'}`);
    } finally {
      busy = false;
      btn.style.opacity = '1';
    }
  });

  return wrapper;
}

function findDirectChildContaining(container: Element, target: Element): Element | null {
  let cur: Element | null = target;
  while (cur && cur.parentElement && cur.parentElement !== container) {
    cur = cur.parentElement;
  }
  return cur && cur.parentElement === container ? cur : null;
}

function injectIntoToolbar(plugin: ReactRNPlugin, toolbar: Element) {
  if (toolbar.querySelector(`[${INJECTED_ATTR}="true"]`)) {
    return;
  }

  const buttonEl = createNativeToolbarButton(plugin);

  // Preferred: directly right after the Book (Explain) icon inside the bar!
  const bookBtn = toolbar.querySelector(BOOK_BTN_SELECTOR);
  if (bookBtn) {
    const bookDirectChild = findDirectChildContaining(toolbar, bookBtn);
    if (bookDirectChild) {
      bookDirectChild.insertAdjacentElement('afterend', buttonEl);
      return;
    }
  }

  // Fallback: right before the Omnibar (gear) button or at the end before "..."
  const omnibarBtn = toolbar.querySelector(OMNIBAR_BTN_SELECTOR);
  if (omnibarBtn) {
    const omnibarDirectChild = findDirectChildContaining(toolbar, omnibarBtn);
    if (omnibarDirectChild) {
      omnibarDirectChild.insertAdjacentElement('beforebegin', buttonEl);
      return;
    }
  }

  toolbar.appendChild(buttonEl);
}

export interface NativeToolbarController {
  disconnect: () => void;
}

/**
 * When running in RemNote Native Mode (`requestNative: true`, `plugin.isNative === true`),
 * directly mounts our DeepSeek Explain icon inside `[data-cy="selected-text-menu"]`
 * right next to the Book icon (`SelectedTextMenuButton: Explain`).
 */
export function mountNativeSelectedTextBarButton(
  plugin: ReactRNPlugin
): NativeToolbarController | null {
  if (!plugin.isNative || typeof document === 'undefined' || !document.body) {
    return null;
  }

  let enabled = true;
  const refreshEnabled = () => {
    plugin.settings
      .getSetting<boolean>(SETTING_IDS.SHOW_FLOATING_BUTTON)
      .then((val) => {
        enabled = val ?? true;
        if (!enabled) {
          removeAllInjectedButtons();
        } else {
          scanAndInject();
        }
      })
      .catch(() => undefined);
  };

  const removeAllInjectedButtons = () => {
    document.querySelectorAll(`[${INJECTED_ATTR}="true"]`).forEach((el) => el.remove());
  };

  const scanAndInject = () => {
    if (!enabled) return;
    const toolbars = document.querySelectorAll(TOOLBAR_SELECTOR);
    toolbars.forEach((toolbar) => injectIntoToolbar(plugin, toolbar));
  };

  refreshEnabled();
  scanAndInject();

  let rafPending = false;
  const observer = new MutationObserver(() => {
    if (!enabled || rafPending) return;
    rafPending = true;
    requestAnimationFrame(() => {
      rafPending = false;
      scanAndInject();
    });
  });

  observer.observe(document.body, {
    childList: true,
    subtree: true,
  });

  return {
    disconnect: () => {
      observer.disconnect();
      removeAllInjectedButtons();
    },
  };
}
