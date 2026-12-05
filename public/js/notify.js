/* Discord security alerts.
 *
 * Config lives in plain prefs (not the encrypted vault) on purpose:
 * lock-screen events — failed unlock attempts, vault deletion — must still
 * fire when the vault is locked. The webhook URL is a write-only secret
 * (it can post to your channel, nothing else); alerts NEVER contain
 * cookies, passwords or the webhook URL itself.
 */
import { prefs, savePrefs } from './store.js';
import { notifyDiscord } from './api.js';

export const COLORS = {
  ok: 0x2ecc71,   // green — normal security events
  bad: 0xff5470,  // red — destructive / failed
  info: 0x4f8cff, // blue — account changes
  warn: 0xffb020, // amber — sensitive copies
};

const LABELS = { security: 'Security', accounts: 'Accounts', sensitive: 'Sensitive' };

let chain = Promise.resolve();

/** Record an event in the in-app activity log (always, even with no
 *  webhook configured). Titles only — never secrets. */
export function logActivity(category, title, description = '') {
  prefs.activity = prefs.activity || [];
  prefs.activity.unshift({
    t: Date.now(),
    cat: category,
    title: String(title).slice(0, 200),
    desc: String(description || '').slice(0, 200),
  });
  prefs.activity = prefs.activity.slice(0, 60);
  savePrefs();
}

/**
 * Log the event in-app, then queue a Discord alert if configured.
 * Resolves true if it was sent to Discord, false if skipped.
 * Sends are serialized with spacing so rapid events can't trip
 * Discord's per-webhook rate limit.
 */
export function notify(category, title, description = '', color = COLORS.info) {
  logActivity(category, title, description);
  const cfg = prefs.webhook;
  if (!cfg?.enabled || !cfg.url) return Promise.resolve(false);
  if (cfg.cats && cfg.cats[category] === false) return Promise.resolve(false);

  const embed = {
    title: String(title).slice(0, 256),
    description: String(description || '').slice(0, 900),
    color,
    timestamp: new Date().toISOString(),
    footer: { text: `RoVault · ${LABELS[category] || category}` },
  };
  const url = cfg.url;

  chain = chain.then(async () => {
    await new Promise((r) => setTimeout(r, 1100));
    try {
      await notifyDiscord(url, embed);
      return true;
    } catch (e) {
      console.warn('RoVault webhook alert failed:', e.message);
      return false;
    }
  });
  return chain;
}

/** Reset config (used after "delete everything"). */
export function resetWebhookConfig() {
  prefs.webhook = {
    enabled: true,
    url: '',
    cats: { security: true, accounts: true, sensitive: true },
  };
}
