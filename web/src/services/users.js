import { col } from '../db.js';
import { config } from '../config.js';
import { discord } from './bridge.js';

const adminCache = new Map(); // userId -> { value, at }

export async function upsertDiscordUser(profile) {
  const now = new Date();
  await col.users.updateOne(
    { _id: profile.id },
    {
      $set: {
        username: profile.username,
        globalName: profile.global_name ?? null,
        avatar: profile.avatar ?? null,
        lastLogin: now,
      },
      $setOnInsert: { createdAt: now, social: null },
    },
    { upsert: true },
  );
  return col.users.findOne({ _id: profile.id });
}

export function getUser(id) {
  return col.users.findOne({ _id: id });
}

export function displayName(user) {
  return user?.globalName || user?.username || 'Użytkownik';
}

export function avatarUrl(user) {
  if (!user) return null;
  if (user.avatar) return `https://cdn.discordapp.com/avatars/${user._id}/${user.avatar}.png?size=128`;
  const idx = Number((BigInt(user._id) >> 22n) % 6n);
  return `https://cdn.discordapp.com/embed/avatars/${idx}.png`;
}

export async function isAdmin(userId) {
  if (!userId) return false;
  if (config.discord.adminUserIds.includes(userId)) return true;
  const cached = adminCache.get(userId);
  if (cached && Date.now() - cached.at < 60_000) return cached.value;
  let value = false;
  try {
    value = await discord.hasAdminRole(userId);
  } catch {
    value = cached?.value ?? false;
  }
  adminCache.set(userId, { value, at: Date.now() });
  return value;
}
