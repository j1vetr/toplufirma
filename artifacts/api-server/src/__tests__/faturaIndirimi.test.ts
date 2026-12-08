import { beforeAll, afterAll, describe, it, expect } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import { eq } from "drizzle-orm";
import { db, kullanicilar, firmalar, faturalar, faturaKalemleri, odemeler } from "@workspace/db";
import app from "../app";
import { JWT_SECRET } from "../middleware/auth";
import { faturaTutarHesapla } from "../utils/faturaHesapla";

describe("faturaTutarHesapla birim testleri", () => {
  it("yüzde indirimini KDV öncesi uygular", () => {
    const r = faturaTutarHesapla(
      [{ aciklama: "Hizmet", miktar: 1, birimFiyat: 1000, kdvOrani: 20 }],
      "yuzde",
      10,
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.data.toplamTutar).toBe("1000.00");
    expect(r.data.indirimTipi).toBe("yuzde");
    expect(r.data.indirimDegeriStr).toBe("10.00");
    expect(r.data.indirimTutari).toBe("100.00");
    expect(r.data.kdvTutari).toBe("180.00");
    expect(r.data.genelToplam).toBe("1080.00");
  });

  it("sabit tutar indirimini karma KDV oranlarında orantılı dağıtır", () => {
    const r = faturaTutarHesapla(
      [
        { aciklama: "KDV'li", miktar: 1, birimFiyat: 600, kdvOrani: 20 },
        { aciklama: "KDV'siz", miktar: 1, birimFiyat: 400, kdvOrani: 0 },
      ],
      "tutar",
      100,
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.data.toplamTutar).toBe("1000.00");
    expect(r.data.indirimTutari).toBe("100.00");
    // 600'luk kaleme 60 indirim -> 540 * 20% = 108 KDV
    expect(r.data.kdvTutari).toBe("108.00");
    expect(r.data.genelToplam).toBe("1008.00");
  });

  it("%100 indirimde genel toplamı 0.00 hesaplar", () => {
    const r = faturaTutarHesapla(
      [{ aciklama: "Test", miktar: 2, birimFiyat: 250, kdvOrani: 20 }],
      "yuzde",
      100,
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.data.indirimTutari).toBe("500.00");
    expect(r.data.kdvTutari).toBe("0.00");
    expect(r.data.genelToplam).toBe("0.00");
  });

  it("geçersiz indirim değerlerini reddeder", () => {
    const kalem = [{ aciklama: "Test", miktar: 1, birimFiyat: 200, kdvOrani: 0 }];
    expect(faturaTutarHesapla(kalem, "tutar", -5).ok).toBe(false);
    expect(faturaTutarHesapla(kalem, "tutar", 250).ok).toBe(false);
    expect(faturaTutarHesapla(kalem, "yuzde", 101).ok).toBe(false);
    expect(faturaTutarHesapla(kalem, "gecersiz", 10).ok).toBe(false);
  });

  it("0 değerli indirimi yok olarak normalize eder", () => {
    const r = faturaTutarHesapla(
      [{ aciklama: "Test", miktar: 1, birimFiyat: 200, kdvOrani: 0 }],
      "yuzde",
      0,
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.data.indirimTipi).toBe("yok");
    expect(r.data.indirimTutari).toBe("0.00");
  });
});

let userId = 0, catiId = 0, bagliId = 0;
let token = "";
const suffix = `indirim-${Date.now()}-${Math.random().toString(36).slice(2)}`;
const today = new Date().toISOString().slice(0, 10);

beforeAll(async () => {
  const [u] = await db.insert(kullanicilar).values({
    ad: "İndirim Testi", email: `${suffix}@test.local`, parola: "x", rol: "yonetici", aktif: true,
  }).returning();
  userId = u.id;
  token = jwt.sign({ id: u.id, ad: u.ad, email: u.email, rol: "yonetici", sirketler: [] }, JWT_SECRET, { expiresIn: "1h" });
  const [c] = await db.insert(firmalar).values({ tip: "cati", ad: suffix }).returning();
  catiId = c.id;
  const [b] = await db.insert(firmalar).values({ tip: "bagli", ad: `${suffix}-bagli`, ustFirmaId: catiId }).returning();
  bagliId = b.id;
});

afterAll(async () => {
  if (catiId) {
    await db.delete(odemeler).where(eq(odemeler.catiFirmaId, catiId));
    const fats = await db.select({ id: faturalar.id }).from(faturalar).where(eq(faturalar.catiFirmaId, catiId));
    for (const f of fats) {
      await db.delete(faturaKalemleri).where(eq(faturaKalemleri.faturaId, f.id));
    }
    await db.delete(faturalar).where(eq(faturalar.catiFirmaId, catiId));
  }
  if (bagliId) await db.delete(firmalar).where(eq(firmalar.id, bagliId));
  if (catiId) await db.delete(firmalar).where(eq(firmalar.id, catiId));
  if (userId) await db.delete(kullanicilar).where(eq(kullanicilar.id, userId));
});

describe.sequential("Fatura indirimi API entegrasyonu", () => {
  let faturaId = 0;

  it("yüzde indirimli fatura oluşturur ve detayda saklar", async () => {
    const r = await request(app).post("/api/faturalar")
      .set("Authorization", `Bearer ${token}`)
      .send({
        catiFirmaId: catiId,
        bagliFirmaId: bagliId,
        faturaTarihi: today,
        vadeTarihi: today,
        paraBirimi: "USD",
        indirimTipi: "yuzde",
        indirimDegeri: 15,
        kalemler: [{ aciklama: "Starlink Kurulum", birim: "Pcs", miktar: 1, birimFiyat: 1000, kdvOrani: 20 }],
      });
    expect(r.status).toBe(201);
    expect(r.body.toplamTutar).toBe(1000);
    expect(r.body.indirimTipi).toBe("yuzde");
    expect(r.body.indirimDegeri).toBe(15);
    expect(r.body.indirimTutari).toBe(150);
    expect(r.body.kdvTutari).toBe(170);
    expect(r.body.genelToplam).toBe(1020);
    faturaId = r.body.id;

    const detay = await request(app).get(`/api/faturalar/${faturaId}`)
      .set("Authorization", `Bearer ${token}`);
    expect(detay.status).toBe(200);
    expect(detay.body.indirimTipi).toBe("yuzde");
    expect(detay.body.indirimDegeri).toBe(15);
    expect(detay.body.indirimTutari).toBe(150);
    expect(detay.body.genelToplam).toBe(1020);
  });

  it("düzenleme sırasında sabit tutar indirimine geçirir ve PDF üretir", async () => {
    const r = await request(app).put(`/api/faturalar/${faturaId}`)
      .set("Authorization", `Bearer ${token}`)
      .send({
        bagliFirmaId: bagliId,
        faturaTarihi: today,
        vadeTarihi: today,
        paraBirimi: "USD",
        indirimTipi: "tutar",
        indirimDegeri: 200,
        kalemler: [{ aciklama: "Starlink Kurulum", birim: "Pcs", miktar: 1, birimFiyat: 1000, kdvOrani: 20 }],
      });
    expect(r.status).toBe(200);
    expect(r.body.indirimTipi).toBe("tutar");
    expect(r.body.indirimDegeri).toBe(200);
    expect(r.body.indirimTutari).toBe(200);
    expect(r.body.kdvTutari).toBe(160);
    expect(r.body.genelToplam).toBe(960);

    const pdf = await request(app).get(`/api/faturalar/${faturaId}/pdf`)
      .set("Authorization", `Bearer ${token}`);
    expect(pdf.status).toBe(200);
    expect(pdf.headers["content-type"]).toContain("application/pdf");
    expect(Buffer.from(pdf.body).subarray(0, 5).toString("utf8")).toBe("%PDF-");
  });

  it("ödemesi olan faturada genel toplamı ödenen tutarın altına düşüren indirimi engeller", async () => {
    await db.insert(odemeler).values({
      catiFirmaId: catiId,
      bagliFirmaId: bagliId,
      faturaId,
      tip: "tahsilat",
      tarih: today,
      tutar: "500.00",
      paraBirimi: "USD",
      odemeYontemi: "banka_havalesi",
    });

    const r = await request(app).put(`/api/faturalar/${faturaId}`)
      .set("Authorization", `Bearer ${token}`)
      .send({
        bagliFirmaId: bagliId,
        faturaTarihi: today,
        vadeTarihi: today,
        paraBirimi: "USD",
        indirimTipi: "tutar",
        indirimDegeri: 700,
        kalemler: [{ aciklama: "Starlink Kurulum", birim: "Pcs", miktar: 1, birimFiyat: 1000, kdvOrani: 20 }],
      });
    expect(r.status).toBe(400);
    expect(r.body.error).toContain("ödenen tutardan az olamaz");
  });

  it("ara toplamı aşan sabit tutarı veya %100 üstü indirimi 400 ile reddeder", async () => {
    const r1 = await request(app).post("/api/faturalar")
      .set("Authorization", `Bearer ${token}`)
      .send({
        catiFirmaId: catiId,
        bagliFirmaId: bagliId,
        faturaTarihi: today,
        vadeTarihi: today,
        paraBirimi: "USD",
        indirimTipi: "tutar",
        indirimDegeri: 1500,
        kalemler: [{ aciklama: "Test", miktar: 1, birimFiyat: 1000, kdvOrani: 0 }],
      });
    expect(r1.status).toBe(400);

    const r2 = await request(app).post("/api/faturalar")
      .set("Authorization", `Bearer ${token}`)
      .send({
        catiFirmaId: catiId,
        bagliFirmaId: bagliId,
        faturaTarihi: today,
        vadeTarihi: today,
        paraBirimi: "USD",
        indirimTipi: "yuzde",
        indirimDegeri: 120,
        kalemler: [{ aciklama: "Test", miktar: 1, birimFiyat: 1000, kdvOrani: 0 }],
      });
    expect(r2.status).toBe(400);
  });
});
