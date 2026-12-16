# MusicQuiz

Et selvhostet musikquizspil i browseren, inspireret af tidslinjespil som Hitster. Telefonen er spillepladen. Alene eller op til otte hold. Dansk, engelsk, svensk og tysk.

Spiltyper: **tidslinje** og **bingo**. Musikken afspilles enten i Spotify på en separat afspillertelefon, som scanner en QR-kode for hvert nummer (spillet kalder ikke Spotifys afspilnings-API), eller som **lokale mp3-filer**, der afspilles direkte på afspillertelefonen uden scanning.

## Kom i gang

```bash
cp .env.example .env      # ret BASE_URL m.m.
docker compose up -d --build
docker compose logs musicquiz   # her står engangskoden til førstegangsopsætning
```

Åbn `/setup`, brug koden og opret ejeren. Uden Docker: `node server/index.js` (Node 22.13 eller nyere, 24 anbefales).

## Gør pakkerne spilbare

De ti pakker i `packs/` indeholder kunstner, titel og årstal fra egne lister, men **ingen Spotify-links endnu**. Det er med vilje: links skal slås op mod Spotify. Pakkerne er først spilbare, når det er gjort.

1. Opret en app på developer.spotify.com og sæt `SPOTIFY_CLIENT_ID` og `SPOTIFY_CLIENT_SECRET` i `.env`.
2. Åbn Administration, vælg en pakke og tryk **Find Spotify-links og årstal** (eller `npm run pack:build -- packs/rock`).
3. Bygget slår også første udgivelsesår op i MusicBrainz (1 kald pr. sekund). Gennemgå rækker med flag, og gem.

`Børnenes MGP` er tom, fordi der ikke er en kilde til listen endnu. Tilføj numre i administrationen. Demopakken (`MQ_DEMO=1`) har falske numre og er kun til test af skærmene.

Egne pakker oprettes i administrationen eller ved at lægge en mappe med `pack.yaml` og `tracks.csv` i `/data/packs`. Format: `spotify_id,isrc,artist,title,year,year_source,explicit,flag,audio,clip_start`.

## Lokale mp3-filer

I Administration > Pakker åbner du en egen pakke og trækker mp3-filer ind i feltet **Lokale mp3-filer**. ID3-tags (titel, kunstner, år) udfyldes automatisk, og du kan forhåndslytte og sætte et startpunkt pr. nummer. Filerne gemmes i `/data/audio` under et indholdshash, højst 40 MB pr. fil, og samlet plads sættes under Indstillinger. Brug kun musik, du har ret til at bruge.

Under spillet åbner afspillertelefonen `/player` (efter parring), trykker én gang **Aktivér lyd**, og derefter starter hvert mp3-nummer af sig selv. Vælger du "Én telefon", afspilles lyden på værtens egen enhed. En pakke kan blandes af Spotify-numre og mp3-filer. Pakker kan hentes og importeres som zip (med lydfilerne).

## Backup og gendannelse

Administration > Backup tager en zip med database, pakker og (valgfrit) lydfilerne i `/data/backups`. Frekvensen (fra, hver time, dagligt, ugentligt eller eget antal timer), hvor mange automatiske backups der beholdes, og om lyd tages med, sættes i administrationen. Manuelle backups slettes aldrig automatisk. Backups kan hentes, uploades og gendannes.

Gendannelse kontrolleres først, tager en ny backup, lægger filerne klar og **genstarter processen**. Det kræver en genstartspolitik (`restart: unless-stopped` i `docker-compose.yml`). Det gamle indhold gemmes i `/data/pre-restore-*`. Kopiér også backups til et andet sted end samme disk.

Under Backup kan hver backup **testes**: den pakkes ud i en midlertidig mappe, databasen integritetstjekkes og indholdet tælles, uden at live-data røres. Resultatet vises også under Helbred.

## Konto-sikkerhed og persondata

- **Tofaktor:** Konto > Tofaktor-login giver en QR-kode til en authenticator-app og otte gendannelseskoder, der hver kan bruges én gang. Ejeren kan slå en værts tofaktor fra under Brugere.
- **Nødplan for ejeren:** er telefon og gendannelseskoder væk, så stop programmet og kør `node scripts/reset-2fa.js <email> [datamappe]` (i containeren: `docker exec <container> node scripts/reset-2fa.js <email>`). Administrationen opretter ejeren med en engangskode fra serverloggen, så der er ingen `ADMIN_PASSWORD`; det er et bevidst valg.
- **Login-historik:** Administration > Login-historik viser hvert forsøg med tid, IP, land (hvis Cloudflare sender det) og browser i 90 dage.
- **Persondata:** aktivitetsloggen gemmer aldrig mailadresser. Kontaktoplysninger på feedback slettes efter det antal dage, der er sat under Indstillinger (standard 365, 0 = aldrig). Administration > Persondata finder og sletter alt for én mailadresse.
- **Helbred:** Administration > Helbred viser database, disk, backup, gendannelsestest og proces.
- Alle svar har `X-Robots-Tag: noindex`. Læg Cloudflare Access foran `/admin` og `/host` som beskrevet i SECURITY.md.

## Feedback og versionslog

`/feedback` er en formular for spillere og værter (type, vurdering, hvad der gik godt, hvad der kan forbedres, kontakt). Svarene samles i Administration > Feedback med status, note og CSV-eksport. En testskabel i Markdown (`docs/feedback-template.*.md`) kan hentes og sendes til testere. `/changelog` og Administration > Om og versioner viser `CHANGELOG.md`. Administration > Log viser en aktivitetslog.

## Sådan hænger det sammen

- Én Node-proces: HTTP, WebSocket (`/ws`) og SQLite (`node:sqlite`). Ingen npm-afhængigheder.
- Serveren bestemmer. Hemmelige numre sendes først ved afsløring.
- Spilstatus ligger i hukommelsen og gemmes løbende i databasen, så igangværende spil overlever en genstart. Resultater og statistik gemmes i databasen.
- `/p/<kode>` parrer afspillertelefonen. `/t/<kode>` er et engangs-link, der sender videre til Spotify. `/a/<kode>` er et tidsbegrænset lydlink til mp3-filer og kræver den parrede telefon eller værtens login.

## Kendte begrænsninger i v0.2

- Under Node 22 bruges scrypt i stedet for Argon2id.
- Skrifterne er WOFF, ikke WOFF2.
- Pakkerne har 26-43 numre, ikke de planlagte 150, og ingen Spotify-links, før de er bygget.
- Browsere kræver ét tryk for at tillade lyd. Derfor er knappen **Aktivér lyd** nødvendig på afspillertelefonen.
- Gendannelse af backup genstarter processen og kræver en genstartspolitik i Docker.
- Ikke testet: pakkebyggeren mod de rigtige API'er, Docker-image, mp3-afspilning og Spotifys autostart på rigtige iOS- og Android-enheder.
- Spotifys vilkår for udviklere nævner spil; overvej det, før du deler en offentlig instans.

## Licens

- Kode: MIT, se `LICENSE`.
- Design: proprietært (SAEM-navn, logo, grafik og stylesheets), se `LICENSE-DESIGN.md`.
- Skrifter: SIL OFL 1.1, se `public/fonts/OFL.txt`.
