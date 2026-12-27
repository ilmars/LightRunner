// "Add to the home screen" for an iPad or iPhone. Android's Chrome offers to install the page by itself; Apple has no
// such prompt and keeps it in Safari's Share menu, so a small button in the top bar shows the steps. It is there only
// on an iPad or iPhone, and only until the page is opened from the home screen.
import { isStandalone } from './fullscreen.js';

/** True on an iPad or iPhone. An iPad says it is a Mac; a Mac has no touch screen. */
export function isAppleTouch(nav = navigator) {
  return /iPad|iPhone|iPod/.test(nav.userAgent) || (/Macintosh/.test(nav.userAgent) && nav.maxTouchPoints > 1);
}

const ICON = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="3.5"/><path d="M12 8.5v7M8.5 12h7"/></svg>';

const STEPS = `
  <h2 class="ds-caps">Put Light Runner on the home screen</h2>
  <p>It then opens full screen, like an app.</p>
  <ol>
    <li>Open <b data-origin></b> in <b>Safari</b>.</li>
    <li>Tap <b>Share</b> (the square with an arrow pointing up). Then tap <b>View More</b>, or scroll down in the list.</li>
    <li>Tap <b>Add to Home Screen</b> and keep <b>Open as Web App</b> switched on, if it is shown.</li>
    <li>Tap <b>Add</b>, then open <b>Light Runner</b> from the home screen.</li>
  </ol>
  <p class="hint">No “Add to Home Screen”? The page is probably open inside another app: open the address in Safari itself.</p>
  <form method="dialog"><button class="ds-btn ds-btn--quiet" data-full hidden>Full screen just now</button><button class="ds-btn">Close</button></form>`;

/** Puts the button in the place of `fsBtn` (full screen moves into the steps, the top bar has no room for both). */
export function setupHomescreen(fsBtn) {
  if (!fsBtn || !isAppleTouch() || isStandalone()) return;
  const button = document.createElement('button');
  button.type = 'button';
  button.id = 'homeBtn';
  button.className = 'ds-iconbtn';
  button.title = 'Add to the home screen';
  button.setAttribute('aria-label', button.title);
  button.innerHTML = ICON;
  let dialog = null;
  button.addEventListener('click', () => {
    if (!dialog) {
      dialog = document.createElement('dialog');
      dialog.className = 'ds-homescreen';
      dialog.setAttribute('aria-label', button.title);
      dialog.innerHTML = STEPS;
      dialog.querySelector('[data-origin]').textContent = location.origin;
      dialog.querySelector('[data-full]').addEventListener('click', () => fsBtn.click());
      // A tap beside it closes it too.
      dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });
      document.body.append(dialog);
    }
    dialog.querySelector('[data-full]').hidden = fsBtn.hidden; // hidden: this browser has no full screen (iPhone)
    dialog.showModal();
  });
  fsBtn.before(button); // the stylesheet hides #homeBtn + #fsBtn
}
