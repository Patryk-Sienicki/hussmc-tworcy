# HussMC – Program Twórców

Dwie części, które korzystają z jednej bazy MongoDB:

| Część | Co robi |
|---|---|
| **plugin/** – plugin Velocity (`HussMC-Tworca.jar`) | `/tworca <nick>` z zabezpieczeniami, czas gry, łączenie konta (`/tworcapolacz <kod>`), `/admintworca` |
| **web/** – strona `tworca.hussmc.pl` (Node.js) | logowanie przez Discord, łączenie TikTok/YouTube, zgłoszenia, wypłaty, panel admina, bot Discord (kanały + synchronizacja rozmów), webhooki, wykrywanie live, ranking miesięczny |

```
Gracz w grze ──► plugin Velocity ──┐
                                   ├──► MongoDB ◄── strona tworca.hussmc.pl ──► Discord (bot + webhooki)
Twórca / admin w przeglądarce ─────┘
```

---

## 1. MongoDB

Wystarczy jedna instancja na VPS. **Nie wystawiaj portu 27017 do internetu** (`bindIp: 127.0.0.1`).
Jeśli proxy Velocity stoi na innej maszynie niż strona, włącz uwierzytelnianie w MongoDB i użyj
adresu w stylu `mongodb://tworcy:HASLO@IP:27017/tworcy?authSource=admin` (najlepiej przez sieć prywatną albo VPN).

---

## 2. Plugin Velocity

Wymagania: Velocity 3.4+ (działa też na 3.5 i 4.x), Java 17+.

1. Wrzuć `HussMC-Tworca.jar` do `plugins/` i uruchom proxy raz.
2. Uzupełnij `plugins/hussmc-tworca/config.yml`:
   - `mongodb.uri` i `mongodb.baza` – **te same** co w `.env` strony,
   - `serwery-logowania` – nazwy serwerów Waszego pluginu logowania (z `velocity.toml`).
     **To ważne przy non-premium:** na tych serwerach komendy są zablokowane, a czas gry i IP się nie liczą,
     więc nikt nie zagłosuje ani nie połączy konta jako ktoś inny przed `/login`.
3. `/admintworca reload` albo restart proxy.
4. Daj administracji uprawnienie `tworcy.admin` (np. LuckPerms na Velocity).

### Komendy

| Komenda | Kto | Opis |
|---|---|---|
| `/tworca <nick>` | gracz | głos na twórcę (potwierdzenie [TAK]/[NIE], raz na konto, nie da się zmienić) |
| `/tworca top` · `/tworca info <nick>` | gracz | ranking / informacje o twórcy |
| `/tworcapolacz <kod>` (alias `/tworcadiscord`) | gracz | łączy konto MC z kontem na stronie |
| `/admintworca info <nick>` | admin | dane twórcy i gracza |
| `/admintworca glosy <nick> dodaj\|usun\|ustaw <ilość>` | admin | korekta głosów do wypłaty |
| `/admintworca glosy <nick> lista [strona]` | admin | kto głosował |
| `/admintworca uniewaznij <gracz> [blokuj]` | admin | kasuje głos (gracz może zagłosować ponownie, chyba że `blokuj`) |
| `/admintworca blokuj\|odblokuj <gracz>` | admin | blokada głosowania |
| `/admintworca zawies\|odwies <nick>` | admin | wstrzymanie przyjmowania głosów |
| `/admintworca reset <nick>` | admin | zerowanie statystyk (trzeba wpisać 2× w ciągu 20 s) |
| `/admintworca usun <nick>` | admin | usunięcie twórcy (2× w ciągu 20 s) |
| `/admintworca rozlacz <gracz>` | admin | rozłącza MC od konta na stronie |
| `/admintworca reload` | admin | przeładowanie configu i wiadomości |

Wszystkie wiadomości są w `messages.yml` (MiniMessage).

### Zabezpieczenia głosowania
- jeden głos na konto (unikalny indeks w bazie, nicki bez rozróżniania wielkości liter),
- minimum 30 minut gry poza serwerami logowania (`minimalny-czas-gry-minuty`),
- jeden głos z jednego IP (`limit-glosow-na-ip`),
- blokada, jeśli głosujący **kiedykolwiek** grał z IP twórcy (`blokuj-ip-tworcy`),
- podsieć /24: domyślnie głos przechodzi, ale dostaje flagę „podsiec” widoczną w panelu admina (`blokuj-podsiec: true` blokuje),
- opcjonalne wykrywanie VPN (proxycheck.io),
- alert „nagły wzrost” na webhooku administracji (ustawiany w `web/settings.json`),
- adresy IP są zapisywane tylko jako hash SHA-256 z solą, nigdy jawnie.

---

## 3. Strona tworca.hussmc.pl

Wymagania: Node.js 20+ (zalecany 22 LTS), nginx, certyfikat SSL (certbot).

```bash
cd /opt/tworcy-web            # wgraj tu zawartość folderu web/
npm ci --omit=dev
cp .env.example .env && nano .env
node src/server.js            # test; potem uruchom jako usługę (niżej)
```

### Usługa systemd – `/etc/systemd/system/tworcy-web.service`
```ini
[Unit]
Description=HussMC Tworcy (tworca.hussmc.pl)
After=network.target mongod.service

[Service]
WorkingDirectory=/opt/tworcy-web
ExecStart=/usr/bin/node src/server.js
Restart=always
User=www-data
Environment=NODE_ENV=production

[Install]
WantedBy=multi-user.target
```
`systemctl enable --now tworcy-web` · logi: `journalctl -u tworcy-web -f`

### nginx – `/etc/nginx/sites-available/tworca.hussmc.pl`
```nginx
server {
    server_name tworca.hussmc.pl;
    location / {
        proxy_pass http://127.0.0.1:3080;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
    listen 80;
}
```
Potem: rekord DNS `A tworca → IP VPS`, `ln -s` do `sites-enabled`, `certbot --nginx -d tworca.hussmc.pl`.
Strona nasłuchuje tylko na 127.0.0.1, więc jest dostępna wyłącznie przez nginx.

### Discord (logowanie + bot)
1. https://discord.com/developers/applications → **New Application**.
2. **OAuth2** → Redirects: `https://tworca.hussmc.pl/auth/discord/callback`. Skopiuj Client ID i Client Secret do `.env`.
3. **Bot** → Reset Token → `DISCORD_BOT_TOKEN`. Włącz **Message Content Intent** (bez tego bot nie przeniesie wiadomości z kanału na stronę).
4. Zaproś bota: OAuth2 → URL Generator → scopes `bot` + `applications.commands`, uprawnienia: View Channels, Send Messages, Read Message History, Embed Links, Attach Files, **Manage Channels**, **Manage Webhooks**, **Manage Roles** (do uprawnień kanałów).
5. Utwórz dwie kategorie (np. „Zgłoszenia twórców” i „Wypłaty twórców”), skopiuj ich ID do `.env`. Rola bota musi być wyżej niż role administracji.
6. `DISCORD_ADMIN_ROLE_IDS` – role, które widzą kanały i mają panel admina; `DISCORD_ADMIN_USER_IDS` – dodatkowo konkretne osoby.

Przy zgłoszeniu lub wypłacie bot zakłada prywatny kanał (twórca + administracja) z przyciskami
**Akceptuj / Odrzuć / Wypłacono / Zamknij**. To, co napiszecie w kanale, pojawia się na stronie, a wiadomości ze strony trafiają do kanału (przez webhook kanału, z nazwą i avatarem autora).
Na Discordzie działa też `/tworcawyplac`.

### Webhooki
Utwórz dwa webhooki (Ustawienia kanału → Integracje): publiczny (np. #twórcy – live, kamienie milowe, nowi twórcy, ranking miesiąca) i administracji (głosy, zgłoszenia, wypłaty, alerty, akcje adminów). Wklej je do `WEBHOOK_PUBLIC` i `WEBHOOK_ADMIN`. Pojedyncze powiadomienia wyłączysz w `settings.json` → `webhookEvents`.

### TikTok (logowanie TikTokiem)
1. https://developers.tiktok.com → Manage apps → utwórz aplikację, dodaj produkt **Login Kit** (Web).
2. Redirect URI: `https://tworca.hussmc.pl/auth/tiktok/callback`, zakresy: `user.info.basic`, `user.info.profile`, `user.info.stats`.
3. Wyślij aplikację do zatwierdzenia (zwykle kilka dni). Client key i secret wpisz do `.env`.

### YouTube (logowanie Google)
1. https://console.cloud.google.com → nowy projekt → włącz **YouTube Data API v3**.
2. OAuth consent screen (External), zakres `youtube.readonly`. Do czasu weryfikacji przez Google użytkownicy zobaczą ostrzeżenie „niezweryfikowana aplikacja” (limit 100 osób).
3. Credentials → OAuth client ID (Web): redirect `https://tworca.hussmc.pl/auth/youtube/callback` → `GOOGLE_CLIENT_ID/SECRET`.
4. Credentials → API key → `YOUTUBE_API_KEY` (wykrywanie live i weryfikacja przez opis kanału).

**Dopóki TikTok/Google nie zatwierdzą aplikacji**, działa weryfikacja zapasowa (`SOCIAL_BIO_FALLBACK=true`): twórca dostaje kod `HUSS-XXXXXX`, wkleja go do bio/opisu kanału i klika „Sprawdź”. Przyciski logowania pojawią się same, gdy uzupełnisz klucze w `.env`.

### settings.json
Progi stawek, minimum wypłaty, kamienie milowe, próg alertu i częstotliwość sprawdzania live. Po zmianie zrestartuj stronę.

```json
"tiers": [
  { "from": 30,  "zl": 1.00, "wpln": 1.67 },
  { "from": 60,  "zl": 1.15, "wpln": 1.90 },
  { "from": 100, "zl": 1.30, "wpln": 2.20 }
]
```
Stawka zależy od liczby głosów w jednej wypłacie (bierze się najwyższy próg ≤ liczba głosów). wPLN zaokrąglane w dół.

---

## 4. Jak przebiega wypłata
1. Twórca klika „Wypłać” na stronie (albo `/tworcawyplac` na Discordzie) → **wszystkie** dostępne głosy zostają zarezerwowane, powstaje rozmowa i kanał.
2. Twórca wybiera zł albo wPLN. Przy zł musi zaznaczyć „jestem pełnoletni / mam zgodę rodzica”.
3. Admin przelewa pieniądze albo nadaje wPLN ręcznie i klika **Wypłacono** → głosy przechodzą do „wypłacone” na stałe, nie da się ich wypłacić drugi raz.
   **Odrzuć** → głosy wracają do puli.
4. Jedna otwarta wypłata naraz. Rozmowy wypłaty nie da się zamknąć bez decyzji.

## 5. Wykrywanie live
- **YouTube:** kanał RSS + `videos.list` (1 jednostka limitu API na sprawdzenie, przy 3 min i 20 twórcach to ok. 9600 z 10 000 dziennie; przy większej liczbie twórców zwiększ `checkEveryMinutes`).
- **TikTok:** nieoficjalny endpoint strony TikTok (bez klucza). Działa automatycznie, ale może przestać działać po zmianach po stronie TikToka. Wtedy błędy lądują tylko w logu, a reszta systemu działa dalej.

---

## 6. Baza danych (wspólny schemat)
| Kolekcja | Zawartość |
|---|---|
| `players` | `_id` = nick małymi literami, `playtime` (s), `ipHashes`, `subnetHashes`, `votedFor`, `voteBlocked`, `userId` |
| `users` | `_id` = Discord ID, `mc`, `mcName`, `social` (platforma), `pendingBio` |
| `creators` | `_id` = nick małymi literami, `status`, `votesTotal/Available/Reserved/Paid`, `openPayoutId`, `live`, `milestones` |
| `votes` | pojedyncze głosy (`voter` unikalny, `creator`, `ipHash`, `subnetHash`, `flags`) |
| `link_codes` | kody łączenia (same znikają po 5 min) |
| `payouts`, `applications`, `tickets`, `messages` | wypłaty, zgłoszenia, rozmowy |
| `events` | kolejka zdarzeń z pluginu → strona (webhooki, kamienie milowe, alerty) |
| `audit`, `alerts`, `meta`, `sessions` | historia akcji, alerty, sól IP, sesje |

## 7. Do zrobienia po Waszej stronie
- **Polityka prywatności hussmc.pl:** dopiszcie, że program twórców przetwarza ID i nazwę Discord, nick MC, dane publicznego profilu TikTok/YouTube oraz hashe adresów IP (ochrona przed oszustwami). Wymaga tego też TikTok i Google przy weryfikacji aplikacji.
- **Regulamin programu:** zasady wypłat, utrata głosów za oszustwa, zgoda rodzica przy wypłatach w zł.

## 8. Testy (dla programisty)
- Plugin: `gradle test -Pmongo` (wymaga mongod na 127.0.0.1:27017).
- Budowanie pluginu: `gradle build` → `plugin/build/libs/HussMC-Tworca.jar` (ProGuard obfuskuje własny kod; biblioteki i klasa główna zostają nietknięte). Nieobfuskowany jar to `*-all.jar`.
- Strona: uruchom stronę z testowym `.env`, potem `node test/e2e.mjs` (**czyści bazę z `.env`, nie odpalaj na produkcji**).
