import 'dotenv/config';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const settings = JSON.parse(readFileSync(path.join(root, 'settings.json'), 'utf8'));

const env = (key, def = '') => (process.env[key] ?? def).trim();
const list = (key) => env(key).split(',').map((s) => s.trim()).filter(Boolean);

export const config = {
  root,
  baseUrl: env('BASE_URL', 'http://localhost:3080').replace(/\/$/, ''),
  port: Number(env('PORT', '3080')),
  sessionSecret: env('SESSION_SECRET'),
  mongoUri: env('MONGO_URI', 'mongodb://localhost:27017'),
  mongoDb: env('MONGO_DB', 'tworcy'),
  discord: {
    clientId: env('DISCORD_CLIENT_ID'),
    clientSecret: env('DISCORD_CLIENT_SECRET'),
    botToken: env('DISCORD_BOT_TOKEN'),
    guildId: env('DISCORD_GUILD_ID'),
    adminRoleIds: list('DISCORD_ADMIN_ROLE_IDS'),
    adminUserIds: list('DISCORD_ADMIN_USER_IDS'),
    applicationsCategoryId: env('DISCORD_APPLICATIONS_CATEGORY_ID'),
    payoutsCategoryId: env('DISCORD_PAYOUTS_CATEGORY_ID'),
  },
  webhooks: {
    public: env('WEBHOOK_PUBLIC'),
    admin: env('WEBHOOK_ADMIN'),
  },
  tiktok: {
    clientKey: env('TIKTOK_CLIENT_KEY'),
    clientSecret: env('TIKTOK_CLIENT_SECRET'),
  },
  google: {
    clientId: env('GOOGLE_CLIENT_ID'),
    clientSecret: env('GOOGLE_CLIENT_SECRET'),
    apiKey: env('YOUTUBE_API_KEY'),
  },
  bioFallback: env('SOCIAL_BIO_FALLBACK', 'true') === 'true',
  settings,
};

if (!config.sessionSecret || config.sessionSecret.length < 16) {
  console.warn('[config] SESSION_SECRET jest pusty lub za krótki. Ustaw go w .env przed uruchomieniem na produkcji.');
}
