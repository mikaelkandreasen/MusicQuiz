# Versionslog

## 0.2.1 - 2026-12-16
- Tofaktor-login med authenticator-app (QR-opsætning og otte engangs-gendannelseskoder). Kontoside, login i to trin og nulstilling af en værts tofaktor.
- Login-historik: tid, IP, land, browser og metode for hvert forsøg, gemt i 90 dage, med oversigt pr. IP.
- Helbred i administration: database, disk, backup, gendannelsestest og proces, opdateres hvert 30. sekund.
- Gendannelsestest: pak en backup ud i en midlertidig mappe, tjek databasen og tæl indhold uden at røre live-data.
- Persondata: aktivitetsloggen indeholder ikke længere mailadresser, kontaktoplysninger på feedback slettes efter 12 måneder (kan ændres), og et værktøj finder og sletter alt for én mailadresse.
- Bekræftelser i en tilgængelig dialog i stedet for browserens `confirm()`.
- `noindex` på alle svar og sider.
- Design: SAEM-farver, 2 px hjørner og ingen skygger; emoji og symboler erstattet af tekst og CSS-ikoner. Holdfarverne (Okabe-Ito) er en dokumenteret undtagelse.
- Licens: `LICENSE-DESIGN.md` tilføjet, MIT gælder koden, og design og SAEM-navn er proprietært.
- Nødplan: `node scripts/reset-2fa.js <email>`.

## 0.2.0 - 2026-12-14
- Lokale mp3-filer: upload i admin, ID3-tags udfyldes automatisk, forhåndslytning og startpunkt pr. nummer.
- Afspilning af mp3 på den parrede afspillertelefon uden QR-scanning pr. nummer.
- Feedback-skabelon: formular for spillere og værter, samlet oversigt i admin, CSV-eksport og testskabelon.
- Skjulbare menuer og sidebar i admin og under spillet.
- Versionslog og aktivitetslog i admin.
- Automatisk backup med frekvens, antal og lydfiler valgt i admin. Download, upload og gendannelse.
- Pakker kan eksporteres og importeres som zip (med lydfiler).
- Igangværende spil overlever en genstart af serveren.
- Vært-flow: genoptag eller luk igangværende spil, live tjek af antal spilbare numre, konto og kodeord.

## 0.1.0 - 2026-12-13
- Første version: tidslinje og bingo, scan-tilstand, ti pakker, admin, SAEM-design, fire sprog.
