import express from 'express';
import session from 'express-session';
import MongoStore from 'connect-mongo';
import path from 'node:path';
import { config } from './config.js';
import { client, connectDb } from './db.js';
import { loadUser, sameOrigin } from './lib/http.js';
import { auth } from './routes/auth.js';
import { pub } from './routes/public.js';
import { panel } from './routes/panel.js';
import { admin } from './routes/admin.js';
import { startEventWorker } from './services/events.js';
import { startLiveChecker } from './services/live.js';
import { startRanking } from './services/ranking.js';
import { startBot } from './bot/bot.js';

await connectDb();
console.log(`[db] Połączono z MongoDB (${config.mongoDb})`);

const app = express();
app.set('trust proxy', 1); // za nginx
app.set('view engine', 'ejs');
app.set('views', path.join(config.root, 'views'));
app.disable('x-powered-by');

app.use((req, res, next) => {
  res.set('X-Frame-Options', 'DENY');
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});
app.use('/static', express.static(path.join(config.root, 'public'), { maxAge: '1h' }));
app.use(express.urlencoded({ extended: false, limit: '20kb' }));
app.use(express.json({ limit: '20kb' }));

const secure = config.baseUrl.startsWith('https://');
app.use(session({
  name: 'huss_tworcy',
  secret: config.sessionSecret || 'zmien-mnie',
  resave: false,
  saveUninitialized: false,
  store: MongoStore.create({ client, dbName: config.mongoDb, collectionName: 'sessions', ttl: 30 * 24 * 3600 }),
  cookie: { httpOnly: true, sameSite: 'lax', secure, maxAge: 30 * 24 * 3600 * 1000 },
}));
app.use(sameOrigin);
app.use(loadUser);

app.use(auth);
app.use(pub);
app.use(panel);
app.use(admin);

app.use((req, res) => {
  res.status(404).render('error', { title: 'Nie znaleziono', message: 'Tej strony nie ma. Może chmurka ją zwiała?' });
});

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error('[http]', err);
  res.status(500).render('error', { title: 'Błąd', message: 'Coś poszło nie tak. Spróbuj ponownie za chwilę.' });
});

app.listen(config.port, '127.0.0.1', () => {
  console.log(`[http] Strona działa na http://127.0.0.1:${config.port} (publicznie: ${config.baseUrl})`);
});

startEventWorker();
startLiveChecker();
startRanking();
startBot().catch((err) => console.error('[bot] Nie udało się uruchomić:', err.message));
