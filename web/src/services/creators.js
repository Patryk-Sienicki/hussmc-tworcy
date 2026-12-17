import { col, num } from '../db.js';
import { audit } from './audit.js';

/**
 * Operacje na twórcach i głosach. Działają tak samo jak /admintworca w grze.
 */

const maxZero = (field, minus) => ({
  $max: [0, { $subtract: [{ $ifNull: [field, 0] }, minus] }],
});

export function publicCreators() {
  return col.creators.find({ status: 'active' }).sort({ votesTotal: -1 }).toArray();
}

export function liveCreators() {
  return col.creators.find({ status: 'active', 'live.active': true }).sort({ 'live.since': -1 }).toArray();
}

export function creatorByKey(key) {
  return col.creators.findOne({ _id: String(key).toLowerCase() });
}

export async function adjustVotes(key, action, amount, actor, source) {
  const c = await creatorByKey(key);
  if (!c) throw new Error('Nie ma takiego twórcy.');
  const n = Math.floor(Number(amount));
  if (!Number.isFinite(n) || n < 0) throw new Error('Podaj poprawną liczbę.');
  if (action === 'dodaj') {
    await col.creators.updateOne({ _id: c._id }, { $inc: { votesTotal: n, votesAvailable: n } });
  } else if (action === 'usun') {
    await col.creators.updateOne({ _id: c._id }, [{
      $set: { votesAvailable: maxZero('$votesAvailable', n), votesTotal: maxZero('$votesTotal', n) },
    }]);
  } else if (action === 'ustaw') {
    await col.creators.updateOne({ _id: c._id }, [{
      $set: {
        votesAvailable: n,
        votesTotal: { $add: [{ $ifNull: ['$votesPaid', 0] }, { $ifNull: ['$votesReserved', 0] }, n] },
      },
    }]);
  } else {
    throw new Error('Nieznana akcja.');
  }
  await audit(actor, source, `glosy-${action}`, c.name, String(n));
}

export async function resetCreator(key, actor, source) {
  const c = await creatorByKey(key);
  if (!c) throw new Error('Nie ma takiego twórcy.');
  if (c.openPayoutId) throw new Error('Twórca ma otwartą wypłatę. Najpierw ją zamknij.');
  await col.creators.updateOne({ _id: c._id }, {
    $set: { votesTotal: 0, votesAvailable: 0, votesReserved: 0, votesPaid: 0, milestones: [] },
  });
  await audit(actor, source, 'reset-statystyk', c.name,
    `było: łącznie ${num(c.votesTotal)}, do wypłaty ${num(c.votesAvailable)}`);
}

export async function setCreatorStatus(key, status, actor, source) {
  const c = await creatorByKey(key);
  if (!c) throw new Error('Nie ma takiego twórcy.');
  await col.creators.updateOne({ _id: c._id }, { $set: { status } });
  await audit(actor, source, status === 'suspended' ? 'zawieszenie' : 'odwieszenie', c.name);
}

export async function removeCreator(key, actor, source) {
  const c = await creatorByKey(key);
  if (!c) throw new Error('Nie ma takiego twórcy.');
  if (c.openPayoutId) throw new Error('Twórca ma otwartą wypłatę. Najpierw ją zamknij.');
  await col.creators.deleteOne({ _id: c._id });
  await audit(actor, source, 'usuniecie-tworcy', c.name, `głosy: ${num(c.votesTotal)}`);
}

export async function invalidateVote(voterName, block, actor, source) {
  const key = String(voterName).toLowerCase();
  const vote = await col.votes.findOneAndDelete({ voter: key });
  if (!vote) throw new Error('Ten gracz nie oddał głosu.');
  await col.creators.updateOne({ _id: vote.creator }, [{
    $set: { votesTotal: maxZero('$votesTotal', 1), votesAvailable: maxZero('$votesAvailable', 1) },
  }]);
  const update = { $unset: { votedFor: '', votedAt: '' } };
  if (block) update.$set = { voteBlocked: true };
  await col.players.updateOne({ _id: key }, update);
  await audit(actor, source, 'uniewaznienie-glosu', vote.voterName ?? key,
    `twórca: ${vote.creator}${block ? ', z blokadą' : ''}`);
  return vote;
}

export async function setVoteBlock(playerName, value, actor, source) {
  const key = String(playerName).toLowerCase();
  await col.players.updateOne({ _id: key }, { $set: { voteBlocked: value } }, { upsert: true });
  await audit(actor, source, value ? 'blokada-glosowania' : 'odblokowanie-glosowania', playerName);
}

export async function unlinkMinecraft(userId, actor, source) {
  const user = await col.users.findOne({ _id: userId });
  if (!user?.mc) throw new Error('To konto nie ma połączonego Minecrafta.');
  if (await col.creators.findOne({ _id: user.mc })) throw new Error('To konto twórcy. Najpierw usuń twórcę.');
  await col.users.updateOne({ _id: userId }, { $unset: { mc: '', mcName: '', mcLinkedAt: '' } });
  await col.players.updateOne({ _id: user.mc }, { $unset: { userId: '' } });
  await audit(actor, source, 'rozlaczenie-konta', user.mcName, `discord: ${userId}`);
}

export async function resetSocial(userId, actor, source) {
  const user = await col.users.findOne({ _id: userId });
  if (!user) throw new Error('Nie ma takiego użytkownika.');
  await col.users.updateOne({ _id: userId }, { $set: { social: null }, $unset: { pendingBio: '' } });
  await audit(actor, source, 'reset-platformy', user.mcName ?? user.username,
    user.social ? `${user.social.platform}: ${user.social.url}` : '');
}

/** Zmiana kanału twórcy przez admina (np. po zmianie nazwy). */
export async function updateCreatorSocial(key, social, actor, source) {
  const c = await creatorByKey(key);
  if (!c) throw new Error('Nie ma takiego twórcy.');
  await col.creators.updateOne({ _id: c._id }, {
    $set: {
      platform: social.platform, handle: social.handle, url: social.url,
      socialId: social.id ?? null, avatar: social.avatar ?? null, live: { active: false },
    },
  });
  await audit(actor, source, 'zmiana-platformy', c.name, `${social.platform}: ${social.url}`);
}
