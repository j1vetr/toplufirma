import nodemailer from "nodemailer";
import type { SendMailOptions } from "nodemailer";
import { db, gonderiGecmisi } from "@workspace/db";

export interface SmtpAyarlar {
  smtpHost: string;
  smtpPort: number | null;
  smtpGuvenlik: string | null;
  smtpKullanici: string;
  smtpSifre: string | null;
  gonderenAd: string;
  gonderenAdres: string;
}

export interface GonderimKayitBilgi {
  kayitTipi: "fatura" | "teklif" | "ekstre" | "cari_email";
  kayitId: number;
  aliciEposta: string;
  gonderenKullaniciId: number | null;
  gonderenAd: string | null;
  kopyaEposta?: string | null;
}

export interface GonderimSonucu {
  ok: boolean;
  durum: "gonderildi" | "kismi" | "basarisiz";
  kabulEdilenler: string[];
  reddedilenler: string[];
  mesajId: string | null;
  smtpYanit: string | null;
  hataMesaji: string | null;
  kopyaEposta: string | null;
}

function adresListesiNormalize(list: unknown): string[] {
  if (!Array.isArray(list)) return [];
  return list
    .map(item => {
      if (typeof item === "string") return item;
      if (item && typeof item === "object" && "address" in item && typeof item.address === "string") {
        return item.address;
      }
      return "";
    })
    .filter(Boolean);
}

export async function epostaGonderVeKaydet(
  ayarlar: SmtpAyarlar,
  mailOptions: Omit<SendMailOptions, "from">,
  kayit: GonderimKayitBilgi,
): Promise<GonderimSonucu> {
  const guvenlik = ayarlar.smtpGuvenlik ?? "starttls";
  const transporter = nodemailer.createTransport({
    host: ayarlar.smtpHost,
    port: ayarlar.smtpPort ?? 587,
    secure: guvenlik === "ssl",
    requireTLS: guvenlik === "starttls",
    auth: { user: ayarlar.smtpKullanici, pass: ayarlar.smtpSifre ?? "" },
  });

  const kopyaEposta = kayit.kopyaEposta?.trim() || null;

  try {
    const info = await transporter.sendMail({
      ...mailOptions,
      from: `"${ayarlar.gonderenAd}" <${ayarlar.gonderenAdres}>`,
      ...(kopyaEposta ? { bcc: kopyaEposta } : {}),
    });

    const kabulEdilenler = adresListesiNormalize(info?.accepted);
    const reddedilenler = adresListesiNormalize(info?.rejected);
    const mesajId = typeof info?.messageId === "string" ? info.messageId : null;
    const smtpYanit = typeof info?.response === "string" ? info.response.slice(0, 300) : null;

    let durum: "gonderildi" | "kismi" | "basarisiz" = "gonderildi";
    let hataMesaji: string | null = null;
    if (reddedilenler.length > 0 && kabulEdilenler.length > 0) {
      durum = "kismi";
      hataMesaji = `Bazı adresler SMTP sunucusu tarafından reddedildi: ${reddedilenler.join(", ")}`;
    } else if (reddedilenler.length > 0 && kabulEdilenler.length === 0) {
      durum = "basarisiz";
      hataMesaji = `Alıcı adresleri SMTP sunucusu tarafından reddedildi: ${reddedilenler.join(", ")}`;
    }

    await db.insert(gonderiGecmisi).values({
      kayitTipi: kayit.kayitTipi,
      kayitId: kayit.kayitId,
      aliciEposta: kayit.aliciEposta,
      gonderenKullaniciId: kayit.gonderenKullaniciId,
      gonderenAd: kayit.gonderenAd,
      durum,
      kabulEdilenler: kabulEdilenler.length > 0 ? kabulEdilenler.join(", ") : null,
      reddedilenler: reddedilenler.length > 0 ? reddedilenler.join(", ") : null,
      mesajId,
      smtpYanit,
      hataMesaji,
      kopyaEposta,
    });

    return {
      ok: durum !== "basarisiz",
      durum,
      kabulEdilenler,
      reddedilenler,
      mesajId,
      smtpYanit,
      hataMesaji,
      kopyaEposta,
    };
  } catch (err) {
    const smtpResponse =
      err && typeof err === "object" && "response" in err && typeof err.response === "string"
        ? err.response
        : "";
    const rawMsg = smtpResponse || (err instanceof Error ? err.message : "SMTP sunucusuna bağlanılamadı");
    const hataMesaji = rawMsg.slice(0, 400);

    try {
      await db.insert(gonderiGecmisi).values({
        kayitTipi: kayit.kayitTipi,
        kayitId: kayit.kayitId,
        aliciEposta: kayit.aliciEposta,
        gonderenKullaniciId: kayit.gonderenKullaniciId,
        gonderenAd: kayit.gonderenAd,
        durum: "basarisiz",
        hataMesaji,
        kopyaEposta,
      });
    } catch {
      // ignore secondary logging failure
    }

    return {
      ok: false,
      durum: "basarisiz",
      kabulEdilenler: [],
      reddedilenler: [],
      mesajId: null,
      smtpYanit: null,
      hataMesaji,
      kopyaEposta,
    };
  }
}
