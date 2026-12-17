import { ObjectId } from 'mongodb';
import { col } from '../db.js';
import { discord } from './bridge.js';

/**
 * Tikety = rozmowa twórcy z administracją przy zgłoszeniu albo wypłacie.
 * Każdy tiket ma wątek na stronie i (jeśli bot działa) prywatny kanał na Discordzie.
 * Wiadomości synchronizują się w obie strony.
 */

export const MAX_MESSAGE = 1800;

export async function createTicket({ type, userId, refId, title, intro }) {
  const ticket = {
    type,
    userId,
    refId,
    title,
    status: 'open',
    discordChannelId: null,
    createdAt: new Date(),
  };
  const { insertedId } = await col.tickets.insertOne(ticket);
  ticket._id = insertedId;
  await addSystemMessage(ticket, intro.text);
  try {
    const channelId = await discord.createTicketChannel(ticket, { title, intro, userId });
    if (channelId) {
      await col.tickets.updateOne({ _id: insertedId }, { $set: { discordChannelId: channelId } });
      ticket.discordChannelId = channelId;
    }
  } catch (err) {
    console.warn('[tickets] nie udało się założyć kanału na Discordzie:', err.message);
  }
  return ticket;
}

export function getTicket(id) {
  if (!ObjectId.isValid(id)) return null;
  return col.tickets.findOne({ _id: new ObjectId(id) });
}

export function ticketByChannel(channelId) {
  return col.tickets.findOne({ discordChannelId: channelId });
}

export async function listMessages(ticketId, after) {
  const filter = { ticketId };
  if (after) filter.createdAt = { $gt: after };
  return col.messages.find(filter).sort({ createdAt: 1 }).limit(500).toArray();
}

/**
 * @param {object} ticket
 * @param {{id:string,name:string,avatar:string|null,staff:boolean}} author
 * @param {'web'|'discord'} source
 */
export async function addMessage(ticket, author, source, content, extra = {}) {
  const text = String(content ?? '').trim().slice(0, MAX_MESSAGE);
  if (!text) return null;
  const msg = {
    ticketId: ticket._id,
    authorId: author.id,
    authorName: author.name,
    authorAvatar: author.avatar ?? null,
    staff: !!author.staff,
    system: false,
    source,
    content: text,
    createdAt: new Date(),
    ...extra,
  };
  const { insertedId } = await col.messages.insertOne(msg);
  msg._id = insertedId;
  if (source === 'web' && ticket.discordChannelId) {
    discord.postToTicket(ticket, msg).catch((err) => console.warn('[tickets] Discord:', err.message));
  }
  return msg;
}

/** Wiadomość systemowa (zmiana statusu itp.) - widoczna na stronie i na Discordzie. */
export async function addSystemMessage(ticket, text, { toDiscord = false } = {}) {
  const msg = {
    ticketId: ticket._id,
    authorId: null,
    authorName: 'System',
    authorAvatar: null,
    staff: true,
    system: true,
    source: 'system',
    content: text,
    createdAt: new Date(),
  };
  await col.messages.insertOne(msg);
  if (toDiscord && ticket.discordChannelId) {
    discord.postSystemToTicket(ticket, { text }).catch(() => {});
  }
  return msg;
}

export async function closeTicket(ticket, byName) {
  if (ticket.status === 'closed') return;
  await col.tickets.updateOne({ _id: ticket._id }, { $set: { status: 'closed', closedAt: new Date(), closedBy: byName } });
  await addSystemMessage(ticket, `Rozmowa zamknięta przez ${byName}.`);
  if (ticket.discordChannelId) {
    discord.closeTicketChannel(ticket).catch((err) => console.warn('[tickets] zamykanie kanału:', err.message));
  }
}

export function userTickets(userId) {
  return col.tickets.find({ userId }).sort({ createdAt: -1 }).limit(50).toArray();
}
