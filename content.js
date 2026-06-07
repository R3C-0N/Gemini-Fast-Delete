// Gemini Instant Delete
// Adds a trash button beside each conversation's "..." (actions) button that deletes
// the conversation in one click — by driving Gemini's own flow (open menu -> Delete ->
// confirm) invisibly, so no confirmation modal is shown.
//
// Selectors below were confirmed against the live Gemini DOM. They are all stable,
// language-independent `data-test-id`s:
//   - conversation row : [data-test-id="conversation"]   (a <gem-nav-list-item>)
//   - "..." button     : button[data-test-id="actions-menu-button"]
//   - Delete menu item : [data-test-id="delete-button"]  (in the body-level CDK overlay)
//   - Confirm button   : [data-test-id="confirm-button"] (a <gem-button> in the dialog)
(() => {
  'use strict';

  // Marker so dev tooling can confirm the content script actually loaded.
  document.documentElement.setAttribute('data-gd-loaded', '1');

  const SEL = {
    actionsButton: 'button[data-test-id="actions-menu-button"]',
    row: '[data-test-id="conversation"]',
    deleteMenuItem: '[data-test-id="delete-button"]',
    confirmButton: '[data-test-id="confirm-button"]',
    overlay: '.cdk-overlay-container',
  };

  // Only one delete automation may run at a time: the menu and dialog are singletons.
  let isDeleting = false;

  /** Poll until `fn()` returns a truthy value, or reject on timeout. */
  function waitFor(fn, timeout = 4000, interval = 25) {
    return new Promise((resolve, reject) => {
      const start = Date.now();
      (function poll() {
        let val = null;
        try { val = fn(); } catch (_) { /* ignore */ }
        if (val) return resolve(val);
        if (Date.now() - start > timeout) return reject(new Error('waitFor timeout'));
        setTimeout(poll, interval);
      })();
    });
  }

  /** Poll until `fn()` returns falsy (element gone), or resolve anyway on timeout. */
  function waitGone(fn, timeout = 4000, interval = 25) {
    return new Promise((resolve) => {
      const start = Date.now();
      (function poll() {
        let val = true;
        try { val = fn(); } catch (_) { val = null; }
        if (!val || Date.now() - start > timeout) return resolve();
        setTimeout(poll, interval);
      })();
    });
  }

  /** Run the full delete sequence for one conversation row, with overlays hidden. */
  async function deleteConversation(row, btn) {
    if (isDeleting) return;
    isDeleting = true;
    document.documentElement.classList.add('gd-deleting');
    try {
      const actionsBtn = row.querySelector(SEL.actionsButton);
      if (!actionsBtn) throw new Error('actions-menu-button not found');

      // 1. Open the "..." menu.
      actionsBtn.click();

      // 2. Click "Delete" in the menu (rendered in the body-level CDK overlay).
      const deleteItem = await waitFor(
        () => document.querySelector(`${SEL.overlay} ${SEL.deleteMenuItem}`)
      );
      deleteItem.click();

      // 3. Confirm in the dialog. The data-test-id is on the <gem-button> wrapper;
      //    click the inner <button> so Angular's handler fires.
      const confirmEl = await waitFor(() => document.querySelector(SEL.confirmButton));
      (confirmEl.querySelector('button') || confirmEl).click();

      // 4. Wait for the dialog to close before releasing the overlay-hiding class.
      await waitGone(() => document.querySelector(SEL.confirmButton));
    } catch (err) {
      console.error('[Gemini Instant Delete] failed:', err);
      // Recover: close any open menu/dialog and flag the button.
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true })
      );
      if (btn) {
        btn.classList.add('gd-error');
        setTimeout(() => btn.classList.remove('gd-error'), 1500);
      }
    } finally {
      document.documentElement.classList.remove('gd-deleting');
      isDeleting = false;
    }
  }

  // Gemini enforces Trusted Types, so innerHTML is forbidden. Build the SVG icon with
  // DOM APIs (createElementNS), which is not a Trusted Types sink.
  const SVG_NS = 'http://www.w3.org/2000/svg';
  function makeTrashIcon() {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '18');
    svg.setAttribute('height', '18');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('fill', 'currentColor');
    path.setAttribute(
      'd',
      'M9 3v1H4v2h16V4h-5V3H9zm-3 5l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12H6zm4 2h2v8h-2v-8zm4 0h-1v8h1v-8z'
    );
    svg.appendChild(path);
    return svg;
  }

  /** Build the trash button element for a given row. */
  function makeDeleteButton(row) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'gd-instant-delete';
    btn.title = 'Supprimer instantanément';
    btn.setAttribute('aria-label', 'Supprimer instantanément la conversation');
    btn.appendChild(makeTrashIcon());
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      deleteConversation(row, btn);
    });
    // Stop pointerdown/mousedown from bubbling to the row link.
    btn.addEventListener('mousedown', (e) => e.stopPropagation());
    return btn;
  }

  /** Inject a trash button next to every "..." button that doesn't have one yet. */
  function injectButtons() {
    const actionButtons = document.querySelectorAll(SEL.actionsButton);
    for (const actionsBtn of actionButtons) {
      const container = actionsBtn.parentElement;
      if (!container || container.querySelector('.gd-instant-delete')) continue;
      const row = actionsBtn.closest(SEL.row);
      if (!row) continue;
      const btn = makeDeleteButton(row);
      container.insertBefore(btn, actionsBtn); // sits just left of "..."
    }
  }

  // Debounced injection driven by DOM mutations (the conversation list lazy-loads,
  // and the trailing action area is (re)rendered on hover).
  let scheduled = false;
  function scheduleInject() {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      injectButtons();
    });
  }

  const observer = new MutationObserver(scheduleInject);
  observer.observe(document.body, { childList: true, subtree: true });

  // Initial pass + a light periodic safety sweep for anything missed.
  injectButtons();
  setInterval(injectButtons, 1500);
})();
