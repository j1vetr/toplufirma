import { useState } from "react";
import { KayitSilButton } from "@/components/kayit-sil-button";
import { pdfDosyaAdi } from "@/lib/pdf-dosya-adi";
import { useRoute } from "wouter";
import { Link } from "wouter";
import { useQueryClient, useQuery } from "@tanstack/react-query";
import {
  useGetFatura, getGetFaturaQueryKey,
  useListBankaHesaplari, getListBankaHesaplariQueryKey,
  useUpdateFatura,
  getFatura,
} from "@workspace/api-client-react";
import OdemeModal from "@/components/odeme-modal";
import FaturaTahsilatEslesmeleri from "@/components/fatura-tahsilat-eslesmeleri";
import { EpostaAliciInput } from "@/components/eposta-alici-input";
import { EpostaGonderimSonucu, GonderimDurumRozeti, type EpostaGonderimYanit } from "@/components/eposta-gonderim-sonucu";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from "@/components/ui/dialog";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Collapsible, CollapsibleContent, CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { useToast } from "@/hooks/use-toast";
import { useYetki } from "@/hooks/use-yetki";
import { ArrowLeft, Plus, Download, Mail, CheckCircle2, Copy, ChevronDown, ChevronUp, Eye, Loader2, SquarePen } from "lucide-react";
import { useLocation } from "wouter";

const fmt = (n: number, pb = "USD") =>
  new Intl.NumberFormat("tr-TR", { minimumFractionDigits: 2 }).format(n) + " " + pb;

const DURUM_RENK: Record<string, string> = {
  taslak: "bg-slate-500/10 text-slate-500",
  acik: "bg-orange-500/10 text-orange-600",
  kismi_odendi: "bg-yellow-500/10 text-yellow-600",
  odendi: "bg-green-500/10 text-green-600",
  iptal: "bg-gray-500/10 text-gray-500",
};
const DURUM_ETIKET: Record<string, string> = {
  taslak: "Taslak", acik: "Açık", kismi_odendi: "Kısmi Ödendi", odendi: "Ödendi", iptal: "İptal",
};

const apiBase = () => {
  const base = import.meta.env.BASE_URL?.replace(/\/$/, "") ?? "";
  return `${base}/api`;
};


async function pdfIndir(id: number, faturaNo: string) {
  const token = localStorage.getItem("panel_token");
  const resp = await fetch(`${apiBase()}/faturalar/${id}/pdf`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!resp.ok) throw new Error("PDF indirilemedi");
  const blob = await resp.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = pdfDosyaAdi(resp, faturaNo); a.click();
  URL.revokeObjectURL(url);
}

export default function FaturaDetay() {
  const [, params] = useRoute("/faturalar/:id");
  const id = Number(params?.id);
  const qc = useQueryClient();
  const { toast } = useToast();
  const { canWrite } = useYetki();
  const [odemeModal, setOdemeModal] = useState(false);
  const [odemeMode, setOdemeMode] = useState<"yeni" | "tahsilat">("yeni");

  const [gonderModal, setGonderModal] = useState(false);
  const [aliciAdres, setAliciAdres] = useState("");
  const [aliciTaslak, setAliciTaslak] = useState("");
  const [aliciHata, setAliciHata] = useState(false);
  const [aliciAd, setAliciAd] = useState("");
  const [kendimeKopya, setKendimeKopya] = useState(false);
  const [gonderimSonucu, setGonderimSonucu] = useState<EpostaGonderimYanit | null>(null);
  const [gonderKonu, setGonderKonu] = useState("");
  const [gonderMesaj, setGonderMesaj] = useState("");
  const [gecmisAcik, setGecmisAcik] = useState(false);
  const [gonderiyor, setGonderiyor] = useState(false);
  const [aliciYukleniyor, setAliciYukleniyor] = useState(false);
  const [pdfIndiriyor, setPdfIndiriyor] = useState(false);
  const [onizlemeAcik, setOnizlemeAcik] = useState(false);
  const [onizlemeHtml, setOnizlemeHtml] = useState<string | null>(null);
  const [onizlemeYukleniyor, setOnizlemeYukleniyor] = useState(false);
  const [, navigate] = useLocation();

  const { data: fatura, isLoading } = useGetFatura(id, { query: { enabled: !!id, queryKey: getGetFaturaQueryKey(id) } });
  const { data: bankaHesaplari = [] } = useListBankaHesaplari(undefined, { query: { queryKey: getListBankaHesaplariQueryKey() } });

  interface GonderiGecmisiSatir {
    id: number;
    aliciEposta: string;
    gonderenAd: string | null;
    gonderilmeTarihi: string;
    durum?: string | null;
    kabulEdilenler?: string | null;
    reddedilenler?: string | null;
    mesajId?: string | null;
    smtpYanit?: string | null;
    hataMesaji?: string | null;
    kopyaEposta?: string | null;
  }
  const { data: gonderiGecmisi = [] } = useQuery<GonderiGecmisiSatir[]>({
    queryKey: ["fatura-gonderi-gecmisi", id],
    queryFn: async () => {
      const token = localStorage.getItem("panel_token") ?? "";
      const r = await fetch(`${apiBase()}/faturalar/${id}/gonderi-gecmisi`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!r.ok) return [];
      return r.json();
    },
    enabled: !!id,
  });
  const updateFatura = useUpdateFatura();

  const faturaHesaplari = bankaHesaplari.filter(b => b.catiFirmaId === fatura?.catiFirmaId && b.faturadaGoster !== false);

  function durumGuncelle(durum: string) {
    if (durum === "odendi" || durum === "kismi_odendi") {
      setOdemeMode("yeni");
      setOdemeModal(true);
      return;
    }
    updateFatura.mutate({ id, data: { durum } }, {
      onSuccess: () => { qc.invalidateQueries({ queryKey: getGetFaturaQueryKey(id) }); toast({ title: "Durum güncellendi" }); },
      onError: () => toast({ title: "Hata", variant: "destructive" }),
    });
  }

  function gonderModalKapat() {
    setGonderModal(false);
    setAliciAdres("");
    setAliciAd("");
    setAliciTaslak("");
    setAliciHata(false);
    setKendimeKopya(false);
    setGonderimSonucu(null);
    setGonderKonu("");
    setGonderMesaj("");
  }

  async function gonderPenceresiAc() {
    if (!fatura) return;
    setAliciYukleniyor(true);
    setAliciAdres("");
    setAliciAd("");
    setAliciTaslak("");
    setAliciHata(false);
    setKendimeKopya(false);
    setGonderimSonucu(null);
    setGonderMesaj("");
    setGonderKonu(`Fatura ${fatura.faturaNo} - ${fatura.catiFirmaAd ?? ""}`);
    try {
      const guncelFatura = await getFatura(fatura.id);
      setAliciAdres(guncelFatura.bagliFirmaEposta ?? "");
      setAliciAd(guncelFatura.bagliFirmaAd ?? "");
    } catch {
      toast({ title: "Kayıtlı e-posta alınamadı. Adresi elle girebilirsiniz.", variant: "destructive" });
    } finally {
      setGonderModal(true);
      setAliciYukleniyor(false);
    }
  }

  async function gonderFatura() {
    const hedef = [aliciAdres, aliciTaslak].filter(s => s.trim()).join(", ");
    if (!hedef || aliciHata) return;
    setGonderiyor(true);
    setGonderimSonucu(null);
    try {
      const token = localStorage.getItem("panel_token");
      const resp = await fetch(`${apiBase()}/faturalar/${id}/gonder`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({
          aliciAdres: hedef,
          aliciAd: aliciAd || undefined,
          konu: gonderKonu || undefined,
          mesaj: gonderMesaj || undefined,
          kendimeKopya,
        }),
      });
      const data = await resp.json().catch(() => ({}));
      qc.invalidateQueries({ queryKey: ["fatura-gonderi-gecmisi", id] });
      qc.invalidateQueries({ queryKey: ["gonderi-gecmisi-fatura"] });
      if (!resp.ok) {
        setGonderimSonucu({
          durum: "basarisiz",
          hataMesaji: data.hataMesaji ?? data.error ?? "Gönderim başarısız",
          reddedilenler: data.reddedilenler,
        });
        toast({ title: data.error ?? "Gönderim başarısız", variant: "destructive" });
        return;
      }
      setGonderimSonucu({
        durum: data.durum ?? "gonderildi",
        mesaj: data.mesaj,
        kabulEdilenler: data.kabulEdilenler,
        reddedilenler: data.reddedilenler,
        mesajId: data.mesajId,
        smtpYanit: data.smtpYanit,
        kopyaEposta: data.kopyaEposta,
      });
      toast({ title: data.mesaj ?? "E-posta gönderildi" });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Hata";
      setGonderimSonucu({ durum: "basarisiz", hataMesaji: msg });
      toast({ title: msg, variant: "destructive" });
    } finally {
      setGonderiyor(false);
    }
  }

  async function onizleFatura() {
    setOnizlemeYukleniyor(true);
    try {
      const token = localStorage.getItem("panel_token");
      const params = new URLSearchParams();
      if (aliciAd) params.set("aliciAd", aliciAd);
      if (gonderMesaj) params.set("mesaj", gonderMesaj);
      const resp = await fetch(`${apiBase()}/faturalar/${id}/email-onizleme?${params}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error ?? "Önizleme alınamadı");
      setOnizlemeHtml(data.html);
      setOnizlemeAcik(true);
    } catch (err) {
      toast({ title: err instanceof Error ? err.message : "Önizleme hatası", variant: "destructive" });
    } finally {
      setOnizlemeYukleniyor(false);
    }
  }

  if (isLoading) return <div className="animate-pulse space-y-4"><div className="h-32 bg-muted rounded-none" /><div className="h-64 bg-muted rounded-none" /></div>;
  if (!fatura) return <div className="text-center py-16 text-muted-foreground">Fatura bulunamadı.</div>;

  return (
    <div className="space-y-6 max-w-3xl">
      <div className="flex items-center gap-3">
        <Link href="/faturalar"><Button variant="ghost" size="icon"><ArrowLeft className="h-4 w-4" /></Button></Link>
        {fatura.catiFirmaLogoUrl && (
          <img src={fatura.catiFirmaLogoUrl} alt={fatura.catiFirmaAd ?? ""} className="h-10 w-auto max-w-[100px] object-contain rounded" />
        )}
        <div className="flex-1">
          <div className="flex items-center gap-2">
            <h2 className="text-xl font-display font-semibold">{fatura.faturaNo}</h2>
            <span className={`text-sm px-2.5 py-0.5 rounded-full font-medium ${DURUM_RENK[fatura.durum]}`}>{DURUM_ETIKET[fatura.durum]}</span>
          </div>
          <p className="text-sm text-muted-foreground">{fatura.bagliFirmaAd} {fatura.gemiAdImo ? `- ${fatura.gemiAdImo}` : ""}</p>
          <p className="text-xs text-muted-foreground">{fatura.catiFirmaAd}</p>
        </div>
        <div className="flex gap-2 flex-wrap justify-end">
          {canWrite && !["odendi", "iptal"].includes(fatura.durum) && (
            <Link href={`/faturalar/${id}/duzenle`}>
              <Button variant="outline" size="sm">
                <SquarePen className="mr-1 h-4 w-4" /> Düzenle
              </Button>
            </Link>
          )}
          {canWrite && (
            <Button
              variant="outline" size="sm"
              onClick={() => {
                const kopya = {
                  catiFirmaId: fatura.catiFirmaId,
                  bagliFirmaId: fatura.bagliFirmaId,
                  grupFirmaId: fatura.grupFirmaId ?? null,
                  gemiId: fatura.gemiId ?? null,
                  faturaAdi: fatura.faturaAdi ?? "",
                  paraBirimi: fatura.paraBirimi,
                  notlar: fatura.notlar ?? "",
                  kalemler: fatura.kalemler?.map(k => ({
                    aciklama: k.aciklama, miktar: k.miktar, birimFiyat: k.birimFiyat, kdvOrani: k.kdvOrani,
                  })) ?? [],
                };
                sessionStorage.setItem("fatura_kopya", JSON.stringify(kopya));
                navigate("/faturalar/yeni");
              }}
            >
              <Copy className="mr-1 h-4 w-4" /> Kopyala
            </Button>
          )}
          <KayitSilButton id={id} tip="fatura" ad={fatura.faturaNo} onDeleted={() => navigate("/faturalar")} />
          <Button
            variant="outline" size="sm"
            disabled={pdfIndiriyor}
            onClick={async () => {
              setPdfIndiriyor(true);
              try { await pdfIndir(id, fatura.faturaNo); }
              catch { toast({ title: "PDF indirilemedi", variant: "destructive" }); }
              finally { setPdfIndiriyor(false); }
            }}
          >
            <Download className="mr-1 h-4 w-4" /> {pdfIndiriyor ? "İndiriliyor..." : "PDF"}
          </Button>
          <Button variant="outline" size="sm" disabled={aliciYukleniyor} onClick={gonderPenceresiAc}>
            <Mail className="mr-1 h-4 w-4" /> E-posta
          </Button>
          {canWrite && fatura.durum === "taslak" && (
            <Button size="sm" onClick={() => durumGuncelle("acik")} disabled={updateFatura.isPending} data-testid="button-kesinlestir">
              <CheckCircle2 className="mr-1 h-4 w-4" /> Kesinleştir
            </Button>
          )}
          {canWrite && (fatura.durum === "acik" || fatura.durum === "kismi_odendi") && (
            <Button variant="outline" size="sm" onClick={() => { setOdemeMode("tahsilat"); setOdemeModal(true); }}>
              Tahsilattan Ödendi
            </Button>
          )}
          {canWrite && (fatura.durum === "acik" || fatura.durum === "kismi_odendi") && (
            <Button size="sm" onClick={() => { setOdemeMode("yeni"); setOdemeModal(true); }} data-testid="button-odeme-ekle">
              <Plus className="mr-1 h-4 w-4" /> Ödeme Kaydet
            </Button>
          )}
        </div>
      </div>

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">Müşteri Bilgileri</CardTitle></CardHeader>
        <CardContent>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-6 gap-y-3 text-sm">
            {([
              ["Müşteri Adı", fatura.bagliFirmaAd],
              ["Müşteri Adresi", fatura.bagliFirmaAdres],
              ["Fatura Adı", fatura.faturaAdi],
              ["Fatura Tarihi", fatura.faturaTarihi],
              ["Çatı / Grup Firma", fatura.grupFirmaAd],
              ["Gemi", fatura.gemiAdImo],
              ["Vade Tarihi", fatura.vadeTarihi],
              ["Para Birimi", fatura.paraBirimi],
              ["Kendi Firmamız", fatura.catiFirmaAd],
            ] as [string, string | null | undefined][]).map(([e, d]) => d ? (
              <div key={e}>
                <p className="text-muted-foreground text-xs">{e}</p>
                <p className="font-medium mt-0.5">{d}</p>
              </div>
            ) : null)}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between pb-2">
          <CardTitle className="text-base">Fatura Kalemleri</CardTitle>
          {canWrite ? (
            <Select value={fatura.durum} onValueChange={durumGuncelle}>
              <SelectTrigger className="w-36 h-8 text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>
                {Object.entries(DURUM_ETIKET).map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}
              </SelectContent>
            </Select>
          ) : (
            <span className={`text-xs px-2.5 py-1 rounded-full font-medium ${DURUM_RENK[fatura.durum]}`}>{DURUM_ETIKET[fatura.durum]}</span>
          )}
        </CardHeader>
        <CardContent>
          <div className="space-y-2">
            {fatura.kalemler?.map(k => (
              <div key={k.id} className="flex items-center justify-between py-2 border-b last:border-0 text-sm">
                <div className="flex-1">
                  <p className="font-medium">{k.aciklama}</p>
                  <p className="text-xs text-muted-foreground">{k.miktar} x {fmt(k.birimFiyat, fatura.paraBirimi)} + KDV %{k.kdvOrani}</p>
                </div>
                <span className="font-semibold">{fmt(k.genelToplam, fatura.paraBirimi)}</span>
              </div>
            ))}
          </div>
          <div className="border-t pt-3 mt-3 text-right space-y-1 text-sm">
            <div className="flex justify-end gap-8">
              <span className="text-muted-foreground">Ara Toplam</span>
              <span className="w-32 text-right">{fmt(fatura.toplamTutar, fatura.paraBirimi)}</span>
            </div>
            {(fatura.indirimTutari ?? 0) > 0 && (
              <div className="flex justify-end gap-8 text-destructive" data-testid="row-fatura-indirim">
                <span>
                  {fatura.indirimTipi === "yuzde"
                    ? `İndirim (%${fatura.indirimDegeri ?? 0})`
                    : "İndirim"}
                </span>
                <span className="w-32 text-right font-medium">-{fmt(fatura.indirimTutari ?? 0, fatura.paraBirimi)}</span>
              </div>
            )}
            <div className="flex justify-end gap-8">
              <span className="text-muted-foreground">KDV</span>
              <span className="w-32 text-right">{fmt(fatura.kdvTutari, fatura.paraBirimi)}</span>
            </div>
            <div className="flex justify-end gap-8 pt-1 border-t font-semibold">
              <span>Genel Toplam</span>
              <span className="w-32 text-right">{fmt(fatura.genelToplam, fatura.paraBirimi)}</span>
            </div>
            {(fatura.kalanTutar ?? 0) > 0 && fatura.durum !== "odendi" && (
              <div className="flex justify-end gap-8 text-orange-600">
                <span>Kalan Bakiye</span>
                <span className="w-32 text-right">{fmt(fatura.kalanTutar ?? 0, fatura.paraBirimi)}</span>
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      {fatura.notlar && (
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-base">Notlar</CardTitle></CardHeader>
          <CardContent><p className="text-sm text-muted-foreground whitespace-pre-wrap">{fatura.notlar}</p></CardContent>
        </Card>
      )}

      {faturaHesaplari.length > 0 && (
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-base">Ödeme Bilgileri</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            {faturaHesaplari.map(b => {
              const ibanlar = (b.ibanlar && Object.keys(b.ibanlar).length > 0)
                ? b.ibanlar
                : (b.iban && b.paraBirimi ? { [b.paraBirimi]: b.iban } : {});
              const swift = b.swift as string | undefined;
              return (
                <div key={b.id} className="text-sm p-3 bg-muted/50 rounded-none border">
                  {b.bankaAdi && <p className="font-medium">{b.bankaAdi}</p>}
                  <p className="text-muted-foreground text-xs">{b.hesapAdi}</p>
                  <div className="mt-1.5 space-y-0.5">
                    {Object.entries(ibanlar).map(([pb, iban]) => (
                      <p key={pb} className={`font-mono text-xs ${pb === fatura?.paraBirimi ? "font-bold text-foreground" : "text-muted-foreground"}`}>
                        <span className="text-foreground">{pb} IBAN:</span> {iban}
                      </p>
                    ))}
                  </div>
                  {swift && <p className="font-mono text-xs text-muted-foreground mt-0.5">SWIFT: {swift}</p>}
                </div>
              );
            })}
          </CardContent>
        </Card>
      )}

      <Collapsible open={gecmisAcik} onOpenChange={setGecmisAcik}>
        <Card>
          <CollapsibleTrigger asChild>
            <CardHeader className="pb-2 cursor-pointer select-none">
              <div className="flex items-center justify-between">
                <CardTitle className="text-base flex items-center gap-2">
                  <Mail className="h-4 w-4 text-muted-foreground" />
                  Gönderim Geçmişi
                  {gonderiGecmisi.length > 0 && (
                    <span className="text-xs font-normal text-muted-foreground">({gonderiGecmisi.length})</span>
                  )}
                </CardTitle>
                {gecmisAcik ? <ChevronUp className="h-4 w-4 text-muted-foreground" /> : <ChevronDown className="h-4 w-4 text-muted-foreground" />}
              </div>
            </CardHeader>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <CardContent>
              {gonderiGecmisi.length === 0 ? (
                <p className="text-sm text-muted-foreground">Henüz gönderim yapılmamış.</p>
              ) : (
                <div className="space-y-2">
                  {gonderiGecmisi.map(g => (
                    <div key={g.id} className="flex items-start justify-between py-2 border-b last:border-0 text-sm gap-3">
                      <div className="space-y-0.5 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <GonderimDurumRozeti durum={g.durum} hataMesaji={g.hataMesaji} />
                          <span className="font-medium break-all">{g.aliciEposta}</span>
                        </div>
                        {g.gonderenAd && <p className="text-xs text-muted-foreground">Gönderen: {g.gonderenAd}</p>}
                        {g.kopyaEposta && <p className="text-xs text-muted-foreground">Gizli kopya (BCC): {g.kopyaEposta}</p>}
                        {g.reddedilenler && <p className="text-xs text-destructive">Reddedilen: {g.reddedilenler}</p>}
                        {g.hataMesaji && <p className="text-xs text-destructive break-words">{g.hataMesaji}</p>}
                        {g.mesajId && <p className="text-[11px] font-mono text-muted-foreground truncate" title={g.mesajId}>Takip No: {g.mesajId}</p>}
                      </div>
                      <span className="text-xs text-muted-foreground whitespace-nowrap shrink-0">
                        {new Date(g.gonderilmeTarihi).toLocaleString("tr-TR", { dateStyle: "short", timeStyle: "short" })}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </CollapsibleContent>
        </Card>
      </Collapsible>

      <FaturaTahsilatEslesmeleri id={id} paraBirimi={fatura.paraBirimi} />
      <OdemeModal open={odemeModal} onOpenChange={setOdemeModal} fatura={fatura ?? null} initialMode={odemeMode} />

      <Dialog open={gonderModal} onOpenChange={o => { if (!o) gonderModalKapat(); else setGonderModal(true); }}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle className="flex items-center gap-2"><Mail className="h-4 w-4" />Faturayı E-posta ile Gönder</DialogTitle></DialogHeader>
          <div className="space-y-4 py-1">
            <p className="text-sm text-muted-foreground">
              Fatura PDF eki ile çatı firmanın SMTP ayarları üzerinden gönderilir.
            </p>
            <div className="space-y-1.5">
              <Label htmlFor="fatura-alicilar">Alıcı E-postaları <span className="text-destructive">*</span></Label>
              <EpostaAliciInput
                id="fatura-alicilar"
                value={aliciAdres}
                onChange={setAliciAdres}
                onDraftChange={(draft, err) => { setAliciTaslak(draft); setAliciHata(err); }}
                placeholder="musteri@firma.com"
                disabled={gonderiyor}
                data-testid="fatura-detay-alici"
              />
            </div>
            <div className="space-y-1.5">
              <Label>Alıcı Ad</Label>
              <Input value={aliciAd} onChange={e => setAliciAd(e.target.value)} placeholder="Firma / Kişi adı (opsiyonel)" />
            </div>
            <div className="space-y-1.5">
              <Label>E-posta Konusu</Label>
              <Input value={gonderKonu} onChange={e => setGonderKonu(e.target.value)} placeholder={`Fatura ${fatura?.faturaNo ?? ""} - ${fatura?.catiFirmaAd ?? ""}`} />
            </div>
            <div className="space-y-1.5">
              <Label>Özel Mesaj <span className="text-xs text-muted-foreground">(opsiyonel)</span></Label>
              <textarea
                className="flex min-h-[72px] w-full border border-input bg-background px-3 py-2 text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring resize-none"
                value={gonderMesaj}
                onChange={e => setGonderMesaj(e.target.value)}
                placeholder="Fatura için ek bir notunuz varsa buraya yazın..."
              />
            </div>
            <label className="flex items-center gap-2 text-xs text-foreground cursor-pointer select-none">
              <Checkbox
                checked={kendimeKopya}
                onCheckedChange={v => setKendimeKopya(Boolean(v))}
                disabled={gonderiyor}
                data-testid="checkbox-fatura-detay-bcc"
              />
              <span>Gönderen adrese gizli kopya (BCC) gönder</span>
            </label>
            <EpostaGonderimSonucu gonderiyor={gonderiyor} sonuc={gonderimSonucu} />
          </div>
          <DialogFooter className="gap-2 flex-wrap">
            <Button variant="outline" onClick={gonderModalKapat}>
              {gonderimSonucu?.durum === "gonderildi" || gonderimSonucu?.durum === "kismi" ? "Kapat" : "İptal"}
            </Button>
            <Button variant="outline" onClick={onizleFatura} disabled={onizlemeYukleniyor}>
              {onizlemeYukleniyor ? <Loader2 className="h-4 w-4 animate-spin" /> : <Eye className="h-4 w-4" />}
              <span className="ml-1.5">Önizle</span>
            </Button>
            <Button onClick={gonderFatura} disabled={(!aliciAdres.trim() && !aliciTaslak.trim()) || aliciHata || gonderiyor}>
              {gonderiyor ? "Gönderiliyor..." : gonderimSonucu ? "Tekrar Gönder" : "Gönder"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={onizlemeAcik} onOpenChange={setOnizlemeAcik}>
        <DialogContent className="max-w-2xl w-full p-0 overflow-hidden">
          <DialogHeader className="px-4 py-3 border-b">
            <DialogTitle className="flex items-center gap-2 text-sm">
              <Eye className="h-4 w-4" />
              E-posta Önizlemesi
            </DialogTitle>
          </DialogHeader>
          <div className="h-[70vh] overflow-hidden">
            {onizlemeHtml && (
              <iframe
                srcDoc={onizlemeHtml}
                sandbox="allow-same-origin"
                className="w-full h-full border-0"
                title="E-posta önizlemesi"
              />
            )}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
