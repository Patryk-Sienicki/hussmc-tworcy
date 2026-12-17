import { ObjectId } from 'mongodb';
import { col } from '../db.js';
import { config } from '../config.js';
import { createTicket, addSystemMessage, getTicket } from './tickets.js';
import { sendWebhook, md } from './webhooks.js';
import { audit } from './audit.js';
import { discord } from './bridge.js';
import { displayName } from './users.js';

export const PLATFORM_NAMES = { tiktok: 'TikTok', youtube: 'YouTube' };

export async function applicationState(user) {
  const creator = user.mc ? await col.creators.findOne({ _id: user.mc }) : null;
  const pending = await col.applications.findOne({ userId: user._id, status: 'pending' });
  const last = await col.applications.find({ userId: user._id }).sort({ createdAt: -1 }).limit(1).next();
  return { creator, pending, last };
}

export async function canApply(user) {
  if (!user.mc) return { ok: false, reason: 'Najpierw połącz konto Minecraft.' };
  if (!user.social) return { ok: false, reason: 'Najpierw połącz TikToka albo YouTube.' };
  const { creator, pending } = await applicationState(user);
  if (creator) return { ok: false, reason: 'Jesteś już twórcą.' };
  if (pending) return { ok: false, reason: 'Twoje zgłoszenie czeka na rozpatrzenie.' };
  return { ok: true };
}

export async function createApplication(user, about) {
  const check = await canApply(user);
  if (!check.ok) throw new Error(check.reason);
  const s = user.social;
  const app = {
    userId: user._id,
    discordName: displayName(user),
    mc: user.mc,
    mcName: user.mcName,
    social: s,
    about: String(about ?? '').trim().slice(0, 800),
    status: 'pending',
    createdAt: new Date(),
  };
  const { insertedId } = await col.applications.insertOne(app);
  app._id = insertedId;

  const followers = s.followers != null ? s.followers.toLocaleString('pl-PL') : 'brak danych';
  const ticket = await createTicket({
    type: 'application',
    userId: user._id,
    refId: insertedId,
    title: `Zgłoszenie: ${user.mcName}`,
    intro: {
      text: `Nowe zgłoszenie do programu twórców. Nick: ${user.mcName}, ${PLATFORM_NAMES[s.platform]}: ${s.url} (obserwujący: ${followers}). Administracja odpowie tutaj.`,
      fields: [
        ['Nick w grze', user.mcName],
        ['Platforma', `${PLATFORM_NAMES[s.platform]} — ${s.url}`],
        ['Obserwujący', followers],
        ['Weryfikacja konta', s.verifiedVia === 'oauth' ? 'logowanie (OAuth) ✅' : 'kod w bio ✅'],
        ['O sobie', app.about || '-'],
      ],
    },
  });
  await col.applications.updateOne({ _id: insertedId }, { $set: { ticketId: ticket._id } });

  sendWebhook('admin', 'application', {
    title: '📨 Nowe zgłoszenie twórcy',
    color: 'blue',
    description: `**${md(user.mcName)}** (${md(displayName(user))}) chce dołączyć do programu.`,
    fields: [
      { name: 'Platforma', value: `${PLATFORM_NAMES[s.platform]}: ${s.url}`, inline: false },
      { name: 'Obserwujący', value: followers, inline: true },
    ],
    url: `${config.baseUrl}/panel/rozmowa/${ticket._id}`,
  });
  return { app, ticket };
}

export function getApplication(id) {
  if (!ObjectId.isValid(String(id))) return null;
  return col.applications.findOne({ _id: new ObjectId(String(id)) });
}

export async function acceptApplication(id, actor, source) {
  const app = await getApplication(id);
  if (!app) throw new Error('Nie ma takiego zgłoszenia.');
  if (app.status !== 'pending') throw new Error('To zgłoszenie zostało już rozpatrzone.');
  const user = await col.users.findOne({ _id: app.userId });
  if (!user?.mc || !user.social) throw new Error('Użytkownik nie ma już połączonego konta MC albo platformy.');
  if (await col.creators.findOne({ _id: user.mc })) throw new Error('Ten gracz jest już twórcą.');

  const s = user.social;
  await col.creators.insertOne({
    _id: user.mc,
    name: user.mcName,
    userId: user._id,
    platform: s.platform,
    handle: s.handle,
    url: s.url,
    socialId: s.id ?? null,
    avatar: s.avatar ?? null,
    status: 'active',
    votesTotal: 0,
    votesAvailable: 0,
    votesReserved: 0,
    votesPaid: 0,
    milestones: [],
    live: { active: false },
    openPayoutId: null,
    createdAt: new Date(),
  });
  await col.applications.updateOne({ _id: app._id },
    { $set: { status: 'accepted', handledBy: actor.name, handledAt: new Date() } });

  const ticket = app.ticketId ? await getTicket(String(app.ticketId)) : null;
  if (ticket) {
    await addSystemMessage(ticket,
      `🎉 Zgłoszenie zaakceptowane przez ${actor.name}! Gracze mogą już głosować komendą /tworca ${user.mcName}.`,
      { toDiscord: true });
    discord.refreshTicketControls(ticket).catch(() => {});
  }
  await audit(actor, source, 'akceptacja-zgloszenia', user.mcName);

  sendWebhook('public', 'newCreator', {
    title: '🎬 Nowy twórca w programie!',
    color: 'pink',
    description: `Witamy **${md(user.mcName)}**! Wspieraj go w grze: \`/tworca ${md(user.mcName)}\``,
    fields: [{ name: PLATFORM_NAMES[s.platform], value: s.url }],
    thumbnail: s.avatar ?? undefined,
  });
  return app;
}

export async function rejectApplication(id, actor, source, reason = '') {
  const app = await getApplication(id);
  if (!app) throw new Error('Nie ma takiego zgłoszenia.');
  if (app.status !== 'pending') throw new Error('To zgłoszenie zostało już rozpatrzone.');
  await col.applications.updateOne({ _id: app._id },
    { $set: { status: 'rejected', handledBy: actor.name, handledAt: new Date(), reason } });
  const ticket = app.ticketId ? await getTicket(String(app.ticketId)) : null;
  if (ticket) {
    await addSystemMessage(ticket,
      `Zgłoszenie odrzucone przez ${actor.name}.${reason ? ` Powód: ${reason}` : ''}`, { toDiscord: true });
    discord.refreshTicketControls(ticket).catch(() => {});
  }
  await audit(actor, source, 'odrzucenie-zgloszenia', app.mcName, reason);
  return app;
}
