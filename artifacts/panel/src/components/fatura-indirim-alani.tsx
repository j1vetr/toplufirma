import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import type { FaturaOzetHesabi, IndirimTipi } from "@/lib/fatura-hesapla";

interface FaturaIndirimAlaniProps {
  indirimTipi: IndirimTipi;
  indirimDegeri: string;
  paraBirimi: string;
  ozet: FaturaOzetHesabi;
  onIndirimTipiChange: (tip: IndirimTipi) => void;
  onIndirimDegeriChange: (deger: string) => void;
}

const fmt = (n: number) => new Intl.NumberFormat("tr-TR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);

export function FaturaIndirimAlani({
  indirimTipi,
  indirimDegeri,
  paraBirimi,
  ozet,
  onIndirimTipiChange,
  onIndirimDegeriChange,
}: FaturaIndirimAlaniProps) {
  const degerSayi = Number(indirimDegeri || 0);

  return (
    <div className="border-t pt-4 mt-4 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
      <div className="space-y-2 sm:max-w-xs w-full">
        <Label className="text-xs font-medium text-muted-foreground">İndirim (KDV Öncesi)</Label>
        <div className="flex items-center gap-2">
          <Select
            value={indirimTipi}
            onValueChange={val => {
              const yeniTip = val as IndirimTipi;
              onIndirimTipiChange(yeniTip);
              if (yeniTip === "yok") onIndirimDegeriChange("");
            }}
          >
            <SelectTrigger className="h-9 w-40" data-testid="select-indirim-tipi">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="yok">İndirim Yok</SelectItem>
              <SelectItem value="yuzde">Yüzde (%)</SelectItem>
              <SelectItem value="tutar">Sabit Tutar ({paraBirimi})</SelectItem>
            </SelectContent>
          </Select>

          {indirimTipi !== "yok" && (
            <div className="relative flex-1">
              <Input
                type="number"
                min={0}
                max={indirimTipi === "yuzde" ? 100 : undefined}
                step="0.01"
                value={indirimDegeri}
                onChange={e => onIndirimDegeriChange(e.target.value)}
                placeholder="0.00"
                className="h-9 pr-11"
                data-testid="input-indirim-degeri"
              />
              <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">
                {indirimTipi === "yuzde" ? "%" : paraBirimi}
              </span>
            </div>
          )}
        </div>
        {ozet.hata && (
          <p className="text-xs text-destructive" data-testid="text-indirim-hata">{ozet.hata}</p>
        )}
      </div>

      <div className="text-right space-y-1 text-sm sm:min-w-[260px]">
        <div className="flex justify-end gap-8">
          <span className="text-muted-foreground">Ara Toplam</span>
          <span className="font-medium w-32 text-right">{fmt(ozet.toplamTutar)} {paraBirimi}</span>
        </div>
        {ozet.indirimTutari > 0 && (
          <div className="flex justify-end gap-8 text-destructive" data-testid="row-indirim-ozet">
            <span>
              {indirimTipi === "yuzde" ? `İndirim (%${degerSayi})` : "İndirim"}
            </span>
            <span className="font-medium w-32 text-right">-{fmt(ozet.indirimTutari)} {paraBirimi}</span>
          </div>
        )}
        {ozet.kdvTutari > 0 && (
          <div className="flex justify-end gap-8">
            <span className="text-muted-foreground">KDV</span>
            <span className="font-medium w-32 text-right">{fmt(ozet.kdvTutari)} {paraBirimi}</span>
          </div>
        )}
        <div className="flex justify-end gap-8 pt-1 border-t text-base">
          <span className="font-semibold">Genel Toplam</span>
          <span className="font-bold w-32 text-right" data-testid="text-genel-toplam">{fmt(ozet.genelToplam)} {paraBirimi}</span>
        </div>
      </div>
    </div>
  );
}
