/* Frontend smoke test — boots the real app in happy-dom and exercises
 * the lock screen, vault creation, view routing and account cards.
 * Run: node smoke.mjs   (server not required)                        */
import { Window } from 'happy-dom';
import fs from 'node:fs';

const html = fs.readFileSync('./public/index.html', 'utf8').replace('__RAM_TOKEN__', 'smoke-token');

const window = new Window({ url: 'http://localhost:3000/' });
const { document } = window;

/* expose browser-ish globals for the app modules */
globalThis.window = window;
globalThis.document = document;
globalThis.location = window.location;
Object.defineProperty(globalThis, 'navigator', { value: window.navigator, configurable: true });
globalThis.localStorage = window.localStorage;
globalThis.Event = window.Event;
globalThis.HTMLElement = window.HTMLElement;
globalThis.Node = window.Node;
try {
  Object.defineProperty(window, 'crypto', { value: globalThis.crypto, configurable: true });
} catch { /* keep happy-dom's */ }
window.RAM_TOKEN = 'smoke-token';

const failures = [];
const ok = (cond, msg) => {
  if (cond) console.log(`  ✓ ${msg}`);
  else {
    console.log(`  ✗ ${msg}`);
    failures.push(msg);
  }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const $ = (s) => document.querySelector(s);

/* capture errors thrown inside event listeners */
process.on('uncaughtException', (e) => failures.push('uncaught: ' + e.message));
process.on('unhandledRejection', (e) => failures.push('unhandled: ' + (e?.message || e)));

/* load the page */
document.write(html);
await sleep(50);
ok(!!$('#lock-screen'), 'lock screen element present');

/* boot the app */
console.log('· importing app.js (runs init)');
window.__SMOKE__ = true; // v1.3.0: suppress the startup network sweep in tests
await import('./public/js/app.js');
await sleep(150);

ok($('#lock-screen') && !$('#lock-screen').classList.contains('hidden'), 'lock screen visible on first run');
ok(!$('#create-form').classList.contains('hidden'), 'create form shown for fresh vault');
ok($('#unlock-form').classList.contains('hidden'), 'unlock form hidden on fresh vault');

/* The visibility control never submits the form or changes the entered value. */
const createReveal = $('[aria-controls="create-pass"]');
$('#create-pass').value = 'test1234';
createReveal.click();
ok($('#create-pass').type === 'text' && createReveal.getAttribute('aria-pressed') === 'true', 'create password can be revealed');
ok($('#create-pass').value === 'test1234' && !$('#create-form').classList.contains('hidden'), 'revealing preserves the password without submitting');

/* create a vault */
$('#create-pass2').value = 'test1234';
$('#create-form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
await sleep(500);
ok($('#app') && !$('#app').classList.contains('hidden'), 'app shell visible after vault creation');
ok($('#lock-screen').classList.contains('hidden'), 'lock screen hidden after creation');
ok($('#create-pass').type === 'password' && !$('#create-pass').value && !$('#create-pass2').value, 'creation clears and masks both password fields');
ok(!!$('.empty-state'), 'empty state rendered with no accounts');

/* add account via the store (as the UI would) */
const store = await import('./public/js/store.js');
store.addAccount({ username: 'SmokeTester', alias: 'qa', group: 'Main', notes: 'from smoke test' });
window.dispatchEvent(new window.Event('hashchange'));
await sleep(100);
ok(!!$('.acct-card'), 'account card renders after add');
ok(document.body.innerHTML.includes('SmokeTester'), 'username visible');
ok(!!$('.group-item'), 'groups panel rendered');

/* route through every view */
const routes = [
  ['#/launch', 'Destination', 'launch view'],
  ['#/servers', 'Server Browser', 'servers view'],
  ['#/settings', 'Change master password', 'settings view'],
  ['#/help', 'Getting started', 'help view'],
  ['#/accounts', 'Select all shown', 'accounts view (toolbar)'],
];
for (const [hash, marker, label] of routes) {
  window.location.hash = hash;
  window.dispatchEvent(new window.Event('hashchange'));
  await sleep(80);
  ok(document.body.innerHTML.includes(marker), label);
}

/* v1.3.0: launch view controls + source-level wiring checks */
window.location.hash = '#/launch';
await sleep(90);
ok(!!document.querySelector('[data-act="launch-all"]'), 'Launch all button present');
ok(!!document.querySelector('#follow-name'), 'follow-a-player input present');
ok(!document.querySelector('[data-act="stop-queue"]'), 'Stop all hidden while no queue runs');
const appSrc = fs.readFileSync('./public/js/app.js', 'utf8');
ok(appSrc.includes("case 'srv-random'"), 'random server handler wired');
ok(appSrc.includes('runStartupCheck'), 'startup signed-out check wired');
ok(appSrc.includes('state.queueStop = true'), 'queue stop flag wired');

/* v1.3.0: bulk details modal */
window.location.hash = '#/accounts';
await sleep(90);
document.querySelector('[data-act="select-all"]')?.dispatchEvent(new window.Event('click', { bubbles: true }));
await sleep(80);
ok(!!document.querySelector('[data-act="bulk-details"]'), 'bulk Details button in selection bar');
document.querySelector('[data-act="bulk-details"]')?.dispatchEvent(new window.Event('click', { bubbles: true }));
await sleep(90);
ok(!!document.querySelector('.modal') && document.body.innerHTML.includes('Premium'), 'bulk details modal with Premium column');
document.querySelector('.modal-x')?.dispatchEvent(new window.Event('click', { bubbles: true }));
await sleep(60);
document.querySelector('[data-act="bulk-clear"]')?.dispatchEvent(new window.Event('click', { bubbles: true }));
await sleep(60);

/* discord webhook settings (v1.0.1) */
window.location.hash = '#/settings';
window.dispatchEvent(new window.Event('hashchange'));
await sleep(80);
ok(document.body.innerHTML.includes('Discord security alerts'), 'discord webhook settings panel');
ok(!!document.querySelector('[data-act="webhook-test"]'), 'webhook test button present');
const notifyMod = await import('./public/js/notify.js');
const sent = await notifyMod.notify('security', 'smoke', 'should be skipped — no webhook configured');
ok(sent === false, 'notify() no-ops without a webhook URL');
ok(store.prefs.activity.some((e) => e.title === 'smoke'), 'notify() still writes the in-app activity log');

/* v1.1.0: automation + activity log settings */
ok(document.body.innerHTML.includes('Cookie auto-refresh'), 'cookie auto-refresh setting');
ok(document.body.innerHTML.includes('Clipboard auto-clear'), 'clipboard auto-clear setting');
ok(document.body.innerHTML.includes('Activity log'), 'activity log panel');
ok(document.querySelector('[data-set="autoRefreshMins"]') !== null, 'auto-refresh interval select exists');
ok(document.body.innerHTML.includes('Import accounts from file'), 'import wizard entry in settings');
document.querySelector('[data-act="import-wizard"]')?.dispatchEvent(new window.Event('click', { bubbles: true }));
await sleep(90);
ok(!!document.querySelector('#wiz-drop'), 'import wizard opens with drop zone');
document.querySelector('.modal-x')?.dispatchEvent(new window.Event('click', { bubbles: true }));
await sleep(60);

/* v1.3.0: presets + auto-backups in settings */
ok(!!document.querySelector('#preset-name'), 'preset save input in settings');
ok(!!document.querySelector('#offer-preset-toggle'), 'preset offer toggle in settings');
ok(!!document.querySelector('[data-act="ab-restore"]'), 'auto-backup restore button in settings');
const presetIn = document.querySelector('#preset-name');
if (presetIn) {
  presetIn.value = 'Smoke preset';
  document.querySelector('[data-act="preset-save"]')?.dispatchEvent(new window.Event('click', { bubbles: true }));
  await sleep(90);
  ok(document.body.innerHTML.includes('Smoke preset'), 'preset saved and listed');
}

/* v1.1.0: manual sort option + draggable cards */
window.location.hash = '#/accounts';
window.dispatchEvent(new window.Event('hashchange'));
await sleep(80);
const sortSel = document.querySelector('[data-act="set-sort"]');
ok(!!sortSel && sortSel.innerHTML.includes('Manual order'), 'manual sort option in sort select');

/* v1.2.0: PWA manifest */
ok(!!document.querySelector('link[rel="manifest"]'), 'PWA manifest linked');

/* v1.2.0: command palette */
document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
await sleep(80);
ok(!!document.querySelector('#pal-input'), 'command palette opens on Ctrl+K');
const palInput = document.querySelector('#pal-input');
if (palInput) {
  palInput.value = 'help';
  palInput.dispatchEvent(new window.Event('input', { bubbles: true }));
  await sleep(50);
  ok(document.querySelector('#pal-results')?.innerHTML.includes('Help'), 'palette filters commands');
  palInput.value = '';
  palInput.dispatchEvent(new window.Event('input', { bubbles: true }));
  await sleep(50);
  ok(document.querySelectorAll('.pal-item').length >= 10, 'palette lists default commands when empty');
}
document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
await sleep(80);
ok(!document.querySelector('#pal-input'), 'palette closes on Escape');

/* back to accounts view so the post-unlock card assertions run there */
window.location.hash = '#/accounts';
window.dispatchEvent(new window.Event('hashchange'));
await sleep(60);

/* theme toggle */
const before = document.documentElement.dataset.theme;
$('#theme-toggle').dispatchEvent(new window.Event('click', { bubbles: true }));
await sleep(50);
ok(document.documentElement.dataset.theme !== before, 'theme toggles');

/* add-account modal opens */
$('#add-account-btn').dispatchEvent(new window.Event('click', { bubbles: true }));
await sleep(80);
ok(!!$('.modal'), 'add account modal opens');
ok(document.body.innerHTML.includes('user:pass'), 'bulk tab present');
ok(!!document.querySelector('[data-tab="file"]'), 'file import tab present');
$('.modal-x')?.dispatchEvent(new window.Event('click', { bubbles: true }));
await sleep(50);
ok(!$('.modal'), 'modal closes');

/* lock */
$('#lock-btn').dispatchEvent(new window.Event('click', { bubbles: true }));
await sleep(80);
ok(!$('#lock-screen').classList.contains('hidden'), 'lock button returns to lock screen');
ok(!$('#unlock-form').classList.contains('hidden'), 'unlock form shown after lock');

/* wrong password rejected, right password accepted */
const unlockReveal = $('[aria-controls="unlock-pass"]');
unlockReveal.click();
unlockReveal.click();
ok($('#unlock-pass').type === 'password' && unlockReveal.getAttribute('aria-pressed') === 'false', 'unlock password can be re-masked');
$('#unlock-pass').value = 'wrong';
$('#unlock-form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
await sleep(250);
ok(!$('#unlock-error').classList.contains('hidden'), 'wrong password rejected');
ok($('#app').classList.contains('hidden'), 'still locked after wrong password');
$('#unlock-pass').value = 'test1234';
unlockReveal.click();
$('#unlock-form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
await sleep(300);
ok(!$('#app').classList.contains('hidden'), 'correct password unlocks');
ok($('#unlock-pass').type === 'password' && !$('#unlock-pass').value && unlockReveal.getAttribute('aria-pressed') === 'false', 'unlock clears and masks a revealed password');
ok(!!$('.acct-card'), 'accounts restored after re-unlock (encryption round-trip)');

console.log('');
if (failures.length) {
  console.log(`SMOKE TEST FAILED — ${failures.length} problem(s):`);
  for (const f of failures) console.log('  - ' + f);
  process.exit(1);
}
console.log('SMOKE TEST PASSED — all checks green ✅');
process.exit(0);
