(() => {
  'use strict';

  const IFRAME_SELECTOR = 'iframe[src*="widgetName=floating_explain_btn"]';
  const TOOLBAR_SELECTOR = '[data-cy="selected-text-menu"]';
  const BOOK_BTN_SELECTOR = '[data-cy="SelectedTextMenuButton: Explain"]';
  const OMNIBAR_BTN_SELECTOR = '[data-cy="SelectedTextMenuButton: Open Omnibar"]';
  const ICON_SIZE = 32;
  const SLOT_GAP = 4;
  const RESERVED_SPACE = ICON_SIZE + SLOT_GAP; // 36px

  let reservedEl = null;
  let reservedProp = null;
  let lastContainer = null;
  let lastTop = null;
  let lastLeft = null;
  let isApplyingStyles = false;
  let rafId = 0;

  function findDirectChildContaining(container, target) {
    let cur = target;
    while (cur && cur.parentElement && cur.parentElement !== container) {
      cur = cur.parentElement;
    }
    return cur && cur.parentElement === container ? cur : null;
  }

  function findFloatingContainer(iframe) {
    if (!iframe) return null;
    const z50 = iframe.closest('div.absolute.z-50');
    if (z50) return z50;

    let cur = iframe.closest('.fade-in-first-load') || iframe.parentElement;
    while (cur && cur !== document.body) {
      const style = window.getComputedStyle(cur);
      if (
        (style.position === 'absolute' || style.position === 'fixed') &&
        (cur.style.top || cur.style.left)
      ) {
        return cur;
      }
      cur = cur.parentElement;
    }
    return iframe.closest('.fade-in-first-load') || iframe.parentElement;
  }

  function clearReservedSlot() {
    if (reservedEl && reservedProp) {
      isApplyingStyles = true;
      reservedEl.style.removeProperty(reservedProp);
      isApplyingStyles = false;
    }
    reservedEl = null;
    reservedProp = null;
    lastContainer = null;
    lastTop = null;
    lastLeft = null;
  }

  function reserveSlot(el, prop, value) {
    if (reservedEl === el && reservedProp === prop && el.style.getPropertyValue(prop) === value) {
      return;
    }
    if (reservedEl && (reservedEl !== el || reservedProp !== prop)) {
      reservedEl.style.removeProperty(reservedProp);
    }
    isApplyingStyles = true;
    el.style.setProperty(prop, value, 'important');
    isApplyingStyles = false;
    reservedEl = el;
    reservedProp = prop;
  }

  function applyDockedPosition(container, top, left) {
    const roundedTop = Math.round(top);
    const roundedLeft = Math.round(left);
    if (
      container === lastContainer &&
      roundedTop === lastTop &&
      roundedLeft === lastLeft &&
      container.style.position === 'fixed'
    ) {
      return;
    }

    isApplyingStyles = true;
    container.style.setProperty('position', 'fixed', 'important');
    container.style.setProperty('top', `${roundedTop}px`, 'important');
    container.style.setProperty('left', `${roundedLeft}px`, 'important');
    container.style.setProperty('right', 'auto', 'important');
    container.style.setProperty('bottom', 'auto', 'important');
    container.style.setProperty('width', `${ICON_SIZE}px`, 'important');
    container.style.setProperty('height', `${ICON_SIZE}px`, 'important');
    container.style.setProperty('padding', '0', 'important');
    container.style.setProperty('margin', '0', 'important');
    container.style.setProperty('background', 'transparent', 'important');
    container.style.setProperty('box-shadow', 'none', 'important');
    container.style.setProperty('border', 'none', 'important');
    container.style.setProperty('transform', 'none', 'important');
    container.style.setProperty('overflow', 'visible', 'important');
    container.style.setProperty('z-index', '9999', 'important');
    isApplyingStyles = false;

    lastContainer = container;
    lastTop = roundedTop;
    lastLeft = roundedLeft;
  }

  function syncDock() {
    const iframe = document.querySelector(IFRAME_SELECTOR);
    const toolbar = document.querySelector(TOOLBAR_SELECTOR);

    if (!iframe || !toolbar) {
      clearReservedSlot();
      return;
    }

    const container = findFloatingContainer(iframe);
    if (!container) {
      clearReservedSlot();
      return;
    }

    // Preferred slot: directly to the right of the Book (Explain) icon inside the bar
    const bookBtn = toolbar.querySelector(BOOK_BTN_SELECTOR);
    if (bookBtn) {
      const bookSlot = findDirectChildContaining(toolbar, bookBtn) || bookBtn;
      reserveSlot(bookSlot, 'margin-right', `${RESERVED_SPACE}px`);
      const rect = bookBtn.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        applyDockedPosition(container, rect.top + (rect.height - ICON_SIZE) / 2, rect.right + SLOT_GAP);
        return;
      }
    }

    // Fallback 1: directly before the Open Omnibar (gear) button
    const omnibarBtn = toolbar.querySelector(OMNIBAR_BTN_SELECTOR);
    if (omnibarBtn) {
      const omnibarSlot = findDirectChildContaining(toolbar, omnibarBtn) || omnibarBtn;
      reserveSlot(omnibarSlot, 'margin-left', `${RESERVED_SPACE}px`);
      const rect = omnibarBtn.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        applyDockedPosition(container, rect.top + (rect.height - ICON_SIZE) / 2, rect.left - RESERVED_SPACE);
        return;
      }
    }

    // Fallback 2: inside the right edge of the toolbar
    reserveSlot(toolbar, 'padding-right', `${RESERVED_SPACE + 4}px`);
    const barRect = toolbar.getBoundingClientRect();
    if (barRect.width > 0 && barRect.height > 0) {
      applyDockedPosition(
        container,
        barRect.top + (barRect.height - ICON_SIZE) / 2,
        barRect.right - RESERVED_SPACE
      );
    }
  }

  function scheduleSync() {
    if (rafId) return;
    rafId = window.requestAnimationFrame(() => {
      rafId = 0;
      syncDock();
    });
  }

  const observer = new MutationObserver((mutations) => {
    if (isApplyingStyles) return;
    for (const m of mutations) {
      if (m.type === 'attributes' && (m.target === reservedEl || m.target === lastContainer)) {
        continue;
      }
      scheduleSync();
      return;
    }
  });

  if (document.body) {
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['style', 'class'],
    });
  }

  window.addEventListener('scroll', scheduleSync, true);
  window.addEventListener('resize', scheduleSync, true);
  scheduleSync();
})();
