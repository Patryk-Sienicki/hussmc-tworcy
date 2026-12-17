import { col } from '../db.js';
import { config } from '../config.js';
import { sendWebhook, md } from './webhooks.js';

/**
 * Wykrywanie live.
 *  - YouTube: kanał RSS (za darmo) + videos.list (1 jednostka limitu API) na najnowszych filmach.
 *  - TikTok: nieoficjalny endpoint strony TikTok. Może przestać działać po zmianach po stronie TikToka;
 *    wtedy błędy są tylko logowane, a status live się nie zmienia.
 */

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

export async function checkTikTok(handle) {
  const url = `https://www.tiktok.com/api-live/user/room/?aid=1988&sourceType=54&uniqueId=${encodeURIComponent(handle)}`;
  const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' } });
  if (!res.ok) throw new Error(`TikTok HTTP ${res.status}`);
  const json = await res.json();
  if (json.statusCode !== 0 && json.statusCode !== undefined && !json.data) throw new Error(`TikTok status ${json.statusCode}`);
  const room = json.data?.liveRoom;
  const roomId = json.data?.user?.roomId;
  // status 2 = trwa live, 4 = zakończony
  const active = room?.status === 2 || (room?.status === undefined && !!roomId && roomId !== '0' && json.data?.user?.status === 2);
  return {
    active,
    url: `https://www.tiktok.com/@${handle}/live`,
    title: room?.title || null,
  };
}

export async function checkYouTube(channelId) {
  if (!config.google.apiKey) throw new Error('Brak YOUTUBE_API_KEY');
  const rss = await fetch(`https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(channelId)}`,
    { headers: { 'User-Agent': UA } });
  if (!rss.ok) throw new Error(`YouTube RSS HTTP ${rss.status}`);
  const xml = await rss.text();
  const ids = [...xml.matchAll(/<yt:videoId>([\w-]{11})<\/yt:videoId>/g)].map((m) => m[1]).slice(0, 5);
  if (!ids.length) return { active: false };
  const api = new URL('https://www.googleapis.com/youtube/v3/videos');
  api.searchParams.set('part', 'snippet,liveStreamingDetails');
  api.searchParams.set('id', ids.join(','));
  api.searchParams.set('key', config.google.apiKey);
  const res = await fetch(api);
  if (!res.ok) throw new Error(`YouTube API HTTP ${res.status}`);
  const json = await res.json();
  const live = (json.items ?? []).find((v) => v.snippet?.liveBroadcastContent === 'live'
    && v.liveStreamingDetails?.actualStartTime && !v.liveStreamingDetails?.actualEndTime);
  if (!live) return { active: false };
  return {
    active: true,
    url: `https://www.youtube.com/watch?v=${live.id}`,
    title: live.snippet.title,
    thumbnail: live.snippet.thumbnails?.medium?.url ?? null,
  };
}

async function checkCreator(c) {
  if (c.platform === 'tiktok') {
    if (!config.settings.live.tiktok) return null;
    return checkTikTok(c.handle);
  }
  if (c.platform === 'youtube') {
    if (!config.settings.live.youtube || !c.socialId || !config.google.apiKey) return null;
    return checkYouTube(c.socialId);
  }
  return null;
}

export async function runLiveCheck() {
  const creators = await col.creators.find({ status: 'active' }).toArray();
  for (const c of creators) {
    let result;
    try {
      result = await checkCreator(c);
    } catch (err) {
      console.warn(`[live] ${c.name} (${c.platform}):`, err.message);
      continue;
    }
    if (!result) continue;
    const was = !!c.live?.active;
    if (result.active && !was) {
      await col.creators.updateOne({ _id: c._id }, {
        $set: { live: { active: true, since: new Date(), url: result.url, title: result.title ?? null } },
      });
      sendWebhook('public', 'liveStart', {
        title: `🔴 ${c.name} nadaje na żywo!`,
        color: 'red',
        url: result.url,
        description: `${result.title ? `**${md(result.title)}**\n` : ''}Wpadaj na live: ${result.url}\nWesprzyj w grze: \`/tworca ${md(c.name)}\``,
        thumbnail: result.thumbnail ?? c.avatar ?? undefined,
      });
    } else if (!result.active && was) {
      const minutes = c.live?.since ? Math.round((Date.now() - new Date(c.live.since).getTime()) / 60000) : null;
      await col.creators.updateOne({ _id: c._id }, {
        $set: { live: { active: false, lastEnded: new Date(), lastDurationMin: minutes } },
      });
      sendWebhook('admin', 'liveEnd', {
        title: `⚫ ${c.name} zakończył live`,
        color: 'gray',
        description: minutes != null ? `Czas trwania: ${minutes} min` : undefined,
      });
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
}

export function startLiveChecker() {
  const every = Math.max(1, config.settings.live.checkEveryMinutes) * 60_000;
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      await runLiveCheck();
    } catch (err) {
      console.warn('[live] błąd:', err.message);
    } finally {
      busy = false;
    }
  };
  setTimeout(tick, 15_000);
  setInterval(tick, every);
}
