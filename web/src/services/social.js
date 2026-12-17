import { randomBytes } from 'node:crypto';
import { col } from '../db.js';
import * as tiktok from '../social/tiktok.js';
import * as youtube from '../social/youtube.js';
import { updateCreatorSocial } from './creators.js';

/** Łączenie konta TikTok albo YouTube (tylko jedno naraz). */

export async function linkSocial(user, profile, via) {
  const fresh = await col.users.findOne({ _id: user._id });
  if (fresh.social) {
    throw new Error('Masz już połączoną platformę. Można mieć tylko jedną (TikTok albo YouTube).');
  }
  const handleLower = String(profile.handle).toLowerCase();
  const taken = await col.users.findOne({
    _id: { $ne: user._id },
    'social.platform': profile.platform,
    'social.handleLower': handleLower,
  });
  if (taken) throw new Error('To konto jest już połączone z innym użytkownikiem. Napisz do administracji.');

  const social = { ...profile, handleLower, verifiedVia: via, verifiedAt: new Date() };
  await col.users.updateOne({ _id: user._id }, { $set: { social }, $unset: { pendingBio: '' } });

  // Twórca, któremu admin zresetował platformę, podpina nową - aktualizujemy też twórcę
  if (fresh.mc && await col.creators.findOne({ _id: fresh.mc })) {
    await updateCreatorSocial(fresh.mc, social, { id: user._id, name: fresh.username }, 'web');
  }
  return social;
}

export async function unlinkSocial(user) {
  if (user.mc && await col.creators.findOne({ _id: user.mc })) {
    throw new Error('Jesteś już twórcą - zmianę platformy zgłoś administracji.');
  }
  if (await col.applications.findOne({ userId: user._id, status: 'pending' })) {
    throw new Error('Masz zgłoszenie w trakcie rozpatrywania.');
  }
  await col.users.updateOne({ _id: user._id }, { $set: { social: null }, $unset: { pendingBio: '' } });
}

/** Zapasowa weryfikacja: generuje kod do wklejenia w bio / opis kanału. */
export async function startBio(user, platform, input) {
  if (user.social) throw new Error('Masz już połączoną platformę.');
  let target;
  if (platform === 'tiktok') {
    const handle = tiktok.parseHandle(input);
    if (!handle) throw new Error('Podaj link do profilu TikTok, np. https://www.tiktok.com/@nazwa');
    target = { handle };
  } else if (platform === 'youtube') {
    const parsed = youtube.parseChannel(input);
    if (!parsed) throw new Error('Podaj link do kanału YouTube, np. https://www.youtube.com/@nazwa');
    target = parsed;
  } else {
    throw new Error('Nieznana platforma.');
  }
  const code = 'HUSS-' + randomBytes(3).toString('hex').toUpperCase();
  await col.users.updateOne({ _id: user._id }, {
    $set: { pendingBio: { platform, target, code, createdAt: new Date(), checks: 0 } },
  });
  return code;
}

export async function verifyBio(user) {
  const p = user.pendingBio;
  if (!p) throw new Error('Najpierw wygeneruj kod.');
  if ((p.checks ?? 0) >= 20) throw new Error('Za dużo prób. Wygeneruj nowy kod.');
  await col.users.updateOne({ _id: user._id }, { $inc: { 'pendingBio.checks': 1 } });
  const result = p.platform === 'tiktok'
    ? await tiktok.bioContains(p.target.handle, p.code)
    : await youtube.bioContains(p.target, p.code);
  if (!result.found) {
    throw new Error(`Nie widzę kodu ${p.code} w ${p.platform === 'tiktok' ? 'bio profilu' : 'opisie kanału'}. `
      + 'Zapisz zmiany i spróbuj za minutę (serwisy czasem odświeżają dane z opóźnieniem).');
  }
  return linkSocial(user, result.profile, 'bio');
}
