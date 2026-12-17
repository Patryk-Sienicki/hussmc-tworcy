import { config } from '../config.js';

/** Logowanie Google z zakresem youtube.readonly - potwierdza, że kanał należy do użytkownika. */

export const REDIRECT_PATH = '/auth/youtube/callback';

export function oauthEnabled() {
  return !!(config.google.clientId && config.google.clientSecret);
}

export function authUrl(state) {
  const u = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  u.searchParams.set('client_id', config.google.clientId);
  u.searchParams.set('redirect_uri', config.baseUrl + REDIRECT_PATH);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('scope', 'https://www.googleapis.com/auth/youtube.readonly');
  u.searchParams.set('state', state);
  u.searchParams.set('prompt', 'select_account');
  u.searchParams.set('access_type', 'online');
  return u.toString();
}

function toProfile(ch) {
  const handle = ch.snippet?.customUrl ? ch.snippet.customUrl.replace(/^@/, '') : null;
  const subs = ch.statistics?.hiddenSubscriberCount ? null : Number(ch.statistics?.subscriberCount ?? NaN);
  return {
    platform: 'youtube',
    id: ch.id,
    handle: handle ?? ch.id,
    name: ch.snippet?.title ?? handle ?? ch.id,
    avatar: ch.snippet?.thumbnails?.medium?.url ?? ch.snippet?.thumbnails?.default?.url ?? null,
    followers: Number.isFinite(subs) ? subs : null,
    url: handle ? `https://www.youtube.com/@${handle}` : `https://www.youtube.com/channel/${ch.id}`,
  };
}

export async function fetchProfile(code) {
  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: config.google.clientId,
      client_secret: config.google.clientSecret,
      code,
      grant_type: 'authorization_code',
      redirect_uri: config.baseUrl + REDIRECT_PATH,
    }),
  });
  const token = await tokenRes.json();
  if (!token.access_token) throw new Error(token.error_description || 'Google nie zwrócił tokenu');
  const res = await fetch('https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics&mine=true', {
    headers: { Authorization: `Bearer ${token.access_token}` },
  });
  const json = await res.json();
  const ch = json.items?.[0];
  if (!ch) throw new Error('To konto Google nie ma kanału YouTube.');
  return toProfile(ch);
}

/** Wyciąga @nazwę albo ID kanału z linku. */
export function parseChannel(input) {
  const s = String(input ?? '').trim();
  const id = s.match(/youtube\.com\/channel\/(UC[\w-]{22})/i) ?? s.match(/^(UC[\w-]{22})$/);
  if (id) return { id: id[1] };
  const handle = s.match(/youtube\.com\/@([\w.-]{3,30})/i) ?? s.match(/^@?([\w.-]{3,30})$/);
  if (handle) return { handle: handle[1] };
  return null;
}

/** Zapasowa weryfikacja przez opis kanału (wymaga YOUTUBE_API_KEY). */
export async function bioContains(parsed, code) {
  if (!config.google.apiKey) throw new Error('Brak YOUTUBE_API_KEY - weryfikacja opisem kanału niedostępna.');
  const u = new URL('https://www.googleapis.com/youtube/v3/channels');
  u.searchParams.set('part', 'snippet,statistics');
  if (parsed.id) u.searchParams.set('id', parsed.id);
  else u.searchParams.set('forHandle', '@' + parsed.handle);
  u.searchParams.set('key', config.google.apiKey);
  const res = await fetch(u);
  const json = await res.json();
  const ch = json.items?.[0];
  if (!ch) throw new Error('Nie znaleziono takiego kanału YouTube.');
  return { found: (ch.snippet?.description ?? '').includes(code), profile: toProfile(ch) };
}

/** ID kanału na podstawie @nazwy (do wykrywania live po zmianach przez admina). */
export async function resolveChannelId(handle) {
  const { profile } = await bioContains({ handle }, '\u0000');
  return profile.id;
}
