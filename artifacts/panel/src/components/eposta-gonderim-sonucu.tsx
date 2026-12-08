import { CheckCircle2, AlertTriangle, XCircle, Loader2 } from "lucide-react";

export type GonderimDurum = "gonderildi" | "kismi" | "basarisiz";

export interface EpostaGonderimYanit {
  durum: GonderimDurum;
  mesaj?: string;
  kabulEdilenler?: string[];
  reddedilenler?: string[];
  mesajId?: string | null;
  smtpYanit?: string | null;
  hataMesaji?: string | null;
  kopyaEposta?: string | null;
}

export function GonderimDurumRozeti({ durum, hataMesaji }: { durum?: string | null; hataMesaji?: string | null }) {
  if (durum === "basarisiz") {
    return (
      <span
        className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs font-medium bg-destructive/10 text-destructive"
        title={hataMesaji ?? "E-posta gönderilemedi"}
      >
        <XCircle className="h-3 w-3" />
        Başarısız
      </span>
    );
  }
  if (durum === "kismi") {
    return (
      <span
        className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs font-medium bg-amber-500/15 text-amber-700 dark:text-amber-400"
        title={hataMesaji ?? "Bazı alıcılar reddedildi"}
      >
        <AlertTriangle className="h-3 w-3" />
        Kısmi
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs font-medium bg-emerald-500/15 text-emerald-700 dark:text-emerald-400">
      <CheckCircle2 className="h-3 w-3" />
      Gönderildi
    </span>
  );
}

export function EpostaGonderimSonucu({
  gonderiyor,
  sonuc,
}: {
  gonderiyor: boolean;
  sonuc: EpostaGonderimYanit | null;
}) {
  if (gonderiyor) {
    return (
      <div
        className="flex items-center gap-2.5 rounded-md border border-border bg-muted/40 px-3 py-2.5 text-xs text-muted-foreground"
        data-testid="eposta-sonuc-yukleniyor"
      >
        <Loader2 className="h-4 w-4 animate-spin shrink-0 text-primary" />
        <span>E-posta hazırlanıyor ve SMTP sunucusuna iletiliyor...</span>
      </div>
    );
  }

  if (!sonuc) return null;

  if (sonuc.durum === "gonderildi") {
    return (
      <div
        className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-2.5 text-xs space-y-1"
        data-testid="eposta-sonuc-basarili"
      >
        <div className="flex items-center gap-1.5 font-medium text-emerald-800 dark:text-emerald-300">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>SMTP sunucusu tarafından kabul edildi</span>
        </div>
        {sonuc.kabulEdilenler && sonuc.kabulEdilenler.length > 0 && (
          <p className="text-muted-foreground">
            <span className="font-medium text-foreground">Kabul edilen:</span> {sonuc.kabulEdilenler.join(", ")}
          </p>
        )}
        {sonuc.kopyaEposta && (
          <p className="text-muted-foreground">
            <span className="font-medium text-foreground">Gizli kopya (BCC):</span> {sonuc.kopyaEposta}
          </p>
        )}
        {sonuc.mesajId && (
          <p className="text-[11px] font-mono text-muted-foreground truncate" title={sonuc.mesajId}>
            Takip No: {sonuc.mesajId}
          </p>
        )}
      </div>
    );
  }

  if (sonuc.durum === "kismi") {
    return (
      <div
        className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2.5 text-xs space-y-1"
        data-testid="eposta-sonuc-kismi"
      >
        <div className="flex items-center gap-1.5 font-medium text-amber-800 dark:text-amber-300">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>Kısmi gönderim (bazı adresler reddedildi)</span>
        </div>
        {sonuc.kabulEdilenler && sonuc.kabulEdilenler.length > 0 && (
          <p className="text-muted-foreground">
            <span className="font-medium text-foreground">Kabul edilen:</span> {sonuc.kabulEdilenler.join(", ")}
          </p>
        )}
        {sonuc.reddedilenler && sonuc.reddedilenler.length > 0 && (
          <p className="text-destructive">
            <span className="font-medium">Reddedilen:</span> {sonuc.reddedilenler.join(", ")}
          </p>
        )}
        {sonuc.kopyaEposta && (
          <p className="text-muted-foreground">
            <span className="font-medium text-foreground">Gizli kopya (BCC):</span> {sonuc.kopyaEposta}
          </p>
        )}
      </div>
    );
  }

  return (
    <div
      className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2.5 text-xs space-y-1"
      data-testid="eposta-sonuc-hata"
    >
      <div className="flex items-center gap-1.5 font-medium text-destructive">
        <XCircle className="h-4 w-4 shrink-0" />
        <span>Gönderim başarısız (geçmişe kaydedildi)</span>
      </div>
      {sonuc.hataMesaji && (
        <p className="text-destructive/90 break-words">{sonuc.hataMesaji}</p>
      )}
    </div>
  );
}
