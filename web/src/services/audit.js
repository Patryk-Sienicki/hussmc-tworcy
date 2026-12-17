import { col } from '../db.js';
import { sendWebhook, md } from './webhooks.js';

/**
 * Zapis akcji administracji (strona / Discord) + webhook na kanał administracji.
 * @param {{id:string,name:string}} actor
 */
export async function audit(actor, source, action, target, details = '') {
  await col.audit.insertOne({
    actor: actor?.name ?? 'system',
    actorId: actor?.id ?? null,
    source,
    action,
    target,
    details,
    createdAt: new Date(),
  });
  sendWebhook('admin', 'adminActions', {
    title: '🛠️ Akcja administracji',
    color: 'gray',
    description: `**${md(actor?.name ?? 'system')}** (${source}) → \`${action}\``,
    fields: [
      { name: 'Cel', value: md(target || '-'), inline: true },
      ...(details ? [{ name: 'Szczegóły', value: md(details).slice(0, 1000), inline: false }] : []),
    ],
  });
}
