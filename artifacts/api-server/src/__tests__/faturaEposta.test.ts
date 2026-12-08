import { beforeAll, afterAll, describe, it, expect, vi } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import { eq, and } from "drizzle-orm";
import { db, kullanicilar, firmalar, faturalar, teklifler, firmaEpostaAyarlari, gonderiGecmisi } from "@workspace/db";
import app from "../app";
import { JWT_SECRET } from "../middleware/auth";

const { sendMail } = vi.hoisted(() => ({ sendMail: vi.fn().mockResolvedValue({}) }));
vi.mock("nodemailer", () => ({
  default: { createTransport: vi.fn(() => ({ sendMail })) },
}));

let userId = 0, catiId = 0, bagliId = 0, faturaId = 0, teklifId = 0;
let token = "";
const suffix = `eposta-${Date.now()}-${Math.random().toString(36).slice(2)}`;

beforeAll(async () => {
  const [u] = await db.insert(kullanicilar).values({
    ad: "E-posta Testi", email: `${suffix}@test.local`, parola: "x", rol: "yonetici", aktif: true,
  }).returning();
  userId = u.id;
  token = jwt.sign({ id: u.id, ad: u.ad, email: u.email, rol: "yonetici", sirketler: [] }, JWT_SECRET, { expiresIn: "1h" });
  const [c] = await db.insert(firmalar).values({ tip: "cati", ad: suffix, eposta: "satici@example.com" }).returning();
  catiId = c.id;
  const [b] = await db.insert(firmalar).values({
    tip: "bagli", ad: suffix, ustFirmaId: catiId, eposta: "musteri@example.com",
  }).returning();
  bagliId = b.id;
  const today = new Date().toISOString().slice(0, 10);
  const [f] = await db.insert(faturalar).values({
    catiFirmaId: catiId, bagliFirmaId: bagliId, faturaNo: suffix,
    faturaTarihi: today, vadeTarihi: today, durum: "acik",
    toplamTutar: "100", kdvTutari: "0", genelToplam: "100",
  }).returning();
  faturaId = f.id;
  const [t] = await db.insert(teklifler).values({
    catiFirmaId: catiId, aliciFirmaId: bagliId, aliciAd: "Müşteri", teklifNo: `T-${suffix}`,
    tarih: today, durum: "taslak", paraBirimi: "USD",
  }).returning();
  teklifId = t.id;
  await db.insert(firmaEpostaAyarlari).values({
    firmaId: catiId, smtpHost: "smtp.invalid", smtpKullanici: "test",
    smtpSifre: "synthetic-test-only", gonderenAd: "Test", gonderenAdres: "satici@example.com",
  });
  vi.stubGlobal("fetch", vi.fn().mockImplementation(() => Promise.resolve(new Response("test-pdf", { status: 200 }))));
});

afterAll(async () => {
  vi.unstubAllGlobals();
  if (faturaId) await db.delete(gonderiGecmisi).where(and(eq(gonderiGecmisi.kayitId, faturaId), eq(gonderiGecmisi.kayitTipi, "fatura")));
  if (teklifId) await db.delete(gonderiGecmisi).where(and(eq(gonderiGecmisi.kayitId, teklifId), eq(gonderiGecmisi.kayitTipi, "teklif")));
  if (bagliId) {
    await db.delete(gonderiGecmisi).where(and(eq(gonderiGecmisi.kayitId, bagliId), eq(gonderiGecmisi.kayitTipi, "ekstre")));
    await db.delete(gonderiGecmisi).where(and(eq(gonderiGecmisi.kayitId, bagliId), eq(gonderiGecmisi.kayitTipi, "cari_email")));
  }
  if (catiId) {
    await db.delete(teklifler).where(eq(teklifler.catiFirmaId, catiId));
    await db.delete(faturalar).where(eq(faturalar.catiFirmaId, catiId));
    await db.delete(firmaEpostaAyarlari).where(eq(firmaEpostaAyarlari.firmaId, catiId));
  }
  if (bagliId) await db.delete(firmalar).where(eq(firmalar.id, bagliId));
  if (catiId) await db.delete(firmalar).where(eq(firmalar.id, catiId));
  if (userId) await db.delete(kullanicilar).where(eq(kullanicilar.id, userId));
});

describe.sequential("Fatura çoklu e-posta gönderimi", () => {
  it("otomatik doldurulacak adres bağlı firmanın adresidir", async () => {
    const r = await request(app).get(`/api/faturalar/${faturaId}`).set("Authorization", `Bearer ${token}`);
    expect(r.status).toBe(200);
    expect(r.body.bagliFirmaEposta).toBe("musteri@example.com");
  });
  it("düzenlenmiş alıcıları ayrı SMTP alıcıları olarak yollar ve geçmişte tutar", async () => {
    const r = await request(app).post(`/api/faturalar/${faturaId}/gonder`)
      .set("Authorization", `Bearer ${token}`)
      .send({ aliciAdres: "diger@example.com, muhasebe@example.com, DIGER@example.com", aliciAd: "Müşteri" });
    expect(r.status).toBe(200);
    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(sendMail.mock.calls[0][0].to).toEqual([
      { name: "Müşteri", address: "diger@example.com" },
      { name: "Müşteri", address: "muhasebe@example.com" },
    ]);
    const [gecmis] = await db.select().from(gonderiGecmisi).where(and(
      eq(gonderiGecmisi.kayitId, faturaId), eq(gonderiGecmisi.kayitTipi, "fatura"),
    ));
    expect(gecmis.aliciEposta).toBe("diger@example.com, muhasebe@example.com");
  });
  it("listede geçersiz adres varsa hiç göndermez", async () => {
    const r = await request(app).post(`/api/faturalar/${faturaId}/gonder`)
      .set("Authorization", `Bearer ${token}`)
      .send({ aliciAdres: "diger@example.com, hatali" });
    expect(r.status).toBe(400);
    expect(sendMail).toHaveBeenCalledTimes(1);
  });
});

describe.sequential("Teklif ve cari çoklu e-posta gönderimi", () => {
  it("teklif gönderiminde çoklu alıcıları tekilleştirip ayrı SMTP alıcısı olarak yollar", async () => {
    const before = sendMail.mock.calls.length;
    const r = await request(app).post(`/api/teklifler/${teklifId}/gonder`)
      .set("Authorization", `Bearer ${token}`)
      .send({ aliciAdres: "a@example.com, b@example.com, A@EXAMPLE.COM" });
    expect(r.status).toBe(200);
    expect(sendMail).toHaveBeenCalledTimes(before + 1);
    expect(sendMail.mock.calls[before][0].to).toEqual(["a@example.com", "b@example.com"]);
    const [gecmis] = await db.select().from(gonderiGecmisi).where(and(
      eq(gonderiGecmisi.kayitId, teklifId), eq(gonderiGecmisi.kayitTipi, "teklif"),
    ));
    expect(gecmis.aliciEposta).toBe("a@example.com, b@example.com");
  });

  it("teklif gönderiminde geçersiz adres varsa 400 döner", async () => {
    const before = sendMail.mock.calls.length;
    const r = await request(app).post(`/api/teklifler/${teklifId}/gonder`)
      .set("Authorization", `Bearer ${token}`)
      .send({ aliciAdres: "a@example.com, bozuk-adres" });
    expect(r.status).toBe(400);
    expect(sendMail).toHaveBeenCalledTimes(before);
  });

  it("ekstre gönderiminde çoklu alıcıları tekilleştirip yollar ve geçmişe kaydeder", async () => {
    const before = sendMail.mock.calls.length;
    const r = await request(app).post(`/api/cariler/${bagliId}/send-ekstre`)
      .set("Authorization", `Bearer ${token}`)
      .send({ aliciEposta: "ekstre1@example.com, ekstre2@example.com, EKSTRE1@example.com" });
    expect(r.status).toBe(200);
    expect(sendMail).toHaveBeenCalledTimes(before + 1);
    expect(sendMail.mock.calls[before][0].to).toEqual(["ekstre1@example.com", "ekstre2@example.com"]);
    const [gecmis] = await db.select().from(gonderiGecmisi).where(and(
      eq(gonderiGecmisi.kayitId, bagliId), eq(gonderiGecmisi.kayitTipi, "ekstre"),
    ));
    expect(gecmis.aliciEposta).toBe("ekstre1@example.com, ekstre2@example.com");
  });

  it("cari genel e-posta gönderiminde çoklu alıcıları tekilleştirip yollar", async () => {
    const before = sendMail.mock.calls.length;
    const r = await request(app).post(`/api/cariler/${bagliId}/email`)
      .set("Authorization", `Bearer ${token}`)
      .send({ aliciEposta: "cari1@example.com, cari2@example.com", konu: "Bilgilendirme" });
    expect(r.status).toBe(200);
    expect(sendMail).toHaveBeenCalledTimes(before + 1);
    expect(sendMail.mock.calls[before][0].to).toEqual(["cari1@example.com", "cari2@example.com"]);
    const [gecmis] = await db.select().from(gonderiGecmisi).where(and(
      eq(gonderiGecmisi.kayitId, bagliId), eq(gonderiGecmisi.kayitTipi, "cari_email"),
    ));
    expect(gecmis.aliciEposta).toBe("cari1@example.com, cari2@example.com");
  });

  it("cari e-posta gönderiminde geçersiz adres varsa 400 döner", async () => {
    const before = sendMail.mock.calls.length;
    const r = await request(app).post(`/api/cariler/${bagliId}/email`)
      .set("Authorization", `Bearer ${token}`)
      .send({ aliciEposta: "cari1@example.com, @gecersiz", konu: "Test" });
    expect(r.status).toBe(400);
    expect(sendMail).toHaveBeenCalledTimes(before);
  });

  it("kendimeKopya açıkken gönderen adrese BCC ekler ve SMTP detaylarını kaydeder", async () => {
    const before = sendMail.mock.calls.length;
    sendMail.mockResolvedValueOnce({
      accepted: ["alici@example.com", "satici@example.com"],
      rejected: [],
      messageId: "<test-msg-123@example.com>",
      response: "250 2.0.0 OK",
    });
    const r = await request(app).post(`/api/faturalar/${faturaId}/gonder`)
      .set("Authorization", `Bearer ${token}`)
      .send({ aliciAdres: "alici@example.com", kendimeKopya: true });
    expect(r.status).toBe(200);
    expect(r.body.durum).toBe("gonderildi");
    expect(r.body.kopyaEposta).toBe("satici@example.com");
    expect(r.body.mesajId).toBe("<test-msg-123@example.com>");
    expect(sendMail.mock.calls[before][0].bcc).toBe("satici@example.com");
  });

  it("SMTP hatası olduğunda başarısız kaydı geçmişe yazar ve 502 döner", async () => {
    sendMail.mockRejectedValueOnce(new Error("550 5.1.1 User unknown"));
    const r = await request(app).post(`/api/faturalar/${faturaId}/gonder`)
      .set("Authorization", `Bearer ${token}`)
      .send({ aliciAdres: "yok@example.com" });
    expect(r.status).toBe(502);
    expect(r.body.durum).toBe("basarisiz");
    expect(r.body.hataMesaji).toContain("550 5.1.1 User unknown");

    const gecmisResp = await request(app).get(`/api/faturalar/${faturaId}/gonderi-gecmisi`)
      .set("Authorization", `Bearer ${token}`);
    expect(gecmisResp.status).toBe(200);
    expect(gecmisResp.body[0].durum).toBe("basarisiz");
    expect(gecmisResp.body[0].hataMesaji).toContain("550 5.1.1 User unknown");
  });
});
