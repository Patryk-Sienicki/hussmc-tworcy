import { ObjectId } from 'mongodb';
import { col, num } from '../db.js';
import { config } from '../config.js';
import { quote, formatZl, formatWpln } from '../lib/tiers.js';
import { createTicket, addSystemMessage, getTicket, closeTicket } from './tickets.js';
import { sendWebhook, md } from './webhooks.js';
import { audit } from './audit.js';
import { discord } from './bridge.js';

/**
 * Wypłaty:
 *  1. requestPayout   - rezerwuje WSZYSTKIE dostępne głosy (atomowo), zakłada tiket
 *  2. chooseCurrency  - twórca wybiera zł albo wPLN (zł wymaga potwierdzenia pełnoletności/zgody rodzica)
 *  3. markPaid        - admin potwierdza wypłatę: głosy przechodzą do "wypłacone" na stałe
 *     rejectPayout    - admin odrzuca: głosy wracają do puli
 */

export const STATUS_NAMES = {
  awaiting_currency: 'Wybór waluty',
  pending: 'Czeka na wypłatę',
  paid: 'Wypłacono',
  rejected: 'Odrzucono',
};

export function getPayout(id) {
  if (!ObjectId.isValid(String(id))) return null;
  return col.payouts.findOne({ _id: new ObjectId(String(id)) });
}

export function payoutsOf(creatorKey) {
  return col.payouts.find({ creator: creatorKey }).sort({ createdAt: -1 }).limit(50).toArray();
}

export async function requestPayout(userId, source) {
  const creator = await col.creators.findOne({ userId });
  if (!creator) throw new Error('Nie jesteś twórcą w programie.');
  if (creator.status !== 'active') throw new Error('Twoje konto twórcy jest zawieszone. Napisz do administracji.');
  if (creator.openPayoutId) throw new Error('Masz już otwartą wypłatę. Poczekaj, aż administracja ją zamknie.');
  const available = num(creator.votesAvailable);
  const min = config.settings.payout.minVotes;
  if (available < min) throw new Error(`Do wypłaty potrzebujesz minimum ${min} głosów. Masz ${available}.`);

  const payoutId = new ObjectId();
  // Rezerwacja tylko jeśli liczba głosów się nie zmieniła i nie ma otwartej wypłaty
  const reserved = await col.creators.findOneAndUpdate(
    { _id: creator._id, votesAvailable: creator.votesAvailable, openPayoutId: creator.openPayoutId ?? null },
    { $inc: { votesAvailable: -available, votesReserved: available }, $set: { openPayoutId: payoutId } },
    { returnDocument: 'after' },
  );
  if (!reserved) throw new Error('Liczba głosów właśnie się zmieniła. Spróbuj jeszcze raz.');

  const q = quote(config.settings.payout, available);
  const payout = {
    _id: payoutId,
    creator: creator._id,
    creatorName: creator.name,
    userId,
    votes: available,
    tierFrom: q.tier.from,
    rateZl: q.tier.zl,
    rateWpln: q.tier.wpln,
    quoteZl: q.zl,
    quoteWpln: q.wpln,
    currency: null,
    amount: null,
    status: 'awaiting_currency',
    adultConfirmed: false,
    createdAt: new Date(),
    source,
  };
  await col.payouts.insertOne(payout);

  const ticket = await createTicket({
    type: 'payout',
    userId,
    refId: payoutId,
    title: `Wypłata: ${creator.name}`,
    intro: {
      text: `Wypłata ${available} głosów: ${formatZl(q.zl)} albo ${formatWpln(q.wpln)}. Wybierz walutę, a administracja zajmie się resztą.`,
      fields: [
        ['Twórca', creator.name],
        ['Głosy', String(available)],
        ['Do wyboru', `${formatZl(q.zl)} albo ${formatWpln(q.wpln)}`],
        ['Próg stawki', `od ${q.tier.from} głosów`],
      ],
    },
  });
  await col.payouts.updateOne({ _id: payoutId }, { $set: { ticketId: ticket._id } });
  payout.ticketId = ticket._id;

  sendWebhook('admin', 'payout', {
    title: '💸 Nowa prośba o wypłatę',
    color: 'yellow',
    description: `**${md(creator.name)}** chce wypłacić **${available}** głosów.`,
    fields: [{ name: 'Kwota', value: `${formatZl(q.zl)} / ${formatWpln(q.wpln)}`, inline: true }],
    url: `${config.baseUrl}/panel/rozmowa/${ticket._id}`,
  });
  return { payout, ticket };
}

export async function chooseCurrency(payoutId, userId, currency, adultConfirmed) {
  const payout = await getPayout(payoutId);
  if (!payout || payout.userId !== userId) throw new Error('Nie ma takiej wypłaty.');
  if (payout.status !== 'awaiting_currency') throw new Error('Waluta jest już wybrana.');
  if (!['zl', 'wpln'].includes(currency)) throw new Error('Nieznana waluta.');
  if (currency === 'zl' && !adultConfirmed) {
    throw new Error('Przy wypłacie w złotówkach potwierdź, że jesteś pełnoletni albo masz zgodę rodzica.');
  }
  const amount = currency === 'zl' ? payout.quoteZl : payout.quoteWpln;
  const res = await col.payouts.updateOne(
    { _id: payout._id, status: 'awaiting_currency' },
    { $set: { currency, amount, status: 'pending', adultConfirmed: currency === 'zl', currencyChosenAt: new Date() } },
  );
  if (!res.modifiedCount) throw new Error('Waluta jest już wybrana.');

  const label = currency === 'zl' ? formatZl(amount) : formatWpln(amount);
  const ticket = await getTicket(String(payout.ticketId));
  if (ticket) {
    await addSystemMessage(ticket,
      `Wybrana waluta: ${label}.${currency === 'zl'
        ? ' Twórca potwierdził pełnoletność albo zgodę rodzica. Ustalcie tutaj dane do przelewu.'
        : ` wPLN zostaną nadane ręcznie na konto ${payout.creatorName}.`}`,
      { toDiscord: true });
    discord.refreshTicketControls(ticket).catch(() => {});
  }
  return label;
}

export async function markPaid(payoutId, actor, source, note = '') {
  const payout = await getPayout(payoutId);
  if (!payout) throw new Error('Nie ma takiej wypłaty.');
  if (payout.status !== 'pending') {
    throw new Error(payout.status === 'awaiting_currency' ? 'Twórca nie wybrał jeszcze waluty.' : 'Ta wypłata jest już zamknięta.');
  }
  const res = await col.payouts.updateOne({ _id: payout._id, status: 'pending' },
    { $set: { status: 'paid', handledBy: actor.name, handledAt: new Date(), note } });
  if (!res.modifiedCount) throw new Error('Ta wypłata jest już zamknięta.');
  await col.creators.updateOne({ _id: payout.creator }, [{
    $set: {
      votesReserved: { $max: [0, { $subtract: [{ $ifNull: ['$votesReserved', 0] }, payout.votes] }] },
      votesPaid: { $add: [{ $ifNull: ['$votesPaid', 0] }, payout.votes] },
      openPayoutId: null,
    },
  }]);
  const label = payout.currency === 'zl' ? formatZl(payout.amount) : formatWpln(payout.amount);
  const ticket = await getTicket(String(payout.ticketId));
  if (ticket) {
    await addSystemMessage(ticket, `✅ Wypłacono ${label} (${payout.votes} głosów). Dziękujemy!`, { toDiscord: true });
    discord.refreshTicketControls(ticket).catch(() => {});
  }
  await audit(actor, source, 'wyplata-zrealizowana', payout.creatorName, `${payout.votes} głosów → ${label}`);
  sendWebhook('admin', 'payout', {
    title: '✅ Wypłata zrealizowana',
    color: 'green',
    description: `**${md(payout.creatorName)}**: ${payout.votes} głosów → **${label}** (${md(actor.name)})`,
  });
}

export async function rejectPayout(payoutId, actor, source, reason = '') {
  const payout = await getPayout(payoutId);
  if (!payout) throw new Error('Nie ma takiej wypłaty.');
  if (!['awaiting_currency', 'pending'].includes(payout.status)) throw new Error('Ta wypłata jest już zamknięta.');
  const res = await col.payouts.updateOne({ _id: payout._id, status: payout.status },
    { $set: { status: 'rejected', handledBy: actor.name, handledAt: new Date(), note: reason } });
  if (!res.modifiedCount) throw new Error('Ta wypłata jest już zamknięta.');
  await col.creators.updateOne({ _id: payout.creator }, [{
    $set: {
      votesReserved: { $max: [0, { $subtract: [{ $ifNull: ['$votesReserved', 0] }, payout.votes] }] },
      votesAvailable: { $add: [{ $ifNull: ['$votesAvailable', 0] }, payout.votes] },
      openPayoutId: null,
    },
  }]);
  const ticket = await getTicket(String(payout.ticketId));
  if (ticket) {
    await addSystemMessage(ticket,
      `Wypłata odrzucona przez ${actor.name}. ${payout.votes} głosów wróciło do puli.${reason ? ` Powód: ${reason}` : ''}`,
      { toDiscord: true });
    discord.refreshTicketControls(ticket).catch(() => {});
  }
  await audit(actor, source, 'wyplata-odrzucona', payout.creatorName, reason);
}

/** Zamyka rozmowę wypłaty. Otwartej wypłaty nie da się zamknąć bez decyzji. */
export async function closePayoutTicket(ticket, actor) {
  const payout = await getPayout(String(ticket.refId));
  if (payout && ['awaiting_currency', 'pending'].includes(payout.status)) {
    throw new Error('Najpierw oznacz wypłatę jako wypłaconą albo ją odrzuć.');
  }
  await closeTicket(ticket, actor.name);
}
