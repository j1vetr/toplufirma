export type IndirimTipi = "yok" | "tutar" | "yuzde";

export interface FaturaKalemTutar {
  miktar: number;
  birimFiyat: number;
  kdvOrani: number;
}

export interface FaturaOzetHesabi {
  toplamTutar: number;
  indirimTutari: number;
  netMatrah: number;
  kdvTutari: number;
  genelToplam: number;
  hata: string | null;
}

export function faturaOzetHesapla(
  kalemler: FaturaKalemTutar[],
  indirimTipi: IndirimTipi,
  indirimDegeri: number,
): FaturaOzetHesabi {
  const araKurusList = kalemler.map(k => Math.round(Number(k.miktar || 0) * Number(k.birimFiyat || 0) * 100));
  const kdvOraniList = kalemler.map(k => Number(k.kdvOrani || 0));
  const toplamTutarKurus = araKurusList.reduce((s, a) => s + a, 0);

  let hata: string | null = null;
  let indirimTutariKurus = 0;

  if (indirimTipi !== "yok") {
    if (!Number.isFinite(indirimDegeri) || indirimDegeri < 0) {
      hata = "İndirim değeri 0 veya daha büyük olmalıdır";
    } else if (indirimTipi === "yuzde") {
      if (indirimDegeri > 100) {
        hata = "İndirim yüzdesi 0 ile 100 arasında olmalıdır";
      } else {
        indirimTutariKurus = Math.round(toplamTutarKurus * (Math.round(indirimDegeri * 100) / 10000));
      }
    } else if (indirimTipi === "tutar") {
      const tutarKurus = Math.round(indirimDegeri * 100);
      if (tutarKurus > toplamTutarKurus) {
        hata = "İndirim tutarı ara toplamdan büyük olamaz";
      } else {
        indirimTutariKurus = tutarKurus;
      }
    }
  }

  const netMatrahKurus = toplamTutarKurus - indirimTutariKurus;
  let kdvTutariKurus = 0;

  if (indirimTutariKurus === 0 || toplamTutarKurus === 0) {
    for (let i = 0; i < araKurusList.length; i++) {
      kdvTutariKurus += Math.round(araKurusList[i] * (kdvOraniList[i] / 100));
    }
  } else {
    const paylar = araKurusList.map((ara, index) => {
      const ham = (indirimTutariKurus * ara) / toplamTutarKurus;
      const taban = Math.floor(ham);
      return { index, taban, kalan: ham - taban };
    });
    const dagitilan = paylar.reduce((s, p) => s + p.taban, 0);
    const eksik = indirimTutariKurus - dagitilan;
    const sirali = [...paylar].sort((a, b) => b.kalan - a.kalan || a.index - b.index);
    const kalemIndirim = new Array<number>(araKurusList.length).fill(0);
    for (const p of paylar) kalemIndirim[p.index] = p.taban;
    for (let i = 0; i < eksik; i++) kalemIndirim[sirali[i].index] += 1;

    for (let i = 0; i < araKurusList.length; i++) {
      const indirimliAra = Math.max(0, araKurusList[i] - kalemIndirim[i]);
      kdvTutariKurus += Math.round(indirimliAra * (kdvOraniList[i] / 100));
    }
  }

  return {
    toplamTutar: toplamTutarKurus / 100,
    indirimTutari: indirimTutariKurus / 100,
    netMatrah: netMatrahKurus / 100,
    kdvTutari: kdvTutariKurus / 100,
    genelToplam: (netMatrahKurus + kdvTutariKurus) / 100,
    hata,
  };
}
