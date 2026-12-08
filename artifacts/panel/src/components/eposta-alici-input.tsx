import { useState, useRef, type KeyboardEvent, type ClipboardEvent } from "react";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";

const EMAIL_RE = /^[^\s@<>,;:"\\]+@[^\s@<>,;:"\\]+\.[^\s@<>,;:"\\]+$/;
const MAX_ALICI = 50;

export function parseEpostaListesi(raw: string): string[] {
  if (!raw.trim()) return [];
  const parts = raw.trim().split(/[,;\s]+/).filter(Boolean);
  const seen = new Set<string>();
  const result: string[] = [];
  for (const p of parts) {
    const key = p.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      result.push(p);
    }
  }
  return result;
}

export function gecerliEpostaMi(adres: string): boolean {
  return adres.length > 0 && adres.length <= 254 && EMAIL_RE.test(adres);
}

export interface EpostaAliciInputProps {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  onDraftChange?: (draft: string, hasError: boolean) => void;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  "data-testid"?: string;
}

export function EpostaAliciInput({
  id,
  value,
  onChange,
  onDraftChange,
  placeholder = "ornek@firma.com",
  disabled = false,
  className,
  "data-testid": testId,
}: EpostaAliciInputProps) {
  const [taslak, setTaslak] = useState("");
  const [hata, setHata] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const alicilar = parseEpostaListesi(value);

  function guncelleTaslak(yeniTaslak: string, yeniHata: string | null, engelleyiciHata = Boolean(yeniHata)) {
    setTaslak(yeniTaslak);
    setHata(yeniHata);
    onDraftChange?.(yeniTaslak, engelleyiciHata);
  }

  function ekleMetinden(metin: string) {
    const parcalar = metin.trim().split(/[,;\s]+/).filter(Boolean);
    if (parcalar.length === 0) {
      guncelleTaslak("", null);
      return;
    }

    const mevcutAnahtarlar = new Set(alicilar.map(a => a.toLowerCase()));
    const yeniListe = [...alicilar];
    const gecersizler: string[] = [];
    let limitAsildi = false;

    for (const parca of parcalar) {
      if (!gecerliEpostaMi(parca)) {
        gecersizler.push(parca);
        continue;
      }
      const anahtar = parca.toLowerCase();
      if (mevcutAnahtarlar.has(anahtar)) continue;
      if (yeniListe.length >= MAX_ALICI) {
        limitAsildi = true;
        break;
      }
      mevcutAnahtarlar.add(anahtar);
      yeniListe.push(parca);
    }

    if (yeniListe.length !== alicilar.length) {
      onChange(yeniListe.join(", "));
    }

    if (limitAsildi) {
      guncelleTaslak(
        gecersizler.join(", "),
        `Tek gönderimde en fazla ${MAX_ALICI} e-posta adresi eklenebilir.`,
        gecersizler.length > 0,
      );
    } else if (gecersizler.length > 0) {
      guncelleTaslak(gecersizler.join(", "), `Geçersiz e-posta adresi: ${gecersizler[0]}`, true);
    } else {
      guncelleTaslak("", null, false);
    }
  }

  function aliciSil(index: number) {
    if (disabled) return;
    const yeniListe = alicilar.filter((_, i) => i !== index);
    onChange(yeniListe.join(", "));
    if (hata && yeniListe.length < MAX_ALICI && !taslak.trim()) {
      guncelleTaslak("", null);
    }
    inputRef.current?.focus();
  }

  function handleChange(yeni: string) {
    if (/[,;\n]/.test(yeni)) {
      ekleMetinden(yeni);
      return;
    }
    guncelleTaslak(yeni, null);
  }

  function handleKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (disabled) return;
    if (e.key === "Enter" || e.key === ",") {
      if (taslak.trim()) {
        e.preventDefault();
        ekleMetinden(taslak);
      } else if (e.key === ",") {
        e.preventDefault();
      }
      return;
    }
    if (e.key === "Tab" && taslak.trim()) {
      e.preventDefault();
      ekleMetinden(taslak);
      return;
    }
    if (e.key === "Backspace" && taslak === "" && alicilar.length > 0) {
      e.preventDefault();
      aliciSil(alicilar.length - 1);
    }
  }

  function handlePaste(e: ClipboardEvent<HTMLInputElement>) {
    if (disabled) return;
    const pasted = e.clipboardData.getData("text");
    if (!pasted) return;
    if (/[,;\s]/.test(pasted.trim()) || gecerliEpostaMi(pasted.trim())) {
      e.preventDefault();
      ekleMetinden(taslak ? `${taslak} ${pasted}` : pasted);
    }
  }

  function handleBlur() {
    if (taslak.trim()) {
      ekleMetinden(taslak);
    }
  }

  return (
    <div className="space-y-1">
      <div
        className={cn(
          "flex min-h-10 w-full flex-wrap items-center gap-1.5 rounded-md border border-input bg-background px-2.5 py-1.5 text-sm ring-offset-background focus-within:outline-none focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-1",
          hata && "border-destructive focus-within:ring-destructive",
          disabled && "cursor-not-allowed opacity-50",
          className,
        )}
        onClick={() => !disabled && inputRef.current?.focus()}
        data-testid={testId ?? "eposta-alici-alani"}
      >
        {alicilar.map((adres, idx) => (
          <span
            key={adres.toLowerCase()}
            className="inline-flex items-center gap-1 rounded bg-secondary px-2 py-0.5 text-xs font-medium text-secondary-foreground border border-border max-w-full"
            data-testid={`chip-eposta-${idx}`}
          >
            <span className="truncate max-w-[220px]">{adres}</span>
            {!disabled && (
              <button
                type="button"
                aria-label={`${adres} adresini kaldır`}
                onClick={e => {
                  e.stopPropagation();
                  aliciSil(idx);
                }}
                className="rounded-sm p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground focus:outline-none"
                data-testid={`button-eposta-sil-${idx}`}
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </span>
        ))}
        <input
          ref={inputRef}
          id={id}
          type="text"
          inputMode="email"
          disabled={disabled}
          value={taslak}
          onChange={e => handleChange(e.target.value)}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          onBlur={handleBlur}
          placeholder={alicilar.length === 0 ? placeholder : "Başka e-posta ekle..."}
          className="flex-1 min-w-[140px] bg-transparent py-0.5 text-sm outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed"
          data-testid={testId ? `${testId}-input` : "input-eposta-alici"}
        />
      </div>
      {hata ? (
        <p className="text-xs text-destructive" data-testid="text-eposta-hata">{hata}</p>
      ) : (
        <p className="text-xs text-muted-foreground">
          Adresi yazıp virgül veya Enter ile ekleyebilir, birden fazla adresi yapıştırabilirsiniz.
        </p>
      )}
    </div>
  );
}
