import { Router } from 'express';
import { randomBytes } from 'node:crypto';
import { config } from '../config.js';
import { upsertDiscordUser } from '../services/users.js';
import { linkSocial } from '../services/social.js';
import * as tiktok from '../social/tiktok.js';
import * as youtube from '../social/youtube.js';
import { flash, requireUser } from '../lib/http.js';

export const auth = Router();

const DISCORD_REDIRECT = '/auth/discord/callback';

function newState(req, kind) {
  const state = randomBytes(16).toString('hex');
  req.session.oauth = { kind, state, at: Date.now() };
  return state;
}

function checkState(req, kind) {
  const s = req.session.oauth;
  delete req.session.oauth;
  return s && s.kind === kind && s.state === req.query.state && Date.now() - s.at < 10 * 60_000;
}

auth.get('/auth/discord', (req, res) => {
  if (!config.discord.clientId) return res.status(500).send('Brak DISCORD_CLIENT_ID w .env');
  const u = new URL('https://discord.com/oauth2/authorize');
  u.searchParams.set('client_id', config.discord.clientId);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('redirect_uri', config.baseUrl + DISCORD_REDIRECT);
  u.searchParams.set('scope', 'identify');
  u.searchParams.set('state', newState(req, 'discord'));
  u.searchParams.set('prompt', 'none');
  res.redirect(u.toString());
});

auth.get(DISCORD_REDIRECT, async (req, res, next) => {
  try {
    if (req.query.error) {
      flash(req, 'error', 'Logowanie anulowane.');
      return res.redirect('/');
    }
    if (!checkState(req, 'discord')) {
      flash(req, 'error', 'Sesja logowania wygasła. Spróbuj jeszcze raz.');
      return res.redirect('/');
    }
    const tokenRes = await fetch('https://discord.com/api/oauth2/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: config.discord.clientId,
        client_secret: config.discord.clientSecret,
        grant_type: 'authorization_code',
        code: String(req.query.code ?? ''),
        redirect_uri: config.baseUrl + DISCORD_REDIRECT,
      }),
    });
    const token = await tokenRes.json();
    if (!token.access_token) throw new Error('Discord nie zwrócił tokenu: ' + (token.error_description ?? token.error));
    const meRes = await fetch('https://discord.com/api/users/@me', {
      headers: { Authorization: `Bearer ${token.access_token}` },
    });
    const me = await meRes.json();
    if (!me.id) throw new Error('Nie udało się pobrać profilu Discord.');
    const user = await upsertDiscordUser(me);

    const returnTo = req.session.returnTo;
    // Nowa sesja po zalogowaniu (ochrona przed session fixation)
    req.session.regenerate((err) => {
      if (err) return next(err);
      req.session.userId = user._id;
      res.redirect(returnTo && returnTo.startsWith('/') && !returnTo.startsWith('//') ? returnTo : '/panel');
    });
  } catch (err) {
    next(err);
  }
});

auth.post('/auth/logout', (req, res) => {
  req.session.destroy(() => res.redirect('/'));
});

// ---------------------------------------------------------------- TikTok / YouTube

for (const [kind, mod, label] of [['tiktok', tiktok, 'TikTok'], ['youtube', youtube, 'YouTube']]) {
  auth.get(`/auth/${kind}`, requireUser, (req, res) => {
    if (!mod.oauthEnabled()) {
      flash(req, 'error', `Logowanie przez ${label} nie jest jeszcze skonfigurowane. Użyj weryfikacji kodem.`);
      return res.redirect('/panel#platforma');
    }
    if (req.user.social) {
      flash(req, 'error', 'Masz już połączoną platformę.');
      return res.redirect('/panel#platforma');
    }
    res.redirect(mod.authUrl(newState(req, kind)));
  });

  auth.get(mod.REDIRECT_PATH, requireUser, async (req, res) => {
    try {
      if (req.query.error) throw new Error('Połączenie anulowane.');
      if (!checkState(req, kind)) throw new Error('Sesja wygasła. Spróbuj jeszcze raz.');
      const profile = await mod.fetchProfile(String(req.query.code ?? ''));
      await linkSocial(req.user, profile, 'oauth');
      flash(req, 'success', `Połączono ${label}: ${profile.name}`);
    } catch (err) {
      flash(req, 'error', err.message);
    }
    res.redirect('/panel#platforma');
  });
}
