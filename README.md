# MusicQuiz

Et selvhostet musikquizspil i browseren, inspireret af tidslinjespil som Hitster. Telefonen er spillepladen. Alene eller op til otte hold. Dansk, engelsk, svensk og tysk.

Spiltyper i v0.1: **tidslinje** og **bingo**. Musikken afspilles i Spotify på en separat afspillertelefon, som scanner en QR-kode for hvert nummer. Spillet kalder ikke Spotifys afspilnings-API.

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

Egne pakker oprettes i administrationen eller ved at lægge en mappe med `pack.yaml` og `tracks.csv` i `/data/packs`. Format: `spotify_id,isrc,artist,title,year,year_source,explicit,flag`.

## Sådan hænger det sammen

- Én Node-proces: HTTP, WebSocket (`/ws`) og SQLite (`node:sqlite`). Ingen npm-afhængigheder.
- Serveren bestemmer. Hemmelige numre sendes først ved afsløring.
- Spilstatus ligger i hukommelsen (tabes ved genstart). Resultater og statistik gemmes i databasen.
- `/p/<kode>` parrer afspillertelefonen. `/t/<kode>` er et engangs-link, der sender videre til Spotify.

## Kendte begrænsninger i v0.1

- Pakker kan hentes som CSV, men der er endnu ikke zip-eksport/import.
- Et igangværende spil overlever ikke en genstart.
- Under Node 22 bruges scrypt i stedet for Argon2id.
- Skrifterne er WOFF, ikke WOFF2.
- Pakkerne har 26-43 numre, ikke de planlagte 150.
- Ikke testet: pakkebyggeren mod de rigtige API'er, Docker-image, Spotifys autostart på iOS og Android.
- Spotifys vilkår for udviklere nævner spil; overvej det, før du deler en offentlig instans.

## Licens

Koden er MIT. SAEM-navn, logo og grafik i `public/theme/` er undtaget. Skrifterne er SIL OFL 1.1.
