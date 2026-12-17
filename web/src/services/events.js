import { col, num } from '../db.js';
import { config } from '../config.js';
import { sendWebhook, md } from './webhooks.js';

/**
 * Przetwarza zdarzenia zapisane przez plugin Velocity (kolekcja "events"):
 *  vote  - nowy głos: webhook, kamienie milowe, wykrywanie nagłych wzrostów
 *  link  - połączenie konta MC ze stroną
 *  admin - akcja z /admintworca
 */

const lastBurstAlert = new Map(); // creator -> timestamp

export function startEventWorker() {
  let busy = false;
  setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      for (let i = 0; i < 50; i++) {
        const ev = await col.events.findOneAndUpdate(
          { processed: false },
          { $set: { processed: true, processedAt: new Date() } },
          { sort: { createdAt: 1 }, returnDocument: 'after' },
        );
        if (!ev) break;
        await handle(ev).catch((err) => console.warn('[events]', ev.type, err.message));
      }
      // Sprzątanie starych zdarzeń (po 30 dniach)
      if (Math.random() < 0.01) {
        await col.events.deleteMany({ processed: true, createdAt: { $lt: new Date(Date.now() - 30 * 864e5) } });
      }
    } catch (err) {
      console.warn('[events] błąd pętli:', err.message);
    } finally {
      busy = false;
    }
  }, 3000);
}

async function handle(ev) {
  const d = ev.data ?? {};
  if (ev.type === 'vote') return onVote(d);
  if (ev.type === 'link') {
    sendWebhook('admin', 'accountLink', {
      title: '🔗 Połączono konto',
      color: 'blue',
      description: `Discord **${md(d.username)}** ↔ Minecraft **${md(d.mcName)}**`,
    });
    return;
  }
  if (ev.type === 'admin') {
    sendWebhook('admin', 'adminActions', {
      title: '🛠️ Akcja administracji (gra)',
      color: 'gray',
      description: `**${md(d.actor)}** → \`${md(d.action)}\``,
      fields: [
        { name: 'Cel', value: md(d.target || '-'), inline: true },
        ...(d.details ? [{ name: 'Szczegóły', value: md(d.details).slice(0, 1000) }] : []),
      ],
    });
  }
}

async function onVote(d) {
  const flags = d.flags ?? [];
  sendWebhook('admin', 'newVote', {
    title: '🗳️ Nowy głos',
    color: flags.length ? 'yellow' : 'purple',
    description: `**${md(d.voterName)}** → **${md(d.creatorName)}** (łącznie: ${num(d.votesTotal)})`
      + (flags.length ? `\n⚠️ Flagi: ${flags.join(', ')}` : ''),
  });

  // Kamienie milowe - $addToSet gwarantuje, że każdy ogłosimy tylko raz
  const total = num(d.votesTotal);
  for (const m of config.settings.milestones ?? []) {
    if (total < m) continue;
    const res = await col.creators.updateOne(
      { _id: d.creator, milestones: { $ne: m } },
      { $addToSet: { milestones: m } },
    );
    if (res.modifiedCount) {
      sendWebhook('public', 'milestone', {
        title: `🎉 ${d.creatorName} ma już ${m} głosów!`,
        color: 'pink',
        description: `Gratulacje! Też chcesz wesprzeć twórcę? Wpisz w grze \`/tworca ${md(d.creatorName)}\``,
      });
    }
  }

  // Nagły wzrost głosów
  const { burstCount, burstMinutes } = config.settings.alerts;
  const since = new Date(Date.now() - burstMinutes * 60_000);
  const recent = await col.votes.countDocuments({ creator: d.creator, createdAt: { $gte: since } });
  const last = lastBurstAlert.get(d.creator) ?? 0;
  if (recent >= burstCount && Date.now() - last > burstMinutes * 60_000) {
    lastBurstAlert.set(d.creator, Date.now());
    const sameSubnet = await col.votes.aggregate([
      { $match: { creator: d.creator, createdAt: { $gte: since } } },
      { $group: { _id: '$subnetHash', n: { $sum: 1 } } },
      { $match: { n: { $gt: 1 } } },
    ]).toArray();
    const details = `${recent} głosów w ${burstMinutes} min`
      + (sameSubnet.length ? `, w tym ${sameSubnet.reduce((a, b) => a + b.n, 0)} z powtarzających się podsieci` : '');
    await col.alerts.insertOne({ type: 'burst', creator: d.creator, creatorName: d.creatorName, details, createdAt: new Date() });
    sendWebhook('admin', 'suspicious', {
      title: '⚠️ Podejrzana aktywność',
      color: 'red',
      description: `**${md(d.creatorName)}**: ${details}. Sprawdź listę głosów w panelu admina.`,
      url: `${config.baseUrl}/admin/tworca/${encodeURIComponent(d.creator)}`,
    });
  }
  if (flags.length) {
    await col.alerts.insertOne({
      type: 'flags', creator: d.creator, creatorName: d.creatorName,
      details: `Głos od ${d.voterName}: ${flags.join(', ')}`, createdAt: new Date(),
    });
  }
}
