# Sikkerhed

Fandt du en sårbarhed? Skriv privat til ejeren af repoet (brug GitHubs "Report a vulnerability"), og undgå offentlige issues, til den er rettet.

## Hvad der er indbygget

- Ejer oprettes ved første start med en engangskode fra serverloggen. Ingen standardkodeord.
- Venner får adgang som vært først, når ejeren godkender dem.
- Kodeord gemmes med Argon2id (Node 24.7+) eller scrypt. Efter 5 forkerte forsøg låses kontoen i 15 minutter.
- Sessionscookie er HttpOnly, SameSite=Strict og Secure. Skrivende kald kræver JSON og samme oprindelse.
- Content-Security-Policy uden inline-scripts og inline-stil, `frame-ancestors 'none'`, HSTS og andre standardhoveder.
- WebSocket kontrollerer Origin. Hemmelige numre sendes ikke til holdene før afsløring.
- Spor-QR-koder er engangs, gælder i 90 sekunder og virker kun på den parrede afspillertelefon.
- Hastighedsbegrænsning på login, tilmelding og tilslutning.
- Containeren kører som ikke-rod med skrivebeskyttet filsystem og uden Linux-capabilities.

## Når du lægger den på nettet

- Sæt `TRUST_PROXY=1` og `BASE_URL` bag Cloudflare Tunnel (eller en anden proxy med https).
- Læg Cloudflare Access på `/admin` og `/host`, men **ikke** på `/j/`, `/p/`, `/t/` og `/ws`, ellers kan spillere og afspillertelefon ikke komme ind.
- Tag backup af volumen `/data` (database og egne pakker).
