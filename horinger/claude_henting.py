"""Tar inn høringslisten fra regjeringen.no slik Claude har lest den, uten PC (sprint 13).

Regjeringen.no avviser GitHubs servere. En planlagt oppgave i Claude leser derfor listen hver
mandag og skriver det den leste i en arbeidsmappe. Denne modulen kontrollerer det som ble lest,
og lagrer det bare når alt stemmer. Ellers beholdes forrige data urørt. Framgangsmåten for
Claude står i docs/ukentlig-henting-claude.md.

Arbeidsmappen:
    side1.txt, side2.txt …   én fil per listeside. Første linje: «lest: 2026-12-28T08:08Z».
                             Deretter én høring per linje:
                             id | instans | publisert | frist | status
                             Er høringen fra et departement som ellers utelates (UD), må
                             tittelen stå til slutt, slik at Mjøsa og vann kan fanges opp.
    detaljer/<id>.json       én fil per høring som må åpnes (se `DETALJFELT`)

Bruk:
    python -m horinger.claude_henting kontroller arbeid   # sier hvilke høringer som må åpnes
    python -m horinger.claude_henting lagre arbeid        # kontrollerer alt og lagrer

Utgangskoder: 0 = i orden, 1 = feil (ingenting er lagret), 2 = høringer må åpnes først,
3 = lagrede data er nyere enn det som ble lest (ingenting er lagret).
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from pathlib import Path

from horinger import OSLO
from horinger.datoer import tolk_punktumdato
from horinger.filer import les_konfig
from horinger.horingsparter import APEN_FOR_ALLE, IKKE_OPPGITT, IKKE_TILGJENGELIG, rens_liste
from horinger.kilder.regjeringen import Regjeringen, er_apen, velg
from horinger.lager import lagre_kilde, les_kilde
from horinger.modell import Hoering

ROT = Path(__file__).resolve().parent.parent
KILDE = "Regjeringen.no"
MIN_SIDER = 5
RADER_PER_SIDE = 20
# Nye høringer kommer øverst. De to første sidene må derfor være ferske. De neste kan være en
# eldre kopi: høringer som har flyttet seg mellom sidene, er kjent fra før, og savnes i så fall
# av kontrollen av kjente høringer.
FERSKE_SIDER = 2
MAKS_ALDER = timedelta(hours=48)
MAKS_ALDER_ELDRE_SIDER = timedelta(days=8)
# Flere kjente høringer enn dette borte fra listen betyr at noe er galt med lesingen.
MAKS_BORTE = 5
KJENTE_STATUSER = ("på høring", "på høyring", "under behandling", "til behandling", "ferdig")
# Instanser i Gjøvikregionen og samlebetegnelser som alltid skal sjekkes særskilt, fordi lange
# lister kan bli ufullstendige når de leses. Navnene gir regionflagg (se sources.yaml).
REGION = (
    "Gjøvik kommune",
    "Østre Toten kommune",
    "Vestre Toten kommune",
    "Søndre Land kommune",
    "Nordre Land kommune",
    "Innlandet fylkeskommune",
    "Alle kommuner",
    "Alle fylkeskommuner",
    "KS",
)
# Merknad når lange lister ikke kunne leses i sin helhet, bare den særskilte sjekken av regionen.
UTDRAG = "Utdrag, hele listen står hos kilden"
DETALJFELT = {
    "tittel": str,
    "lenke": str,
    "frist": str,
    "status": str,
    "ingress": str,
    "sammendrag": str,
    "saksfelt": list,
    "horingsparter": list,
    "horingsparter_fullstendig": bool,
    "horingsparter_merknad": str,
    "region": dict,
}
_LENKE = re.compile(r"^https://www\.regjeringen\.no/(?:no|nn)/dokumenter/[^\s|]+/id(\d+)/$")


@dataclass
class Resultat:
    """Det kontrollen kom fram til."""

    feil: list[str] = field(default_factory=list)
    merknader: list[str] = field(default_factory=list)
    maa_apnes: dict[str, str] = field(default_factory=dict)
    lest: datetime | None = None
    horinger: list[dict] = field(default_factory=list)


def id_nummer(lenke: str) -> str:
    """Id-nummeret i en lenke til regjeringen.no («…/id3197714/» → «3197714»)."""
    treff = re.search(r"/id(\d+)/?$", lenke)
    return treff.group(1) if treff else ""


def tolk_rad(linje: str) -> dict:
    """Tolker én linje fra en sidefil. Gir ValueError når linjen ikke har riktig form."""
    deler = [d.strip() for d in linje.split("|", 5)]
    if len(deler) < 5:
        raise ValueError(f"mangler felt: {linje[:80]}")
    nummer, instans, publisert, frist, status = deler[:5]
    nummer = nummer.removeprefix("id")
    if not nummer.isdigit():
        raise ValueError(f"ugyldig id: {linje[:80]}")
    if not re.search(r"departement|statsminister", instans, re.IGNORECASE):
        raise ValueError(f"id {nummer}: ukjent instans «{instans}»")
    if not any(s in status.lower() for s in KJENTE_STATUSER):
        raise ValueError(f"id {nummer}: ukjent status «{status}»")
    publisert_dato = tolk_punktumdato(publisert)
    if publisert_dato is None:
        raise ValueError(f"id {nummer}: ugyldig publiseringsdato «{publisert}»")
    frist_dato = tolk_punktumdato(frist)
    if frist not in ("", "-") and frist_dato is None:
        raise ValueError(f"id {nummer}: ugyldig frist «{frist}»")
    return {
        "nummer": nummer,
        "instans": instans,
        "publisert": publisert_dato,
        "frist": frist_dato,
        "frist_tekst": f"Høringsfrist: {frist_dato:%d.%m.%Y}" if frist_dato else "",
        "status": status,
        "tittel": deler[5] if len(deler) > 5 else "",
    }


def les_sider(mappe: Path, naa: datetime, res: Resultat) -> list[dict]:
    """Leser og kontrollerer sidefilene. Feil legges i `res.feil`."""
    filer = {int(f.stem[4:]): f for f in mappe.glob("side*.txt") if f.stem[4:].isdigit()}
    if len(filer) < MIN_SIDER or sorted(filer) != list(range(1, len(filer) + 1)):
        res.feil.append(f"trenger side 1–{MIN_SIDER} uten hull, fant {sorted(filer)}")
        return []
    rader: dict[str, dict] = {}
    for nr, fil in sorted(filer.items()):
        linjer = [x.strip() for x in fil.read_text(encoding="utf-8").splitlines() if x.strip()]
        try:
            lest = datetime.fromisoformat(linjer[0].removeprefix("lest:").strip())
            lest = lest if lest.tzinfo else lest.replace(tzinfo=UTC)
        except (IndexError, ValueError):
            res.feil.append(f"side {nr}: første linje må være «lest: <tidspunkt>»")
            continue
        fersk = nr <= FERSKE_SIDER
        maks = MAKS_ALDER if fersk else MAKS_ALDER_ELDRE_SIDER
        if not timedelta(minutes=-5) <= naa - lest <= maks:
            res.feil.append(f"side {nr}: kopien er for gammel eller har feil tid ({lest})")
        if fersk:
            res.lest = min(res.lest or lest, lest)
        if len(linjer) - 1 != RADER_PER_SIDE:
            res.feil.append(f"side {nr}: {len(linjer) - 1} høringer, ventet {RADER_PER_SIDE}")
        forrige_dato: date | None = None
        for linje in linjer[1:]:
            try:
                rad = tolk_rad(linje)
            except ValueError as feil:
                res.feil.append(f"side {nr}: {feil}")
                continue
            if rad["publisert"] > naa.astimezone(OSLO).date():
                res.feil.append(f"id {rad['nummer']}: publisert fram i tid")
            if rad["frist"] and not 0 <= (rad["frist"] - rad["publisert"]).days <= 550:
                res.feil.append(f"id {rad['nummer']}: fristen passer ikke med publiseringsdatoen")
            if forrige_dato and rad["publisert"] > forrige_dato:
                res.feil.append(f"id {rad['nummer']}: listen er ikke sortert på dato")
            forrige_dato = rad["publisert"]
            kjent = rader.setdefault(rad["nummer"], rad)
            if (kjent["publisert"], kjent["frist"]) != (rad["publisert"], rad["frist"]):
                res.feil.append(f"id {rad['nummer']}: står to ganger med ulike datoer")
    return list(rader.values())


def les_detaljer(mappe: Path, nummer: str) -> dict | None:
    """Leser detaljfilen for en høring. Gir ValueError når innholdet har feil form."""
    fil = mappe / "detaljer" / f"{nummer}.json"
    if not fil.is_file():
        return None
    data = json.loads(fil.read_text(encoding="utf-8"))
    for navn, type_ in DETALJFELT.items():
        if not isinstance(data.get(navn), type_):
            raise ValueError(f"detaljer for {nummer}: feltet «{navn}» mangler eller har feil type")
    if mangler := [r for r in REGION if not isinstance(data["region"].get(r), bool)]:
        raise ValueError(f"detaljer for {nummer}: ikke sjekket: {', '.join(mangler)}")
    if not data["sammendrag"].strip():
        raise ValueError(f"detaljer for {nummer}: sammendraget er tomt")
    merknader = ("", APEN_FOR_ALLE, IKKE_OPPGITT, IKKE_TILGJENGELIG)
    if data["horingsparter_merknad"] not in merknader:
        raise ValueError(f"detaljer for {nummer}: ukjent merknad")
    treff = _LENKE.match(data["lenke"])
    if not treff or treff.group(1) != nummer:
        raise ValueError(f"detaljer for {nummer}: lenken passer ikke: {data['lenke']}")
    if not data["tittel"].strip():
        raise ValueError(f"detaljer for {nummer}: tittelen mangler")
    if data["tittel"].rstrip(' "»').endswith(("…", "...")):
        raise ValueError(f"detaljer for {nummer}: tittelen er forkortet, hent hele tittelen")
    return data


def _uten_sitattegn(tekst: str) -> str:
    """Fjerner sitattegn rundt hele teksten, som av og til kommer med når siden leses."""
    tekst = tekst.strip()
    if len(tekst) > 1 and tekst[0] in '"“' and tekst[-1] in '"”':
        return tekst[1:-1].strip()
    return tekst


def fyll_parter(h: Hoering, detaljer: dict) -> None:
    """Høringsparter med merknad. Er listen ikke fullstendig, sies det tydelig, med lenke."""
    h.horingsparter = parter_med_region(detaljer)
    if detaljer["horingsparter_fullstendig"]:
        if not h.horingsparter:
            h.horingsparter_merknad = detaljer["horingsparter_merknad"] or IKKE_OPPGITT
        return
    h.horingsparter_merknad = UTDRAG if h.horingsparter else IKKE_TILGJENGELIG
    h.horingsparter_lenke = h.lenke


def parter_med_region(detaljer: dict) -> list[str]:
    """Høringspartene, supplert med instansene fra den særskilte sjekken av regionen."""
    parter = rens_liste([str(p) for p in detaljer["horingsparter"]], sla_sammen=False)
    finnes = {p.casefold() for p in parter}
    return parter + [r for r in REGION if detaljer["region"][r] and r.casefold() not in finnes]


def _ulik_frist(detaljer: dict, frist: date | None) -> str:
    """Tom tekst når høringssiden har samme frist som listen, ellers hva som er galt."""
    if tolk_punktumdato(detaljer["frist"]) != frist:
        return f"fristen er {detaljer['frist'] or 'tom'} på siden, men {frist} i listen"
    return ""


def kontroller(mappe: Path, forrige: dict, konfig: dict, naa: datetime | None = None) -> Resultat:
    """Kontrollerer arbeidsmappen mot forrige lagrede data og setter sammen den nye listen."""
    naa = naa or datetime.now(UTC)
    idag = naa.astimezone(OSLO).date()
    res = Resultat()
    rader = les_sider(mappe, naa, res)
    if res.feil or not rader:
        return res

    felles = konfig.get("felles", {})
    kilde = Regjeringen(next(k for k in konfig["kilder"] if k["navn"] == KILDE), None, felles)
    kilde.hentet = res.lest.astimezone(OSLO).replace(microsecond=0)
    gamle = {id_nummer(h["lenke"]): h for h in forrige.get("horinger", [])}
    eldste = min(r["publisert"] for r in rader)
    i_listen = {r["nummer"] for r in rader}

    def detaljer_for(nummer: str, grunn: str) -> dict | None:
        try:
            data = les_detaljer(mappe, nummer)
        except ValueError as feil:
            res.feil.append(str(feil))
            return None
        if data is None:
            res.maa_apnes[nummer] = grunn
        return data

    ekskluder = set(felles.get("ekskluder_departementer", []))
    for rad in rader:
        if er_apen(rad["status"]) and rad["instans"] in ekskluder and not rad["tittel"]:
            res.feil.append(f"id {rad['nummer']}: skriv tittelen til slutt ({rad['instans']})")
    for rad in velg(rader, ekskluder, kilde.alltid_med):
        nummer = rad.pop("nummer")
        gammel = gamle.get(nummer)
        frist = rad["frist"].isoformat() if rad["frist"] else None
        if gammel:
            if gammel["publisert"] != rad["publisert"].isoformat():
                res.feil.append(f"id {nummer}: publiseringsdatoen er en annen enn sist")
                continue
            ny = dict(gammel, hentet=kilde.hentet.isoformat())
            if gammel["frist"] != frist:
                data = detaljer_for(nummer, f"ny frist: {gammel['frist']} → {frist}")
                if data is None:
                    continue
                if galt := _ulik_frist(data, rad["frist"]):
                    res.feil.append(f"id {nummer}: {galt}")
                    continue
                ny.update(frist=frist, frist_tekst=rad["frist_tekst"], frist_maned="")
                res.merknader.append(f"Ny frist {frist}: {gammel['tittel']}")
            res.horinger.append(ny)
            continue
        data = detaljer_for(nummer, f"ny ({rad['instans']}, publisert {rad['publisert']})")
        if data is None:
            continue
        if galt := _ulik_frist(data, rad["frist"]):
            res.feil.append(f"id {nummer}: {galt}")
            continue
        rad["tittel"] = _uten_sitattegn(data["tittel"])
        h = kilde.lag_hoering(**rad, lenke=data["lenke"], ingress=_uten_sitattegn(data["ingress"]))
        fyll_parter(h, data)
        h.saksfelt = [str(s) for s in data["saksfelt"]]
        # detalj_versjon blir stående på 0. Da leser PC-jobben siden selv, så lenge den er i bruk.
        h.detaljtekst = data["sammendrag"].strip()
        res.horinger.append(h.til_dict())
        res.merknader.append(f"Ny: {h.tittel} (frist {frist})")

    borte = 0
    for nummer, gammel in gamle.items():
        if nummer in i_listen or (gammel["frist"] and gammel["frist"] < idag.isoformat()):
            continue
        if date.fromisoformat(gammel["publisert"]) <= eldste:
            res.horinger.append(gammel)  # eldre enn sidene som ble lest: beholdes til fristen
            continue
        borte += 1
        data = detaljer_for(nummer, f"borte fra listen: {gammel['lenke']}")
        if data is not None and er_apen(data["status"]):
            res.horinger.append(gammel)
        elif data is not None:
            res.merknader.append(f"Ikke lenger på høring: {gammel['tittel']}")
    if borte > MAKS_BORTE:
        res.feil.append(f"{borte} kjente høringer mangler i listen, lesingen er trolig feil")
    return res


def main(argv: list[str] | None = None) -> int:
    """Kommandolinje for kontroll og lagring."""
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("handling", choices=["kontroller", "lagre"])
    parser.add_argument("mappe", type=Path)
    parser.add_argument("--konfig", type=Path, default=ROT / "sources.yaml")
    parser.add_argument("--kildemappe", type=Path, default=ROT / "data" / "kilder")
    args = parser.parse_args(argv)

    forrige = les_kilde(args.kildemappe, KILDE) or {}
    res = kontroller(args.mappe, forrige, les_konfig(args.konfig))
    for linje in res.merknader:
        print(f"- {linje}")
    if res.feil:
        print("FEIL. Ingenting er lagret:", *res.feil, sep="\n  ")
        return 1
    if res.maa_apnes:
        print("Disse høringene må åpnes:")
        for nummer, grunn in res.maa_apnes.items():
            print(f"  {nummer}: {grunn}")
        return 2
    sist_ok = forrige.get("sist_ok")
    if sist_ok and datetime.fromisoformat(sist_ok) >= res.lest:
        print(f"Lagrede data ({sist_ok}) er nyere enn det som ble lest ({res.lest}).")
        return 3
    print(f"I orden: {len(res.horinger)} høringer (forrige gang {forrige.get('antall', 0)}).")
    if args.handling == "lagre":
        lagre_kilde(
            args.kildemappe,
            {
                "kilde": KILDE,
                "status": "ok",
                "hentet": res.lest.astimezone(OSLO).replace(microsecond=0).isoformat(),
                "antall": len(res.horinger),
                "sekunder": 0,
                "horinger": res.horinger,
            },
        )
        print("Lagret.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
