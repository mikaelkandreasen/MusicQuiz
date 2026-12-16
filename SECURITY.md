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
- Hastighedsbegrænsning på login, tilmelding, tilslutning, upload og feedback.
- Uploadede mp3-filer kontrolleres på indhold (ikke kun filendelse), gemmes under et indholdshash uden brugerens filnavn og serveres kun med `audio/mpeg`. Lydlinks (`/a/<kode>`) gælder i 3 timer og kræver den parrede telefon eller værtens login. Forhåndslytning kræver login.
- Zip-filer (pakker og backups) læses med egen læser, der afviser stier uden for målmappen, krypterede og zip64-filer og tjekker CRC og størrelsesgrænser.
- Feedbackformularen har et skjult felt mod robotter, en grænse pr. IP og gemmer kun tekst, aldrig HTML.
- Tofaktor (TOTP) med gendannelseskoder, engangskoder der ikke kan genbruges, og et kortlivet mellemtrin, der højst tillader fem forsøg.
- Login-historik i 90 dage. Aktivitetsloggen indeholder ingen persondata, og kontaktoplysninger på feedback slettes automatisk efter en opbevaringstid.
- `X-Robots-Tag: noindex, nofollow` og `<meta name="robots">`.
- Containeren kører som ikke-rod med skrivebeskyttet filsystem og uden Linux-capabilities.

## Når du lægger den på nettet

- Sæt `TRUST_PROXY=1` og `BASE_URL` bag Cloudflare Tunnel (eller en anden proxy med https).
- Læg Cloudflare Access på `/admin` og `/host`, men **ikke** på `/j/`, `/p/`, `/t/`, `/a/`, `/player`, `/feedback` og `/ws`, ellers kan spillere og afspillertelefon ikke komme ind.
- Brug den indbyggede backup (Administration > Backup) og kopiér filerne væk fra serveren. **Backups indeholder kodeord-hashes og sessionsdata**, så opbevar dem som hemmeligheder.
- Gendannelse genstarter processen. Giv kun ejeren adgang til Backup.
