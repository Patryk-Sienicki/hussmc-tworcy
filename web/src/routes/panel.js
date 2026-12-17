import { Router } from 'express';
import { randomInt } from 'node:crypto';
import rateLimit from 'express-rate-limit';
import { col, num } from '../db.js';
import { config } from '../config.js';
import { action, flash, page, requireUser } from '../lib/http.js';
import { quote, nextTier, sortedTiers } from '../lib/tiers.js';
import { applicationState, canApply, createApplication, PLATFORM_NAMES } from '../services/applications.js';
import { chooseCurrency, payoutsOf, requestPayout, STATUS_NAMES, getPayout } from '../services/payouts.js';
import { startBio, unlinkSocial, verifyBio } from '../services/social.js';
import { addMessage, getTicket, listMessages, userTickets } from '../services/tickets.js';
import { avatarUrl, displayName } from '../services/users.js';
import * as tiktok from '../social/tiktok.js';
import * as youtube from '../social/youtube.js';

export const panel = Router();

const limiter = rateLimit({ windowMs: 60_000, limit: 20, standardHeaders: true, legacyHeaders: false });
const chatLimiter = rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: true, legacyHeaders: false });

panel.get('/panel', requireUser, page(async (req, res) => {
  const user = req.user;
  const state = await applicationState(user);
  const creator = state.creator;
  const player = user.mc ? await col.players.findOne({ _id: user.mc }) : null;
  const payoutSettings = config.settings.payout;
  let stats = null;
  if (creator) {
    const available = num(creator.votesAvailable);
    const since = new Date(Date.now() - 30 * 864e5);
    const daily = await col.votes.aggregate([
      { $match: { creator: creator._id, createdAt: { $gte: since } } },
      { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: 'Europe/Warsaw' } }, n: { $sum: 1 } } },
    ]).toArray();
    const byDay = new Map(daily.map((d) => [d._id, d.n]));
    const days = [];
    for (let i = 29; i >= 0; i--) {
      const d = new Date(Date.now() - i * 864e5);
      const key = d.toLocaleDateString('sv-SE', { timeZone: 'Europe/Warsaw' });
      days.push({ key, label: key.slice(8, 10) + '.' + key.slice(5, 7), n: byDay.get(key) ?? 0 });
    }
    stats = {
      available,
      total: num(creator.votesTotal),
      reserved: num(creator.votesReserved),
      paid: num(creator.votesPaid),
      quote: quote(payoutSettings, available),
      next: nextTier(payoutSettings.tiers, available),
      days,
      payouts: await payoutsOf(creator._id),
      rank: await col.creators.countDocuments({ status: 'active', votesTotal: { $gt: num(creator.votesTotal) } }) + 1,
    };
  }
  const code = await col.linkCodes.findOne({ userId: user._id });
  res.render('panel', {
    title: 'Mój panel',
    state,
    creator,
    player,
    stats,
    code: code && Date.now() - code.createdAt.getTime() < 300_000 ? code : null,
    tickets: await userTickets(user._id),
    tiers: sortedTiers(payoutSettings.tiers),
    minVotes: payoutSettings.minVotes,
    apply: await canApply(user),
    oauth: { tiktok: tiktok.oauthEnabled(), youtube: youtube.oauthEnabled() },
    bioFallback: config.bioFallback,
    PLATFORM_NAMES,
    STATUS_NAMES,
  });
}));

/** Kod do wpisania w grze: /tworcapolacz <kod> */
panel.post('/panel/kod', requireUser, limiter, action(async (req, res) => {
  if (req.user.mc) throw new Error('Masz już połączone konto Minecraft.');
  await col.linkCodes.deleteMany({ userId: req.user._id });
  let code;
  for (let i = 0; i < 10; i++) {
    code = String(randomInt(100000, 1000000));
    try {
      await col.linkCodes.insertOne({ _id: code, userId: req.user._id, createdAt: new Date() });
      break;
    } catch (err) {
      if (err.code !== 11000 || i === 9) throw err;
    }
  }
  if (req.get('accept')?.includes('application/json')) return res.json({ code });
  res.redirect('/panel#minecraft');
}));

/** Strona sprawdza co kilka sekund, czy gracz już wpisał kod w grze. */
panel.get('/api/stan-polaczenia', requireUser, async (req, res) => {
  const user = await col.users.findOne({ _id: req.user._id });
  res.json({ linked: !!user.mc, mcName: user.mcName ?? null });
});

panel.post('/panel/platforma/odlacz', requireUser, action(async (req, res) => {
  await unlinkSocial(req.user);
  flash(req, 'success', 'Odłączono platformę.');
  res.redirect('/panel#platforma');
}));

panel.post('/panel/bio/start', requireUser, limiter, action(async (req, res) => {
  if (!config.bioFallback) throw new Error('Weryfikacja kodem jest wyłączona.');
  await startBio(req.user, req.body.platform, req.body.link);
  res.redirect('/panel#platforma');
}));

panel.post('/panel/bio/anuluj', requireUser, action(async (req, res) => {
  await col.users.updateOne({ _id: req.user._id }, { $unset: { pendingBio: '' } });
  res.redirect('/panel#platforma');
}));

panel.post('/panel/bio/sprawdz', requireUser, limiter, action(async (req, res) => {
  const social = await verifyBio(req.user);
  flash(req, 'success', `Zweryfikowano ${PLATFORM_NAMES[social.platform]}: ${social.name}. Możesz już usunąć kod z opisu.`);
  res.redirect('/panel#platforma');
}, { back: () => '/panel#platforma' }));

panel.post('/panel/zgloszenie', requireUser, limiter, action(async (req, res) => {
  const { ticket } = await createApplication(req.user, req.body.about);
  flash(req, 'success', 'Zgłoszenie wysłane! Administracja odpisze w tej rozmowie.');
  res.redirect(`/panel/rozmowa/${ticket._id}`);
}));

panel.post('/panel/wyplata', requireUser, limiter, action(async (req, res) => {
  const { ticket } = await requestPayout(req.user._id, 'web');
  res.redirect(`/panel/rozmowa/${ticket._id}`);
}));

panel.post('/panel/wyplata/:id/waluta', requireUser, action(async (req, res) => {
  const label = await chooseCurrency(req.params.id, req.user._id, req.body.currency, req.body.adult === 'on');
  flash(req, 'success', `Wybrano: ${label}. Administracja zajmie się wypłatą.`);
  res.redirect(req.get('referer') || '/panel');
}));

// ---------------------------------------------------------------- rozmowy

async function loadTicket(req) {
  const ticket = await getTicket(req.params.id);
  if (!ticket) return null;
  if (ticket.userId !== req.user._id && !req.isAdmin) return null;
  return ticket;
}

panel.get('/panel/rozmowa/:id', requireUser, page(async (req, res) => {
  const ticket = await loadTicket(req);
  if (!ticket) return res.status(404).render('error', { title: 'Nie znaleziono', message: 'Nie ma takiej rozmowy.' });
  const owner = await col.users.findOne({ _id: ticket.userId });
  let payout = null;
  let application = null;
  if (ticket.type === 'payout') payout = await getPayout(String(ticket.refId));
  if (ticket.type === 'application') application = await col.applications.findOne({ _id: ticket.refId });
  res.render('ticket', {
    title: ticket.title,
    ticket,
    owner,
    payout,
    application,
    messages: await listMessages(ticket._id),
    STATUS_NAMES,
    PLATFORM_NAMES,
  });
}));

const serialize = (m) => ({
  id: String(m._id),
  authorId: m.authorId,
  author: m.authorName,
  avatar: m.authorAvatar,
  staff: m.staff,
  system: m.system,
  source: m.source,
  content: m.content,
  at: m.createdAt.toISOString(),
});

panel.get('/api/rozmowa/:id/wiadomosci', requireUser, async (req, res) => {
  const ticket = await loadTicket(req);
  if (!ticket) return res.status(404).json({ error: 'Nie ma takiej rozmowy.' });
  const after = req.query.after ? new Date(String(req.query.after)) : null;
  const msgs = await listMessages(ticket._id, after && !Number.isNaN(after.getTime()) ? after : null);
  res.json({ status: ticket.status, messages: msgs.map(serialize) });
});

panel.post('/api/rozmowa/:id/wiadomosci', requireUser, chatLimiter, action(async (req, res) => {
  const ticket = await loadTicket(req);
  if (!ticket) return res.status(404).json({ error: 'Nie ma takiej rozmowy.' });
  if (ticket.status !== 'open') throw new Error('Ta rozmowa jest zamknięta.');
  const msg = await addMessage(ticket, {
    id: req.user._id,
    name: displayName(req.user),
    avatar: avatarUrl(req.user),
    staff: req.isAdmin && ticket.userId !== req.user._id,
  }, 'web', req.body.content);
  if (!msg) throw new Error('Wiadomość jest pusta.');
  res.json({ message: serialize(msg) });
}));
