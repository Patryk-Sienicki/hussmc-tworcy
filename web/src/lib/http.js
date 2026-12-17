import { config } from '../config.js';
import { getUser, isAdmin, displayName, avatarUrl } from '../services/users.js';

/** Ładuje zalogowanego użytkownika do res.locals. */
export async function loadUser(req, res, next) {
  res.locals.user = null;
  res.locals.isAdmin = false;
  res.locals.flash = req.session.flash ?? null;
  delete req.session.flash;
  res.locals.config = config;
  res.locals.path = req.path;
  res.locals.displayName = displayName;
  res.locals.avatarUrl = avatarUrl;
  if (req.session.userId) {
    const user = await getUser(req.session.userId);
    if (user) {
      req.user = user;
      res.locals.user = user;
      res.locals.isAdmin = await isAdmin(user._id);
      req.isAdmin = res.locals.isAdmin;
    } else {
      delete req.session.userId;
    }
  }
  next();
}

export function requireUser(req, res, next) {
  if (req.user) return next();
  if (req.path.startsWith('/api/')) return res.status(401).json({ error: 'Zaloguj się.' });
  req.session.returnTo = req.originalUrl;
  return res.redirect('/auth/discord');
}

export function requireAdmin(req, res, next) {
  if (!req.user) return requireUser(req, res, next);
  if (req.isAdmin) return next();
  return res.status(403).render('error', { title: 'Brak dostępu', message: 'Ta strona jest tylko dla administracji.' });
}

/**
 * Ochrona przed CSRF: każde żądanie zmieniające dane musi przyjść z naszej domeny.
 * Ciasteczko sesji ma też SameSite=Lax.
 */
export function sameOrigin(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const origin = req.get('origin') || req.get('referer') || '';
  const allowed = new URL(config.baseUrl).origin;
  if (origin === allowed || origin.startsWith(allowed + '/')) return next();
  return res.status(403).send('Nieprawidłowe źródło żądania.');
}

export function flash(req, type, text) {
  req.session.flash = { type, text };
}

/** Opakowanie handlerów async: błędy biznesowe -> komunikat dla użytkownika. */
export function action(fn, { back } = {}) {
  return async (req, res, next) => {
    try {
      await fn(req, res, next);
    } catch (err) {
      if (req.path.startsWith('/api/') || req.get('accept')?.includes('application/json')) {
        return res.status(400).json({ error: err.message });
      }
      flash(req, 'error', err.message);
      const target = typeof back === 'function' ? back(req) : back || req.get('referer') || '/panel';
      return res.redirect(target);
    }
  };
}

export function page(fn) {
  return async (req, res, next) => {
    try {
      await fn(req, res, next);
    } catch (err) {
      next(err);
    }
  };
}
