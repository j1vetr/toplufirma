import { Router } from "express";
import { db } from "@workspace/db";
import { faturalar, faturaKalemleri, firmalar, gemiler, odemeler, faturaSerileri, bankaHesaplari, firmaEpostaAyarlari, tekrarlayanFaturalar, tekrarlayanFaturaKalemleri, gonderiGecmisi } from "@workspace/db";
import { eq, sql, and, desc } from "drizzle-orm";
import { requireYazma, sirketErisimKontrol, sirketlerFiltrele, firmaYazmaDenetimi } from "../middleware/auth";
import { tahsilatEslesmeleri } from "@workspace/db";
import { finansKilidi, faturaOdenenKurus, faturaDurumuHesapla } from "../utils/faturaTahsilat";
import { faturaTutarHesapla } from "../utils/faturaHesapla";
import { epostaAlicilari } from "../lib/epostaAlicilari";
import { epostaGonderVeKaydet } from "../lib/epostaGonderim";
import { emailSablonuOlustur } from "../lib/emailSablonu";
import { faturaNoTahsisEt } from "../lib/faturaNo";
import { faturaDosyaAdi, pdfDisposition } from "../lib/faturaDosyaAdi";
import ExcelJS from "exceljs";
import { createRequire } from "node:module";
import path from "node:path";
import type { TDocumentDefinitions, TableCell } from "pdfmake/interfaces";

const _req = createRequire(import.meta.url);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const _pdfmake = _req("pdfmake") as any;
const _pdfmakeDir = path.dirname(_req.resolve("pdfmake/package.json"));
_pdfmake.fonts = {
  Roboto: {
    normal:      path.join(_pdfmakeDir, "fonts/Roboto/Roboto-Regular.ttf"),
    bold:        path.join(_pdfmakeDir, "fonts/Roboto/Roboto-Medium.ttf"),
    italics:     path.join(_pdfmakeDir, "fonts/Roboto/Roboto-Italic.ttf"),
    bolditalics: path.join(_pdfmakeDir, "fonts/Roboto/Roboto-MediumItalic.ttf"),
  },
};
_pdfmake.setLocalAccessPolicy(() => true);

const router = Router();

router.get("/faturalar", async (req, res) => {
  try {
    const { catiFirmaId, bagliFirmaId, durum, paraBirimi, baslangicTarihi, bitisTarihi } = req.query as Record<string, string>;

    let rows = await db
      .select({ f: faturalar, catiFirmaAd: firmalar.ad, gemiAd: gemiler.ad })
      .from(faturalar)
      .leftJoin(firmalar, eq(faturalar.catiFirmaId, firmalar.id))
      .leftJoin(gemiler, eq(faturalar.gemiId, gemiler.id))
      .orderBy(faturalar.faturaTarihi);

    const { rows: scoped, yetkisiz } = sirketlerFiltrele(
      rows.map(r => ({ ...r, catiFirmaId: r.f.catiFirmaId })),
      req, catiFirmaId
    );
    if (yetkisiz) { res.status(403).json({ error: "Bu firmaya erişim izniniz yok" }); return; }
    rows = rows.filter(r => scoped.some(s => s.f.id === r.f.id));

    if (bagliFirmaId) rows = rows.filter(r => r.f.bagliFirmaId === Number(bagliFirmaId));
    if (durum) rows = rows.filter(r => r.f.durum === durum);
    if (paraBirimi) rows = rows.filter(r => r.f.paraBirimi === paraBirimi);
    if (baslangicTarihi) rows = rows.filter(r => r.f.faturaTarihi >= baslangicTarihi);
    if (bitisTarihi) rows = rows.filter(r => r.f.faturaTarihi <= bitisTarihi);

    const bagliAds = await bagliAdlariGetir();
    const odenenler = await hesaplaOdenenler();
    res.json(rows.map(r => formatFatura(r.f, r.catiFirmaAd, bagliAds[r.f.bagliFirmaId ?? 0], r.gemiAd, odenenler[r.f.id] ?? 0, r.f.grupFirmaId ? bagliAds[r.f.grupFirmaId] ?? null : null)));
  } catch {
    res.status(500).json({ error: "Faturalar listelenemedi" });
  }
});

router.post("/faturalar", requireYazma, async (req, res) => {
  try {
    const { catiFirmaId, bagliFirmaId, grupFirmaId, gemiId, faturaSerisiId, faturaAdi, faturaTarihi, vadeTarihi, paraBirimi, indirimTipi, indirimDegeri, notlar, aciklama, kalemler, tekrarlat, manuelFaturaNo, durumOverride } = req.body;
    req.log.info({ catiFirmaId, bagliFirmaId, grupFirmaId, gemiId, faturaTarihi, vadeTarihi, kalemSayisi: kalemler?.length }, "[fatura-yeni] body alındı");
    if (!catiFirmaId || !bagliFirmaId || !faturaTarihi || !vadeTarihi || !kalemler?.length) {
      req.log.warn({ catiFirmaId, bagliFirmaId, faturaTarihi, vadeTarihi, kalemSayisi: kalemler?.length }, "[fatura-yeni] zorunlu alan eksik");
      res.status(400).json({ error: "Zorunlu alanlar eksik" }); return;
    }
    if (!sirketErisimKontrol(Number(catiFirmaId), req)) { res.status(403).json({ error: "Bu firmaya erişim izniniz yok" }); return; }

    const [bagliFirma] = await db.select({ uid: firmalar.ustFirmaId }).from(firmalar).where(eq(firmalar.id, Number(bagliFirmaId)));
    req.log.info({ bagliFirmaId, bulunanUstFirmaId: bagliFirma?.uid ?? null, catiFirmaId }, "[fatura-yeni] bağlı firma kontrolü");
    if (!bagliFirma || (bagliFirma.uid !== null && bagliFirma.uid !== Number(catiFirmaId))) {
      req.log.warn({ bagliFirmaId, bulunanUstFirmaId: bagliFirma?.uid ?? null, catiFirmaId }, "[fatura-yeni] bağlı firma eşleşmedi");
      res.status(400).json({ error: "Belirtilen bağlı firma bu çatı firmaya ait değil" }); return;
    }

    if (grupFirmaId) {
      const [grup] = await db.select({ tip: firmalar.tip }).from(firmalar).where(eq(firmalar.id, Number(grupFirmaId)));
      if (!grup || grup.tip !== "grup") {
        req.log.warn({ grupFirmaId, tip: grup?.tip }, "[fatura-yeni] grup firma geçersiz");
        res.status(400).json({ error: "Belirtilen çatı (grup) firma geçersiz" }); return;
      }
    }

    if (gemiId) {
      const [gemiRow] = await db.select({ uid: firmalar.ustFirmaId })
        .from(gemiler).leftJoin(firmalar, eq(gemiler.firmaId, firmalar.id))
        .where(eq(gemiler.id, Number(gemiId)));
      if (!gemiRow || (gemiRow.uid !== null && gemiRow.uid !== Number(catiFirmaId))) {
        req.log.warn({ gemiId, gemiUstFirmaId: gemiRow?.uid ?? null, catiFirmaId }, "[fatura-yeni] gemi eşleşmedi");
        res.status(400).json({ error: "Belirtilen gemi bu firmaya ait değil" }); return;
      }
    }

    const GECERLI_DURUM = ["acik", "odendi", "kismi_odendi", "taslak", "iptal"] as const;
    const faturaOlusturmaDurumu = GECERLI_DURUM.includes(durumOverride) ? durumOverride : "acik";

    const manuelNo: string = manuelFaturaNo?.trim() ?? "";
    if (!manuelNo && faturaSerisiId) {
      const [seri] = await db.select().from(faturaSerileri).where(eq(faturaSerileri.id, faturaSerisiId));
      if (!seri || seri.catiFirmaId !== Number(catiFirmaId)) {
        req.log.warn({ faturaSerisiId, seriCatiFirmaId: seri?.catiFirmaId, catiFirmaId }, "[fatura-yeni] seri eşleşmedi");
        res.status(400).json({ error: "Belirtilen fatura serisi bu firmaya ait değil" }); return;
      }
    }
    const hesapSonucu = faturaTutarHesapla(
      kalemler as { aciklama: string; miktar: number; birimFiyat: number; kdvOrani: number; birim?: string }[],
      indirimTipi,
      indirimDegeri,
    );
    if (!hesapSonucu.ok) {
      res.status(400).json({ error: hesapSonucu.error }); return;
    }
    const hesap = hesapSonucu.data;

    // Numara tahsisi ve fatura eklemesi tek transaction'da: seri sayacı atomik
    // artırılır, count+1 advisory lock altında hesaplanır; tüm fatura yazarları
    // aynı mekanizmayı kullandığı için çakışan numara üretilmez.
    const fatura = await db.transaction(async (tx) => {
      const tahsis = manuelNo
        ? { faturaNo: manuelNo, faturaSerisiId: faturaSerisiId ?? null }
        : await faturaNoTahsisEt(tx, Number(catiFirmaId), faturaSerisiId ?? null);
      const [f] = await tx.insert(faturalar).values({
        catiFirmaId, bagliFirmaId, grupFirmaId: grupFirmaId ? Number(grupFirmaId) : null,
        gemiId: gemiId ?? null, faturaSerisiId: tahsis.faturaSerisiId,
        faturaNo: tahsis.faturaNo, faturaAdi: faturaAdi ?? null, faturaTarihi, vadeTarihi, paraBirimi: paraBirimi ?? "USD",
        durum: faturaOlusturmaDurumu,
        toplamTutar: hesap.toplamTutar,
        indirimTipi: hesap.indirimTipi,
        indirimDegeri: hesap.indirimDegeriStr,
        indirimTutari: hesap.indirimTutari,
        kdvTutari: hesap.kdvTutari,
        genelToplam: hesap.genelToplam,
        notlar, aciklama,
      }).returning();

      for (const k of hesap.kalemRows) {
        await tx.insert(faturaKalemleri).values({ faturaId: f.id, ...k });
      }
      // "Ödendi" olarak oluşturulan fatura da tahsilat kaydı olmadan kalmasın.
      if (f.durum === "odendi") await odendiTahsilatTamamla(tx, f);
      return f;
    });

    if (tekrarlat) {
      const ilkKalem = (kalemler as { aciklama: string; miktar: number; birimFiyat: number; kdvOrani: number }[])[0];
      const sonraki = new Date(faturaTarihi);
      sonraki.setMonth(sonraki.getMonth() + 1);
      const [tr] = await db.insert(tekrarlayanFaturalar).values({
        catiFirmaId, bagliFirmaId, grupFirmaId: grupFirmaId ? Number(grupFirmaId) : null, gemiId: gemiId ?? null,
        aciklama: aciklama ?? ilkKalem.aciklama,
        birimFiyat: String(ilkKalem.birimFiyat),
        kdvOrani: String(ilkKalem.kdvOrani),
        paraBirimi: paraBirimi ?? "USD",
        sonrakiTarih: sonraki.toISOString().split("T")[0],
        aktif: true,
      }).returning();

      for (const k of kalemler as { aciklama: string; miktar: number; birimFiyat: number; kdvOrani: number; birim?: string }[]) {
        await db.insert(tekrarlayanFaturaKalemleri).values({
          tekrarlayanFaturaId: tr.id,
          aciklama: k.aciklama,
          birim: k.birim ?? "Pcs",
          miktar: String(k.miktar),
          birimFiyat: String(k.birimFiyat),
          kdvOrani: String(k.kdvOrani),
        });
      }
    }

    res.status(201).json(formatFatura(fatura, null, null, null, 0));
  } catch {
    res.status(500).json({ error: "Fatura oluşturulamadı" });
  }
});

type DbVeyaTx = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Fatura elle "odendi" işaretlendiğinde muhasebeyi tutarlı tutar: faturanın
 * kalan tutarı kadar otomatik tahsilat kaydı oluşturur. Böylece cari ekstre
 * (tahsilatı yalnızca ödeme kayıtlarından hesaplar) ödenen faturayı borç
 * olarak göstermez. Kalan yoksa hiçbir şey yapmaz — tekrar çağrılması güvenlidir.
 *
 * `fat` durum güncellemesi SONRASINI yansıtan fatura satırı olmalı ve çağıran
 * tarafından aynı transaction içinde FOR UPDATE ile kilitlenmiş olmalı
 * (yeni eklenen satırlar zaten transaction'a aittir). Eşzamanlı ödeme
 * kayıtlarıyla yarışta çift tahsilat oluşmaması bu kilide dayanır.
 */
async function odendiTahsilatTamamla(tx: DbVeyaTx, fat: typeof faturalar.$inferSelect) {
  if (fat.durum !== "odendi") return;
  const odenenKurus = await faturaOdenenKurus(tx, fat);
  const kalanKurus = Math.round(Number(fat.genelToplam) * 100) - odenenKurus;
  if (kalanKurus <= 0) return;
  await tx.insert(odemeler).values({
    catiFirmaId: fat.catiFirmaId,
    bagliFirmaId: fat.bagliFirmaId,
    gemiId: fat.gemiId,
    faturaId: fat.id,
    tip: "tahsilat",
    tarih: new Date().toISOString().split("T")[0],
    tutar: String(kalanKurus / 100),
    paraBirimi: fat.paraBirimi,
    odemeYontemi: "banka_havalesi",
    aciklama: `${fat.faturaNo} ödendi olarak işaretlendi (otomatik tahsilat)`,
    // Kalıcı köken işareti: geri alma silmesi buna dayanır, açıklamaya değil.
    otomatik: true,
  });
}

/**
 * "Ödendi" işareti geri alındığında otomatik oluşturulan tahsilat kayıtlarını
 * siler; elle girilen tahsilatlara dokunmaz. Otomatik kayıtlar kalıcı
 * `otomatik` kolonundan tanınır (bkz. odendiTahsilatTamamla) — açıklama metni
 * kullanıcı tarafından düzenlenebildiğinden ayırt etmeye uygun değildir.
 * Kolonun eklenmesinden önceki eski kayıtlar bilinçli olarak "elle girilmiş"
 * kabul edilir (backfill yok) ve hiçbir zaman otomatik silinmez.
 * Fatura satırı çağıran tarafından aynı transaction'da FOR UPDATE ile
 * kilitlenmiş olmalı — böylece eşzamanlı işaretle/geri-al yarışı oluşmaz.
 */
async function odendiTahsilatGeriAl(tx: DbVeyaTx, faturaId: number) {
  await tx.delete(odemeler).where(and(
    eq(odemeler.faturaId, faturaId),
    eq(odemeler.tip, "tahsilat"),
    eq(odemeler.otomatik, true),
  ));
}

router.patch("/faturalar/toplu-durum", requireYazma, async (req, res) => {
  try {
    const { ids, durum } = req.body as { ids?: number[]; durum?: string };
    if (!ids?.length || !durum) { res.status(400).json({ error: "ids ve durum zorunludur" }); return; }
    const izinliDurumlar = ["taslak", "acik", "kismi_odendi", "odendi", "iptal"];
    if (!izinliDurumlar.includes(durum)) { res.status(400).json({ error: "Geçersiz durum" }); return; }

    let guncellenen = 0;
    for (const id of ids) {
      const [existing] = await db.select().from(faturalar).where(eq(faturalar.id, id));
      if (!existing) continue;
      if (!sirketErisimKontrol(existing.catiFirmaId, req)) continue;
      if (!firmaYazmaDenetimi(existing.catiFirmaId, req)) continue;
      // Durum güncellemesi + otomatik tahsilat tek transaction'da, satır kilitli:
      // eşzamanlı istekler aynı kalanı görüp çift tahsilat oluşturamaz.
      await db.transaction(async (tx) => {
        await finansKilidi(tx, existing.catiFirmaId);
        const [fat] = await tx.select().from(faturalar).where(eq(faturalar.id, id)).for("update");
        if (!fat) return;
        const [guncel] = await tx.update(faturalar)
          .set({ durum: durum as typeof faturalar.$inferSelect["durum"] })
          .where(eq(faturalar.id, id))
          .returning();
        if (durum === "odendi") await odendiTahsilatTamamla(tx, guncel);
        // Ödendi işareti geri alındıysa otomatik tahsilat da geri alınır ki
        // fatura açık görünürken bakiye sıfır kalmasın.
        else if (fat.durum === "odendi") await odendiTahsilatGeriAl(tx, id);
        await faturaDurumuHesapla(tx, id);
      });
      guncellenen++;
    }
    res.json({ guncellenen });
  } catch {
    res.status(500).json({ error: "Toplu güncelleme başarısız" });
  }
});

router.get("/faturalar/excel", async (req, res) => {
  try {
    const { catiFirmaId, arama, durum, baslangicTarihi, bitisTarihi, paraBirimi } = req.query as Record<string, string>;
    if (catiFirmaId && !sirketErisimKontrol(Number(catiFirmaId), req)) {
      res.status(403).json({ error: "Bu firmaya erişim izniniz yok" }); return;
    }

    let rows = await db
      .select({ f: faturalar, catiFirmaAd: firmalar.ad, gemiAd: gemiler.ad })
      .from(faturalar)
      .leftJoin(firmalar, eq(faturalar.catiFirmaId, firmalar.id))
      .leftJoin(gemiler, eq(faturalar.gemiId, gemiler.id))
      .orderBy(faturalar.faturaTarihi);

    const { rows: scoped, yetkisiz } = sirketlerFiltrele(
      rows.map(r => ({ ...r, catiFirmaId: r.f.catiFirmaId })), req, catiFirmaId
    );
    if (yetkisiz) { res.status(403).json({ error: "Bu firmaya erişim izniniz yok" }); return; }
    rows = rows.filter(r => scoped.some(s => s.f.id === r.f.id));

    const bagliAds = await bagliAdlariGetir();

    if (arama) {
      const q = arama.toLowerCase();
      rows = rows.filter(r =>
        r.f.faturaNo?.toLowerCase().includes(q) ||
        (bagliAds[r.f.bagliFirmaId ?? 0] ?? "").toLowerCase().includes(q)
      );
    }
    if (durum && durum !== "tumu") rows = rows.filter(r => r.f.durum === durum);
    if (paraBirimi && paraBirimi !== "tumu") rows = rows.filter(r => r.f.paraBirimi === paraBirimi);
    if (baslangicTarihi) rows = rows.filter(r => r.f.faturaTarihi >= baslangicTarihi);
    if (bitisTarihi) rows = rows.filter(r => r.f.faturaTarihi <= bitisTarihi);

    const wb = new ExcelJS.Workbook();
    wb.creator = "Muhasebe Paneli";
    const ws = wb.addWorksheet("Faturalar");
    ws.columns = [
      { header: "Fatura No", key: "faturaNo", width: 16 },
      { header: "Çatı Firma", key: "catiFirmaAd", width: 28 },
      { header: "Cari / Bağlı Firma", key: "bagliFirmaAd", width: 28 },
      { header: "Gemi", key: "gemiAd", width: 20 },
      { header: "Fatura Tarihi", key: "faturaTarihi", width: 14 },
      { header: "Vade Tarihi", key: "vadeTarihi", width: 14 },
      { header: "Para Birimi", key: "paraBirimi", width: 12 },
      { header: "Toplam Tutar", key: "toplamTutar", width: 14 },
      { header: "İndirim", key: "indirimTutari", width: 12 },
      { header: "KDV", key: "kdvTutari", width: 12 },
      { header: "Genel Toplam", key: "genelToplam", width: 14 },
      { header: "Durum", key: "durum", width: 14 },
      { header: "Açıklama", key: "aciklama", width: 40 },
    ];
    ws.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
    ws.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF0070D1" } };

    for (const r of rows) {
      ws.addRow({
        faturaNo: r.f.faturaNo, catiFirmaAd: r.catiFirmaAd,
        bagliFirmaAd: bagliAds[r.f.bagliFirmaId ?? 0] ?? null,
        gemiAd: r.gemiAd, faturaTarihi: r.f.faturaTarihi, vadeTarihi: r.f.vadeTarihi,
        paraBirimi: r.f.paraBirimi, toplamTutar: Number(r.f.toplamTutar),
        indirimTutari: Number(r.f.indirimTutari ?? 0),
        kdvTutari: Number(r.f.kdvTutari), genelToplam: Number(r.f.genelToplam),
        durum: r.f.durum, aciklama: r.f.aciklama,
      });
    }

    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", "attachment; filename=\"faturalar.xlsx\"");
    await wb.xlsx.write(res);
    res.end();
  } catch {
    res.status(500).json({ error: "Excel export başarısız" });
  }
});

router.get("/faturalar/:id", async (req, res) => {
  try {
    const id = Number(req.params.id);
    const [row] = await db
      .select({ f: faturalar, catiFirmaAd: firmalar.ad, catiFirmaLogoUrl: firmalar.logo, gemiAd: gemiler.ad, gemiImo: gemiler.imoNumarasi })
      .from(faturalar)
      .leftJoin(firmalar, eq(faturalar.catiFirmaId, firmalar.id))
      .leftJoin(gemiler, eq(faturalar.gemiId, gemiler.id))
      .where(eq(faturalar.id, id));
    if (!row) { res.status(404).json({ error: "Fatura bulunamadı" }); return; }
    if (!sirketErisimKontrol(row.f.catiFirmaId, req)) { res.status(403).json({ error: "Bu kayda erişim izniniz yok" }); return; }

    const [bagliRow] = row.f.bagliFirmaId ? await db.select({ ad: firmalar.ad, adres: firmalar.adres, eposta: firmalar.eposta }).from(firmalar).where(eq(firmalar.id, row.f.bagliFirmaId)) : [undefined];
    const bagliFirmaAd = bagliRow?.ad ?? null;
    const bagliFirmaAdres = bagliRow?.adres ?? null;
    const grupFirmaAd = row.f.grupFirmaId ? (await db.select({ ad: firmalar.ad }).from(firmalar).where(eq(firmalar.id, row.f.grupFirmaId)))[0]?.ad ?? null : null;
    const kalemler = await db.select().from(faturaKalemleri).where(eq(faturaKalemleri.faturaId, id));
    const ods = await db.select().from(odemeler).where(eq(odemeler.faturaId, id));
    const odenen = await faturaOdenenKurus(db, row.f) / 100;

    res.json({
      ...formatFatura(row.f, row.catiFirmaAd, bagliFirmaAd, row.gemiAd, odenen, grupFirmaAd),
      catiFirmaLogoUrl: row.catiFirmaLogoUrl ?? null,
      bagliFirmaAdres,
      bagliFirmaEposta: bagliRow?.eposta ?? null,
      gemiAdImo: row.gemiAd ? `${row.gemiAd}${row.gemiImo ? ` (${row.gemiImo})` : ""}` : null,
      kalemler: kalemler.map(k => ({
        id: k.id, faturaId: k.faturaId, aciklama: k.aciklama, birim: k.birim,
        miktar: Number(k.miktar), birimFiyat: Number(k.birimFiyat),
        kdvOrani: Number(k.kdvOrani), araToplam: Number(k.araToplam),
        kdvTutari: Number(k.kdvTutari), genelToplam: Number(k.genelToplam),
      })),
      odemeler: ods.map(o => ({
        id: o.id, catiFirmaId: o.catiFirmaId, bagliFirmaId: o.bagliFirmaId, faturaId: o.faturaId,
        tip: o.tip, tarih: o.tarih, tutar: Number(o.tutar), paraBirimi: o.paraBirimi,
        odemeYontemi: o.odemeYontemi, aciklama: o.aciklama, olusturmaTarihi: o.olusturmaTarihi,
        catiFirmaAd: null, bagliFirmaAd: null, gemiId: o.gemiId, gemiAd: null,
        bankaHesabiId: o.bankaHesabiId, bankaHesabiAd: null, faturaNo: row.f.faturaNo,
      })),
    });
  } catch {
    res.status(500).json({ error: "Fatura getirilemedi" });
  }
});

router.get("/faturalar/:id/pdf", async (req, res) => {
  try {
    const id = Number(req.params.id);
    const [row] = await db
      .select({ f: faturalar, catiFirmaAd: firmalar.ad, gemiAd: gemiler.ad, gemiImo: gemiler.imoNumarasi })
      .from(faturalar)
      .leftJoin(firmalar, eq(faturalar.catiFirmaId, firmalar.id))
      .leftJoin(gemiler, eq(faturalar.gemiId, gemiler.id))
      .where(eq(faturalar.id, id));
    if (!row) { res.status(404).json({ error: "Fatura bulunamadı" }); return; }
    if (!sirketErisimKontrol(row.f.catiFirmaId, req)) { res.status(403).json({ error: "Bu kayda erişim izniniz yok" }); return; }

    const [catiFirmaRow] = await db.select().from(firmalar).where(eq(firmalar.id, row.f.catiFirmaId));
    const [bagliFirmaRow] = row.f.bagliFirmaId ? await db.select({ ad: firmalar.ad, adres: firmalar.adres }).from(firmalar).where(eq(firmalar.id, row.f.bagliFirmaId)) : [undefined];
    const bagliFirmaAd = bagliFirmaRow?.ad ?? null;
    const bagliFirmaAdres = bagliFirmaRow?.adres ?? null;
    const gemiAd = row.gemiAd ?? null;
    const gemiImo = row.gemiImo ?? null;
    const kalemler = await db.select().from(faturaKalemleri).where(eq(faturaKalemleri.faturaId, id));
    const ods = await db.select().from(odemeler).where(eq(odemeler.faturaId, id));
    const odenen = ods.filter(o => o.tip === "tahsilat" && o.paraBirimi === row.f.paraBirimi).reduce((s, o) => s + Number(o.tutar), 0);
    const bankalar = await db.select().from(bankaHesaplari).where(and(eq(bankaHesaplari.catiFirmaId, row.f.catiFirmaId), eq(bankaHesaplari.faturadaGoster, true)));
    const f = row.f;

    const durumEtiket = f.durum === "odendi" ? "PAID" : f.durum === "acik" ? "UNPAID" : "PARTIALLY PAID";
    const kalan = Math.max(0, Number(f.genelToplam) - odenen);
    const tutarYazi = sayiyiIngilizceYaz(Number(f.genelToplam), f.paraBirimi);

    const bankaIcerikleri = bankalar.map(b => {
      const ibanlar = (b.ibanlar && Object.keys(b.ibanlar as Record<string, string>).length > 0)
        ? (b.ibanlar as Record<string, string>)
        : (b.iban && b.paraBirimi ? { [b.paraBirimi]: b.iban } : {});
      const satirlar: [string, string][] = [];
      if (b.bankaAdi) satirlar.push(["Bank Name", b.bankaAdi]);
      if (b.hesapAdi) satirlar.push(["Account Name", b.hesapAdi]);
      for (const [pb, iban] of Object.entries(ibanlar)) {
        satirlar.push([`${pb} IBAN`, iban]);
      }
      if (b.swift) satirlar.push(["SWIFT", b.swift]);
      return {
        table: {
          widths: [90, "*"],
          body: satirlar.map(([label, value]) => [
            { text: label, bold: true, fontSize: 10 },
            { text: value, fontSize: 10 },
          ]),
        },
        layout: { hLineWidth: () => 0, vLineWidth: () => 0, paddingTop: (i: number) => i === 0 ? 0 : 2, paddingBottom: () => 2 },
        marginBottom: 12,
      };
    });

    const docDefinition: TDocumentDefinitions = {
      defaultStyle: { font: "Roboto", fontSize: 10 },
      pageMargins: [40, 60, 40, 60],
      content: [
        {
          columns: [
            catiFirmaRow?.logo
              ? { image: catiFirmaRow.logo, width: 180, marginBottom: 4 }
              : {
                  stack: [
                    { text: catiFirmaRow?.ad ?? row.catiFirmaAd ?? "", style: "sirketAd" },
                    ...(catiFirmaRow?.adres ? [{ text: catiFirmaRow.adres, color: "#555", fontSize: 9, marginTop: 2 }] : []),
                    ...((catiFirmaRow?.telefon || catiFirmaRow?.eposta) ? [{ text: [catiFirmaRow?.telefon, catiFirmaRow?.eposta].filter(Boolean).join("  |  "), color: "#555", fontSize: 9, marginTop: 1 }] : []),
                  ],
                },
            {
              stack: [
                { text: catiFirmaRow?.ad ?? row.catiFirmaAd ?? "", style: "sirketAd", alignment: "right" as const },
                ...(catiFirmaRow?.adres ? [{ text: catiFirmaRow.adres, color: "#555", fontSize: 9, marginTop: 2, alignment: "right" as const }] : []),
                ...((catiFirmaRow?.telefon || catiFirmaRow?.eposta) ? [{ text: [catiFirmaRow?.telefon, catiFirmaRow?.eposta].filter(Boolean).join("  |  "), color: "#555", fontSize: 9, marginTop: 1, alignment: "right" as const }] : []),
                ...(catiFirmaRow?.vergiNo ? [{ text: `Tax No: ${catiFirmaRow.vergiNo}${catiFirmaRow.vergiDairesi ? ` — ${catiFirmaRow.vergiDairesi}` : ""}`, color: "#555", fontSize: 9, marginTop: 1, alignment: "right" as const }] : []),
              ],
              width: "*",
            },
          ],
          marginBottom: 16,
        },
        { canvas: [{ type: "line", x1: 0, y1: 0, x2: 515, y2: 0, lineWidth: 2, lineColor: "#0070d1" }], marginBottom: 16 },
        {
          columns: [
            {
              width: "*",
              stack: [
                { text: "INVOICE DETAILS", style: "bolumBaslik" },
                {
                  table: {
                    widths: [62, "*"],
                    body: [
                      [{ text: "Invoice No:", bold: true, fontSize: 9 }, { text: f.faturaNo, bold: true, color: "#0070d1", fontSize: 9 }],
                      [{ text: "Date:", bold: true, fontSize: 9 }, { text: f.faturaTarihi, fontSize: 9 }],
                      [{ text: "Due Date:", bold: true, fontSize: 9 }, { text: f.vadeTarihi, fontSize: 9 }],
                      [{ text: "Currency:", bold: true, fontSize: 9 }, { text: f.paraBirimi, fontSize: 9 }],
                      ...(gemiAd ? [[{ text: "Ship:", bold: true, fontSize: 9 }, { text: gemiAd, fontSize: 9 }]] : []),
                      ...(gemiImo ? [[{ text: "Ship IMO:", bold: true, fontSize: 9 }, { text: String(gemiImo), fontSize: 9 }]] : []),
                    ] as unknown as TableCell[][],
                  },
                  layout: { hLineWidth: () => 0, vLineWidth: () => 0, paddingTop: (i: number) => (i === 0 ? 5 : 2), paddingBottom: () => 2, paddingLeft: () => 0 },
                  marginTop: 2,
                },
              ],
            },
            {
              width: "*",
              stack: [
                { text: "BILL TO", style: "bolumBaslik" },
                { text: bagliFirmaAd ?? "-", bold: true, marginTop: 4 },
                ...(bagliFirmaAdres ? [{ text: bagliFirmaAdres, color: "#555", fontSize: 9, marginTop: 2 }] : []),
              ],
              alignment: "right" as const,
            },
          ],
          marginBottom: 20,
        },
        (() => {
          const kdvYok = kalemler.every(k => Number(k.kdvOrani) === 0);
          const tableWidths = kdvYok ? ["*", 35, 45, 70, 70] : ["*", 35, 45, 65, 40, 65];
          const headerRow = kdvYok
            ? [
                { text: "Description", style: "tabloBaslik" },
                { text: "Unit", style: "tabloBaslik" },
                { text: "Qty", style: "tabloBaslik", alignment: "right" as const },
                { text: "Unit Price", style: "tabloBaslik", alignment: "right" as const },
                { text: "Total", style: "tabloBaslik", alignment: "right" as const },
              ]
            : [
                { text: "Description", style: "tabloBaslik" },
                { text: "Unit", style: "tabloBaslik" },
                { text: "Qty", style: "tabloBaslik", alignment: "right" as const },
                { text: "Unit Price", style: "tabloBaslik", alignment: "right" as const },
                { text: "VAT %", style: "tabloBaslik", alignment: "right" as const },
                { text: "Total", style: "tabloBaslik", alignment: "right" as const },
              ];
          const dataRows = kalemler.map(k => kdvYok
            ? [
                { text: k.aciklama },
                { text: k.birim ?? "Pcs" },
                { text: Number(k.miktar).toFixed(2), alignment: "right" as const },
                { text: Number(k.birimFiyat).toFixed(2), alignment: "right" as const },
                { text: Number(k.genelToplam).toFixed(2), alignment: "right" as const },
              ]
            : [
                { text: k.aciklama },
                { text: k.birim ?? "Pcs" },
                { text: Number(k.miktar).toFixed(2), alignment: "right" as const },
                { text: Number(k.birimFiyat).toFixed(2), alignment: "right" as const },
                { text: `${Number(k.kdvOrani).toFixed(0)}%`, alignment: "right" as const },
                { text: Number(k.genelToplam).toFixed(2), alignment: "right" as const },
              ]);
          return {
            table: {
              headerRows: 1,
              widths: tableWidths,
              body: ([headerRow, ...dataRows] as unknown as TableCell[][]),
            },
            layout: {
              hLineWidth: (i: number, node: { table: { body: unknown[] } }) => (i === 0 || i === 1 || i === node.table.body.length ? 1 : 0.5),
              vLineWidth: () => 0,
              hLineColor: (i: number) => (i === 0 || i === 1 ? "#0070d1" : "#e8eaf0"),
              fillColor: (i: number) => (i === 0 ? "#0070d1" : i % 2 === 0 ? "#f9fafc" : null),
            },
            marginBottom: 16,
          };
        })(),
        {
          columns: [
            { width: "*", text: "" },
            {
              width: 240,
              table: {
                widths: ["*", "auto"],
                body: [
                  [{ text: "Subtotal:", color: "#555" }, { text: `${Number(f.toplamTutar).toFixed(2)} ${f.paraBirimi}`, alignment: "right" as const }],
                  ...(Number(f.indirimTutari ?? 0) > 0 ? [[
                    {
                      text: f.indirimTipi === "yuzde"
                        ? `Discount (${Number(f.indirimDegeri)}%):`
                        : "Discount:",
                      color: "#b91c1c",
                    },
                    {
                      text: `-${Number(f.indirimTutari).toFixed(2)} ${f.paraBirimi}`,
                      alignment: "right" as const,
                      color: "#b91c1c",
                    },
                  ]] : []),
                  ...(kalemler.every(k => Number(k.kdvOrani) === 0) ? [] : [[{ text: "VAT Amount:", color: "#555" }, { text: `${Number(f.kdvTutari).toFixed(2)} ${f.paraBirimi}`, alignment: "right" as const }]]),
                  [{ text: "Grand Total:", bold: true }, { text: `${Number(f.genelToplam).toFixed(2)} ${f.paraBirimi}`, alignment: "right" as const, bold: true }],
                  [{ text: "Paid:", color: "#555" }, { text: `${odenen.toFixed(2)} ${f.paraBirimi}`, alignment: "right" as const }],
                  [
                    { text: "BALANCE DUE:", bold: true, fontSize: 12, color: "#0070d1" },
                    { text: `${kalan.toFixed(2)} ${f.paraBirimi}`, alignment: "right" as const, bold: true, fontSize: 12, color: "#0070d1" },
                  ],
                ],
              },
              layout: {
                hLineWidth: (i: number, node: { table: { body: unknown[] } }) => (i === node.table.body.length - 1 ? 2 : i === node.table.body.length ? 1 : 0),
                vLineWidth: () => 0,
                hLineColor: () => "#0070d1",
              },
            },
          ],
          marginBottom: 12,
        },
        { text: `Amount in words: ${tutarYazi}`, italics: true, color: "#555", fontSize: 9, marginBottom: bankaIcerikleri.length > 0 ? 16 : 0 },
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        ...(bankaIcerikleri.length > 0 ? [
          { canvas: [{ type: "line", x1: 0, y1: 0, x2: 515, y2: 0, lineWidth: 1, lineColor: "#e8eaf0" }], marginTop: 10 } as unknown as import("pdfmake/interfaces").Content,
          { text: "PAYMENT DETAILS", bold: true, fontSize: 11, color: "#222", marginTop: 10, marginBottom: 10 } as unknown as import("pdfmake/interfaces").Content,
          ...bankaIcerikleri as unknown as import("pdfmake/interfaces").Content[],
        ] : []),
        ...(f.notlar ? [
          { canvas: [{ type: "line", x1: 0, y1: 0, x2: 515, y2: 0, lineWidth: 0.5, lineColor: "#e8eaf0" }], marginTop: 14 } as unknown as import("pdfmake/interfaces").Content,
          { text: "NOTE", bold: true, fontSize: 8, color: "#888", characterSpacing: 1, marginTop: 10, marginBottom: 4 } as unknown as import("pdfmake/interfaces").Content,
          { text: f.notlar, fontSize: 9, color: "#555", italics: true } as unknown as import("pdfmake/interfaces").Content,
        ] : []),
        ...(f.aciklama ? [{ text: f.aciklama, marginTop: 12, color: "#555", italics: true, fontSize: 9 }] : []),
      ],
      styles: {
        sirketAd: { fontSize: 16, bold: true, color: "#0070d1" },
        faturaBaslik: { fontSize: 22, color: "#0070d1" },
        bolumBaslik: { fontSize: 8, bold: true, color: "#888", characterSpacing: 1 },
        tabloBaslik: { bold: true, color: "#ffffff", fillColor: "#0070d1" },
      },
    };

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const pdfStream: NodeJS.ReadableStream & { end(): void } = await _pdfmake.createPdf(docDefinition).getStream();
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", pdfDisposition(faturaDosyaAdi(f.faturaNo, gemiAd, bagliFirmaAd)));
    res.setHeader("Cache-Control", "no-store, max-age=0");
    pdfStream.pipe(res);
    pdfStream.end();
  } catch (err) {
    console.error("[pdf] error:", err);
    if (!res.headersSent) res.status(500).json({ error: "Fatura PDF oluşturulamadı" });
  }
});

router.patch("/faturalar/:id", requireYazma, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const [existing] = await db.select().from(faturalar).where(eq(faturalar.id, id));
    if (!existing) { res.status(404).json({ error: "Fatura bulunamadı" }); return; }
    if (!sirketErisimKontrol(existing.catiFirmaId, req)) { res.status(403).json({ error: "Bu kayda erişim izniniz yok" }); return; }
    if (!firmaYazmaDenetimi(existing.catiFirmaId, req)) { res.status(403).json({ error: "Bu firmada yazma yetkiniz yok" }); return; }

    const { vadeTarihi, faturaAdi, grupFirmaId, notlar, aciklama, durum } = req.body;
    if (grupFirmaId !== undefined && grupFirmaId !== null) {
      const [grup] = await db.select({ tip: firmalar.tip }).from(firmalar).where(eq(firmalar.id, Number(grupFirmaId)));
      if (!grup || grup.tip !== "grup") { res.status(400).json({ error: "Belirtilen çatı (grup) firma geçersiz" }); return; }
    }
    // Durum güncellemesi + otomatik tahsilat tek transaction'da, satır kilitli.
    const row = await db.transaction(async (tx) => {
      await finansKilidi(tx, existing.catiFirmaId);
      const [onceki] = await tx.select().from(faturalar).where(eq(faturalar.id, id)).for("update");
      const [r] = await tx.update(faturalar)
        .set({
          vadeTarihi, notlar, aciklama, durum,
          ...(faturaAdi !== undefined ? { faturaAdi } : {}),
          ...(grupFirmaId !== undefined ? { grupFirmaId: grupFirmaId === null ? null : Number(grupFirmaId) } : {}),
        })
        .where(eq(faturalar.id, id))
        .returning();
      if (durum === "odendi") await odendiTahsilatTamamla(tx, r);
      // Ödendi işareti geri alındıysa otomatik tahsilat da geri alınır ki
      // fatura açık görünürken bakiye sıfır kalmasın.
      else if (durum !== undefined && onceki?.durum === "odendi") await odendiTahsilatGeriAl(tx, id);
      await faturaDurumuHesapla(tx, id);
      return (await tx.select().from(faturalar).where(eq(faturalar.id, id)))[0];
    });
    res.json(formatFatura(row, null, null, null, await faturaOdenenKurus(db, row) / 100));
  } catch {
    res.status(500).json({ error: "Fatura güncellenemedi" });
  }
});

router.put("/faturalar/:id", requireYazma, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const [existing] = await db.select().from(faturalar).where(eq(faturalar.id, id));
    if (!existing) { res.status(404).json({ error: "Fatura bulunamadı" }); return; }
    if (!sirketErisimKontrol(existing.catiFirmaId, req)) { res.status(403).json({ error: "Bu kayda erişim izniniz yok" }); return; }
    if (!firmaYazmaDenetimi(existing.catiFirmaId, req)) { res.status(403).json({ error: "Bu firmada yazma yetkiniz yok" }); return; }
    if (existing.durum === "odendi" || existing.durum === "iptal") {
      res.status(400).json({ error: "Ödenmiş veya iptal edilmiş fatura düzenlenemez" }); return;
    }

    const { bagliFirmaId, grupFirmaId, gemiId, faturaAdi, faturaTarihi, vadeTarihi, paraBirimi, indirimTipi, indirimDegeri, notlar, aciklama, kalemler: kalemlerInput } = req.body;
    if (!faturaTarihi || !vadeTarihi) { res.status(400).json({ error: "Fatura tarihi ve vade tarihi zorunludur" }); return; }
    if (!Array.isArray(kalemlerInput) || kalemlerInput.length === 0) { res.status(400).json({ error: "En az bir kalem zorunludur" }); return; }

    const effectiveIndirimTipi = indirimTipi === undefined && indirimDegeri === undefined ? existing.indirimTipi : indirimTipi;
    const effectiveIndirimDegeri = indirimTipi === undefined && indirimDegeri === undefined ? existing.indirimDegeri : indirimDegeri;
    const hesapSonucu = faturaTutarHesapla(
      kalemlerInput as { aciklama: string; birim?: string; miktar: number; birimFiyat: number; kdvOrani: number }[],
      effectiveIndirimTipi,
      effectiveIndirimDegeri,
    );
    if (!hesapSonucu.ok) {
      res.status(400).json({ error: hesapSonucu.error }); return;
    }
    const hesap = hesapSonucu.data;
    const kalemlerHazir = hesap.kalemRows.map(k => ({ faturaId: id, ...k }));

    const hata = await db.transaction(async tx => {
      await finansKilidi(tx, existing.catiFirmaId);
      const [current] = await tx.select().from(faturalar).where(eq(faturalar.id, id)).for("update");
      if (!current || ["odendi", "iptal"].includes(current.durum)) return "Ödenmiş veya iptal edilmiş fatura düzenlenemez";
      const paid = await faturaOdenenKurus(tx, current);
      if (paid > 0 && ((bagliFirmaId != null && Number(bagliFirmaId) !== current.bagliFirmaId) || (paraBirimi && paraBirimi !== current.paraBirimi))) {
        return "Ödemesi olan faturanın bağlı firması veya para birimi değiştirilemez. Önce ödeme bağlantılarını kaldırın.";
      }
      if (hesap.genelToplamKurus < paid) return "Fatura toplamı ödenen tutardan az olamaz";
      await tx.update(faturalar).set({
      ...(bagliFirmaId != null ? { bagliFirmaId: Number(bagliFirmaId) } : {}),
      grupFirmaId: grupFirmaId != null ? Number(grupFirmaId) : null,
      gemiId: gemiId != null && gemiId !== "none" ? Number(gemiId) : null,
      faturaAdi: faturaAdi || null,
      faturaTarihi,
      vadeTarihi,
      paraBirimi: paraBirimi || existing.paraBirimi,
      notlar: notlar || null,
      aciklama: aciklama || null,
      toplamTutar: hesap.toplamTutar,
      indirimTipi: hesap.indirimTipi,
      indirimDegeri: hesap.indirimDegeriStr,
      indirimTutari: hesap.indirimTutari,
      kdvTutari: hesap.kdvTutari,
      genelToplam: hesap.genelToplam,
    }).where(eq(faturalar.id, id));

      await tx.delete(faturaKalemleri).where(eq(faturaKalemleri.faturaId, id));
      await tx.insert(faturaKalemleri).values(kalemlerHazir);
      await faturaDurumuHesapla(tx, id);
      return null;
    });
    if (hata) { res.status(400).json({ error: hata }); return; }

    const [updated] = await db
      .select({ f: faturalar, catiFirmaAd: firmalar.ad, gemiAd: gemiler.ad })
      .from(faturalar)
      .leftJoin(firmalar, eq(faturalar.catiFirmaId, firmalar.id))
      .leftJoin(gemiler, eq(faturalar.gemiId, gemiler.id))
      .where(eq(faturalar.id, id));

    res.json(formatFatura(updated.f, updated.catiFirmaAd, null, updated.gemiAd, await faturaOdenenKurus(db, updated.f) / 100));
  } catch (err) {
    console.error("[faturalar/put] error:", err);
    if (!res.headersSent) res.status(500).json({ error: "Fatura güncellenemedi" });
  }
});

router.delete("/faturalar/:id", requireYazma, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const [existing] = await db.select().from(faturalar).where(eq(faturalar.id, id));
    if (!existing) { res.status(404).json({ error: "Fatura bulunamadı" }); return; }
    if (!sirketErisimKontrol(existing.catiFirmaId, req)) { res.status(403).json({ error: "Bu kayda erişim izniniz yok" }); return; }
    if (!firmaYazmaDenetimi(existing.catiFirmaId, req)) { res.status(403).json({ error: "Bu firmada yazma yetkiniz yok" }); return; }
    await db.transaction(async tx => {
      await finansKilidi(tx, existing.catiFirmaId);
      // Serialize with payment creation/update flows that lock the invoice.
      await tx.select({ id: faturalar.id }).from(faturalar).where(eq(faturalar.id, id)).for("update");
      await tx.delete(odemeler).where(and(eq(odemeler.faturaId, id), eq(odemeler.otomatik, true)));
      // Manual cash movements remain in the ledger rather than being lost.
      await tx.update(odemeler).set({ faturaId: null }).where(eq(odemeler.faturaId, id));
      await tx.delete(faturalar).where(eq(faturalar.id, id));
    });
    res.status(204).send();
  } catch {
    res.status(500).json({ error: "Fatura silinemedi" });
  }
});

router.post("/faturalar/:id/gonder", requireYazma, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const { aliciAdres, aliciAd, konu, mesaj, kendimeKopya } = req.body as {
      aliciAdres?: string; aliciAd?: string; konu?: string; mesaj?: string; kendimeKopya?: boolean;
    };
    let alicilar: string[];
    try {
      alicilar = epostaAlicilari(aliciAdres);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Geçersiz alıcı adresi" });
      return;
    }

    const [row] = await db
      .select({
        f: faturalar,
        gemiAd: gemiler.ad,
        firmaAd: firmalar.ad,
        firmaLogo: firmalar.logo,
        firmaAdres: firmalar.adres,
        firmaTelefon: firmalar.telefon,
        firmaEposta: firmalar.eposta,
        firmaVergiNo: firmalar.vergiNo,
        firmaVergiDairesi: firmalar.vergiDairesi,
      })
      .from(faturalar)
      .leftJoin(firmalar, eq(faturalar.catiFirmaId, firmalar.id))
      .leftJoin(gemiler, eq(faturalar.gemiId, gemiler.id))
      .where(eq(faturalar.id, id));
    if (!row) { res.status(404).json({ error: "Fatura bulunamadı" }); return; }
    if (!sirketErisimKontrol(row.f.catiFirmaId, req)) { res.status(403).json({ error: "Bu kayda erişim izniniz yok" }); return; }
    if (!firmaYazmaDenetimi(row.f.catiFirmaId, req)) { res.status(403).json({ error: "Bu firmada yazma yetkiniz yok" }); return; }

    const [ayarlar] = await db.select().from(firmaEpostaAyarlari)
      .where(eq(firmaEpostaAyarlari.firmaId, row.f.catiFirmaId));
    if (!ayarlar || !ayarlar.aktif || !ayarlar.smtpSifre) {
      res.status(422).json({ error: "Bu firma için aktif SMTP ayarları yapılandırılmamış" }); return;
    }

    const pdfUrl = `http://localhost:${process.env.PORT ?? 3001}/api/faturalar/${id}/pdf`;
    const pdfResp = await fetch(pdfUrl, {
      headers: { authorization: req.headers.authorization ?? "" },
    });
    if (!pdfResp.ok) { res.status(500).json({ error: "PDF oluşturulamadı" }); return; }
    const pdfBuffer = Buffer.from(await pdfResp.arrayBuffer());

    const firmaData = {
      ad: row.firmaAd ?? ayarlar.gonderenAd,
      logo: row.firmaLogo,
      adres: row.firmaAdres,
      telefon: row.firmaTelefon,
      eposta: row.firmaEposta,
      vergiNo: row.firmaVergiNo,
      vergiDairesi: row.firmaVergiDairesi,
    };
    const belgeData = {
      tip: "fatura" as const,
      no: row.f.faturaNo,
      tarih: row.f.faturaTarihi,
      vadeTarihi: row.f.vadeTarihi,
      toplamTutar: row.f.genelToplam ?? row.f.toplamTutar,
      paraBirimi: row.f.paraBirimi,
      gemiAd: row.gemiAd,
      durum: row.f.durum,
    };
    const { subject: autoSubject, html, text } = await emailSablonuOlustur(
      firmaData, belgeData, { ad: aliciAd, eposta: alicilar.join(", ") }, mesaj,
    );

    const faturaNo = row.f.faturaNo;
    const kopyaEposta =
      kendimeKopya && ayarlar.gonderenAdres && !alicilar.some(a => a.toLowerCase() === ayarlar.gonderenAdres.toLowerCase())
        ? ayarlar.gonderenAdres
        : null;

    const sonuc = await epostaGonderVeKaydet(
      ayarlar,
      {
        to: alicilar.map(address => ({ name: aliciAd || "", address })),
        subject: konu?.trim() ? konu : autoSubject,
        html,
        text,
        attachments: [{ filename: `fatura-${faturaNo}.pdf`, content: pdfBuffer, contentType: "application/pdf" }],
      },
      {
        kayitTipi: "fatura",
        kayitId: id,
        aliciEposta: alicilar.join(", "),
        gonderenKullaniciId: req.kullanici?.id ?? null,
        gonderenAd: req.kullanici?.ad ?? null,
        kopyaEposta,
      },
    );

    if (!sonuc.ok) {
      res.status(502).json({
        error: sonuc.hataMesaji ?? "E-posta gönderilemedi",
        ...sonuc,
      });
      return;
    }

    res.json({
      mesaj: `Fatura ${faturaNo} gönderildi: ${alicilar.join(", ")}`,
      ...sonuc,
    });
  } catch (err) {
    req.log.error({ err }, "Fatura e-posta gönderimi başarısız");
    if (!res.headersSent) res.status(500).json({ error: "E-posta gönderilemedi" });
  }
});

router.get("/faturalar/:id/email-onizleme", async (req, res) => {
  try {
    const id = Number(req.params.id);
    const { aliciAd, mesaj } = req.query as Record<string, string>;

    const [row] = await db
      .select({
        f: faturalar,
        gemiAd: gemiler.ad,
        firmaAd: firmalar.ad,
        firmaLogo: firmalar.logo,
        firmaAdres: firmalar.adres,
        firmaTelefon: firmalar.telefon,
        firmaEposta: firmalar.eposta,
        firmaVergiNo: firmalar.vergiNo,
        firmaVergiDairesi: firmalar.vergiDairesi,
      })
      .from(faturalar)
      .leftJoin(firmalar, eq(faturalar.catiFirmaId, firmalar.id))
      .leftJoin(gemiler, eq(faturalar.gemiId, gemiler.id))
      .where(eq(faturalar.id, id));
    if (!row) { res.status(404).json({ error: "Fatura bulunamadı" }); return; }
    if (!sirketErisimKontrol(row.f.catiFirmaId, req)) { res.status(403).json({ error: "Bu kayda erişim izniniz yok" }); return; }

    const firmaData = {
      ad: row.firmaAd ?? "",
      logo: row.firmaLogo,
      adres: row.firmaAdres,
      telefon: row.firmaTelefon,
      eposta: row.firmaEposta,
      vergiNo: row.firmaVergiNo,
      vergiDairesi: row.firmaVergiDairesi,
    };
    const belgeData = {
      tip: "fatura" as const,
      no: row.f.faturaNo,
      tarih: row.f.faturaTarihi,
      vadeTarihi: row.f.vadeTarihi,
      toplamTutar: row.f.genelToplam ?? row.f.toplamTutar,
      paraBirimi: row.f.paraBirimi,
      gemiAd: row.gemiAd,
      durum: row.f.durum,
    };
    const { subject, html } = await emailSablonuOlustur(
      firmaData, belgeData, { ad: aliciAd || undefined, eposta: "onizleme@example.com" }, mesaj || undefined,
    );
    res.json({ subject, html });
  } catch {
    res.status(500).json({ error: "E-posta önizlemesi oluşturulamadı" });
  }
});

router.get("/faturalar/:id/gonderi-gecmisi", async (req, res) => {
  try {
    const id = Number(req.params.id);
    const [fatura] = await db.select({ catiFirmaId: faturalar.catiFirmaId }).from(faturalar).where(eq(faturalar.id, id));
    if (!fatura) { res.status(404).json({ error: "Fatura bulunamadı" }); return; }
    if (!sirketErisimKontrol(fatura.catiFirmaId, req)) { res.status(403).json({ error: "Bu kayda erişim izniniz yok" }); return; }

    const gecmis = await db.select().from(gonderiGecmisi)
      .where(and(eq(gonderiGecmisi.kayitTipi, "fatura"), eq(gonderiGecmisi.kayitId, id)))
      .orderBy(desc(gonderiGecmisi.gonderilmeTarihi));

    res.json(gecmis.map(g => ({
      id: g.id,
      aliciEposta: g.aliciEposta,
      gonderenAd: g.gonderenAd,
      gonderilmeTarihi: g.gonderilmeTarihi,
      durum: g.durum,
      kabulEdilenler: g.kabulEdilenler,
      reddedilenler: g.reddedilenler,
      mesajId: g.mesajId,
      smtpYanit: g.smtpYanit,
      hataMesaji: g.hataMesaji,
      kopyaEposta: g.kopyaEposta,
    })));
  } catch {
    res.status(500).json({ error: "Gönderim geçmişi alınamadı" });
  }
});

async function hesaplaOdenenler(): Promise<Record<number, number>> {
  const rows = await db
    .select({ faturaId: odemeler.faturaId, toplam: sql<string>`sum(${odemeler.tutar})` })
    .from(odemeler)
    .innerJoin(faturalar, eq(odemeler.faturaId, faturalar.id))
    .where(and(
      sql`${odemeler.faturaId} is not null`,
      sql`${odemeler.tip} = 'tahsilat'`,
      sql`${odemeler.paraBirimi} = ${faturalar.paraBirimi}`
    ))
    .groupBy(odemeler.faturaId);
  const result: Record<number, number> = {};
  for (const r of rows) { if (r.faturaId != null) result[r.faturaId] = Number(r.toplam ?? 0); }
  const matched = await db.select({ faturaId: tahsilatEslesmeleri.faturaId, toplam: sql<string>`sum(${tahsilatEslesmeleri.tutar})` })
    .from(tahsilatEslesmeleri).groupBy(tahsilatEslesmeleri.faturaId);
  for (const r of matched) result[r.faturaId] = (result[r.faturaId] ?? 0) + Number(r.toplam);
  return result;
}

async function bagliAdlariGetir(): Promise<Record<number, string>> {
  const rows = await db.select({ id: firmalar.id, ad: firmalar.ad }).from(firmalar);
  const result: Record<number, string> = {};
  for (const r of rows) result[r.id] = r.ad;
  return result;
}

function formatFatura(
  f: typeof faturalar.$inferSelect,
  catiFirmaAd: string | null | undefined,
  bagliFirmaAd: string | null | undefined,
  gemiAd: string | null | undefined,
  odenen: number,
  grupFirmaAd: string | null | undefined = null
) {
  const genel = Number(f.genelToplam);
  return {
    id: f.id, catiFirmaId: f.catiFirmaId, catiFirmaAd: catiFirmaAd ?? null,
    bagliFirmaId: f.bagliFirmaId, bagliFirmaAd: bagliFirmaAd ?? null,
    grupFirmaId: f.grupFirmaId, grupFirmaAd: grupFirmaAd ?? null,
    gemiId: f.gemiId, gemiAd: gemiAd ?? null,
    faturaNo: f.faturaNo, faturaAdi: f.faturaAdi, faturaTarihi: f.faturaTarihi, vadeTarihi: f.vadeTarihi,
    paraBirimi: f.paraBirimi, durum: f.durum,
    toplamTutar: Number(f.toplamTutar),
    indirimTipi: (f.indirimTipi ?? "yok") as "yok" | "tutar" | "yuzde",
    indirimDegeri: Number(f.indirimDegeri ?? 0),
    indirimTutari: Number(f.indirimTutari ?? 0),
    kdvTutari: Number(f.kdvTutari),
    genelToplam: genel, odenenTutar: odenen, kalanTutar: Math.max(0, genel - odenen),
    notlar: f.notlar, aciklama: f.aciklama, olusturmaTarihi: f.olusturmaTarihi,
  };
}

const PARA_BIRIMI_ADLARI: Record<string, { tekil: string; cogul: string; altTekil: string; altCogul: string }> = {
  USD: { tekil: "US Dollar", cogul: "US Dollars", altTekil: "Cent", altCogul: "Cents" },
  EUR: { tekil: "Euro", cogul: "Euros", altTekil: "Cent", altCogul: "Cents" },
  GBP: { tekil: "Pound Sterling", cogul: "Pounds Sterling", altTekil: "Penny", altCogul: "Pence" },
  TRY: { tekil: "Turkish Lira", cogul: "Turkish Lira", altTekil: "Kurus", altCogul: "Kurus" },
};

function ucBasamakYaz(n: number): string {
  const birler = ["", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];
  const onlar10_19 = ["ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
  const onlar = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
  const parcalar: string[] = [];
  const yuz = Math.floor(n / 100);
  const kalan = n % 100;
  if (yuz > 0) parcalar.push(`${birler[yuz]} hundred`);
  if (kalan >= 10 && kalan <= 19) {
    parcalar.push(onlar10_19[kalan - 10]);
  } else {
    const o = Math.floor(kalan / 10);
    const b = kalan % 10;
    if (o > 0) parcalar.push(onlar[o]);
    if (b > 0) parcalar.push(birler[b]);
  }
  return parcalar.join(" ");
}

function tamSayiYaz(n: number): string {
  if (n === 0) return "zero";
  const gruplar = ["", "thousand", "million", "billion", "trillion"];
  const parcalar: string[] = [];
  let grup = 0;
  let kalan = n;
  while (kalan > 0) {
    const ucBasamak = kalan % 1000;
    if (ucBasamak > 0) {
      const yazi = ucBasamakYaz(ucBasamak);
      parcalar.unshift(grup > 0 ? `${yazi} ${gruplar[grup]}` : yazi);
    }
    kalan = Math.floor(kalan / 1000);
    grup++;
  }
  return parcalar.join(" ");
}

function sayiyiIngilizceYaz(tutar: number, paraBirimi: string): string {
  const pb = PARA_BIRIMI_ADLARI[paraBirimi] ?? { tekil: paraBirimi, cogul: paraBirimi, altTekil: "Cent", altCogul: "Cents" };
  const tamKisim = Math.floor(tutar);
  const kusurat = Math.round((tutar - tamKisim) * 100);
  const tamYazi = tamSayiYaz(tamKisim);
  const tamBirim = tamKisim === 1 ? pb.tekil : pb.cogul;
  let sonuc = `${tamYazi} ${tamBirim}`;
  if (kusurat > 0) {
    const altBirim = kusurat === 1 ? pb.altTekil : pb.altCogul;
    sonuc += ` and ${tamSayiYaz(kusurat)} ${altBirim}`;
  }
  sonuc += " only";
  return sonuc.charAt(0).toUpperCase() + sonuc.slice(1);
}

export default router;
