# Bidrag

- `npm test` kører alle tests (motor, server, mp3/backup/feedback, i18n). Testfilerne i `test/fixtures/` er små mp3-toner lavet til formålet. `npm run pack:validate` tjekker pakkerne.
- Ingen eksterne afhængigheder uden god grund. Projektet kører på Node alene.
- Tekster hører til i `public/i18n/*.json` og skal findes på alle fire sprog (testen fejler ellers).
- Brug SAEMs tokens i `public/tokens.css`. Farve må aldrig være den eneste bærer af information.
- En ny pakke er en mappe i `packs/<id>/` med `pack.yaml` og `tracks.csv`.
