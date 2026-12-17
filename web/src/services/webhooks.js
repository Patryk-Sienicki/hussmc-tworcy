import { config } from '../config.js';

/**
 * Kolejka webhooków Discord z obsługą limitów (429).
 * Kanał "public" - ogłoszenia dla graczy, "admin" - logi dla administracji.
 */

const COLORS = {
  purple: 0x8b5cf6,
  pink: 0xec4899,
  yellow: 0xf5b82e,
  green: 0x22c55e,
  red: 0xef4444,
  blue: 0x3b82f6,
  gray: 0x94a3b8,
};

const queue = [];
let running = false;

function urlFor(channel) {
  return channel === 'public' ? config.webhooks.public : config.webhooks.admin;
}

export function enabled(eventKey) {
  return config.settings.webhookEvents?.[eventKey] !== false;
}

/**
 * @param {'public'|'admin'} channel
 * @param {string} eventKey klucz z settings.json -> webhookEvents
 * @param {object} embed { title, description, color, url, fields, thumbnail }
 */
export function sendWebhook(channel, eventKey, embed) {
  if (!enabled(eventKey)) return;
  const url = urlFor(channel);
  if (!url) return;
  const payload = {
    username: 'HussMC • Twórcy',
    allowed_mentions: { parse: [] },
    embeds: [{
      title: embed.title,
      description: embed.description,
      url: embed.url,
      color: COLORS[embed.color] ?? embed.color ?? COLORS.purple,
      fields: embed.fields,
      thumbnail: embed.thumbnail ? { url: embed.thumbnail } : undefined,
      timestamp: new Date().toISOString(),
      footer: { text: 'tworca.hussmc.pl' },
    }],
  };
  queue.push({ url, payload, tries: 0 });
  if (!running) drain();
}

async function drain() {
  running = true;
  while (queue.length) {
    const job = queue[0];
    try {
      const res = await fetch(job.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(job.payload),
      });
      if (res.status === 429) {
        const body = await res.json().catch(() => ({}));
        await sleep(Math.ceil((body.retry_after ?? 1) * 1000) + 100);
        continue;
      }
      if (!res.ok) console.warn('[webhook] odpowiedź', res.status, await res.text().catch(() => ''));
      queue.shift();
    } catch (err) {
      job.tries += 1;
      if (job.tries >= 3) {
        console.warn('[webhook] nie udało się wysłać:', err.message);
        queue.shift();
      } else {
        await sleep(2000);
      }
    }
    await sleep(350);
  }
  running = false;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Usuwa formatowanie markdown z danych użytkownika. */
export function md(text) {
  return String(text ?? '').replace(/([*_`~|>\\[\]()])/g, '\\$1').replace(/@/g, '@\u200b');
}
