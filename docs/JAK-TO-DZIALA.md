# HussMC – Program Twórców: jak to działa i jak jest zrobione

Ten dokument tłumaczy całość „od środka”: z czego się składa, jak płyną dane, co robi każdy plik
i dlaczego zostało to tak zrobione. Czyta się go razem z `INSTALACJA.md` (instrukcja wdrożenia) i
`PROMPT-wdrozenie-strony.md` (gotowe zadanie dla AI stawiającego serwer).

Spis treści:
1. Obraz całości
2. Wspólna baza danych (serce systemu)
3. Plugin Velocity — plik po pliku
4. Strona (Node.js) — plik po pliku
5. Najważniejsze przepływy krok po kroku
6. Bezpieczeństwo i decyzje projektowe
7. Słowniczek

---

## 1. Obraz całości

System ma **dwie aplikacje**, które nie rozmawiają ze sobą bezpośrednio — komunikują się przez
**jedną bazę MongoDB**. To celowe: proxy Minecraft i strona WWW mogą działać niezależnie, a nawet na
różnych maszynach, i żadna nie musi znać adresu drugiej.

```
  ┌─────────────────────────┐          ┌──────────────────────────────────────┐
  │  Serwer Minecraft        │          │  tworca.hussmc.pl  (Node.js/Express)  │
  │  (proxy Velocity)        │          │                                        │
  │                          │          │  • logowanie Discord / TikTok / YT     │
  │  plugin HussMC-Tworca    │          │  • panel twórcy, panel admina          │
  │  • /tworca <nick>        │          │  • wypłaty, zgłoszenia, rozmowy        │
  │  • /tworcapolacz <kod>   │          │  • bot Discord (kanały + synchronizacja)│
  │  • /admintworca          │          │  • webhooki, wykrywanie live, ranking  │
  └───────────┬─────────────┘          └───────────────────┬────────────────────┘
              │  zapisuje głosy, czas gry,                  │ czyta/pisze te same dane,
              │  historię IP, zdarzenia                     │ przetwarza "events", wysyła webhooki
              ▼                                             ▼
        ┌──────────────────────────────  MongoDB  ──────────────────────────────┐
        │  players · users · creators · votes · payouts · applications ·        │
        │  tickets · messages · link_codes · events · audit · alerts · meta     │
        └───────────────────────────────────────────────────────────────────────┘
```

**Podział obowiązków:**
- **Plugin** zna grę. Liczy głosy z twardymi zabezpieczeniami (bo tylko on widzi IP i czas gry gracza),
  mierzy czas gry, obsługuje komendy w grze i zapisuje „surowe” dane do bazy.
- **Strona** zna ludzi i pieniądze. Loguje twórców, łączy ich konta społecznościowe, prowadzi zgłoszenia,
  wypłaty i rozmowy, wysyła powiadomienia na Discord i wykrywa transmisje live.

Żadnego wspólnego API, żadnego „webhooka z pluginu do strony”. Gdy plugin chce, żeby strona coś zrobiła
(np. wysłała powiadomienie o nowym głosie), **wrzuca rekord do kolekcji `events`**, a strona co kilka sekund
ją odpytuje i przetwarza. To najprostszy możliwy most i nie wymaga, żeby obie aplikacje były naraz online.

---

## 2. Wspólna baza danych (serce systemu)

Cała koordynacja opiera się na kształcie dokumentów. Najważniejsze kolekcje:

| Kolekcja | Klucz `_id` | Co trzyma | Kto zapisuje |
|---|---|---|---|
| `players` | nick małymi literami | `playtime` (sekundy), `ipHashes[]`, `subnetHashes[]`, `votedFor`, `voteBlocked`, `userId` | plugin (głównie) |
| `users` | Discord ID | `username`, `mc`, `mcName`, `social{}`, `pendingBio` | strona |
| `creators` | nick małymi literami | `status`, `votesTotal/Available/Reserved/Paid`, `live{}`, `milestones[]`, `openPayoutId` | oboje |
| `votes` | auto | jeden głos: `voter` (unikat!), `creator`, `ipHash`, `subnetHash`, `flags[]` | plugin |
| `payouts` | auto | wypłata: `votes`, `currency`, `amount`, `status`, `ticketId` | strona |
| `applications` | auto | zgłoszenie twórcy | strona |
| `tickets` / `messages` | auto | rozmowa i jej wiadomości | strona + bot |
| `link_codes` | 6-cyfrowy kod | kod łączenia konta (**sam znika po 5 min** — indeks TTL) | strona tworzy, plugin kasuje |
| `events` | auto | kolejka zdarzeń plugin → strona | plugin pisze, strona oznacza `processed` |
| `audit` / `alerts` | auto | historia akcji admina / alerty o oszustwach | oboje |
| `meta` | nazwa | sól do hashowania IP, znacznik rankingu | oboje |

**Dwie sztuczki, na których stoi spójność:**

1. **Nick jako `_id`, zawsze małymi literami.** Dzięki temu `Steve` i `steve` to ten sam rekord — nie da się
   zagłosować dwa razy, grając raz wielką, raz małą literą. Przy serwerze non-premium (bez logowania Mojang)
   to podstawowa tożsamość gracza.

2. **Unikalny indeks na `votes.voter`.** Baza *fizycznie* nie pozwoli wstawić drugiego głosu od tego samego
   gracza — nawet gdyby dwa kliknięcia przyszły w tej samej milisekundzie. To nie jest „sprawdzamy, czy już
   głosował” w kodzie (co ma wyścigi), tylko gwarancja po stronie bazy.

Liczniki głosów twórcy są rozbite na cztery pola, bo głos wędruje przez etapy:
`votesAvailable` (można wypłacić) → `votesReserved` (w trakcie wypłaty) → `votesPaid` (wypłacone).
`votesTotal` to suma historyczna. Dzięki temu rezerwacja przy wypłacie jest bezpieczna i nie da się
wypłacić tych samych głosów dwa razy (szczegóły w rozdziale 5).

---

## 3. Plugin Velocity — plik po pliku

Napisany w Javie 21 (kompilowany na bajtkod 17, żeby działał na szerszym zakresie serwerów), na API Velocity.
Wszystko ląduje w jednym `.jar` przez shadow + relokację bibliotek, a na koniec ProGuard zaciemnia własny kod.

```
pl/tworcy/
├── Tworcy.java              ← klasa główna (punkt wejścia, wątki, rejestracja komend i zdarzeń)
├── config/
│   ├── YamlFile.java        ← własny, mini-czytnik YAML z wartościami domyślnymi
│   ├── PluginConfig.java    ← sczytana, typowana konfiguracja
│   └── Messages.java        ← wiadomości w MiniMessage (kolorki, klikalne przyciski)
├── db/
│   └── Database.java        ← połączenie z Mongo, indeksy, sól IP, zapis zdarzeń i audytu
├── service/
│   ├── PlayerTracker.java   ← liczenie czasu gry i zapis historii IP
│   ├── VoteService.java     ← CAŁA logika głosowania i łączenia kont (najważniejszy plik)
│   ├── AdminService.java    ← operacje /admintworca (reset, korekta głosów, blokady…)
│   └── VpnChecker.java      ← odpytanie proxycheck.io o VPN
├── command/
│   ├── TworcaCommand.java   ← /tworca <nick> | top | info | potwierdz | anuluj
│   ├── PolaczCommand.java   ← /tworcapolacz <kod> (łączenie z kontem na stronie)
│   └── AdminCommand.java    ← /admintworca …
└── util/
    ├── IpUtil.java          ← hashowanie IP i podsieci (SHA-256 z solą)
    └── Docs.java            ← bezpieczne czytanie liczb z dokumentów Mongo
```

### `Tworcy.java` — klasa główna
To tu Velocity wstrzykuje `ProxyServer`, logger i katalog danych. Na starcie (`onInit`): wczytuje configi,
łączy się z Mongo, buduje indeksy, pobiera sól IP, rejestruje trzy komendy i dwa cykliczne zadania
(co minutę dolicza czas gry, co 30 s odświeża listę twórców do podpowiedzi w tab-complete).

Kluczowa decyzja: **dwa osobne pule wątków**.
- `voteExecutor` — **jednowątkowy**. Każdy głos, każda korekta głosów i łączenie kont idą tędy, jeden po drugim.
  To dodatkowa warstwa ochrony przed wyścigami (obok unikalnego indeksu w bazie).
- `asyncExecutor` — dwa wątki na odczyty i lżejsze rzeczy (statystyki, zapis IP po wejściu).

Dlaczego w ogóle wątki? Bo wywołania do Mongo blokują, a **nigdy nie wolno blokować głównego wątku proxy** —
inaczej cały serwer by się zacinał przy każdym zapytaniu do bazy. Metody `vote()` i `async()` opakowują
zadania w try/catch, żeby błąd bazy nie wywalił wątku.

### `config/YamlFile.java` + `PluginConfig.java` + `Messages.java`
`YamlFile` to świadomie malutki czytnik YAML (na SnakeYAML w trybie „safe”): czyta plik użytkownika, a gdy
czegoś brakuje — bierze wartość z domyślnego pliku zaszytego w jarze. Dzięki temu dodanie nowej opcji w
nowej wersji nie psuje istniejących configów. `PluginConfig` przekłada to na jedno, typowane, niezmienne
pole (np. `minPlaytimeMinutes`, `votesPerIp`). `Messages` renderuje teksty z `messages.yml` w formacie
**MiniMessage** — stąd kolory, gradienty i klikalne `[TAK]/[NIE]` w czacie gry. Wszystkie teksty są w configu,
więc da się je zmienić bez rekompilacji.

### `service/PlayerTracker.java`
Dwie rzeczy: (1) co minutę dolicza 60 s czasu gry każdemu, kto **nie stoi na serwerze logowania**
(lista w configu); (2) gdy gracz pierwszy raz trafi na „normalny” serwer (czyli po zalogowaniu), zapisuje
jego hash IP do historii. To „po zalogowaniu” jest ważne przy non-premium — zanim gracz się zaloguje,
mógłby wejść na cudzy nick, więc jego czas i IP nie mogą się wtedy liczyć.

### `service/VoteService.java` — najważniejszy plik
Tu jest cała logika oddania głosu. Oddanie przebiega w dwóch fazach:
- **`precheck()`** — tanie sprawdzenia przed pokazaniem potwierdzenia: czy twórca istnieje i jest aktywny,
  czy gracz nie głosuje na siebie, czy już nie głosował, czy nie jest zablokowany, czy ma wymagane 30 min gry.
- **`vote()`** — pełne sprawdzenie i zapis, w kolejności od najtańszego do najdroższego:
  1. limit głosów na IP (`ipHash`),
  2. limit na podsieć /24 (domyślnie przepuszcza, ale **dodaje flagę** „podsiec”, żeby admin widział),
  3. **IP twórcy** — porównuje *całą historię* IP głosującego z historią IP twórcy (łapie alty, które kiedyś
     grały z adresu twórcy),
  4. VPN (proxycheck.io, opcjonalnie),
  5. zapis głosu — i to wstawienie do `votes` jest tym, co uderza w unikalny indeks `voter`; jeśli dwa głosy
     ścigają się o ten sam rekord, drugi dostaje `DUPLICATE_KEY` i zwracamy „już głosowałeś”.

Po zapisie plugin inkrementuje liczniki twórcy i **wrzuca rekord do `events`** (`type: "vote"`), żeby strona
mogła wysłać webhook, policzyć kamień milowy i wykryć nagły wzrost głosów. Tu też jest `link()` — obsługa
kodu z `/tworcapolacz`: sprawdza kod (ważny 5 min), pilnuje relacji 1:1 między kontem MC a kontem na stronie
i kasuje zużyty kod.

### `service/AdminService.java`
Operacje `/admintworca`: `info`, korekta głosów (`dodaj/usun/ustaw` — z arytmetyką po stronie Mongo, żeby nie
zejść poniżej zera), lista głosujących, unieważnianie głosu (z opcją blokady), zawieszanie/odwieszanie, reset,
usuwanie twórcy, rozłączanie kont. Każda akcja ląduje w `audit` i jako `event` (żeby admin na Discordzie też
to zobaczył). Te same operacje ma panel admina na stronie — logika jest po obu stronach, bo admin może siedzieć
raz w grze, raz w przeglądarce.

### `command/*`
Cienka warstwa: parsują argumenty, wołają serwisy na właściwym wątku i renderują odpowiedź z `Messages`.
`TworcaCommand` trzyma też „oczekujące potwierdzenia” (klik `[TAK]` → `/tworca potwierdz`) z czasem ważności,
i tab-complete podpowiadający tylko aktywnych twórców. `AdminCommand` wymaga dwukrotnego wpisania `reset`/`usun`
w 20 s (zabezpieczenie przed pomyłką), bo to akcje nieodwracalne.

### `util/IpUtil.java`
**Adresy IP nigdy nie trafiają do bazy jawnie.** Zawsze jako SHA-256 z sekretną solą (sól generowana raz i
trzymana w `meta`). To i prywatność, i zgodność z RODO — w bazie leży hash, z którego nie da się odczytać
adresu, a i tak wystarcza do porównań „czy to samo IP”.

---

## 4. Strona (Node.js) — plik po pliku

Express 5 + EJS (szablony po stronie serwera, zero frameworka front-endowego), sesje w Mongo, sterownik
MongoDB, discord.js do bota. Lekko, szybko, łatwo utrzymać.

```
web/
├── settings.json            ← stawki, progi, kamienie milowe, częstotliwość live (edytowalne)
├── .env.example             ← wzór sekretów (klucze OAuth, tokeny)
├── src/
│   ├── server.js            ← montaż Express: sesje, nagłówki bezpieczeństwa, trasy, start usług
│   ├── config.js            ← wczytanie .env + settings.json w jeden obiekt
│   ├── db.js                ← połączenie z Mongo, definicje kolekcji, indeksy
│   ├── lib/
│   │   ├── http.js          ← „klej” Express: ładowanie usera, wymagania logowania, anty-CSRF, obsługa błędów
│   │   └── tiers.js         ← liczenie stawki wypłaty wg progów (jedyne miejsce z tą matematyką)
│   ├── services/            ← logika biznesowa (bez Express — czysto dane)
│   │   ├── users.js         ← konta Discord, sprawdzanie uprawnień admina
│   │   ├── social.js        ← łączenie/weryfikacja TikTok/YouTube (OAuth albo kod w bio)
│   │   ├── applications.js  ← zgłoszenia twórców i ich akceptacja
│   │   ├── creators.js      ← operacje admina na twórcach i głosach
│   │   ├── payouts.js       ← wypłaty: rezerwacja, wybór waluty, wypłacono/odrzuć
│   │   ├── tickets.js       ← rozmowy (wątki + wiadomości), most do bota
│   │   ├── bridge.js        ← „gniazdko”, do którego bot podpina swoje funkcje (albo puste, gdy bota brak)
│   │   ├── webhooks.js      ← kolejka webhooków Discord z obsługą limitów
│   │   ├── audit.js         ← zapis akcji admina + webhook
│   │   ├── events.js        ← pętla przetwarzająca kolejkę `events` z pluginu
│   │   ├── live.js          ← wykrywanie transmisji live (TikTok/YouTube)
│   │   └── ranking.js       ← comiesięczny ranking na webhooku
│   ├── social/
│   │   ├── tiktok.js        ← OAuth TikTok + zapasowa weryfikacja kodem w bio
│   │   └── youtube.js       ← OAuth Google/YouTube + weryfikacja opisem kanału
│   ├── routes/              ← warstwa HTTP (adresy URL → wywołania serwisów → render)
│   │   ├── public.js        ← strona główna (lista twórców, live, ranking)
│   │   ├── auth.js          ← logowanie Discord + podłączanie TikTok/YouTube
│   │   ├── panel.js         ← panel twórcy: kod MC, zgłoszenie, wypłata, czat
│   │   └── admin.js         ← panel administracji
│   └── bot/bot.js           ← bot Discord: kanały rozmów, przyciski, /tworcawyplac, synchronizacja
├── views/                   ← szablony EJS (HTML) w stylu hussmc.pl
└── public/                  ← CSS i jeden plik JS (kopiowanie, czat na żywo, wybór waluty)
```

### Warstwy — i dlaczego tak
Strona jest ułożona w trzy warstwy, które się nie mieszają:

1. **`routes/`** — tylko HTTP. Odbierają żądanie, sprawdzają uprawnienia, wołają serwis, renderują szablon.
   Żadnej logiki biznesowej.
2. **`services/`** — czysta logika na danych, bez pojęcia o Express. Dzięki temu dało się ją przetestować
   end-to-endem bez przeglądarki, i ta sama funkcja (np. `requestPayout`) działa tak samo, czy wywoła ją
   strona, czy bot Discord.
3. **`db.js`** — jedno miejsce, które zna kształt bazy.

### `lib/http.js` — „klej” i bezpieczeństwo
- `loadUser` — przy każdym żądaniu dociąga zalogowanego użytkownika i flagę admina do widoku.
- `requireUser` / `requireAdmin` — bramki dostępu.
- `sameOrigin` — **ochrona anty-CSRF**: każde żądanie zmieniające dane musi przyjść z naszej domeny.
- `action()` — opakowanie, które łapie błędy biznesowe (np. „za mało głosów”) i zamienia je w ładny komunikat
  albo odpowiedź JSON, zamiast wywalać stronę.

### `services/bridge.js` — klucz do „działa też bez bota”
To pusty obiekt z metodami, które nic nie robią. Gdy bot Discord wstanie, **podmienia** te metody na prawdziwe
(`registerBridge()` w `bot.js`). Jeśli tokenu bota nie ma — metody zostają puste i strona działa normalnie,
tyle że rozmowy są tylko na stronie. Dzięki temu bot jest opcjonalny i nie jest twardą zależnością.

### `services/events.js` — most z pluginu
Co 3 sekundy pobiera jedno nieprzetworzone zdarzenie z `events` (atomowo, przez `findOneAndUpdate` z
`processed: true`, żeby dwa procesy nie wzięły tego samego), i reaguje: `vote` → webhook o głosie, nabicie
kamienia milowego (`$addToSet` gwarantuje, że ogłosimy go raz), wykrycie nagłego wzrostu głosów; `link` →
powiadomienie o połączeniu konta; `admin` → log akcji z gry.

### `services/live.js`
- **YouTube**: kanał RSS (za darmo) + jedno zapytanie do API na najświeższych filmach — tanio pod kątem limitu.
- **TikTok**: nieoficjalny endpoint strony TikTok (bez klucza). Działa, ale może paść po zmianach TikToka —
  wtedy błąd ląduje tylko w logu, a reszta systemu działa dalej.

### Szablony `views/` i `public/`
EJS renderuje gotowy HTML na serwerze — szybciej się ładuje i lepiej wygląda w wyszukiwarce niż SPA.
Styl (`public/css/style.css`) jest ręcznie dopasowany do hussmc.pl: pastelowy gradient, zaokrąglone nagłówki
(Fredoka), białe karty z miękkim cieniem, przyciski „3D”, chmurki między sekcjami, ciemnofioletowa stopka.
Jedyny JS na froncie (`public/js/app.js`) robi trzy drobne rzeczy: kopiowanie komend, odpytywanie czatu co
3 s (rozmowy „na żywo”) i pokazywanie checkboxa pełnoletności przy wyborze złotówek.

---

## 5. Najważniejsze przepływy krok po kroku

### A. Gracz oddaje głos (`/tworca Nick`)
1. Komenda sprawdza, czy gracz nie stoi na serwerze logowania; jeśli ok → `precheck()`.
2. Jeśli wszystko gra, gracz dostaje klikalne **[TAK]/[NIE]** (zapobiega pomyłkom i późniejszym prośbom o zmianę).
3. `[TAK]` → `vote()`: warstwy zabezpieczeń (IP, podsieć, IP twórcy, VPN) → wstawienie do `votes` (unikat!) →
   inkrement liczników twórcy → rekord w `events`.
4. Strona (pętla `events`) wysyła webhook o głosie, ewentualnie ogłasza kamień milowy, a przy nagłym wzroście
   odkłada alert i woła administrację.

### B. Twórca dołącza (strona)
1. Loguje się przez Discorda (`routes/auth.js`).
2. **Łączy Minecraft**: panel generuje 6-cyfrowy kod do `link_codes`; gracz wpisuje `/tworcapolacz <kod>` w grze;
   plugin (`VoteService.link()`) wiąże konto MC z kontem Discord 1:1 i kasuje kod. Strona co kilka sekund pyta
   `/api/stan-polaczenia` i sama się odświeża, gdy wykryje połączenie.
3. **Łączy TikTok albo YouTube**: przez OAuth (pewna weryfikacja właściciela), a dopóki TikTok/Google nie
   zatwierdzą aplikacji — przez kod `HUSS-XXXX` wklejony w bio/opis kanału (`services/social.js`).
4. **Wysyła zgłoszenie** → powstaje `application` + rozmowa (`ticket`) + ewentualny prywatny kanał na Discordzie.
5. **Admin akceptuje** → powstaje `creator` ze statusem `active`, twórca pojawia się w tab-complete `/tworca`.

### C. Wypłata (najbardziej „pieniężny” przepływ — i najpilniej zabezpieczony)
1. Twórca klika „Wypłać” (albo `/tworcawyplac` na Discordzie). `requestPayout()` **atomowo rezerwuje wszystkie
   dostępne głosy**: `findOneAndUpdate` z warunkiem, że liczba głosów się nie zmieniła i nie ma otwartej wypłaty
   → przenosi je z `votesAvailable` do `votesReserved` i ustawia `openPayoutId`. Dwie wypłaty naraz są niemożliwe.
2. Powstaje `payout` (status `awaiting_currency`) i rozmowa z kanałem na Discordzie.
3. Twórca wybiera **zł** albo **wPLN**. Przy zł musi potwierdzić pełnoletność/zgodę rodzica (serwer jest dla
   młodszych graczy — to świadome zabezpieczenie).
4. Admin klika **Wypłacono** → `markPaid()` atomowo przenosi głosy z `votesReserved` do `votesPaid` i zeruje
   `openPayoutId`. Podwójne kliknięcie nic nie psuje (warunek `status: 'pending'` w zapytaniu).
   **Odrzuć** → głosy wracają do `votesAvailable`.

Cały czas działa zasada: głos raz wypłacony jest „spalony” i nie wróci do puli — stąd rozbicie na cztery liczniki.

### D. Rozmowa Discord ↔ strona
Przy zgłoszeniu i wypłacie bot zakłada prywatny kanał (twórca + administracja). Wiadomość napisana w kanale
trafia do `messages` (bot nasłuchuje), a wiadomość ze strony bot publikuje w kanale przez webhook kanału
(z nazwą i avatarem autora). Obie strony odpytują/odbierają te same `messages`, więc rozmowa jest jedna,
widoczna w obu miejscach. Przyciski **Akceptuj / Odrzuć / Wypłacono / Zamknij** wołają dokładnie te same
funkcje serwisowe co przyciski na stronie.

---

## 6. Bezpieczeństwo i decyzje projektowe

**Przeciw oszustwom (multikonta twórcy na własne głosy):**
- jeden głos na konto (unikalny indeks), nicki bez rozróżniania wielkości liter,
- jeden głos na IP, blokada głosów z IP twórcy (cała historia), opcjonalnie podsieć /24 i VPN,
- minimum 30 min gry, liczone tylko poza serwerem logowania,
- flagi i alerty o nagłym wzroście → ręczna kontrola admina,
- IP tylko jako hash z solą.

**Przeciw błędom z pieniędzmi:**
- atomowe rezerwacje i zmiany statusów w Mongo (żadne „sprawdź, potem zapisz”),
- jedna otwarta wypłata naraz, głos wypłacony jest nieodwracalnie „spalony”,
- potwierdzenie pełnoletności przy złotówkach.

**Przeciw atakom na stronę:**
- `sameOrigin` (anty-CSRF), nowa sesja po zalogowaniu (anty session-fixation),
- escapowanie danych w EJS (anty-XSS), nagłówki `X-Frame-Options`, `nosniff`, `Referrer-Policy`,
- strona słucha tylko na 127.0.0.1 (świat tylko przez nginx), limity zapytań (rate limit).

**Decyzje, które warto znać:**
- *Brak wspólnego API* między pluginem a stroną — komunikacja przez bazę jest prostsza i odporna na to, że
  jedna z aplikacji chwilowo nie działa.
- *Bot opcjonalny* (wzorzec `bridge.js`) — brak tokenu nie wywraca strony.
- *Logika w serwisach, nie w trasach* — testowalność i jedno źródło prawdy dla strony i bota.
- *ProGuard tylko na własnym kodzie* — biblioteki i klasa główna zostają nietknięte, inaczej refleksja Velocity
  i kodeki Mongo by się posypały.

---

## 7. Słowniczek

- **Velocity** — proxy, które łączy wiele serwerów Minecraft w jeden adres; plugin tu działa, więc głosowanie
  jest takie samo na każdym trybie.
- **wPLN** — wirtualna waluta serwera (wypłata „w grze”, alternatywa dla złotówek).
- **MiniMessage** — format kolorowych, klikalnych wiadomości w czacie Minecraft.
- **OAuth** — logowanie „przez TikToka/Google”, które potwierdza, że konto naprawdę należy do twórcy.
- **Webhook** — adres, pod który wysyła się gotowe powiadomienie na kanał Discord.
- **Kolekcja `events`** — skrzynka, do której plugin wrzuca „zdarzenia do obsłużenia”, a strona je odbiera.
- **TTL index** — indeks Mongo, który sam kasuje stare rekordy (tu: kody łączenia po 5 minutach).

---

Pełne źródła, do których odnosi się ten dokument, są w folderach `plugin/` (Java) i `web/` (Node.js).
