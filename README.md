# Gemini Instant Delete

A Chrome extension that adds a **trash button beside each conversation's `…` button** in the
Gemini sidebar. Clicking it deletes that conversation in **one click, with no confirmation
modal**.

It works by silently driving Gemini's own delete flow under the hood (open the `…` menu →
click **Delete** → auto-confirm the dialog), with the transient menu and dialog hidden so you
never see them flash. Because it reuses the real UI flow, it keeps working even if Google
changes the backend.

> ⚠️ **No confirmation = no undo in the UI.** A click deletes immediately and permanently.

## Install (load unpacked)

1. Open `chrome://extensions`.
2. Enable **Developer mode** (top-right).
3. Click **Load unpacked** and select this folder
   (`C:\Users\mathi\Documents\perso\gemini-delete`).
4. Open <https://gemini.google.com>. Hover a conversation in the left sidebar — a 🗑 button
   appears next to the `…` button. Click it to delete instantly.

The extension itself needs **no cookies and no login** — it runs inside your already
signed-in browser. Files: `manifest.json`, `content.js`, `styles.css`.

## How it works

`content.js` runs on `gemini.google.com`, watches the lazy-loaded sidebar with a
`MutationObserver`, and injects a trash button next to every
`button[data-test-id="actions-menu-button"]`. On click it runs the delete sequence using these
stable, language-independent selectors:

| Step | Selector |
| --- | --- |
| Conversation row | `[data-test-id="conversation"]` |
| `…` actions button | `button[data-test-id="actions-menu-button"]` |
| Delete menu item | `[data-test-id="delete-button"]` |
| Confirm button | `[data-test-id="confirm-button"]` |

While the sequence runs, `html.gd-deleting .cdk-overlay-container` is hidden via CSS to suppress
the flash.

## Dev tooling

This repo also contains a Playwright explorer used to discover/confirm the selectors against the
live page, and a verifier that confirms the button injects without deleting anything.

```sh
npm install
npm run explore   # opens Chrome logged into Gemini, dumps DOM to explore-output/ (opens but cancels the delete modal)
npm run verify    # loads the extension, confirms the trash button appears (no deletion performed)
```

Both scripts read `cookies.json` (a Cookie-Editor export of your Google session) **only** to log
the dev browser in. `cookies.json` is git-ignored and never bundled into the extension.

> 🔒 `cookies.json` holds live Google session cookies. Keep it private; consider clearing/rotating
> those cookies when you're done developing.
