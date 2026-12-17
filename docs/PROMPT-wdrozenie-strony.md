# Prompt dla AI: wdrożenie strony tworca.hussmc.pl

Skopiuj całość poniżej i wklej jako zadanie dla asystenta AI, który ma dostęp do Twojego serwera VPS
(np. Claude Code / Cursor na SSH, albo panel z terminalem). Załącz mu folder `web/` z paczki
oraz plik `INSTALACJA.md`.

---

## KONTEKST

Jesteś asystentem DevOps. Masz wdrożyć na VPS (Linux, Ubuntu/Debian) gotową aplikację webową Node.js
z folderu `web/`. To panel „Programu Twórców” serwera Minecraft HussMC. Ma działać pod adresem
**https://tworca.hussmc.pl**. Kod jest skończony — **nie przepisuj go i nie zmieniaj logiki**.
Twoim zadaniem jest tylko: zainstalować zależności, skonfigurować środowisko, podłączyć bazę,
postawić reverse proxy z SSL i uruchomić jako usługę systemd. Czytaj dołączony `INSTALACJA.md` —
sekcje 1–3 opisują dokładnie konfigurację; ten prompt jest skróconą listą kroków.

### Architektura (ważne)
- Aplikacja to serwer Express (`src/server.js`), nasłuchuje **tylko na 127.0.0.1:3080** — na świat wychodzi przez nginx.
- Używa **MongoDB**, która jest **współdzielona z pluginem Velocity** działającym na serwerze Minecraft.
  - Jeśli Mongo działa na tym samym VPS co strona: użyj `mongodb://127.0.0.1:27017` i bazy `tworcy`.
  - Jeśli plugin łączy się z tą Mongo z innej maszyny: baza i nazwa (`MONGO_DB`) MUSZĄ być identyczne po obu stronach.
  - **Nigdy nie wystawiaj portu 27017 na świat.** Jeśli trzeba połączenie zdalne — włącz auth i firewalla / sieć prywatną.
- Node.js **20+** (zalecany 22 LTS).

### Czego NIE wolno Ci zrobić
- Nie commituj ani nie pokazuj publicznie pliku `.env` (zawiera sekrety).
- Nie zmieniaj kodu w `src/`, `views/`, `public/` — chyba że wskażę konkretny błąd.
- Nie wymyślaj kluczy API, ID aplikacji ani tokenów. Wartości, których nie znasz, **masz poprosić ode mnie** (patrz niżej).
- Nie uruchamiaj `test/e2e.mjs` na produkcji — on czyści bazę.

---

## KROKI

### 1. Przygotowanie
```bash
sudo mkdir -p /opt/tworcy-web
# wgraj tu zawartość folderu web/ (scp/rsync/git)
cd /opt/tworcy-web
node -v   # musi być >= 20
npm ci --omit=dev
```

### 2. MongoDB
Sprawdź, czy Mongo działa (`systemctl status mongod` albo kontener). Jeśli nie ma — zainstaluj MongoDB 6/7/8
według oficjalnej instrukcji dla danego systemu i upewnij się, że `bindIp` to `127.0.0.1`.
Zapamiętaj URI i nazwę bazy — muszą być **te same co w configu pluginu** (`plugins/hussmc-tworca/config.yml`).

### 3. Plik .env
```bash
cp .env.example .env
```
Wygeneruj sekret sesji i wstaw go do `.env` jako `SESSION_SECRET`:
```bash
openssl rand -hex 32
```
Ustaw `BASE_URL=https://tworca.hussmc.pl`, `PORT=3080`, `MONGO_URI`, `MONGO_DB`.
Pozostałe wartości (Discord/TikTok/Google/webhooki) — **poproś ode mnie**, patrz sekcja „CZEGO POTRZEBUJESZ ODE MNIE”.
Dopóki ich nie mam, zostaw puste — strona wystanie, a logowania social i bot po prostu będą wyłączone.

### 4. Usługa systemd
Utwórz `/etc/systemd/system/tworcy-web.service` (treść w `INSTALACJA.md`, sekcja 3), potem:
```bash
sudo systemctl daemon-reload
sudo systemctl enable --now tworcy-web
journalctl -u tworcy-web -f    # sprawdź, czy wystała: "[http] Strona działa..."
```

### 5. DNS + nginx + SSL
1. Dodaj rekord DNS: `A  tworca  →  <IP VPS>`. Poczekaj, aż się rozpropaguje (`dig tworca.hussmc.pl`).
2. Utwórz konfig nginx `/etc/nginx/sites-available/tworca.hussmc.pl` (treść w `INSTALACJA.md`, sekcja 3),
   zrób symlink do `sites-enabled`, `sudo nginx -t`, `sudo systemctl reload nginx`.
3. Wystaw SSL:
```bash
sudo certbot --nginx -d tworca.hussmc.pl
```

### 6. Weryfikacja
- `curl -I https://tworca.hussmc.pl` → `200`.
- Otwórz stronę w przeglądarce: ma się załadować kolorowa strona główna w stylu hussmc.pl.
- Kliknij „Zaloguj przez Discorda” — zadziała dopiero po uzupełnieniu danych Discord (sekcja niżej).
- W logach (`journalctl -u tworcy-web`) nie ma błędów połączenia z Mongo.

---

## CZEGO POTRZEBUJESZ ODE MNIE (zapytaj, zanim uzupełnisz .env)

Tych wartości nie da się wygenerować samemu — pochodzą z paneli zewnętrznych. Poproś mnie o nie
albo przeprowadź mnie przez ich zdobycie (instrukcja krok po kroku jest w `INSTALACJA.md`, sekcja 3):

1. **Discord (logowanie + bot)** — z https://discord.com/developers/applications:
   `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, `DISCORD_BOT_TOKEN`, `DISCORD_GUILD_ID`,
   `DISCORD_ADMIN_ROLE_IDS`, `DISCORD_ADMIN_USER_IDS`,
   `DISCORD_APPLICATIONS_CATEGORY_ID`, `DISCORD_PAYOUTS_CATEGORY_ID`.
   - Redirect w OAuth2: `https://tworca.hussmc.pl/auth/discord/callback`.
   - W zakładce Bot włącz **Message Content Intent**.
   - Bot potrzebuje uprawnień: Manage Channels, Manage Webhooks, Manage Roles, View/Send/Read/Embed/Attach.
2. **Webhooki Discord** (dwa kanały): `WEBHOOK_PUBLIC`, `WEBHOOK_ADMIN`.
3. **TikTok Login Kit** — `TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET` (redirect `/auth/tiktok/callback`).
   Uwaga: aplikacja TikTok wymaga zatwierdzenia (kilka dni). Do tego czasu działa weryfikacja kodem w bio.
4. **Google/YouTube** — `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `YOUTUBE_API_KEY`
   (redirect `/auth/youtube/callback`, włączone YouTube Data API v3).

Po każdej zmianie `.env`: `sudo systemctl restart tworcy-web`.

Jeśli którejś wartości jeszcze nie mam — zostaw pustą i powiedz mi, co dokładnie przestanie działać
(np. „bez TIKTOK_* przycisk logowania TikTokiem się nie pokaże, ale weryfikacja kodem w bio działa”).

---

## PO WDROŻENIU — ustawienia do dostrojenia (plik settings.json)
Progi stawek wypłat, minimum głosów, kamienie milowe i częstotliwość sprawdzania live są w `settings.json`.
Po zmianie zrestartuj usługę. Nie ruszaj, jeśli nie proszę.

## BEZPIECZEŃSTWO — potwierdź, że zrobione
- [ ] `.env` ma uprawnienia `chmod 600` i nie jest w żadnym repo gita.
- [ ] Port MongoDB (27017) nie jest otwarty na świat (`ss -tlnp | grep 27017` → tylko 127.0.0.1).
- [ ] Port 3080 nie jest otwarty na świat (tylko nginx go woła).
- [ ] SSL działa, HTTP przekierowuje na HTTPS.
- [ ] Usługa `tworcy-web` ma `Restart=always` i `enable` (wstanie po reboocie).

Na koniec napisz mi krótkie podsumowanie: co działa, czego brakuje (jakich kluczy) i co jeszcze mam zrobić ręcznie.
