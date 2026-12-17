import { config } from '../config.js';

/**
 * TikTok Login Kit (OAuth 2.0 v2).
 * Zakresy: user.info.basic (id, nazwa, avatar), user.info.profile (nazwa @), user.info.stats (obserwujący).
 * Zakresy profile i stats wymagają zatwierdzenia aplikacji przez TikToka.
 */

export const REDIRECT_PATH = '/auth/tiktok/callback';

export function oauthEnabled() {
  return !!(config.tiktok.clientKey && config.tiktok.clientSecret);
}

export function authUrl(state) {
  const u = new URL('https://www.tiktok.com/v2/auth/authorize/');
  u.searchParams.set('client_key', config.tiktok.clientKey);
  u.searchParams.set('scope', 'user.info.basic,user.info.profile,user.info.stats');
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('redirect_uri', config.baseUrl + REDIRECT_PATH);
  u.searchParams.set('state', state);
  return u.toString();
}

export async function fetchProfile(code) {
  const tokenRes = await fetch('https://open.tiktokapis.com/v2/oauth/token/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_key: config.tiktok.clientKey,
      client_secret: config.tiktok.clientSecret,
      code,
      grant_type: 'authorization_code',
      redirect_uri: config.baseUrl + REDIRECT_PATH,
    }),
  });
  const token = await tokenRes.json();
  if (!token.access_token) throw new Error(token.error_description || 'TikTok nie zwrócił tokenu');

  const fields = 'open_id,avatar_url,display_name,username,follower_count,profile_deep_link';
  const infoRes = await fetch(`https://open.tiktokapis.com/v2/user/info/?fields=${fields}`, {
    headers: { Authorization: `Bearer ${token.access_token}` },
  });
  const info = await infoRes.json();
  const u = info?.data?.user;
  if (!u?.open_id) throw new Error(info?.error?.message || 'Nie udało się pobrać profilu TikTok');
  if (!u.username) throw new Error('TikTok nie udostępnił nazwy profilu (wymagany zakres user.info.profile).');
  return {
    platform: 'tiktok',
    id: u.open_id,
    handle: u.username,
    name: u.display_name || u.username,
    avatar: u.avatar_url || null,
    followers: typeof u.follower_count === 'number' ? u.follower_count : null,
    url: `https://www.tiktok.com/@${u.username}`,
  };
}

/** Wyciąga @nazwę z linku albo wpisu użytkownika. */
export function parseHandle(input) {
  const s = String(input ?? '').trim();
  const fromUrl = s.match(/tiktok\.com\/@([A-Za-z0-9._]{2,24})/i);
  if (fromUrl) return fromUrl[1];
  const plain = s.replace(/^@/, '');
  return /^[A-Za-z0-9._]{2,24}$/.test(plain) ? plain : null;
}

/** Zapasowa weryfikacja: czy w bio profilu jest kod. Nieoficjalne - odczyt publicznej strony profilu. */
export async function bioContains(handle, code) {
  const res = await fetch(`https://www.tiktok.com/@${encodeURIComponent(handle)}`, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
      'Accept-Language': 'pl-PL,pl;q=0.9',
    },
  });
  if (!res.ok) throw new Error(`TikTok HTTP ${res.status}`);
  const html = await res.text();
  const sig = html.match(/"signature":"((?:[^"\\]|\\.)*)"/);
  const followers = html.match(/"followerCount":(\d+)/);
  const avatar = html.match(/"avatarMedium":"((?:[^"\\]|\\.)*)"/);
  const nick = html.match(/"nickname":"((?:[^"\\]|\\.)*)"/);
  const decode = (s) => { try { return JSON.parse(`"${s}"`); } catch { return s; } };
  const bio = sig ? decode(sig[1]) : '';
  return {
    found: bio.includes(code) || html.includes(code),
    profile: {
      platform: 'tiktok',
      id: null,
      handle,
      name: nick ? decode(nick[1]) : handle,
      avatar: avatar ? decode(avatar[1]) : null,
      followers: followers ? Number(followers[1]) : null,
      url: `https://www.tiktok.com/@${handle}`,
    },
  };
}
