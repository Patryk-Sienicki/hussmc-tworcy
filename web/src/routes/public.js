import { Router } from 'express';
import { num } from '../db.js';
import { config } from '../config.js';
import { page } from '../lib/http.js';
import { sortedTiers } from '../lib/tiers.js';
import { publicCreators } from '../services/creators.js';
import { currentMonthRange, monthlyTop } from '../services/ranking.js';

export const pub = Router();

let cache = { at: 0, data: null };

pub.get('/', page(async (req, res) => {
  if (Date.now() - cache.at > 30_000 || !cache.data) {
    const creators = await publicCreators();
    const [start, end] = currentMonthRange();
    cache = {
      at: Date.now(),
      data: {
        creators: creators.map((c) => ({
          key: c._id, name: c.name, platform: c.platform, url: c.url, avatar: c.avatar ?? null,
          votes: num(c.votesTotal), live: c.live?.active ? { url: c.live.url, title: c.live.title } : null,
        })),
        monthTop: await monthlyTop(start, end, 5),
      },
    };
  }
  const { creators, monthTop } = cache.data;
  res.render('index', {
    title: 'Program Twórców',
    creators,
    live: creators.filter((c) => c.live),
    monthTop,
    tiers: sortedTiers(config.settings.payout.tiers),
    minVotes: config.settings.payout.minVotes,
  });
}));
