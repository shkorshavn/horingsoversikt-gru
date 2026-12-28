# Sprint 13 – Regjeringen.no uten PC

## Sammendrag
Regjeringen.no kan nå hentes uten PC-en. Claude leser listen, et kontrollskript godkjenner den, og
lagringen starter de andre kildene og publiseringen. Hele kjeden er kjørt med ekte data
28.12.2026. **Ett punkt er ikke testet:** at den planlagte oppgaven kan lagre i repoet uten at noen
er til stede. Sprinten anbefales derfor ikke godkjent før en slik kjøring har lyktes.

## Hva som er bygget
- `horinger/claude_henting.py`: kontroll og lagring av det Claude leser
- `docs/ukentlig-henting-claude.md`: framgangsmåten for den planlagte oppgaven
- `.github/workflows/oppdatering.yml`: startes av lagringen. Tidsplanen er reserve, og kjøringen
  blir rød når regjeringen.no ikke er hentet på seks dager
- `verktoy/sjekk_alder.py`, `horinger/tidsjekk.py` (`--reserve-timer`)
- `side/app.js`: ufullstendige lister vises som «utdrag av høringspartene»
- Planlagt oppgave i Claude: mandager kl. 08.41, første gang 4. januar 2027
- `tests/`: 22 nye tester. Fire eldre tester feilet fordi testdata hadde frist 1. desember 2026, og
  er rettet

## Kvalitetssikring
| Punkt | Resultat | Bevis / kommentar |
|---|---|---|
| A. Tester | Bestått | 482 bestått, 0 feilet. «Tester» på GitHub er grønn (kjøring 52353747865) |
| B. Kodekvalitet | Bestått | `ruff check` og `ruff format --check` uten feil |
| C. Ekte data | Bestått | 100 rader lest, 74 åpne høringer lagret (74 forrige gang: 1 ny, 1 utløpt) |
| D. Stikkprøver | Bestått med forbehold | Publiseringsdato og frist er like for alle 73 kjente høringer. Den nye er lest på siden |
| E. Tegn og datoer | Bestått | Æ, ø, å og ISO-datoer kontrollert i lagret fil |
| F. Feilhåndtering | Bestått | Feil dato i side 2: utgangskode 1, og datafilen var uendret |
| G. Kodegjennomgang | Gjort | Listeformatet ble forenklet: titler og lenker hentes fra høringssiden, fordi listen forkorter dem |
| H. Høflighet | Bestått | 5 listesider og bare nye høringer åpnes. `?page=` er tillatt i robots.txt |
| I. Dokumentasjon | Oppdatert | README, framgangsmåten og kommentarene i arbeidsflyten |
| J. Akseptansekriterier | Delvis | Se tabellen |

## Akseptansekriterier
| Kriterium (planen) | Oppfylt | Bevis |
|---|---|---|
| Claude leser listen og åpner bare nye høringer | Ja, i chat | 1 ny høring åpnet |
| Kontrollskript stopper feil | Ja | Tester og punkt F |
| Lagringen starter resten | Ja | Kjøring 52353755533 startet av lagringen, deretter «Publiser» 52354405807 |
| Varsel ved feil | Delvis | Bygget, men verken varselet fra Claude eller e-posten fra GitHub er utløst i praksis |
| Planlagt oppgave uten tilsyn | **Ikke testet** | Prøvekjøringen krever Sveins ja |
| PC-jobben slås av etter to vellykkede mandager | Gjenstår | Tidligst etter 11. januar 2027 |

## Kjente feil og begrensninger
- Lange lister over høringsparter kan ofte ikke gjengis. Da vises bare de fem kommunene,
  fylkeskommunen og KS m.m., merket «Utdrag». Så lenge PC-jobben er i bruk, fyller den inn resten.
- Listen kan være inntil ett døgn gammel. Side 1 og 2 godtas ikke når de er eldre enn 48 timer.
- KI-sammendraget av nye høringer bygger på Claudes sammendrag av siden, ikke på hele teksten.

## Hva Svein bør sjekke selv
1. Høringen «ny lov om registrering av ideelle velferdsaktører» på nettsiden.
2. At prøvekjøringen, eller kjøringen 4. januar, ender med en melding om at alt gikk bra.
