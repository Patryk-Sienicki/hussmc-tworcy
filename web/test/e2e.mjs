// Test całego przepływu strony na lokalnym MongoDB (strona musi działać na BASE_URL).
// Użycie: node test/e2e.mjs
import 'dotenv/config';
import { MongoClient, ObjectId } from 'mongodb';
import { createHmac, randomBytes } from 'node:crypto';
import assert from 'node:assert/strict';

const BASE = process.env.BASE_URL;
const SECRET = process.env.SESSION_SECRET;
const client = new MongoClient(process.env.MONGO_URI);
await client.connect();
const db = client.db(process.env.MONGO_DB);
for (const c of ['users', 'players', 'creators', 'votes', 'applications', 'tickets', 'messages', 'payouts', 'events', 'audit', 'alerts', 'link_codes']) {
  await db.collection(c).deleteMany({});
}

async function session(userId) {
  const sid = randomBytes(16).toString('hex');
  await db.collection('sessions').insertOne({
    _id: sid,
    expires: new Date(Date.now() + 864e5),
    session: JSON.stringify({ cookie: { originalMaxAge: 864e5, httpOnly: true, path: '/' }, userId }),
  });
  const sig = createHmac('sha256', SECRET).update(sid).digest('base64').replace(/=+$/, '');
  return `huss_tworcy=${encodeURIComponent('s:' + sid + '.' + sig)}`;
}

const req = async (cookie, method, path, body, json = false) => {
  const headers = { Cookie: cookie, Origin: BASE };
  let payload;
  if (body && json) { headers['Content-Type'] = 'application/json'; headers.Accept = 'application/json'; payload = JSON.stringify(body); }
  else if (body) { headers['Content-Type'] = 'application/x-www-form-urlencoded'; payload = new URLSearchParams(body).toString(); }
  if (json && !body) headers.Accept = 'application/json';
  const res = await fetch(BASE + path, { method, headers, body: payload, redirect: 'manual' });
  return res;
};
const flashOf = async (cookie) => {
  const html = await (await req(cookie, 'GET', '/panel')).text();
  const m = html.match(/class="flash flash--(\w+)"[^>]*>(?:✅|⚠️) ([^<]*)/); return m ? [m[1], m[2].trim()] : null;
};

const ADMIN = '111111111111111111';
const USER = '222222222222222222';
await db.collection('users').insertMany([
  { _id: ADMIN, username: 'admin', avatar: null, social: null, createdAt: new Date() },
  { _id: USER, username: 'kreator', globalName: 'Kreator', avatar: null, social: null, createdAt: new Date() },
]);
const admin = await session(ADMIN);
const user = await session(USER);

// 1. Strony się renderują
for (const [c, p] of [[user, '/'], [user, '/panel'], [admin, '/admin'], [admin, '/admin?tab=historia']]) {
  const r = await req(c, 'GET', p);
  assert.equal(r.status, 200, p);
}
assert.equal((await req(user, 'GET', '/admin')).status, 403, 'zwykły użytkownik nie wchodzi do admina');

// 2. CSRF: POST bez naszego Origin jest odrzucany
const bad = await fetch(BASE + '/panel/kod', { method: 'POST', headers: { Cookie: user, Origin: 'https://zla-strona.pl' } });
assert.equal(bad.status, 403, 'CSRF');

// 3. Kod łączenia
const codeRes = await req(user, 'POST', '/panel/kod', null, true);
const { code } = await codeRes.json();
assert.match(code, /^\d{6}$/);
assert.ok(await db.collection('link_codes').findOne({ _id: code, userId: USER }));
// symulacja pluginu: gracz wpisał kod
await db.collection('users').updateOne({ _id: USER }, { $set: { mc: 'kreator', mcName: 'Kreator' } });
await db.collection('players').insertOne({ _id: 'kreator', name: 'Kreator', userId: USER, playtime: 5000, ipHashes: [] });
assert.equal((await (await req(user, 'GET', '/api/stan-polaczenia', null, true)).json()).linked, true);

// 4. Weryfikacja kodem w bio - start (sprawdzenie TikToka nie zadziała offline, więc tylko start)
let r = await req(user, 'POST', '/panel/bio/start', { platform: 'tiktok', link: 'https://www.tiktok.com/@kreator.mc' });
assert.equal(r.status, 302);
const pending = (await db.collection('users').findOne({ _id: USER })).pendingBio;
assert.equal(pending.target.handle, 'kreator.mc');
assert.match(pending.code, /^HUSS-[0-9A-F]{6}$/);
// symulacja udanej weryfikacji OAuth
await db.collection('users').updateOne({ _id: USER }, {
  $set: { social: { platform: 'tiktok', id: 'abc', handle: 'kreator.mc', handleLower: 'kreator.mc', name: 'Kreator MC', followers: 1234, url: 'https://www.tiktok.com/@kreator.mc', verifiedVia: 'oauth' } },
  $unset: { pendingBio: '' },
});

// 5. Zgłoszenie
r = await req(user, 'POST', '/panel/zgloszenie', { about: 'Nagrywam SkyPvP codziennie <script>alert(1)</script>' });
assert.equal(r.status, 302);
const app = await db.collection('applications').findOne({ userId: USER });
assert.equal(app.status, 'pending');
const appTicket = await db.collection('tickets').findOne({ _id: app.ticketId });
assert.ok(appTicket);
// drugie zgłoszenie zablokowane
r = await req(user, 'POST', '/panel/zgloszenie', { about: 'x' });
assert.deepEqual(await flashOf(user), ['error', 'Twoje zgłoszenie czeka na rozpatrzenie.']);
// XSS jest escapowany w widoku rozmowy
const ticketHtml = await (await req(admin, 'GET', `/panel/rozmowa/${appTicket._id}`)).text();
assert.ok(ticketHtml.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), 'escapowanie');
assert.ok(!ticketHtml.includes('<script>alert(1)'), 'brak XSS');

// 6. Czat: wiadomość od twórcy i admina
r = await req(user, 'POST', `/api/rozmowa/${appTicket._id}/wiadomosci`, { content: 'Cześć, czekam na odpowiedź!' }, true);
assert.equal(r.status, 200);
r = await req(admin, 'POST', `/api/rozmowa/${appTicket._id}/wiadomosci`, { content: 'Hej, już sprawdzamy.' }, true);
const adminMsg = (await r.json()).message;
assert.equal(adminMsg.staff, true);
const list = await (await req(user, 'GET', `/api/rozmowa/${appTicket._id}/wiadomosci`, null, true)).json();
assert.equal(list.messages.filter((m) => !m.system).length, 2);
// obcy użytkownik nie widzi rozmowy
await db.collection('users').insertOne({ _id: '999', username: 'obcy', social: null });
const stranger = await session('999');
assert.equal((await req(stranger, 'GET', `/api/rozmowa/${appTicket._id}/wiadomosci`, null, true)).status, 404);

// 7. Admin akceptuje
r = await req(admin, 'POST', `/admin/zgloszenie/${app._id}/akceptuj`, {});
assert.equal(r.status, 302);
const creator = await db.collection('creators').findOne({ _id: 'kreator' });
assert.equal(creator.status, 'active');
assert.equal(creator.platform, 'tiktok');

// 8. Za mało głosów na wypłatę
r = await req(user, 'POST', '/panel/wyplata', {});
assert.deepEqual(await flashOf(user), ['error', 'Do wypłaty potrzebujesz minimum 30 głosów. Masz 0.']);

// 9. Plugin dodał 72 głosy
await db.collection('creators').updateOne({ _id: 'kreator' }, { $set: { votesTotal: 72, votesAvailable: 72 } });
for (let i = 0; i < 72; i++) {
  await db.collection('votes').insertOne({ voter: 'g' + i, voterName: 'G' + i, creator: 'kreator', ipHash: 'ip' + i, subnetHash: 'sn' + (i % 60), flags: [], createdAt: new Date(Date.now() - i * 3600e3) });
}
assert.equal((await req(user, 'GET', '/panel')).status, 200);

// 10. Wypłata: rezerwacja 72 głosów, stawka od 60 -> 72 * 1.15 = 82.80 zł / floor(72*1.9)=136 wPLN
r = await req(user, 'POST', '/panel/wyplata', {});
assert.equal(r.status, 302);
let payout = await db.collection('payouts').findOne({ creator: 'kreator' });
assert.equal(payout.votes, 72);
assert.equal(payout.quoteZl, 82.8);
assert.equal(payout.quoteWpln, 136);
let c2 = await db.collection('creators').findOne({ _id: 'kreator' });
assert.equal(c2.votesAvailable, 0);
assert.equal(c2.votesReserved, 72);
// druga wypłata zablokowana
await db.collection('creators').updateOne({ _id: 'kreator' }, { $inc: { votesTotal: 40, votesAvailable: 40 } });
await req(user, 'POST', '/panel/wyplata', {});
assert.deepEqual(await flashOf(user), ['error', 'Masz już otwartą wypłatę. Poczekaj, aż administracja ją zamknie.']);

// admin nie może oznaczyć jako wypłacone przed wyborem waluty
r = await req(admin, 'POST', `/admin/wyplata/${payout._id}/wyplacono`, {}, true);
assert.equal(r.status, 400);

// zł bez potwierdzenia pełnoletności -> błąd
r = await req(user, 'POST', `/panel/wyplata/${payout._id}/waluta`, { currency: 'zl' });
assert.deepEqual(await flashOf(user), ['error', 'Przy wypłacie w złotówkach potwierdź, że jesteś pełnoletni albo masz zgodę rodzica.']);
// inny użytkownik nie wybierze waluty za twórcę
r = await req(stranger, 'POST', `/panel/wyplata/${payout._id}/waluta`, { currency: 'wpln' }, true);
assert.equal(r.status, 400);
r = await req(user, 'POST', `/panel/wyplata/${payout._id}/waluta`, { currency: 'zl', adult: 'on' });
payout = await db.collection('payouts').findOne({ _id: payout._id });
assert.equal(payout.status, 'pending');
assert.equal(payout.amount, 82.8);

// zamknięcie rozmowy przed decyzją zablokowane
r = await req(admin, 'POST', `/admin/rozmowa/${payout.ticketId}/zamknij`, {}, true);
assert.equal(r.status, 400);

// 11. Admin: wypłacono
r = await req(admin, 'POST', `/admin/wyplata/${payout._id}/wyplacono`, { notatka: 'przelew 16.12' });
c2 = await db.collection('creators').findOne({ _id: 'kreator' });
assert.equal(c2.votesReserved, 0);
assert.equal(c2.votesPaid, 72);
assert.equal(c2.votesAvailable, 40);
assert.equal(c2.openPayoutId, null);
// podwójne kliknięcie nic nie psuje
r = await req(admin, 'POST', `/admin/wyplata/${payout._id}/wyplacono`, {}, true);
assert.equal(r.status, 400);
c2 = await db.collection('creators').findOne({ _id: 'kreator' });
assert.equal(c2.votesPaid, 72);

// 12. Druga wypłata (40) i odrzucenie -> głosy wracają
await req(user, 'POST', '/panel/wyplata', {});
const p2 = await db.collection('payouts').findOne({ creator: 'kreator', status: 'awaiting_currency' });
assert.equal(p2.votes, 40);
await req(admin, 'POST', `/admin/wyplata/${p2._id}/odrzuc`, { powod: 'test' });
c2 = await db.collection('creators').findOne({ _id: 'kreator' });
assert.equal(c2.votesAvailable, 40);
assert.equal(c2.votesReserved, 0);
r = await req(admin, 'POST', `/admin/rozmowa/${p2.ticketId}/zamknij`, {});
assert.equal((await db.collection('tickets').findOne({ _id: p2.ticketId })).status, 'closed');
// pisanie w zamkniętej rozmowie zablokowane
r = await req(user, 'POST', `/api/rozmowa/${p2.ticketId}/wiadomosci`, { content: 'hej' }, true);
assert.equal(r.status, 400);

// 13. Admin: głosy, unieważnianie, reset (z potwierdzeniem)
await db.collection('players').insertOne({ _id: 'g5', name: 'G5', votedFor: 'kreator', playtime: 4000 });
await req(admin, 'POST', '/admin/gracz/uniewaznij', { gracz: 'g5', blokuj: 'on' });
assert.equal(await db.collection('votes').countDocuments({ voter: 'g5' }), 0);
assert.equal((await db.collection('players').findOne({ _id: 'g5' })).voteBlocked, true);
c2 = await db.collection('creators').findOne({ _id: 'kreator' });
assert.equal(c2.votesAvailable, 39);
await req(admin, 'POST', '/admin/tworca/kreator/glosy', { akcja: 'usun', ilosc: '30' });
assert.equal((await db.collection('creators').findOne({ _id: 'kreator' })).votesAvailable, 9);
await req(admin, 'POST', '/admin/tworca/kreator/reset', { potwierdz: 'zle' });
assert.equal((await db.collection('creators').findOne({ _id: 'kreator' })).votesAvailable, 9, 'reset bez potwierdzenia nie działa');
await req(admin, 'POST', '/admin/tworca/kreator/reset', { potwierdz: 'kreator' });
assert.equal((await db.collection('creators').findOne({ _id: 'kreator' })).votesTotal, 0);
for (const p of ['/admin/tworca/kreator', '/admin/szukaj?q=kre', '/admin?tab=tworcy', '/admin?tab=alerty', '/admin?tab=wyplaty', '/admin?tab=zgloszenia', '/', '/panel', `/panel/rozmowa/${payout.ticketId}`]) {
  assert.equal((await req(admin, 'GET', p)).status, 200, p);
}
assert.ok((await db.collection('audit').countDocuments()) >= 6);

// 14. Zdarzenie z pluginu przetwarza worker (kamień milowy)
await db.collection('creators').updateOne({ _id: 'kreator' }, { $set: { votesTotal: 50 } });
await db.collection('events').insertOne({ type: 'vote', processed: false, createdAt: new Date(), data: { voter: 'x', voterName: 'X', creator: 'kreator', creatorName: 'Kreator', votesTotal: 50, flags: [] } });
await new Promise((res) => setTimeout(res, 4500));
assert.equal((await db.collection('events').findOne({ type: 'vote' })).processed, true);
assert.deepEqual((await db.collection('creators').findOne({ _id: 'kreator' })).milestones, [50]);

console.log('✅ Wszystkie testy przeszły');
await client.close();
