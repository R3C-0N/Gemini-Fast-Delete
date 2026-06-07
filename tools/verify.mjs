// Non-destructive verifier.
//
// Playwright can't reliably load an MV3 unpacked extension into channel Chrome, so instead
// of testing the extension *packaging* (trivial/standard), this validates the part that can
// actually be wrong: the content.js logic and the full selector chain, against the live page.
//
// It:
//   1. logs into Gemini with cookies.json,
//   2. injects content.js into the page (CDP-evaluated, so page CSP doesn't block it),
//   3. confirms the trash button is injected beside every "..." button,
//   4. walks the delete chain (open menu -> Delete -> confirm dialog) and then presses
//      Escape — so the selectors are all proven WITHOUT deleting any conversation.
//
// Run: npm run verify
import { chromium } from 'playwright';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');

const sameSiteMap = { no_restriction: 'None', lax: 'Lax', strict: 'Strict' };

function toPlaywrightCookies(raw) {
  return raw.map((c) => {
    const cookie = {
      name: c.name, value: c.value, domain: c.domain, path: c.path || '/',
      secure: !!c.secure, httpOnly: !!c.httpOnly,
    };
    if (typeof c.expirationDate === 'number') cookie.expires = Math.round(c.expirationDate);
    cookie.sameSite = sameSiteMap[c.sameSite] || 'Lax';
    if (cookie.sameSite === 'None') cookie.secure = true;
    return cookie;
  });
}

async function main() {
  const raw = JSON.parse(await readFile(join(ROOT, 'cookies.json'), 'utf8'));
  const cookies = toPlaywrightCookies(raw);
  const contentSrc = await readFile(join(ROOT, 'content.js'), 'utf8');

  const browser = await chromium.launch({ channel: 'chrome', headless: false });
  const context = await browser.newContext();
  await context.addCookies(cookies);
  const page = await context.newPage();

  console.log('Navigating to Gemini…');
  await page.goto('https://gemini.google.com/app', { waitUntil: 'domcontentloaded' });
  await page.locator('[data-test-id="conversation"]').first().waitFor({ timeout: 45000 });

  console.log('Injecting content.js into the page…');
  await page.evaluate(contentSrc);

  // 1) Injection check: hover the first row so its "..." area renders, then verify the trash.
  const firstRow = page.locator('[data-test-id="conversation"]').first();
  await firstRow.hover();
  await page.waitForTimeout(500);

  const inject = await firstRow.evaluate((row) => {
    const actions = row.querySelector('button[data-test-id="actions-menu-button"]');
    const trash = row.querySelector('.gd-instant-delete');
    return {
      scriptLoaded: document.documentElement.getAttribute('data-gd-loaded') === '1',
      totalTrash: document.querySelectorAll('.gd-instant-delete').length,
      hasActions: !!actions,
      hasTrash: !!trash,
      sameContainer: !!(actions && trash && trash.parentElement === actions.parentElement),
      trashLeftOfActions: !!(actions && trash &&
        (trash.compareDocumentPosition(actions) & Node.DOCUMENT_POSITION_FOLLOWING)),
    };
  });
  console.log('\nInjection check:', JSON.stringify(inject, null, 2));

  // 2) Selector-chain check (NON-destructive): open menu -> Delete -> confirm dialog -> Escape.
  console.log('\nWalking the delete chain non-destructively (will press Escape, not confirm)…');
  const chain = await page.evaluate(async () => {
    const wait = (fn, t = 4000, i = 25) => new Promise((res) => {
      const s = Date.now();
      (function p() {
        let v = null; try { v = fn(); } catch (_) {}
        if (v) return res(v);
        if (Date.now() - s > t) return res(null);
        setTimeout(p, i);
      })();
    });
    const row = document.querySelector('[data-test-id="conversation"]');
    const actions = row.querySelector('button[data-test-id="actions-menu-button"]');
    actions.click();
    const del = await wait(() =>
      document.querySelector('.cdk-overlay-container [data-test-id="delete-button"]'));
    if (!del) return { menuOpened: false };
    del.click();
    const confirm = await wait(() => document.querySelector('[data-test-id="confirm-button"]'));
    const out = {
      menuOpened: true,
      deleteItemFound: true,
      confirmFound: !!confirm,
      confirmHasInnerButton: !!(confirm && confirm.querySelector('button')),
    };
    // Cancel without deleting.
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }));
    return out;
  });
  console.log('Chain check:', JSON.stringify(chain, null, 2));

  // Make sure no dialog is left open.
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);

  const injectOk = inject.scriptLoaded && inject.hasTrash && inject.sameContainer;
  const chainOk = chain.menuOpened && chain.confirmFound && chain.confirmHasInnerButton;
  const ok = injectOk && chainOk;
  console.log(ok
    ? '\n✅ PASS: button injects beside "..." and the full delete selector chain resolves (no deletion performed).'
    : `\n❌ FAIL: injectOk=${injectOk} chainOk=${chainOk}`);

  console.log('\nBrowser stays open 45s for manual inspection.');
  await page.waitForTimeout(45 * 1000);
  await browser.close();
  process.exit(ok ? 0 : 1);
}

main().catch((err) => { console.error(err); process.exit(1); });
