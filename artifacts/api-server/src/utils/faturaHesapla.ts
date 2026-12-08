export type IndirimTipi = "yok" | "tutar" | "yuzde";

export interface FaturaKalemGirdi {
  aciklama: string;
  birim?: string;
  miktar: number;
  birimFiyat: number;
  kdvOrani: number;
}

export interface HesaplananKalem {
  aciklama: string;
  birim: string;
  miktar: string;
  birimFiyat: string;
  kdvOrani: string;
  araToplam: string;
  kdvTutari: string;
  genelToplam: string;
}

export interface FaturaHesapSonucu {
  kalemRows: HesaplananKalem[];
  toplamTutarKurus: number;
  indirimTipi: IndirimTipi;
  indirimDegeri: number;
  indirimTutariKurus: number;
  netMatrahKurus: number;
  kdvTutariKurus: number;
  genelToplamKurus: number;
  toplamTutar: string;
  indirimDegeriStr: string;
  indirimTutari: string;
  kdvTutari: string;
  genelToplam: string;
}

const GECERLI_INDIRIM_TIPLERI: readonly string[] = ["yok", "tutar", "yuzde"];

export function faturaTutarHesapla(
  kalemler: FaturaKalemGirdi[],
  rawIndirimTipi?: unknown,
  rawIndirimDegeri?: unknown,
): { ok: true; data: FaturaHesapSonucu } | { ok: false; error: string } {
  const tipStr = rawIndirimTipi == null || rawIndirimTipi === "" ? "yok" : String(rawIndirimTipi);
  if (!GECERLI_INDIRIM_TIPLERI.includes(tipStr)) {
    return { ok: false, error: "Geçersiz indirim türü" };
  }
  let indirimTipi = tipStr as IndirimTipi;

  let indirimDegeri = 0;
  if (indirimTipi !== "yok") {
    const parsed = rawIndirimDegeri == null || rawIndirimDegeri === "" ? 0 : Number(rawIndirimDegeri);
    if (!Number.isFinite(parsed) || parsed < 0) {
      return { ok: false, error: "İndirim değeri 0 veya daha büyük olmalıdır" };
    }
    indirimDegeri = Math.round(parsed * 100) / 100;
    if (indirimDegeri === 0) {
      indirimTipi = "yok";
    } else if (indirimTipi === "yuzde" && indirimDegeri > 100) {
      return { ok: false, error: "İndirim yüzdesi 0 ile 100 arasında olmalıdır" };
    }
  }

  const araKurusList: number[] = [];
  const kdvOraniList: number[] = [];
  const kalemRows: HesaplananKalem[] = [];
  let toplamTutarKurus = 0;

  for (const k of kalemler) {
    const miktar = Number(k.miktar);
    const birimFiyat = Number(k.birimFiyat);
    const kdvOrani = Number(k.kdvOrani);
    if (!Number.isFinite(miktar) || !Number.isFinite(birimFiyat) || !Number.isFinite(kdvOrani) || miktar < 0 || birimFiyat < 0 || kdvOrani < 0) {
      return { ok: false, error: "Kalem tutarları geçersiz" };
    }
    const araKurus = Math.round(miktar * birimFiyat * 100);
    const kdvKurus = Math.round(araKurus * (kdvOrani / 100));
    araKurusList.push(araKurus);
    kdvOraniList.push(kdvOrani);
    toplamTutarKurus += araKurus;

    kalemRows.push({
      aciklama: k.aciklama,
      birim: k.birim || "Pcs",
      miktar: String(miktar),
      birimFiyat: String(birimFiyat),
      kdvOrani: String(kdvOrani),
      araToplam: (araKurus / 100).toFixed(2),
      kdvTutari: (kdvKurus / 100).toFixed(2),
      genelToplam: ((araKurus + kdvKurus) / 100).toFixed(2),
    });
  }

  let indirimTutariKurus = 0;
  if (indirimTipi === "tutar") {
    indirimTutariKurus = Math.round(indirimDegeri * 100);
    if (indirimTutariKurus > toplamTutarKurus) {
      return { ok: false, error: "İndirim tutarı ara toplamdan büyük olamaz" };
    }
  } else if (indirimTipi === "yuzde") {
    indirimTutariKurus = Math.round(toplamTutarKurus * (indirimDegeri / 100));
  }

  const netMatrahKurus = toplamTutarKurus - indirimTutariKurus;

  let kdvTutariKurus = 0;
  if (indirimTutariKurus === 0 || toplamTutarKurus === 0) {
    for (let i = 0; i < araKurusList.length; i++) {
      kdvTutariKurus += Math.round(araKurusList[i] * (kdvOraniList[i] / 100));
    }
  } else {
    // Karma KDV oranlarında indirimi kalem ara toplamları oranında en büyük kalan yöntemiyle dağıt.
    const paylar = araKurusList.map((ara, index) => {
      const ham = (indirimTutariKurus * ara) / toplamTutarKurus;
      const taban = Math.floor(ham);
      return { index, taban, kalan: ham - taban };
    });
    let dagitilan = paylar.reduce((s, p) => s + p.taban, 0);
    const eksik = indirimTutariKurus - dagitilan;
    const sirali = [...paylar].sort((a, b) => b.kalan - a.kalan || a.index - b.index);
    const kalemIndirim = new Array<number>(araKurusList.length).fill(0);
    for (const p of paylar) kalemIndirim[p.index] = p.taban;
    for (let i = 0; i < eksik; i++) {
      kalemIndirim[sirali[i].index] += 1;
      dagitilan += 1;
    }

    for (let i = 0; i < araKurusList.length; i++) {
      const indirimliAra = Math.max(0, araKurusList[i] - kalemIndirim[i]);
      kdvTutariKurus += Math.round(indirimliAra * (kdvOraniList[i] / 100));
    }
  }

  const genelToplamKurus = netMatrahKurus + kdvTutariKurus;

  return {
    ok: true,
    data: {
      kalemRows,
      toplamTutarKurus,
      indirimTipi,
      indirimDegeri,
      indirimTutariKurus,
      netMatrahKurus,
      kdvTutariKurus,
      genelToplamKurus,
      toplamTutar: (toplamTutarKurus / 100).toFixed(2),
      indirimDegeriStr: indirimDegeri.toFixed(2),
      indirimTutari: (indirimTutariKurus / 100).toFixed(2),
      kdvTutari: (kdvTutariKurus / 100).toFixed(2),
      genelToplam: (genelToplamKurus / 100).toFixed(2),
    },
  };
}
