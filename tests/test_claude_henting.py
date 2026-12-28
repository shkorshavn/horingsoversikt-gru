"""Kontrollen av det Claude leser fra regjeringen.no (sprint 13)."""

import json
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest

from horinger import claude_henting as ch
from horinger.filer import les_konfig
from horinger.lager import lagre_kilde, les_kilde
from verktoy.sjekk_alder import for_gammel

ROT = Path(__file__).resolve().parent.parent
NAA = datetime(2027, 1, 4, 8, 0, tzinfo=UTC)
KONFIG = les_konfig(ROT / "sources.yaml")


def _lenke(nr):
    return f"https://www.regjeringen.no/no/dokumenter/horing-{nr}/id{nr}/"


def _rad(nr, instans="Kunnskapsdepartementet", frist="01.03.2027", status="På høring"):
    dag = datetime(2027, 1, 3) - timedelta(days=(1000 - nr) // 4)
    return f"id{nr} | {instans} | {dag:%d.%m.%Y} | {frist} | {status}"


def _sider(mappe, bytt=None, lest=NAA - timedelta(hours=5)):
    """Fem sider med høringene 1000, 999 … 901."""
    bytt = bytt or {}
    for side in range(5):
        numre = range(1000 - side * 20, 980 - side * 20, -1)
        linjer = [bytt.get(n, _rad(n)) for n in numre]
        (mappe / f"side{side + 1}.txt").write_text(
            f"lest: {lest.isoformat()}\n" + "\n".join(linjer), encoding="utf-8"
        )


def _detaljer(mappe, nr, **endringer):
    data = {
        "tittel": f"Høring om sak {nr}",
        "lenke": _lenke(nr),
        "frist": "01.03.2027",
        "status": "På høring",
        "ingress": "Kort ingress.",
        "sammendrag": "Forslag om noe.",
        "saksfelt": ["Skole"],
        "horingsparter": ["Utdanningsforbundet", "Gjøvik kommune"],
        "horingsparter_fullstendig": True,
        "horingsparter_merknad": "",
        "region": dict.fromkeys(ch.REGION, False) | {"Gjøvik kommune": True},
    } | endringer
    (mappe / "detaljer").mkdir(exist_ok=True)
    (mappe / "detaljer" / f"{nr}.json").write_text(json.dumps(data), encoding="utf-8")


def _forrige(numre=range(901, 1000)):
    horinger = []
    for nr in numre:
        r = ch.tolk_rad(_rad(nr))
        horinger.append(
            {"tittel": f"Høring om sak {nr}", "lenke": _lenke(nr), "instans": r["instans"]}
            | {"publisert": r["publisert"].isoformat(), "frist": r["frist"].isoformat()}
            | {"horingsparter": ["KS"], "id": str(nr)}
        )
    return {"horinger": horinger, "antall": len(horinger)}


def _kjor(mappe, forrige=None):
    return ch.kontroller(mappe, forrige or _forrige(), KONFIG, NAA)


def test_bare_nye_horinger_maa_apnes(tmp_path):
    _sider(tmp_path)
    res = _kjor(tmp_path)
    assert not res.feil
    assert list(res.maa_apnes) == ["1000"]


def test_ny_horing_legges_til_og_kjente_beholdes(tmp_path):
    _sider(tmp_path)
    _detaljer(tmp_path, 1000)
    res = _kjor(tmp_path)
    assert not res.feil and not res.maa_apnes
    assert len(res.horinger) == 100
    ny = res.horinger[0]
    assert ny["tittel"] == "Høring om sak 1000"
    assert ny["frist"] == "2027-03-01"
    assert ny["horingsparter"] == ["Utdanningsforbundet", "Gjøvik kommune"]
    assert ny["detalj_versjon"] == 0
    assert res.horinger[1]["horingsparter"] == ["KS"]


def test_ufullstendig_liste_merkes_som_utdrag(tmp_path):
    _sider(tmp_path)
    _detaljer(tmp_path, 1000, horingsparter=[], horingsparter_fullstendig=False)
    ny = _kjor(tmp_path).horinger[0]
    assert ny["horingsparter"] == ["Gjøvik kommune"]
    assert ny["horingsparter_merknad"] == ch.UTDRAG
    assert ny["horingsparter_lenke"] == ny["lenke"]


def test_regionen_maa_sjekkes(tmp_path):
    _sider(tmp_path)
    _detaljer(tmp_path, 1000, region={"Gjøvik kommune": True})
    assert "ikke sjekket" in _kjor(tmp_path).feil[0]


@pytest.mark.parametrize(
    "rad, feil",
    [
        ("id990 | Kunnskapsdepartementet | 01.01.2027", "mangler felt"),
        (_rad(990, frist="31.02.2027"), "ugyldig frist"),
        (_rad(990, frist="01.03.2025"), "fristen passer ikke"),
        (_rad(990, status="Ukjent"), "ukjent status"),
        (_rad(990, instans="Gjøvik"), "ukjent instans"),
    ],
)
def test_feil_i_listen_stopper_lagringen(tmp_path, rad, feil):
    _sider(tmp_path, {990: rad})
    assert any(feil in f for f in _kjor(tmp_path).feil)


def test_gammel_forste_side_stopper(tmp_path):
    _sider(tmp_path, lest=NAA - timedelta(days=4))
    feil = _kjor(tmp_path).feil
    assert [f[:6] for f in feil] == ["side 1", "side 2"]  # side 3–5 kan være eldre


def test_manglende_side_og_for_faa_rader(tmp_path):
    _sider(tmp_path)
    fil = tmp_path / "side3.txt"
    fil.write_text("\n".join(fil.read_text(encoding="utf-8").splitlines()[:-1]), encoding="utf-8")
    assert "19 høringer" in _kjor(tmp_path).feil[0]
    fil.unlink()
    assert "uten hull" in _kjor(tmp_path).feil[0]


def test_ny_frist_maa_bekreftes_paa_siden(tmp_path):
    _sider(tmp_path, {995: _rad(995, frist="15.03.2027")})
    _detaljer(tmp_path, 1000)
    assert "ny frist" in _kjor(tmp_path).maa_apnes["995"]
    _detaljer(tmp_path, 995)  # siden viser den gamle fristen
    assert any("fristen er" in f for f in _kjor(tmp_path).feil)
    _detaljer(tmp_path, 995, frist="15.03.2027")
    res = _kjor(tmp_path)
    assert next(h for h in res.horinger if h["id"] == "995")["frist"] == "2027-03-15"


def test_lukket_horing_og_utelatt_departement_tas_ikke_med(tmp_path):
    ud = _rad(1000, instans="Utenriksdepartementet")
    lukket = _rad(990, status="Under behandling")
    _sider(tmp_path, {1000: ud, 990: lukket})
    assert "skriv tittelen" in _kjor(tmp_path).feil[0]
    _sider(tmp_path, {1000: f"{ud} | Høring om flagg", 990: lukket})
    res = _kjor(tmp_path)
    assert not res.maa_apnes and len(res.horinger) == 98


def test_kjent_horing_som_er_borte_maa_sjekkes(tmp_path):
    _sider(tmp_path, {990: _rad(990).replace("990", "9900")})
    _detaljer(tmp_path, 1000)
    _detaljer(tmp_path, 9900)
    assert "borte" in _kjor(tmp_path).maa_apnes["990"]
    _detaljer(tmp_path, 990, status="Ferdigbehandlet")
    res = _kjor(tmp_path)
    assert not res.maa_apnes and "990" not in [h["id"] for h in res.horinger]


def test_eldre_horing_utenfor_sidene_beholdes(tmp_path):
    _sider(tmp_path)
    _detaljer(tmp_path, 1000)
    res = _kjor(tmp_path, _forrige(range(850, 1000)))
    assert len(res.horinger) == 151


def test_forkortet_tittel_godtas_ikke(tmp_path):
    _sider(tmp_path)
    _detaljer(tmp_path, 1000, tittel="Høring om sak…")
    assert "forkortet" in _kjor(tmp_path).feil[0]


def test_lagre_roerer_ikke_data_ved_feil(tmp_path, monkeypatch):
    class Klokke(datetime):
        @classmethod
        def now(cls, tz=None):
            return NAA.astimezone(tz)

    monkeypatch.setattr(ch, "datetime", Klokke)
    kilder, arbeid = tmp_path / "kilder", tmp_path / "arbeid"
    arbeid.mkdir()
    lagre_kilde(
        kilder,
        _forrige() | {"kilde": ch.KILDE, "status": "ok", "hentet": "2026-12-28T10:00:00+01:00"},
    )
    argv = ["lagre", str(arbeid), "--kildemappe", str(kilder)]
    _sider(arbeid, {990: _rad(990, status="Ukjent")})
    assert ch.main(argv) == 1
    _sider(arbeid)
    assert ch.main(argv) == 2
    assert les_kilde(kilder, ch.KILDE)["antall"] == 99
    _detaljer(arbeid, 1000)
    assert ch.main(argv) == 0
    lagret = les_kilde(kilder, ch.KILDE)
    assert lagret["antall"] == 100 and lagret["sist_ok"].startswith("2027-01-04")
    assert ch.main(argv) == 3  # samme lesing en gang til


def test_alder_paa_kilden():
    assert for_gammel(None, NAA, 6)
    assert for_gammel("2026-12-28T10:00:00+01:00", NAA, 6)
    assert not for_gammel("2027-01-04T05:00:00+01:00", NAA, 6)


def test_utelatt_departement_tas_med_naar_det_gjelder_mjosa(tmp_path):
    rad = _rad(1000, instans="Utenriksdepartementet") + " | Høring om vannkvaliteten i Mjøsa"
    _sider(tmp_path, {1000: rad})
    assert list(_kjor(tmp_path).maa_apnes) == ["1000"]


def test_lenken_maa_gjelde_samme_horing(tmp_path):
    _sider(tmp_path)
    _detaljer(tmp_path, 1000, lenke=_lenke(999))
    assert "lenken passer ikke" in _kjor(tmp_path).feil[0]


def test_annen_publiseringsdato_enn_sist_stopper(tmp_path):
    # 988 er den første med sin dato. Med datoen til 989 er listen fortsatt sortert.
    _sider(tmp_path, {988: _rad(989).replace("id989", "id988")})
    assert "publiseringsdatoen er en annen" in _kjor(tmp_path).feil[0]
