<h1 align="center">HussMC – Program Twórców</h1>

<p align="center">
  Kompletny system programu partnerskiego dla serwera Minecraft: gracze głosują na twórców w grze,
  a twórcy zbierają głosy, łączą konta TikTok/YouTube i wypłacają nagrody przez stronę i Discorda.
</p>

<p align="center">
  <img src="https://skillicons.dev/icons?i=java,gradle,nodejs,express,mongodb,discordjs,js,css,nginx,linux" alt="Technologie">
</p>

<!-- Dodaj zrzuty ekranu do docs/screenshots/ i odkomentuj:
<p align="center">
  <img src="docs/screenshots/panel-tworcy.png" width="49%" alt="Panel twórcy">
  <img src="docs/screenshots/glosowanie-w-grze.png" width="49%" alt="Głosowanie w grze">
</p>
-->

## Co to robi

Gracz wpisuje w grze `/tworca <nick>` i oddaje głos na swojego ulubionego twórcę (YouTube/TikTok).
Twórca widzi głosy w panelu na stronie i może je wymienić na nagrodę w złotówkach albo w walucie serwera.
Całość jest zabezpieczona przed multikontami, VPN-ami i podwójnymi wypłatami.

**Najważniejsze funkcje:**

- głosowanie w grze z klikalnym potwierdzeniem `[TAK]/[NIE]` i podpowiadaniem nicków twórców
- łączenie konta Minecraft z kontem na stronie jednorazowym kodem (`/tworcapolacz <kod>`)
- logowanie przez Discord i weryfikacja kont TikTok/YouTube (OAuth albo kod w bio)
- panel twórcy: statystyki, zgłoszenie do programu, wypłaty, czat z administracją
- panel administratora na stronie i komendy `/admintworca` w grze
- bot Discord: prywatne kanały zgłoszeń i wypłat z przyciskami, rozmowy synchronizowane ze stroną
- automatyczne wykrywanie transmisji live, kamienie milowe i miesięczny ranking na webhookach Discord

## Architektura

Dwie niezależne aplikacje, które komunikują się wyłącznie przez wspólną bazę MongoDB.
Każda może działać na innej maszynie i żadna nie musi być online, żeby druga działała.

```mermaid
flowchart LR
    G[Gracz w grze] --> P[Plugin Velocity<br/>Java]
    T[Twórca / admin<br/>w przeglądarce] --> W[Strona<br/>Node.js + Express]
    P <--> DB[(MongoDB)]
    W <--> DB
    W --> D[Discord<br/>bot + webhooki]
    W --> S[TikTok / YouTube<br/>OAuth, wykrywanie live]
```

Gdy plugin chce, żeby strona coś zrobiła (np. wysłała powiadomienie o głosie), zapisuje zdarzenie
do kolekcji `events`. Strona co 3 sekundy atomowo pobiera nieprzetworzone zdarzenia i je obsługuje.

## Technologie

| Część | Stos |
|---|---|
| Plugin (`plugin/`) | Java 21 (bajtkod 17), Velocity API, MongoDB Java Driver, SnakeYAML, MiniMessage, Gradle + Shadow + ProGuard, JUnit 5 |
| Strona (`web/`) | Node.js 20+, Express 5, EJS, express-session + connect-mongo, express-rate-limit, discord.js 14 |
| Infrastruktura | MongoDB, nginx (reverse proxy + SSL), systemd |

## Zabezpieczenia

**Przed oszukiwaniem na głosach:**
- jeden głos na konto, gwarantowany unikalnym indeksem w bazie, a nie tylko sprawdzeniem w kodzie (brak wyścigów)
- limit głosów na adres IP i opcjonalnie na podsieć /24
- blokada głosów z dowolnego IP, z którego kiedykolwiek grał twórca (wykrywa alty)
- minimum 30 minut gry, liczone dopiero po zalogowaniu (ważne na serwerze non-premium)
- opcjonalne wykrywanie VPN (proxycheck.io) i alerty o nagłym wzroście głosów
- adresy IP zapisywane wyłącznie jako hash SHA-256 z solą

**Przy wypłatach:**
- atomowa rezerwacja głosów (`findOneAndUpdate`), więc dwie równoległe wypłaty są niemożliwe
- głosy przechodzą przez etapy dostępne → zarezerwowane → wypłacone i nie da się ich wypłacić dwa razy

**Strona:**
- ochrona CSRF (sprawdzanie pochodzenia żądań), nowa sesja po zalogowaniu, escapowanie w szablonach
- nagłówki bezpieczeństwa, rate limiting, aplikacja nasłuchuje tylko lokalnie za nginx

## Struktura

```
plugin/   plugin Velocity (komendy, logika głosowania, czas gry, testy JUnit)
web/      strona i bot Discord (routes → services → db, testy end-to-end)
docs/     dokumentacja techniczna i instrukcja wdrożenia
```

Logika strony jest rozdzielona na warstwy: `routes/` obsługuje tylko HTTP, `services/` to czysta logika
biznesowa, z której korzystają zarówno strona, jak i bot Discord.

## Dokumentacja

- [Jak to działa](docs/JAK-TO-DZIALA.md): architektura, przepływy danych i decyzje projektowe plik po pliku
- [Instalacja](docs/INSTALACJA.md): wdrożenie pluginu, strony, nginx, Discorda, TikToka i YouTube
- [Prompt wdrożeniowy](docs/PROMPT-wdrozenie-strony.md): gotowe zadanie dla asystenta AI, który stawia stronę na VPS

## Testy

```bash
cd plugin && gradle test -Pmongo     # testy logiki głosowania (wymaga lokalnego MongoDB)
cd web && node test/e2e.mjs          # testy end-to-end strony (tylko na testowej bazie!)
```

## Autor

**Patryk Sienicki** · [sienickiweb.pl](https://sienickiweb.pl) · kontakt@sienickiweb.pl

Projekt zbudowany dla serwera [HussMC.pl](https://hussmc.pl) z wykorzystaniem Claude Code.
Kod jest publiczny w celach poglądowych (portfolio). Wszelkie prawa zastrzeżone.
