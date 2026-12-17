import { Router } from 'express';
import { col, num } from '../db.js';
import { action, flash, page, requireAdmin } from '../lib/http.js';
import { acceptApplication, rejectApplication, PLATFORM_NAMES } from '../services/applications.js';
import {
  adjustVotes, invalidateVote, removeCreator, resetCreator, resetSocial, setCreatorStatus, setVoteBlock, unlinkMinecraft,
} from '../services/creators.js';
import { closePayoutTicket, markPaid, payoutsOf, rejectPayout, STATUS_NAMES } from '../services/payouts.js';
import { closeTicket, getTicket } from '../services/tickets.js';
import { displayName } from '../services/users.js';

export const admin = Router();
admin.use('/admin', requireAdmin);

const actor = (req) => ({ id: req.user._id, name: displayName(req.user) });
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

admin.get('/admin', page(async (req, res) => {
  const [applications, payouts, alerts, creators, auditLog, stats] = await Promise.all([
    col.applications.find({ status: 'pending' }).sort({ createdAt: 1 }).toArray(),
    col.payouts.find({ status: { $in: ['awaiting_currency', 'pending'] } }).sort({ createdAt: 1 }).toArray(),
    col.alerts.find().sort({ createdAt: -1 }).limit(30).toArray(),
    col.creators.find().sort({ votesTotal: -1 }).toArray(),
    col.audit.find().sort({ createdAt: -1 }).limit(60).toArray(),
    (async () => ({
      votes: await col.votes.estimatedDocumentCount(),
      votes24h: await col.votes.countDocuments({ createdAt: { $gte: new Date(Date.now() - 864e5) } }),
      users: await col.users.estimatedDocumentCount(),
      paidZl: (await col.payouts.aggregate([
        { $match: { status: 'paid', currency: 'zl' } }, { $group: { _id: null, s: { $sum: '$amount' } } },
      ]).toArray())[0]?.s ?? 0,
    }))(),
  ]);
  res.render('admin/index', {
    title: 'Panel administracji', applications, payouts, alerts, creators, auditLog, stats,
    tab: String(req.query.tab ?? 'start'), STATUS_NAMES, PLATFORM_NAMES, num,
  });
}));

admin.get('/admin/tworca/:key', page(async (req, res) => {
  const key = String(req.params.key).toLowerCase();
  const creator = await col.creators.findOne({ _id: key });
  if (!creator) return res.status(404).render('error', { title: 'Nie znaleziono', message: 'Nie ma takiego twórcy.' });
  const pageNo = Math.max(1, Number(req.query.strona) || 1);
  const perPage = 50;
  const [votes, voteCount, user, player, payouts] = await Promise.all([
    col.votes.find({ creator: key }).sort({ createdAt: -1 }).skip((pageNo - 1) * perPage).limit(perPage).toArray(),
    col.votes.countDocuments({ creator: key }),
    col.users.findOne({ _id: creator.userId }),
    col.players.findOne({ _id: key }),
    payoutsOf(key),
  ]);
  // Ile głosów pochodzi z IP, które powtarzają się w ramach tego twórcy
  const dupSubnets = await col.votes.aggregate([
    { $match: { creator: key } },
    { $group: { _id: '$subnetHash', n: { $sum: 1 } } },
    { $match: { n: { $gt: 1 } } },
  ]).toArray();
  res.render('admin/creator', {
    title: `Twórca ${creator.name}`, creator, votes, voteCount, user, player, payouts, pageNo, perPage,
    dupSubnets: new Set(dupSubnets.map((d) => d._id)), STATUS_NAMES, PLATFORM_NAMES, num,
  });
}));

admin.get('/admin/szukaj', page(async (req, res) => {
  const q = String(req.query.q ?? '').trim();
  let players = [];
  let users = [];
  if (q.length >= 2) {
    const rx = new RegExp(escapeRegex(q), 'i');
    [players, users] = await Promise.all([
      col.players.find({ $or: [{ _id: rx }, { name: rx }] }).limit(30).toArray(),
      col.users.find({ $or: [{ username: rx }, { globalName: rx }, { mcName: rx }, { _id: q }] }).limit(30).toArray(),
    ]);
  }
  res.render('admin/search', { title: 'Szukaj', q, players, users, num, PLATFORM_NAMES });
}));

// ---------------------------------------------------------------- akcje na twórcy

const back = (req) => `/admin/tworca/${encodeURIComponent(req.params.key)}`;

admin.post('/admin/tworca/:key/glosy', action(async (req, res) => {
  await adjustVotes(req.params.key, req.body.akcja, req.body.ilosc, actor(req), 'web');
  flash(req, 'success', 'Zmieniono głosy.');
  res.redirect(back(req));
}, { back }));

admin.post('/admin/tworca/:key/reset', action(async (req, res) => {
  if (req.body.potwierdz !== req.params.key.toLowerCase()) throw new Error('Wpisz nick twórcy, żeby potwierdzić reset.');
  await resetCreator(req.params.key, actor(req), 'web');
  flash(req, 'success', 'Wyzerowano statystyki.');
  res.redirect(back(req));
}, { back }));

admin.post('/admin/tworca/:key/status', action(async (req, res) => {
  await setCreatorStatus(req.params.key, req.body.status === 'suspended' ? 'suspended' : 'active', actor(req), 'web');
  flash(req, 'success', 'Zmieniono status.');
  res.redirect(back(req));
}, { back }));

admin.post('/admin/tworca/:key/usun', action(async (req, res) => {
  if (req.body.potwierdz !== req.params.key.toLowerCase()) throw new Error('Wpisz nick twórcy, żeby potwierdzić usunięcie.');
  await removeCreator(req.params.key, actor(req), 'web');
  flash(req, 'success', 'Usunięto twórcę z programu.');
  res.redirect('/admin?tab=tworcy');
}, { back }));

// ---------------------------------------------------------------- gracze i konta

admin.post('/admin/gracz/uniewaznij', action(async (req, res) => {
  const vote = await invalidateVote(req.body.gracz, req.body.blokuj === 'on', actor(req), 'web');
  flash(req, 'success', `Unieważniono głos ${vote.voterName ?? req.body.gracz}.`);
  res.redirect(req.get('referer') || '/admin');
}));

admin.post('/admin/gracz/blokada', action(async (req, res) => {
  const value = req.body.wartosc === '1';
  await setVoteBlock(req.body.gracz, value, actor(req), 'web');
  flash(req, 'success', value ? 'Zablokowano głosowanie.' : 'Odblokowano głosowanie.');
  res.redirect(req.get('referer') || '/admin');
}));

admin.post('/admin/uzytkownik/:id/rozlacz-mc', action(async (req, res) => {
  await unlinkMinecraft(req.params.id, actor(req), 'web');
  flash(req, 'success', 'Rozłączono konto Minecraft.');
  res.redirect(req.get('referer') || '/admin');
}));

admin.post('/admin/uzytkownik/:id/reset-platformy', action(async (req, res) => {
  await resetSocial(req.params.id, actor(req), 'web');
  flash(req, 'success', 'Zresetowano platformę. Użytkownik może połączyć nową.');
  res.redirect(req.get('referer') || '/admin');
}));

// ---------------------------------------------------------------- zgłoszenia, wypłaty, rozmowy

admin.post('/admin/zgloszenie/:id/akceptuj', action(async (req, res) => {
  await acceptApplication(req.params.id, actor(req), 'web');
  flash(req, 'success', 'Zaakceptowano zgłoszenie.');
  res.redirect(req.get('referer') || '/admin');
}));

admin.post('/admin/zgloszenie/:id/odrzuc', action(async (req, res) => {
  await rejectApplication(req.params.id, actor(req), 'web', String(req.body.powod ?? '').slice(0, 500));
  flash(req, 'success', 'Odrzucono zgłoszenie.');
  res.redirect(req.get('referer') || '/admin');
}));

admin.post('/admin/wyplata/:id/wyplacono', action(async (req, res) => {
  await markPaid(req.params.id, actor(req), 'web', String(req.body.notatka ?? '').slice(0, 500));
  flash(req, 'success', 'Oznaczono jako wypłacone.');
  res.redirect(req.get('referer') || '/admin');
}));

admin.post('/admin/wyplata/:id/odrzuc', action(async (req, res) => {
  await rejectPayout(req.params.id, actor(req), 'web', String(req.body.powod ?? '').slice(0, 500));
  flash(req, 'success', 'Odrzucono wypłatę. Głosy wróciły do puli.');
  res.redirect(req.get('referer') || '/admin');
}));

admin.post('/admin/rozmowa/:id/zamknij', action(async (req, res) => {
  const ticket = await getTicket(req.params.id);
  if (!ticket) throw new Error('Nie ma takiej rozmowy.');
  if (ticket.type === 'payout') await closePayoutTicket(ticket, actor(req));
  else await closeTicket(ticket, actor(req).name);
  flash(req, 'success', 'Zamknięto rozmowę.');
  res.redirect(req.get('referer') || '/admin');
}));
