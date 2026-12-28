/* Høringer – Gjøvikregionen
   Leser data/horinger.json og data/status.json, filtrerer, sorterer og viser høringene.
   data/arkiv.json (utløpte høringer) hentes først når brukeren vil se dem.
   Ingen eksterne avhengigheter. Datoer og «dager igjen» regnes i norsk tid. */
(function () {
  "use strict";

  var MANEDER = ["januar", "februar", "mars", "april", "mai", "juni", "juli", "august",
    "september", "oktober", "november", "desember"];
  var KORTE_MANEDER = ["jan.", "feb.", "mars", "apr.", "mai", "juni", "juli", "aug.",
    "sep.", "okt.", "nov.", "des."];
  var STANDARD_PRIO = ["1", "2"];
  var PRIO_NAVN = { "1": "høy", "2": "middels", "3": "lav" };
  var ARKIV_DAGER = 30;      // utløpte høringer vises så lenge
  var UTDATERT_DAGER = 10;   // advarsel når oversikten er eldre enn dette

  var tilstand = { horinger: [], arkiv: null, arkivFeilet: false, status: null, iDag: null };

  // ---------- Datoer ----------

  /** Dagens dato i norsk tid som "ÅÅÅÅ-MM-DD". Testene kan overstyre med window.HORINGER_I_DAG. */
  function dagensDato() {
    if (window.HORINGER_I_DAG) return window.HORINGER_I_DAG;
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Europe/Oslo", year: "numeric", month: "2-digit", day: "2-digit"
    }).format(new Date());
  }

  function deler(iso) {
    var d = String(iso).slice(0, 10).split("-");
    return { ar: +d[0], maned: +d[1], dag: +d[2] };
  }

  /** Antall hele dager fra «fra» til «til» (begge ÅÅÅÅ-MM-DD). */
  function dagerMellom(fra, til) {
    var a = deler(fra), b = deler(til);
    return Math.round((Date.UTC(b.ar, b.maned - 1, b.dag) - Date.UTC(a.ar, a.maned - 1, a.dag)) / 864e5);
  }

  function norskDato(iso) {
    var d = deler(iso);
    return d.dag + ". " + MANEDER[d.maned - 1] + " " + d.ar;
  }

  /** Tidspunkt fra ISO med tidssone, vist i norsk tid: «16. oktober 2026 kl. 17.14». */
  function norskTidspunkt(iso) {
    var t = new Date(iso);
    if (isNaN(t)) return "";
    var p = {};
    new Intl.DateTimeFormat("en-GB", {
      timeZone: "Europe/Oslo", year: "numeric", month: "numeric", day: "numeric",
      hour: "2-digit", minute: "2-digit", hourCycle: "h23"
    }).formatToParts(t).forEach(function (x) { p[x.type] = x.value; });
    return +p.day + ". " + MANEDER[+p.month - 1] + " " + p.year + " kl. " + p.hour + "." + p.minute;
  }

  /** Datoen (ÅÅÅÅ-MM-DD) et tidspunkt med tidssone faller på i norsk tid. */
  function osloDato(iso) {
    var t = new Date(iso);
    if (isNaN(t)) return null;
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Europe/Oslo", year: "numeric", month: "2-digit", day: "2-digit"
    }).format(t);
  }

  /** Fristklasse etter antall dager igjen: under 14, 14–30, over 30. */
  function fristklasse(dager) {
    if (dager === null) return "ukjent";
    if (dager < 0) return "utlopt";
    if (dager < 14) return "snart";
    if (dager <= 30) return "middels";
    return "godtid";
  }

  function dagerTekst(dager) {
    if (dager === null) return "Frist ikke oppgitt";
    if (dager < 0) return "Fristen er ute";
    if (dager === 0) return "Frist i dag";
    if (dager === 1) return "1 dag igjen";
    return dager + " dager igjen";
  }

  // ---------- Filtre og adresse ----------

  function skjema() { return document.getElementById("filterskjema"); }

  function lesFiltre() {
    var f = skjema();
    var prio = Array.prototype.filter.call(f.querySelectorAll('input[name="prio"]'), function (x) {
      return x.checked;
    }).map(function (x) { return x.value; });
    return {
      q: f.q.value.trim(),
      kategori: avkrysset("kategori"),
      niva: avkrysset("niva"),
      prio: prio,
      regionpart: f.regionpart.checked,
      mottatt: f.mottatt.checked,
      utlopte: f.utlopte.checked
    };
  }

  /** Verdiene som er krysset av i en gruppe avkrysningsbokser (tom liste = alle). */
  function avkrysset(navn) {
    return Array.prototype.filter.call(skjema().querySelectorAll('input[name="' + navn + '"]'), function (x) {
      return x.checked;
    }).map(function (x) { return x.value; });
  }

  function kryssAv(navn, verdier) {
    Array.prototype.forEach.call(skjema().querySelectorAll('input[name="' + navn + '"]'), function (x) {
      x.checked = (verdier || []).indexOf(x.value) !== -1;
    });
  }

  function settFiltre(v) {
    var f = skjema();
    f.q.value = v.q || "";
    kryssAv("kategori", v.kategori);
    kryssAv("niva", v.niva);
    Array.prototype.forEach.call(f.querySelectorAll('input[name="prio"]'), function (x) {
      x.checked = v.prio.indexOf(x.value) !== -1;
    });
    f.regionpart.checked = !!v.regionpart;
    f.mottatt.checked = !!v.mottatt;
    f.utlopte.checked = !!v.utlopte;
    document.getElementById("sortering").value = v.sort || "frist";
  }

  function filtreFraAdresse() {
    var s = new URLSearchParams(window.location.search);
    return {
      q: s.get("q") || "",
      kategori: s.getAll("kategori").filter(Boolean),
      niva: s.getAll("niva").filter(Boolean),
      prio: s.has("prio") ? s.get("prio").split(",").filter(Boolean) : STANDARD_PRIO.slice(),
      regionpart: s.get("regionpart") === "1",
      mottatt: s.get("mottatt") === "1",
      utlopte: s.get("utlopte") === "1",
      sort: SORTERER[s.get("sort")] ? s.get("sort") : "frist"
    };
  }

  function skrivAdresse(v) {
    var s = new URLSearchParams();
    if (v.q) s.set("q", v.q);
    v.kategori.forEach(function (k) { s.append("kategori", k); });
    v.niva.forEach(function (n) { s.append("niva", n); });
    if (v.prio.join(",") !== STANDARD_PRIO.join(",")) s.set("prio", v.prio.join(","));
    if (v.regionpart) s.set("regionpart", "1");
    if (v.mottatt) s.set("mottatt", "1");
    if (v.utlopte) s.set("utlopte", "1");
    if (lesSortering() !== "frist") s.set("sort", lesSortering());
    var q = s.toString();
    history.replaceState(null, "", window.location.pathname + (q ? "?" + q : ""));
  }

  function normaliser(t) { return String(t || "").toLocaleLowerCase("nb"); }

  // ---------- Søk (sprint 10) ----------
  // Søket tåler ulike skrivemåter («rv4», «Rv.4», «rv. 4») og små skrivefeil («barnehave»,
  // «barnehahgre» finner «barnehageloven»). Tall og korte ord må stemme nøyaktig.

  /** Sammenlignbar form: små bokstaver, tegnsetting blir mellomrom, og bokstav + mellomrom + tall
      skrives sammen, slik at «Rv. 4», «rv 4» og «RV-4» alle blir «rv4». */
  function sokeform(t) {
    return normaliser(t)
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .replace(/(\p{L}) (?=\p{N})/gu, "$1")
      .trim();
  }

  /** Antall redigeringer (sett inn, slett, bytt ut, bytt plass på to naboer) mellom a og b,
      eller maks + 1 når det er flere enn maks. */
  function avstand(a, b, maks) {
    if (Math.abs(a.length - b.length) > maks) return maks + 1;
    var forrige2 = null, forrige = [], i, j;
    for (j = 0; j <= b.length; j++) forrige.push(j);
    for (i = 1; i <= a.length; i++) {
      var rad = [i], minst = i;
      for (j = 1; j <= b.length; j++) {
        var kost = a[i - 1] === b[j - 1] ? 0 : 1;
        var d = Math.min(forrige[j] + 1, rad[j - 1] + 1, forrige[j - 1] + kost);
        if (forrige2 && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d = Math.min(d, forrige2[j - 2] + 1);
        rad.push(d);
        if (d < minst) minst = d;
      }
      if (minst > maks) return maks + 1;
      forrige2 = forrige; forrige = rad;
    }
    return forrige[b.length];
  }

  /** Tillatte skrivefeil for et søkeord: 0 for tall og ord under 4 tegn, 1 for 4–9, 2 for 10+.
      Grensene er prøvd ut mot de ekte høringene (28.10.2026), slik at f.eks. «barnehave» ikke
      finner «barnevern». */
  function tillatteFeil(ord) {
    if (/\p{N}/u.test(ord) || ord.length < 4) return 0;
    return ord.length >= 10 ? 2 : 1;
  }

  /** Om søkeordet ligner ordet i teksten, eller starten av det (sammensatte ord som
      «barnehageloven»). De to første bokstavene må stemme. Bare søkeord på 6 tegn eller mer
      sammenlignes med starten av lengre ord, og bare de lengste (2 feil) med en kortere start.
      Slik finner «sitat» ikke «statens», og «samer» ikke «samarbeid». */
  function ligner(sok, ord, maks) {
    if (/\p{N}/u.test(ord) || sok.slice(0, 2) !== ord.slice(0, 2)) return false;
    if (avstand(sok, ord, maks) <= maks) return true;
    if (sok.length < 6) return false;
    var fra = maks >= 2 ? sok.length - maks : sok.length;
    for (var l = fra; l <= Math.min(ord.length - 1, sok.length + maks); l++) {
      if (avstand(sok, ord.slice(0, l), maks) <= maks) return true;
    }
    return false;
  }

  /** Om søkeordet står i teksten. Tall må stå alene, slik at «rv4» ikke finner «rv40». */
  function inneholder(tekst, sok) {
    var tall = /\p{N}/u;
    var fra = tekst.indexOf(sok);
    while (fra !== -1) {
      var for_ = tekst.charAt(fra - 1), etter = tekst.charAt(fra + sok.length);
      var start = !tall.test(sok.charAt(0)) || !tall.test(for_);
      var slutt = !tall.test(sok.charAt(sok.length - 1)) || !tall.test(etter);
      if (start && slutt) return true;
      fra = tekst.indexOf(sok, fra + 1);
    }
    return false;
  }

  var likhet = {};  // søkeord → { ord i teksten → true/false }, så hvert par regnes én gang

  function sokData(h) {
    if (!h._sok) {
      var tekst = sokeform([h.tittel, h.instans, h.ingress, h.sammendrag, h.hvorfor_relevant, h.kilde,
        h.frist_tekst, h.kategori, (h.ogsa || []).map(function (o) { return o.kilde; }).join(" "),
        (h.saksfelt || []).join(" "), (h.horingsparter || []).join(" ")].join(" "));
      var ord = {};
      tekst.split(" ").forEach(function (o) { if (o) ord[o] = true; });
      h._sok = { tekst: tekst, ord: Object.keys(ord) };
    }
    return h._sok;
  }

  /** Om høringen passer alle ordene i søket. */
  function sokTreff(h, q) {
    var data = sokData(h);
    var sokeord = sokeform(q).split(" ").filter(Boolean);
    for (var i = 0; i < sokeord.length; i++) {
      var s = sokeord[i];
      if (inneholder(data.tekst, s)) continue;
      var maks = tillatteFeil(s);
      if (!maks) return false;
      if (Object.keys(likhet).length > 200) likhet = {};
      var minne = likhet[s] || (likhet[s] = {});
      var funnet = false;
      for (var j = 0; j < data.ord.length && !funnet; j++) {
        var o = data.ord[j];
        if (!(o in minne)) minne[o] = ligner(s, o, maks);
        funnet = minne[o];
      }
      if (!funnet) return false;
    }
    return true;
  }

  function passer(h, v) {
    if (v.kategori.length && v.kategori.indexOf(h.kategori) === -1) return false;
    if (v.niva.length && v.niva.indexOf(h.niva) === -1) return false;
    if (v.prio.indexOf(String(h.prioritet)) === -1) return false;
    if (v.regionpart && !(h.regionflagg || []).length) return false;
    if (v.mottatt && !sikkerPostliste(h)) return false;
    if (h.dager !== null && h.dager < 0 && (!v.utlopte || h.dager < -ARKIV_DAGER)) return false;
    if (v.q && !sokTreff(h, v.q)) return false;
    return true;
  }

  /** Standardrekkefølge: nærmeste frist først, høringer uten frist til slutt. */
  function etterFrist(a, b) {
    if (a.frist === null && b.frist !== null) return 1;
    if (b.frist === null && a.frist !== null) return -1;
    if (a.frist !== b.frist) return a.frist < b.frist ? -1 : 1;
    return a.tittel.localeCompare(b.tittel, "nb");
  }

  function tekstSammenlign(felt) {
    return function (a, b) {
      return String(a[felt] || "").localeCompare(String(b[felt] || ""), "nb") || etterFrist(a, b);
    };
  }

  var SORTERER = {
    frist: etterFrist,
    // Sist sett første gang øverst. Høringer uten dato (f.eks. fra arkivet) havner sist.
    nye: function (a, b) {
      var x = a.forst_sett || "", y = b.forst_sett || "";
      if (x !== y) return x < y ? 1 : -1;
      return etterFrist(a, b);
    },
    prioritet: function (a, b) {
      return (Number(a.prioritet) || 9) - (Number(b.prioritet) || 9) || etterFrist(a, b);
    },
    avsender: tekstSammenlign("instans"),
    tema: tekstSammenlign("kategori")
  };

  function sorter(a, b) {
    return (SORTERER[lesSortering()] || etterFrist)(a, b);
  }

  /** Navnet på valgt sortering, slik det står i nedtrekkslisten («frist, nærmeste først»). */
  function sorteringsnavn() {
    var valg = document.getElementById("sortering");
    var tekst = valg.options[valg.selectedIndex].text;
    return tekst.charAt(0).toLocaleLowerCase("nb") + tekst.slice(1);
  }

  function lesSortering() {
    var v = document.getElementById("sortering").value;
    return SORTERER[v] ? v : "frist";
  }

  // ---------- Tegning ----------

  function el(navn, attr, barn) {
    var e = document.createElement(navn);
    if (attr) Object.keys(attr).forEach(function (k) {
      if (k === "tekst") e.textContent = attr[k];
      else if (k === "klasse") e.className = attr[k];
      else e.setAttribute(k, attr[k]);
    });
    (barn || []).forEach(function (b) { if (b) e.appendChild(b); });
    return e;
  }

  /** Lenke til en ekstern side. Åpnes i ny fane, slik at siden med filtrene blir stående
      (Svein 28.10.2026). Skjermlesere får beskjed via #ny-fane i index.html. */
  function lenke(href, tekst) {
    return el("a", { href: href, tekst: tekst, target: "_blank", rel: "noopener", "aria-describedby": "ny-fane" });
  }

  function fristblokk(h) {
    var klasse = fristklasse(h.dager);
    var blokk = el("div", { klasse: "frist " + klasse });
    if (h.frist && h.frist_maned) {
      // Frist med bare måned og år (Svein 25.10.2026): vis måned og år, ikke dag.
      var m = deler(h.frist);
      blokk.appendChild(el("span", { klasse: "skjult", tekst: "Frist i " + MANEDER[m.maned - 1] + " " + m.ar + ". " }));
      blokk.appendChild(el("span", { klasse: "dag dag-maned", "aria-hidden": "true", tekst: KORTE_MANEDER[m.maned - 1] }));
      blokk.appendChild(el("span", { klasse: "maned", "aria-hidden": "true", tekst: String(m.ar) }));
      blokk.appendChild(el("span", { klasse: "igjen", tekst: (h.dager === 0 ? "Frist denne måneden" : "Frist i " + MANEDER[m.maned - 1]) }));
      return blokk;
    }
    if (h.frist) {
      var d = deler(h.frist);
      var arTekst = d.ar !== deler(tilstand.iDag).ar ? " " + d.ar : "";
      blokk.appendChild(el("span", { klasse: "skjult", tekst: "Frist " + norskDato(h.frist) + ". " }));
      blokk.appendChild(el("span", { klasse: "dag", "aria-hidden": "true", tekst: String(d.dag) }));
      blokk.appendChild(el("span", { klasse: "maned", "aria-hidden": "true", tekst: KORTE_MANEDER[d.maned - 1] + arTekst }));
    }
    blokk.appendChild(el("span", { klasse: "igjen", tekst: dagerTekst(h.dager) }));
    return blokk;
  }

  /** «Også på regjeringen.no» når samme høring er publisert av flere kilder. */
  function ogsaLenker(h) {
    var ogsa = (h.ogsa || []).filter(function (o) { return /^https?:\/\//i.test(String(o.lenke || "")); });
    if (!ogsa.length) return null;
    var span = el("span", { klasse: "ogsa" }, [document.createTextNode("Også på ")]);
    ogsa.forEach(function (o, i) {
      if (i) span.appendChild(document.createTextNode(" og "));
      span.appendChild(lenke(o.lenke, o.kilde));
    });
    return span;
  }

  /** «Alle kommuner, Organisasjoner (28), Andre (36)»: kategoriene med antall parter. */
  function kategoritekst(h) {
    var k = h.partkategorier || {};
    return Object.keys(k).map(function (navn) {
      return /^Alle /.test(navn) ? navn : navn + " (" + k[navn] + ")";
    }).join(", ");
  }

  /** Høringspartene: kort kategorisering, og hele listen bak «Vis alle høringsparter». */
  function partblokk(h) {
    var parter = h.horingsparter || [];
    var merknad = h.horingsparter_merknad || "";
    var listeLenke = /^https?:\/\//i.test(String(h.horingsparter_lenke || "")) ? h.horingsparter_lenke : "";
    if (!parter.length && !merknad) return null;
    var tekst = parter.length ? kategoritekst(h) : merknad;
    if (parter.length && merknad) tekst += ". " + merknad;
    var linje = el("p", { klasse: "parter-kort" }, [
      el("span", { klasse: "etikett", tekst: "Høringsparter: " }),
      document.createTextNode(tekst),
      !parter.length && listeLenke ? document.createTextNode(" – ") : null,
      !parter.length && listeLenke ? lenke(listeLenke, "se høringslisten") : null
    ]);
    if (!parter.length) return linje;
    var liste = el("ul", { klasse: "parter-liste" });
    parter.forEach(function (p) { liste.appendChild(el("li", { tekst: p })); });
    var utvid = el("details", { klasse: "parter" }, [
      el("summary", { tekst: (/^Utdrag/.test(merknad) ? "Vis utdrag av høringspartene (" : "Vis alle høringsparter (") + parter.length + ")" }),
      liste,
      listeLenke ? el("p", { klasse: "parter-kilde" }, [lenke(listeLenke, "Høringslisten hos kilden")]) : null
    ]);
    return el("div", { klasse: "parter-blokk" }, [linje, utvid]);
  }

  /** Første sikre treff i en postliste (merket «Mottatt av … kommune»), ellers null. */
  function sikkerPostliste(h) {
    return (h.postliste || []).filter(function (p) { return p.niva === "sikker"; })[0] || null;
  }

  /** Merket «Mottatt av Gjøvik kommune 20. oktober 2026», eller «Mulig treff …». */
  function postlisteMerke(h) {
    var p = sikkerPostliste(h) || (h.postliste || [])[0];
    if (!p) return null;
    var sikker = p.niva === "sikker";
    var tekst = (sikker ? "Mottatt av " + p.kommune + " kommune " : "Mulig treff i " + p.kommune + " kommunes postliste ") + norskDato(p.dato);
    var trygg = /^https?:\/\//i.test(String(p.lenke || ""));
    return el("p", { klasse: "mottatt" + (sikker ? "" : " mottatt-mulig") }, [
      trygg ? lenke(p.lenke, tekst) : el("span", { tekst: tekst })
    ]);
  }

  /** KI-sammendraget med merke og ingressen bak et klikk, eller bare ingressen. */
  function beskrivelse(h) {
    if (!h.sammendrag) return h.ingress ? el("p", { klasse: "beskrivelse", tekst: h.ingress }) : null;
    var sammendrag = el("p", { klasse: "beskrivelse sammendrag" }, [
      el("span", { klasse: "ki-merke", tekst: "KI-sammendrag" }),
      document.createTextNode(" " + h.sammendrag)
    ]);
    if (!h.ingress) return sammendrag;
    return el("div", { klasse: "beskrivelse-blokk" }, [
      sammendrag,
      el("details", { klasse: "ingress-kilde" }, [
        el("summary", { tekst: "Vis ingressen fra kilden" }),
        el("p", { klasse: "beskrivelse", tekst: h.ingress })
      ])
    ]);
  }

  /** KI-vurderingen av hvorfor høringen er relevant for regionen (sprint 8 v2). */
  function relevanslinje(h) {
    if (!h.hvorfor_relevant) return null;
    return el("p", { klasse: "relevans" }, [
      el("span", { klasse: "ki-merke", tekst: "KI: Hvorfor relevant" }),
      document.createTextNode(" " + h.hvorfor_relevant)
    ]);
  }

  /** Høringer KI-en har vurdert som ikke relevante for regionen. Vises ikke i hovedlisten. */
  function erUtelatt(h) { return h.relevant === false; }

  function hoeringsrad(h) {
    // Bare vanlige nettadresser blir lenker (beskytter mot f.eks. «javascript:» i dataene).
    var trygg = /^https?:\/\//i.test(String(h.lenke || ""));
    var tittel = el("h2", null, [
      trygg ? lenke(h.lenke, h.tittel) : el("span", { tekst: h.tittel }),
      h.ny ? document.createTextNode(" ") : null,
      h.ny ? el("span", { klasse: "ny-merke", tekst: "Ny" }) : null
    ]);
    var prioNavn = PRIO_NAVN[String(h.prioritet)];
    var detaljer = el("p", { klasse: "detaljer" }, [
      prioNavn ? el("span", {
        klasse: "prio prio-" + h.prioritet,
        tekst: "Foreslått prioritet: " + prioNavn + (h.prioritet_grunn ? " (" + h.prioritet_grunn + ")" : "")
      }) : null,
      h.kategori ? el("span", { klasse: "tema", tekst: h.kategori }) : null,
      (h.saksfelt || []).length ? el("span", { tekst: "Saksfelt: " + h.saksfelt.join(", ") }) : null,
      h.frist_tekst ? el("span", { tekst: h.frist_tekst }) : null,
      h.kilde && String(h.instans).indexOf(h.kilde) !== 0 ? el("span", { tekst: "Kilde: " + h.kilde }) : null,
      ogsaLenker(h)
    ]);
    var flagg = (h.regionflagg || []).length
      ? el("p", { klasse: "regionflagg", tekst: "Regionen er høringspart: " + h.regionflagg.join(", ") })
      : null;
    var innhold = el("div", { klasse: "innhold" }, [
      tittel,
      flagg,
      postlisteMerke(h),
      el("p", { klasse: "instans", tekst: h.instans }),
      beskrivelse(h),
      relevanslinje(h),
      detaljer,
      partblokk(h)
    ]);
    return el("li", { klasse: "hoering", "data-id": h.id, "data-frist": h.frist || "" }, [fristblokk(h), innhold]);
  }

  /** Høringene som passer filtrene, delt i hovedlisten og de utelatte. */
  function utvalgMedUtelatte() {
    var v = lesFiltre();
    var alle = tilstand.horinger.filter(function (h) { return passer(h, v); }).sort(sorter);
    return {
      liste: alle.filter(function (h) { return !erUtelatt(h); }),
      utelatte: alle.filter(erUtelatt)
    };
  }

  function synlige() { return utvalgMedUtelatte().liste; }

  /** Én linje i «Utelatte høringer»: tittel med lenke, avsender, frist og begrunnelse. */
  function utelattRad(h) {
    var trygg = /^https?:\/\//i.test(String(h.lenke || ""));
    var frist = h.frist ? (h.frist_maned ? "Frist " + MANEDER[deler(h.frist).maned - 1] + " " + deler(h.frist).ar : "Frist " + norskDato(h.frist)) : "";
    return el("li", { "data-id": h.id }, [
      trygg ? lenke(h.lenke, h.tittel) : el("span", { tekst: h.tittel }),
      el("span", { klasse: "utelatt-meta", tekst: [h.instans, frist].filter(Boolean).join(". ") }),
      h.hvorfor_relevant ? el("span", { klasse: "utelatt-grunn", tekst: "Utelatt: " + h.hvorfor_relevant }) : null
    ]);
  }

  function tegnUtelatte(utelatte) {
    var boks = document.getElementById("utelatte");
    var liste = document.getElementById("utelatte-liste");
    liste.textContent = "";
    utelatte.forEach(function (h) { liste.appendChild(utelattRad(h)); });
    document.getElementById("antall-utelatte").textContent = String(utelatte.length);
    boks.hidden = utelatte.length === 0;
  }

  function tegn() {
    var v = lesFiltre();
    skrivAdresse(v);
    var liste = document.getElementById("liste");
    var delt = utvalgMedUtelatte();
    var utvalg = delt.liste;
    liste.textContent = "";
    utvalg.forEach(function (h) { liste.appendChild(hoeringsrad(h)); });
    tegnUtelatte(delt.utelatte);

    var apne = tilstand.horinger.filter(function (h) { return erApen(h) && !erUtelatt(h); }).length;
    var nye = tilstand.horinger.filter(function (h) { return erApen(h) && !erUtelatt(h) && h.ny; }).length;
    var antall = document.getElementById("antall");
    antall.textContent = utvalg.length === 1
      ? "Viser 1 høring"
      : "Viser " + utvalg.length + " høringer";
    antall.textContent += " (" + apne + " åpne totalt" + (nye ? ", " + nye + (nye === 1 ? " ny" : " nye") + " siste uke" : "") + ")";
    if (v.utlopte && tilstand.arkivFeilet) antall.textContent += ". Høringer med utløpt frist kunne ikke hentes.";
    document.getElementById("tom").hidden = utvalg.length > 0;
    document.getElementById("eksport").disabled = utvalg.length === 0;
    document.getElementById("skriv-ut").disabled = utvalg.length === 0;
    document.getElementById("utskrift-info").textContent = utskriftInfo(v, utvalg.length);
  }

  /** Kort beskrivelse av utvalget, som står øverst på utskriften. */
  function utskriftInfo(v, antall) {
    var deler = [antall === 1 ? "1 høring" : antall + " høringer"];
    if (v.q) deler.push("søk «" + v.q + "»");
    if (v.kategori.length) deler.push("tema " + v.kategori.join(" og "));
    if (v.niva.length) deler.push("avsender " + v.niva.join(" og "));
    if (v.prio.join(",") !== "1,2,3") {
      deler.push("foreslått prioritet " + v.prio.map(function (p) { return PRIO_NAVN[p]; }).join(" og "));
    }
    if (v.regionpart) deler.push("bare der regionen er høringspart");
    if (v.mottatt) deler.push("bare mottatt av Gjøvik kommune");
    if (v.utlopte) deler.push("med utløpt frist siste 30 dager");
    return "Utvalg: " + deler.join(", ") + ". Sortert etter " + sorteringsnavn() +
      ". Skrevet ut " + norskDato(tilstand.iDag) + ".";
  }

  function erApen(h) { return h.dager === null || h.dager >= 0; }

  /** Lager én avkrysningsboks per verdi i gruppen (Tema eller Avsender). */
  function fyllValg(id, verdier) {
    var gruppe = document.getElementById(id);
    verdier.forEach(function (v) {
      gruppe.appendChild(el("label", { klasse: "valg" }, [
        el("input", { type: "checkbox", name: id, value: v }),
        document.createTextNode(" " + v)
      ]));
    });
  }

  function unike(felt) {
    var sett = {};
    tilstand.horinger.forEach(function (h) { if (h[felt]) sett[h[felt]] = true; });
    return Object.keys(sett).sort(function (a, b) { return a.localeCompare(b, "nb"); });
  }

  /** Gjør tekniske feilmeldinger om til en kort forklaring. */
  function feilforklaring(feil) {
    var f = String(feil || "");
    var kode = f.match(/\b(4\d\d|5\d\d)\b/);
    if (/SperretAvRobots|sperret i robots/i.test(f)) return "Nettstedet tillater ikke automatisk innhenting av denne siden.";
    if (/timeout|timed out|tidsavbrudd/i.test(f)) return "Nettstedet svarte ikke i tide.";
    if (/connection|resolve|ssl|unreachable/i.test(f)) return "Fikk ikke kontakt med nettstedet.";
    if (kode && kode[1] === "403") return "Nettstedet avviste innhentingen (feilkode 403).";
    if (kode) return "Nettstedet svarte med en feil (feilkode " + kode[1] + ").";
    return "Innhentingen feilet.";
  }

  /** Statuscellen for én kilde: merke og en kort forklaring. */
  function statusCelle(k) {
    var celle = el("td");
    var tekst = null, merke;
    if (k.status === "ok") merke = el("span", { klasse: "merke ok", tekst: "Hentet" });
    else if (k.status === "ikke hentet") {
      merke = el("span", { klasse: "merke venter", tekst: "Ikke hentet ennå" });
    } else if (k.status === "utdatert") {
      merke = el("span", { klasse: "merke utdatert", tekst: "Utdatert" });
      tekst = "Ikke hentet på mer enn en uke. Høringene kan være utdaterte.";
    } else {
      merke = el("span", { klasse: "merke feil", tekst: "Feil" });
      tekst = feilforklaring(k.feil) + (k.sist_ok
        ? " Viser høringene fra " + norskTidspunkt(k.sist_ok) + "."
        : " Høringene herfra mangler i listen.");
    }
    celle.appendChild(merke);
    if (tekst) celle.appendChild(el("span", { klasse: "feiltekst", tekst: tekst }));
    // På smal skjerm skjules kolonnen «Sist hentet», og tidspunktet vises her i stedet.
    if (k.sist_ok) celle.appendChild(el("span", { klasse: "statustekst bare-smal", tekst: "Sist hentet " + norskTidspunkt(k.sist_ok) }));
    if (k.kjoring === "pc" && k.status !== "ok") {
      celle.appendChild(el("span", { klasse: "statustekst", tekst: "Hentes fra en PC hos Gjøvikregionen Utvikling, som må være på." }));
    }
    return celle;
  }

  function tegnStatus(status) {
    var tbody = document.querySelector("#status-tabell tbody");
    var inaktiveListe = document.getElementById("inaktive-liste");
    tbody.textContent = "";
    inaktiveListe.textContent = "";
    var kilder = (status && status.kilder) || [];
    var aktive = kilder.filter(function (k) { return k.status !== "ikke overvåket"; });
    var inaktive = kilder.filter(function (k) { return k.status === "ikke overvåket"; });
    var feil = aktive.filter(function (k) { return k.status === "feil" || k.status === "utdatert"; }).length;

    aktive.forEach(function (k) {
      var harData = k.status === "ok" || !!k.sist_ok;
      var apne = tilstand.horinger.filter(function (h) { return h.kilde === k.kilde && erApen(h); }).length;
      // Postlista teller høringsbrev i 14-dagersvinduet, ikke åpne høringer.
      var tall = k.type === "postliste" ? (k.antall || 0) + " brev" : String(apne);
      tbody.appendChild(el("tr", null, [
        el("th", { scope: "row", tekst: k.kilde }),
        statusCelle(k),
        el("td", { klasse: "kol-tid", tekst: k.sist_ok ? norskTidspunkt(k.sist_ok) : "–" }),
        el("td", { klasse: "tall", tekst: harData ? tall : "–" })
      ]));
    });
    inaktive.forEach(function (k) { inaktiveListe.appendChild(el("li", { tekst: k.kilde })); });
    document.getElementById("antall-inaktive").textContent = String(inaktive.length);
    document.getElementById("inaktive").hidden = inaktive.length === 0;

    var antallKilder = aktive.filter(function (k) { return k.type !== "postliste"; }).length;
    var ingress = antallKilder + " kilder overvåkes automatisk.";
    aktive.filter(function (k) { return k.type === "postliste"; }).forEach(function (k) {
      ingress += " " + k.kilde + " ble sist sjekket " + (k.hentet ? norskTidspunkt(k.hentet) : "aldri") +
        (k.status === "ok" ? "." : ", men sjekken feilet" + (k.sist_ok ? " (sist vellykket " + norskTidspunkt(k.sist_ok) + ")." : "."));
    });
    if (feil) ingress += " " + feil + (feil === 1 ? " kilde" : " kilder") + " kunne ikke hentes ved siste oppdatering. Se forklaringen i tabellen.";
    if (status && status.generert) ingress += " Sist oppdatert " + norskTidspunkt(status.generert) + ".";
    document.getElementById("status-ingress").textContent = ingress;
  }

  /** Seksjonen «Høringsbrev i postlista uten treff i oversikten» (de siste 60 dagene). */
  function tegnPostliste(data) {
    var uten = (data.journalposter || []).filter(function (j) { return !j.niva; });
    var liste = document.getElementById("postliste-liste");
    liste.textContent = "";
    uten.forEach(function (j) {
      var trygg = /^https?:\/\//i.test(String(j.lenke || ""));
      liste.appendChild(el("li", null, [
        el("span", { klasse: "postliste-dato", tekst: norskDato(j.dato) }),
        el("span", { klasse: "postliste-avsender", tekst: j.avsender || "Avsender ikke vist" }),
        trygg ? lenke(j.lenke, j.tittel) : el("span", { tekst: j.tittel })
      ]));
    });
    document.getElementById("postliste-ingress").textContent = uten.length
      ? "Gjøvik kommune har mottatt disse høringsbrevene de siste 60 dagene, men de er ikke koblet til noen høring i oversikten. De kan mangle i kildene eller ha en annen tittel der."
      : "Alle høringsbrev i postlista de siste 60 dagene er koblet til en høring i oversikten.";
    document.getElementById("postliste").hidden = false;
  }

  /** Advarsel øverst når oversikten ikke er oppdatert på lenge. */
  function sjekkAlder(generert) {
    var boks = document.getElementById("advarsel");
    var dato = generert ? osloDato(generert) : null;
    var alder = dato ? dagerMellom(dato, tilstand.iDag) : null;
    boks.hidden = !(alder !== null && alder > UTDATERT_DAGER);
    if (!boks.hidden) {
      boks.textContent = "Oversikten er ikke oppdatert på " + alder + " dager. Nye høringer kan mangle, og frister kan være endret.";
    }
  }

  // ---------- CSV ----------

  function csvFelt(v) {
    var s = v === null || v === undefined ? "" : String(v);
    return /[";\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  /** «20. oktober 2026», eller «mulig treff 20. oktober 2026», til CSV. */
  function csvPostliste(h) {
    var p = sikkerPostliste(h) || (h.postliste || [])[0];
    if (!p) return "";
    return (p.niva === "sikker" ? "" : "mulig treff ") + norskDato(p.dato);
  }

  function lagCsv(utvalg) {
    var rader = [["Frist", "Dager igjen", "Høringsinstans", "Tittel", "Tema", "Avsender", "Prioritet",
      "Frist slik kilden skriver den", "Regionen er høringspart", "Høringsparter", "Saksfelt",
      "Mottatt av Gjøvik kommune", "KI-sammendrag", "Hvorfor relevant (KI)", "Ingress", "Lenke"]];
    utvalg.forEach(function (h) {
      var fristCsv = !h.frist ? "" : h.frist_maned ? MANEDER[deler(h.frist).maned - 1] + " " + deler(h.frist).ar : norskDato(h.frist);
      rader.push([fristCsv, h.dager === null || h.frist_maned ? "" : h.dager, h.instans,
        h.tittel, h.kategori, h.niva, h.prioritet, h.frist_tekst, (h.regionflagg || []).join(", "),
        (h.horingsparter || []).length ? kategoritekst(h) : (h.horingsparter_merknad || ""),
        (h.saksfelt || []).join(", "), csvPostliste(h), h.sammendrag || "", h.hvorfor_relevant || "", h.ingress || "", h.lenke]);
    });
    return "﻿" + rader.map(function (r) { return r.map(csvFelt).join(";"); }).join("\r\n") + "\r\n";
  }

  function lastNedCsv() {
    var innhold = lagCsv(synlige());
    var blob = new Blob([innhold], { type: "text/csv;charset=utf-8" });
    var a = el("a", { href: URL.createObjectURL(blob), download: "horinger-gjovikregionen-" + tilstand.iDag + ".csv" });
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 0);
  }

  // ---------- Oppstart ----------

  function visFeil(tekst) {
    var f = document.getElementById("feil");
    f.textContent = "";
    f.appendChild(el("p", { tekst: tekst }));
    f.hidden = false;
  }

  function hentJson(sti) {
    return fetch(sti, { cache: "no-cache" }).then(function (svar) {
      if (!svar.ok) throw new Error(sti + " svarte " + svar.status);
      return svar.json();
    });
  }

  function medDager(h) {
    h.frist = h.frist ? String(h.frist).slice(0, 10) : null;
    h.dager = h.frist ? dagerMellom(tilstand.iDag, h.frist) : null;
    if (h.frist_maned && h.dager !== null && h.dager < 0) {
      // Månedsfrist: åpen ut måneden, selv om den regnes fra den 1.
      var d = deler(h.frist);
      var sisteDag = new Date(Date.UTC(d.ar, d.maned, 0)).getUTCDate();
      var slutt = d.ar + "-" + String(d.maned).padStart(2, "0") + "-" + String(sisteDag).padStart(2, "0");
      if (dagerMellom(tilstand.iDag, slutt) >= 0) h.dager = 0;
    }
    return h;
  }

  /** Henter arkivet med utløpte høringer første gang de skal vises. */
  function hentArkiv() {
    if (tilstand.arkiv !== null || tilstand.arkivFeilet) return Promise.resolve();
    return hentJson("data/arkiv.json").then(function (data) {
      var finnes = {};
      tilstand.horinger.forEach(function (h) { finnes[h.id] = true; });
      tilstand.arkiv = (data.horinger || []).map(medDager).filter(function (h) {
        return !finnes[h.id] && h.dager !== null && h.dager < 0 && h.dager >= -ARKIV_DAGER;
      });
      tilstand.horinger = tilstand.horinger.concat(tilstand.arkiv);
    }).catch(function () { tilstand.arkivFeilet = true; }).then(function () {
      document.documentElement.setAttribute("data-arkiv", tilstand.arkivFeilet ? "feil" : "1");
    });
  }

  function oppdater() {
    if (lesFiltre().utlopte && tilstand.arkiv === null && !tilstand.arkivFeilet) {
      tegn();
      hentArkiv().then(tegn);
    } else {
      tegn();
    }
  }

  function nullstill() {
    settFiltre({ q: "", kategori: [], niva: [], prio: STANDARD_PRIO.slice(), regionpart: false, mottatt: false, utlopte: false, sort: "frist" });
    tegn();
    document.getElementById("sok").focus();
  }

  function start() {
    tilstand.iDag = dagensDato();
    var f = skjema();
    f.addEventListener("input", oppdater);
    f.addEventListener("change", oppdater);
    f.addEventListener("submit", function (e) { e.preventDefault(); });
    document.getElementById("nullstill").addEventListener("click", nullstill);
    document.getElementById("nullstill-tom").addEventListener("click", nullstill);
    document.getElementById("eksport").addEventListener("click", lastNedCsv);
    document.getElementById("sortering").addEventListener("change", tegn);
    document.getElementById("skriv-ut").addEventListener("click", function () { window.print(); });
    // Filtrene kan foldes sammen bare på smal skjerm. På bred skjerm står de alltid åpne.
    var smal = window.matchMedia("(max-width: 52rem)");
    var boks = document.getElementById("filtre-boks");
    if (smal.matches) boks.open = false;
    boks.querySelector("summary").addEventListener("click", function (e) {
      if (!smal.matches) e.preventDefault();
    });
    smal.addEventListener("change", function () { if (!smal.matches) boks.open = true; });

    hentJson("data/postliste_treff.json").then(tegnPostliste).catch(function () {
      document.getElementById("postliste").hidden = true;
    });
    Promise.allSettled([hentJson("data/horinger.json"), hentJson("data/status.json")]).then(function (svar) {
      var oppdatert = document.getElementById("oppdatert");
      if (svar[0].status !== "fulfilled") {
        oppdatert.textContent = "";
        visFeil("Klarte ikke å hente høringene. Last siden på nytt om litt. Vedvarer feilen, si fra til Gjøvikregionen Utvikling.");
        document.getElementById("eksport").disabled = true;
        document.getElementById("skriv-ut").disabled = true;
        document.getElementById("antall").textContent = "";
      } else {
        var data = svar[0].value;
        tilstand.horinger = (data.horinger || []).map(medDager);
        oppdatert.textContent = data.generert ? "Oppdatert " + norskTidspunkt(data.generert) + "." : "";
        sjekkAlder(data.generert);
        fyllValg("kategori", unike("kategori"));
        fyllValg("niva", unike("niva"));
        settFiltre(filtreFraAdresse());
      }
      var utlopte = svar[0].status === "fulfilled" && lesFiltre().utlopte;
      return (utlopte ? hentArkiv() : Promise.resolve()).then(function () { return svar; });
    }).then(function (svar) {
      if (svar[0].status === "fulfilled") tegn();
      if (svar[1].status === "fulfilled") {
        tegnStatus(svar[1].value);
      } else {
        document.getElementById("status-ingress").textContent = "Status for kildene er ikke tilgjengelig.";
        document.getElementById("status-tabell").hidden = true;
        document.getElementById("inaktive").hidden = true;
      }
      document.documentElement.setAttribute("data-klar", "1");
    });
  }

  // Gjøres tilgjengelig for testene.
  window.Horinger = { sokeform: sokeform, inneholder: inneholder, avstand: avstand, feilforklaring: feilforklaring, fristklasse: fristklasse, dagerMellom: dagerMellom, lagCsv: lagCsv, norskDato: norskDato };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
