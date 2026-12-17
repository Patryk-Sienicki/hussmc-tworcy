import { col } from '../db.js';
import { sendWebhook, md } from './webhooks.js';

const MONTHS = ['styczeń', 'luty', 'marzec', 'kwiecień', 'maj', 'czerwiec', 'lipiec',
  'sierpień', 'wrzesień', 'październik', 'listopad', 'grudzień'];

const monthKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;

/** Top twórców według głosów oddanych w danym miesiącu. */
export async function monthlyTop(start, end, limit = 10) {
  const rows = await col.votes.aggregate([
    { $match: { createdAt: { $gte: start, $lt: end } } },
    { $group: { _id: '$creator', votes: { $sum: 1 } } },
    { $sort: { votes: -1 } },
    { $limit: limit },
  ]).toArray();
  const creators = await col.creators.find({ _id: { $in: rows.map((r) => r._id) } }).toArray();
  const names = new Map(creators.map((c) => [c._id, c.name]));
  return rows.filter((r) => names.has(r._id)).map((r) => ({ key: r._id, name: names.get(r._id), votes: r.votes }));
}

export function currentMonthRange(now = new Date()) {
  return [new Date(now.getFullYear(), now.getMonth(), 1), new Date(now.getFullYear(), now.getMonth() + 1, 1)];
}

/** Na początku miesiąca publikuje ranking poprzedniego miesiąca (raz). */
async function maybePost() {
  const now = new Date();
  const current = monthKey(now);
  const meta = await col.meta.findOne({ _id: 'ranking' });
  if (!meta) {
    await col.meta.insertOne({ _id: 'ranking', lastMonth: current });
    return;
  }
  if (meta.lastMonth === current) return;
  const res = await col.meta.updateOne({ _id: 'ranking', lastMonth: meta.lastMonth }, { $set: { lastMonth: current } });
  if (!res.modifiedCount) return;

  const start = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const end = new Date(now.getFullYear(), now.getMonth(), 1);
  const top = await monthlyTop(start, end, 10);
  if (!top.length) return;
  const medals = ['🥇', '🥈', '🥉'];
  sendWebhook('public', 'monthlyRanking', {
    title: `🏆 Ranking twórców — ${MONTHS[start.getMonth()]} ${start.getFullYear()}`,
    color: 'yellow',
    description: top.map((t, i) => `${medals[i] ?? `**${i + 1}.**`} ${md(t.name)} — ${t.votes} głosów`).join('\n'),
  });
}

export function startRanking() {
  const tick = () => maybePost().catch((err) => console.warn('[ranking]', err.message));
  setTimeout(tick, 20_000);
  setInterval(tick, 60 * 60_000);
}
