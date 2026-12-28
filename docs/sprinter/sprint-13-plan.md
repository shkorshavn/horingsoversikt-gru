# Sprint 13 – Regjeringen.no uten PC: plan

Status: Godkjent · 28. desember 2026 («ja sprINT 13 34 OK» kl. 18.54)

## Bakgrunn
Svein 25.12.2026: ønsker et alternativ som ikke svikter, og som virker uten PC. Regjeringen.no er
den eneste kilden som hentes via PC-en, og GitHubs tidsplan starter ofte mange timer for sent.

## Hva som skal bygges
1. En planlagt oppgave i Claude leser listen mandag morgen og åpner bare nye høringer.
2. Et kontrollskript stopper lagringen hvis datoer, lenker eller antall ser feil ut. Da beholdes
   forrige data.
3. Lagringen starter de andre kildene og publiseringen, så GitHubs tidsplan blir bare reserve.
4. Svein får varsel hvis hentingen feiler.
5. PC-jobben slås av etter to vellykkede mandager.

## Risikoer
- **Høringsparter:** lange lister kan bli ufullstendige. De fem kommunene, fylkeskommunen og
  samlebetegnelsene sjekkes særskilt.
- **Ferskhet:** sidene kan være rundt et døgn gamle når de leses.
- **Tilgang:** om den planlagte oppgaven kan lagre uten godkjenning hver gang, må testes.
