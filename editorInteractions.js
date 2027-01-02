/**
 * editorInteractions.js
 * 1. 文字選取與選單觸發（區分滑鼠與觸控）
 *    - mouse: 按住拖曳/雙擊可選取，選取完不跳選單；右鍵點擊選取範圍才跳選單
 *    - touch: 長按 450ms 後拖曳選取；放開手指且有反白文字時自動跳出選單
 * 2. 下拉清單與自訂捲軸互動（字型 / 文字大小選單）
 *    - touch: 清單內滑動為捲動清單，短按 (< 8px) 才是點選項目；拖曳右側捲軸熱區為捲軸拖曳
 *    - mouse: 清單內按住不滑動（僅點選/預覽），滾輪滾動清單；拖曳右側捲軸為拖曳捲軸
 */

export function setupSelectionMenu({ editorEl, menuEl, longPressMs = 450, moveThreshold = 8 }) {
  let lastPointerType = 'mouse';
  let longPressTimer = null;
  let touchStartPos = null;
  let touchSelectionActive = false;

  const hideMenu = () => {
    menuEl.classList.remove('is-open');
    menuEl.style.display = 'none';
  };

  const showMenuAt = (x, y) => {
    menuEl.style.display = 'flex';
    menuEl.classList.add('is-open');

    const rect = menuEl.getBoundingClientRect();
    const maxX = window.innerWidth - rect.width - 8;
    const maxY = window.innerHeight - rect.height - 8;
    const left = Math.max(8, Math.min(x, maxX));
    const top = Math.max(8, Math.min(y - rect.height - 10, maxY));

    menuEl.style.left = `${left}px`;
    menuEl.style.top = `${top < 8 ? y + 14 : top}px`;
  };

  const getValidSelection = () => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
    if (!sel.toString().trim()) return null;

    const range = sel.getRangeAt(0);
    if (!editorEl.contains(range.commonAncestorContainer)) return null;
    return { sel, range };
  };

  const isPointInsideSelection = (range, clientX, clientY) => {
    const rects = range.getClientRects();
    for (const r of rects) {
      if (
        clientX >= r.left - 2 &&
        clientX <= r.right + 2 &&
        clientY >= r.top - 2 &&
        clientY <= r.bottom + 2
      ) {
        return true;
      }
    }
    return false;
  };

  editorEl.addEventListener('pointerdown', (e) => {
    lastPointerType = e.pointerType || 'mouse';

    if (lastPointerType === 'touch') {
      touchStartPos = { x: e.clientX, y: e.clientY };
      touchSelectionActive = false;
      clearTimeout(longPressTimer);

      longPressTimer = setTimeout(() => {
        touchSelectionActive = true;
      }, longPressMs);
    } else {
      // 滑鼠重新點擊時關閉舊選單（不主動清空選取，交給瀏覽器原生處理）
      hideMenu();
    }
  });

  editorEl.addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'touch' || !touchStartPos || touchSelectionActive) return;

    const dx = Math.abs(e.clientX - touchStartPos.x);
    const dy = Math.abs(e.clientY - touchStartPos.y);
    if (dx > moveThreshold || dy > moveThreshold) {
      // 判定為捲動頁面，取消長按選取計時器
      clearTimeout(longPressTimer);
      longPressTimer = null;
    }
  });

  editorEl.addEventListener('pointerup', (e) => {
    clearTimeout(longPressTimer);
    longPressTimer = null;

    // 規則：滑鼠選取完畢不跳出選單
    if (lastPointerType === 'mouse') {
      return;
    }

    // 規則：觸控長按並選取完畢後，自動跳出選單
    if (lastPointerType === 'touch' && touchSelectionActive) {
      // 等待一幀讓瀏覽器穩定更新 selection range，避免反白消失
      requestAnimationFrame(() => {
        const valid = getValidSelection();
        if (valid) {
          const rect = valid.range.getBoundingClientRect();
          showMenuAt(rect.left + rect.width / 2, rect.top);
        }
      });
    }

    touchStartPos = null;
    touchSelectionActive = false;
  });

  editorEl.addEventListener('pointercancel', () => {
    clearTimeout(longPressTimer);
    longPressTimer = null;
    touchStartPos = null;
    touchSelectionActive = false;
  });

  // 滑鼠右鍵點擊「選取範圍內」才會跳出選單
  editorEl.addEventListener('contextmenu', (e) => {
    if (lastPointerType !== 'mouse') return;

    const valid = getValidSelection();
    if (valid && isPointInsideSelection(valid.range, e.clientX, e.clientY)) {
      e.preventDefault();
      showMenuAt(e.clientX, e.clientY);
    } else {
      hideMenu();
    }
  });

  // 點擊選單按鈕時不要讓編輯器失去焦點或清掉反白
  menuEl.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
  });

  document.addEventListener('pointerdown', (e) => {
    if (!menuEl.contains(e.target) && !editorEl.contains(e.target)) {
      hideMenu();
    }
  });

  return { hideMenu, showMenuAt };
}

/**
 * 設定下拉選單清單與自訂捲軸拖曳熱區
 * 容器建議結構：
 * .font-menu-panel (flex column, max-height)
 *   └── .font-list-wrapper (position: relative, flex: 1, min-height: 0)
 *         ├── .font-list-scroll (overflow-y: auto, touch-action: pan-y)
 *         └── .custom-scrollbar-track (右側 20px 熱區, touch-action: none)
 *               └── .custom-scrollbar-thumb
 *   └── .font-menu-footer (flex-shrink: 0, sticky bottom)
 */
export function setupDropdownList({
  scrollEl,
  trackEl,
  thumbEl,
  itemSelector = '.font-list-item',
  onSelectItem,
  moveThreshold = 8,
}) {
  let itemPointerDownPos = null;
  let itemPointerMoved = false;
  let draggingThumb = false;
  let dragStartY = 0;
  let dragStartScrollTop = 0;

  const syncThumb = () => {
    const { scrollHeight, clientHeight, scrollTop } = scrollEl;
    if (scrollHeight <= clientHeight) {
      trackEl.style.opacity = '0';
      trackEl.style.pointerEvents = 'none';
      return;
    }

    trackEl.style.opacity = '1';
    trackEl.style.pointerEvents = 'auto';

    const trackHeight = trackEl.clientHeight;
    const minThumbHeight = 28;
    const thumbHeight = Math.max(minThumbHeight, (clientHeight / scrollHeight) * trackHeight);
    const maxThumbTop = trackHeight - thumbHeight;
    const ratio = scrollTop / (scrollHeight - clientHeight);

    thumbEl.style.height = `${thumbHeight}px`;
    thumbEl.style.transform = `translateY(${ratio * maxThumbTop}px)`;
  };

  // 清單內容區：區分「滑動捲動」與「點選項目」
  scrollEl.addEventListener('pointerdown', (e) => {
    const item = e.target.closest(itemSelector);
    if (!item) return;

    itemPointerDownPos = { x: e.clientX, y: e.clientY };
    itemPointerMoved = false;
  });

  scrollEl.addEventListener('pointermove', (e) => {
    if (!itemPointerDownPos) return;
    const dx = Math.abs(e.clientX - itemPointerDownPos.x);
    const dy = Math.abs(e.clientY - itemPointerDownPos.y);
    if (dx > moveThreshold || dy > moveThreshold) {
      itemPointerMoved = true;
    }
  });

  scrollEl.addEventListener('pointerup', (e) => {
    const item = e.target.closest(itemSelector);
    if (!item || !itemPointerDownPos) {
      itemPointerDownPos = null;
      return;
    }

    // 觸控滑動超過閾值時，不觸發選取
    if (!itemPointerMoved && typeof onSelectItem === 'function') {
      onSelectItem(item, e);
    }

    itemPointerDownPos = null;
    itemPointerMoved = false;
  });

  // 滑鼠按住清單不拖動捲動，但滾輪正常滾動清單
  scrollEl.addEventListener('scroll', syncThumb, { passive: true });

  // 右側捲軸熱區（滑鼠與手指皆可直接拖曳）
  trackEl.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();

    draggingThumb = true;
    dragStartY = e.clientY;
    dragStartScrollTop = scrollEl.scrollTop;
    trackEl.setPointerCapture(e.pointerId);

    // 若點擊在軌道空白處而非滑塊上，直接跳至對應捲動位置
    if (e.target !== thumbEl) {
      const rect = trackEl.getBoundingClientRect();
      const clickRatio = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
      scrollEl.scrollTop = clickRatio * (scrollEl.scrollHeight - scrollEl.clientHeight);
      dragStartScrollTop = scrollEl.scrollTop;
    }
  });

  trackEl.addEventListener('pointermove', (e) => {
    if (!draggingThumb) return;
    e.preventDefault();
    e.stopPropagation();

    const trackHeight = trackEl.clientHeight;
    const thumbHeight = thumbEl.clientHeight;
    const maxThumbTop = Math.max(1, trackHeight - thumbHeight);
    const scrollable = scrollEl.scrollHeight - scrollEl.clientHeight;

    const deltaY = e.clientY - dragStartY;
    const scrollDelta = (deltaY / maxThumbTop) * scrollable;
    scrollEl.scrollTop = dragStartScrollTop + scrollDelta;
  });

  const stopDragging = (e) => {
    if (!draggingThumb) return;
    draggingThumb = false;
    try {
      trackEl.releasePointerCapture(e.pointerId);
    } catch (_) {}
  };

  trackEl.addEventListener('pointerup', stopDragging);
  trackEl.addEventListener('pointercancel', stopDragging);

  // 初始化同步
  const resizeObserver = new ResizeObserver(syncThumb);
  resizeObserver.observe(scrollEl);
  syncThumb();

  return {
    syncThumb,
    destroy: () => resizeObserver.disconnect(),
  };
}
