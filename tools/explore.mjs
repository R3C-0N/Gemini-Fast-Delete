// Dev-only explorer: logs a real Chrome into Gemini using cookies.json and dumps
// the DOM structure we need to build the extension. It OPENS the delete modal to
// capture the confirm button, then presses Escape — it never actually deletes.
//
// Run: npm run explore
import { chromium } from 'playwright';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const OUT = join(ROOT, 'explore-output');

const sameSiteMap = { no_restriction: 'None', lax: 'Lax', strict: 'Strict' };

function toPlaywrightCookies(raw) {
  return raw.map((c) => {
    const cookie = {
      name: c.name,
      value: c.value,
      domain: c.domain,
      path: c.path || '/',
      secure: !!c.secure,
      httpOnly: !!c.httpOnly,
    };
    if (typeof c.expirationDate === 'number') {
      cookie.expires = Math.round(c.expirationDate);
    }
    const ss = sameSiteMap[c.sameSite];
    cookie.sameSite = ss || 'Lax';
    // Playwright requires sameSite=None to be secure.
    if (cookie.sameSite === 'None') cookie.secure = true;
    return cookie;
  });
}

async function main() {
  await mkdir(OUT, { recursive: true });
  const raw = JSON.parse(await readFile(join(ROOT, 'cookies.json'), 'utf8'));
  const cookies = toPlaywrightCookies(raw);

  const browser = await chromium.launch({ channel: 'chrome', headless: false });
  const context = await browser.newContext();
  await context.addCookies(cookies);
  const page = await context.newPage();

  console.log('Navigating to Gemini…');
  await page.goto('https://gemini.google.com/app', { waitUntil: 'domcontentloaded' });

  // The sidebar conversation list is lazy-loaded. Wait for *something* that looks
  // like a conversation row to appear. Try several candidate selectors.
  const rowCandidates = [
    '[data-test-id="conversation"]',
    'conversations-list [role="button"]',
    '.conversation-items-container',
    '.conversation',
    'div[data-test-id^="conversation"]',
  ];

  console.log('Waiting for the conversation list (lazy-loaded)…');
  let rowSelector = null;
  const deadline = Date.now() + 45000;
  while (Date.now() < deadline && !rowSelector) {
    for (const sel of rowCandidates) {
      const n = await page.locator(sel).count().catch(() => 0);
      if (n > 0) { rowSelector = sel; break; }
    }
    if (!rowSelector) await page.waitForTimeout(1000);
  }

  if (!rowSelector) {
    console.log('Could not auto-detect conversation rows. Dumping sidebar HTML for manual review.');
    const sidebarHtml = await page.evaluate(() => {
      const nav = document.querySelector('side-navigation-content, nav, [role="navigation"]');
      return (nav || document.body).outerHTML;
    });
    await writeFile(join(OUT, 'sidebar.html'), sidebarHtml);
    console.log(`Wrote ${join(OUT, 'sidebar.html')} — inspect it to find the row selector.`);
    console.log('Leaving the browser open for 5 minutes so you can inspect manually.');
    await page.waitForTimeout(5 * 60 * 1000);
    await browser.close();
    return;
  }

  const rowCount = await page.locator(rowSelector).count();
  console.log(`\n=== Conversation rows ===`);
  console.log(`Detected row selector: ${rowSelector} (count: ${rowCount})`);

  // Inspect the first row: dump its HTML and every button inside it.
  const firstRow = page.locator(rowSelector).first();
  const rowHtml = await firstRow.evaluate((el) => el.outerHTML);
  await writeFile(join(OUT, 'row.html'), rowHtml);
  console.log(`Wrote first-row HTML to ${join(OUT, 'row.html')}`);

  const rowButtons = await firstRow.evaluate((el) => {
    return Array.from(el.querySelectorAll('button')).map((b) => ({
      dataTestId: b.getAttribute('data-test-id'),
      ariaLabel: b.getAttribute('aria-label'),
      className: b.className,
      text: (b.textContent || '').trim().slice(0, 40),
    }));
  });
  console.log('\nButtons inside the first row:');
  console.log(JSON.stringify(rowButtons, null, 2));

  // Identify the "..." options button.
  const optionsInfo = await firstRow.evaluate((el) => {
    const btns = Array.from(el.querySelectorAll('button'));
    const isOptions = (b) => {
      const id = (b.getAttribute('data-test-id') || '').toLowerCase();
      const al = (b.getAttribute('aria-label') || '').toLowerCase();
      const cl = (b.className || '').toLowerCase();
      return /menu|action|more|option/.test(id + ' ' + al + ' ' + cl);
    };
    const b = btns.find(isOptions) || btns[btns.length - 1];
    if (!b) return null;
    return {
      dataTestId: b.getAttribute('data-test-id'),
      ariaLabel: b.getAttribute('aria-label'),
      className: b.className,
    };
  });
  console.log('\nLikely "..." options button:');
  console.log(JSON.stringify(optionsInfo, null, 2));

  // Hover the row first (some action buttons only render/enable on hover).
  await firstRow.hover().catch(() => {});
  await page.waitForTimeout(300);

  // Click the options button within the first row.
  const optionsButton = firstRow.locator('button').filter({ hasNot: page.locator('x-never') });
  // Build a concrete locator for the options button.
  let optsLoc;
  if (optionsInfo?.dataTestId) {
    optsLoc = firstRow.locator(`button[data-test-id="${optionsInfo.dataTestId}"]`);
  } else if (optionsInfo?.ariaLabel) {
    optsLoc = firstRow.locator(`button[aria-label="${optionsInfo.ariaLabel}"]`);
  } else {
    optsLoc = firstRow.locator('button').last();
  }
  console.log('\nClicking the options button…');
  await optsLoc.click({ force: true });
  await page.waitForTimeout(600);

  // The menu opens in a body-level CDK overlay. Dump its items.
  const menuItems = await page.evaluate(() => {
    const items = Array.from(
      document.querySelectorAll(
        '.cdk-overlay-container [role="menuitem"], .cdk-overlay-container button[mat-menu-item], .mat-mdc-menu-panel button'
      )
    );
    return items.map((b) => ({
      dataTestId: b.getAttribute('data-test-id'),
      ariaLabel: b.getAttribute('aria-label'),
      text: (b.textContent || '').trim().slice(0, 40),
      className: b.className,
    }));
  });
  console.log('\n=== Menu items in CDK overlay ===');
  console.log(JSON.stringify(menuItems, null, 2));

  const overlayHtml = await page.evaluate(() => {
    const c = document.querySelector('.cdk-overlay-container');
    return c ? c.outerHTML : '(no .cdk-overlay-container found)';
  });
  await writeFile(join(OUT, 'menu-overlay.html'), overlayHtml);
  console.log(`Wrote menu overlay HTML to ${join(OUT, 'menu-overlay.html')}`);

  // Find and click the Delete menu item (by data-test-id, else by text heuristics).
  const deleteClicked = await page.evaluate(() => {
    const items = Array.from(
      document.querySelectorAll(
        '.cdk-overlay-container [role="menuitem"], .cdk-overlay-container button[mat-menu-item], .mat-mdc-menu-panel button'
      )
    );
    const byId = items.find((b) =>
      /delete|remove/i.test(b.getAttribute('data-test-id') || '')
    );
    const byText = items.find((b) =>
      /delete|supprimer|löschen|eliminar/i.test((b.textContent || '') + ' ' + (b.getAttribute('aria-label') || ''))
    );
    const target = byId || byText;
    if (!target) return { ok: false, reason: 'no delete item found' };
    target.click();
    return { ok: true, via: byId ? 'data-test-id' : 'text', testId: target.getAttribute('data-test-id') };
  });
  console.log('\nDelete menu item click:', JSON.stringify(deleteClicked));

  await page.waitForTimeout(700);

  // The confirmation dialog should now be open. Dump it — but DO NOT confirm.
  const dialog = await page.evaluate(() => {
    const dlg = document.querySelector('mat-dialog-container, .mat-mdc-dialog-container, [role="dialog"], .mdc-dialog');
    if (!dlg) return { found: false };
    const buttons = Array.from(dlg.querySelectorAll('button')).map((b) => ({
      dataTestId: b.getAttribute('data-test-id'),
      ariaLabel: b.getAttribute('aria-label'),
      text: (b.textContent || '').trim().slice(0, 40),
      className: b.className,
    }));
    return { found: true, role: dlg.getAttribute('role'), buttons, html: dlg.outerHTML };
  });
  console.log('\n=== Confirmation dialog (NOT confirmed) ===');
  if (dialog.found) {
    console.log('Dialog buttons:');
    console.log(JSON.stringify(dialog.buttons, null, 2));
    await writeFile(join(OUT, 'dialog.html'), dialog.html);
    console.log(`Wrote dialog HTML to ${join(OUT, 'dialog.html')}`);
  } else {
    console.log('No dialog detected.');
  }

  // Cancel without deleting.
  console.log('\nPressing Escape to cancel (no deletion performed).');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  await page.keyboard.press('Escape');

  // Note the UI locale.
  const locale = await page.evaluate(() => document.documentElement.lang || navigator.language);
  console.log(`\nUI locale: ${locale}`);

  console.log('\nDone. Browser stays open 90s for manual inspection (DevTools).');
  await page.waitForTimeout(90 * 1000);
  await browser.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
