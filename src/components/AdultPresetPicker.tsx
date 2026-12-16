import { useMemo, useState } from 'react';
import { Check, Flame, X } from 'lucide-react';
import type { AdultPreset, AdultPresetCategory, AdultPresetIntensity } from '../types/tavern';
import { ADULT_PRESETS } from '../data/adultPresets';

interface AdultPresetPickerProps {
  selectedId?: string | null;
  onSelect: (presetId: string | null) => void;
  /** Muestra el botón de quitar dentro de cada tarjeta. */
  showClear?: boolean;
}

const CATEGORY_LABELS: Record<'all' | AdultPresetCategory, string> = {
  all: 'Todos',
  realista: 'Realista',
  cinematico: 'Cinemático',
  intimo: 'Íntimo',
  glamour: 'Glamour',
};

const INTENSITY_LABELS: Record<'all' | AdultPresetIntensity, string> = {
  all: 'Toda intensidad',
  sugerente: 'Sugerente',
  sensual: 'Sensual',
  explicito: 'Explícito',
};

export function AdultPresetPicker({
  selectedId,
  onSelect,
  showClear = true,
}: AdultPresetPickerProps) {
  const [category, setCategory] = useState<'all' | AdultPresetCategory>('all');
  const [intensity, setIntensity] = useState<'all' | AdultPresetIntensity>('all');

  const filtered = useMemo(
    () =>
      ADULT_PRESETS.filter(
        (p) =>
          (category === 'all' || p.category === category) &&
          (intensity === 'all' || p.intensity === intensity)
      ),
    [category, intensity]
  );

  const selected = ADULT_PRESETS.find((p) => p.id === selectedId) || null;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-1.5">
        {(Object.keys(CATEGORY_LABELS) as Array<'all' | AdultPresetCategory>).map((key) => (
          <button
            key={key}
            type="button"
            onClick={() => setCategory(key)}
            className={`px-3 py-1.5 rounded-full text-[11px] font-semibold border transition-colors cursor-pointer ${
              category === key
                ? 'bg-[#e11d48] border-[#f43f5e] text-white'
                : 'bg-[#130c0f] border-[#3b1520] text-[#fda4af] hover:border-[#e11d48]'
            }`}
          >
            {CATEGORY_LABELS[key]}
          </button>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {(Object.keys(INTENSITY_LABELS) as Array<'all' | AdultPresetIntensity>).map((key) => (
          <button
            key={key}
            type="button"
            onClick={() => setIntensity(key)}
            className={`px-2.5 py-1 rounded-full text-[10px] font-semibold border transition-colors cursor-pointer ${
              intensity === key
                ? 'bg-[#7f1d1d] border-[#f43f5e] text-[#ffe4e6]'
                : 'bg-[#090607] border-[#2e1a21] text-[#b99aa1] hover:border-[#7f1d1d]'
            }`}
          >
            {INTENSITY_LABELS[key]}
          </button>
        ))}
      </div>

      {selected && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#e11d48]/50 bg-[#1b0a10] px-3 py-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-base leading-none">{selected.icon}</span>
            <div className="min-w-0">
              <p className="text-[11px] uppercase tracking-wide text-[#f43f5e] font-bold">
                Preset activo
              </p>
              <p className="text-xs font-semibold text-[#f7e9ec] truncate">{selected.name}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onSelect(null)}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[#7f1d1d] bg-[#130c0f] text-[11px] font-semibold text-[#fda4af] hover:bg-[#2a1018] cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
            Quitar
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        {filtered.map((preset: AdultPreset) => {
          const isSelected = preset.id === selectedId;
          return (
            <div
              key={preset.id}
              className={`rounded-xl border p-3 transition-colors ${
                isSelected
                  ? 'border-[#f43f5e] bg-[#1f0c12] shadow-[0_0_0_1px_rgba(244,63,94,0.35)]'
                  : 'border-[#2e1a21] bg-[#130c0f]'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-start gap-2 min-w-0">
                  <span
                    className="w-9 h-9 rounded-xl flex items-center justify-center text-lg shrink-0 border border-[#3b1520]"
                    style={{ backgroundColor: `${preset.color}22` }}
                  >
                    {preset.icon}
                  </span>
                  <div className="min-w-0">
                    <h4 className="text-sm font-bold text-[#f7e9ec] leading-tight">
                      {preset.name}
                    </h4>
                    <p className="text-[11px] text-[#b99aa1] leading-snug mt-0.5">
                      {preset.description}
                    </p>
                  </div>
                </div>
                {isSelected && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#e11d48] text-white text-[10px] font-bold shrink-0">
                    <Check className="w-3 h-3" />
                    Activo
                  </span>
                )}
              </div>

              <div className="mt-2 flex flex-wrap gap-1">
                <span className="px-2 py-0.5 rounded-full bg-[#090607] border border-[#2e1a21] text-[10px] text-[#fda4af]">
                  {CATEGORY_LABELS[preset.category]}
                </span>
                <span className="px-2 py-0.5 rounded-full bg-[#090607] border border-[#2e1a21] text-[10px] text-[#b99aa1]">
                  {preset.scene}
                </span>
                <span
                  className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                    preset.intensity === 'explicito'
                      ? 'bg-[#7f1d1d] border-[#f43f5e] text-[#ffe4e6]'
                      : 'bg-[#130c0f] border-[#3b1520] text-[#fda4af]'
                  }`}
                >
                  {INTENSITY_LABELS[preset.intensity]}
                </span>
                <span className="px-2 py-0.5 rounded-full bg-[#090607] border border-[#2e1a21] text-[10px] text-[#b99aa1]">
                  {preset.framing}
                </span>
              </div>

              <p className="mt-2 text-[10px] text-[#8f7a81]">
                Vestuario: <span className="text-[#d3bcc2]">{preset.outfit}</span>
              </p>

              <div className="mt-2.5 flex gap-2">
                {isSelected ? (
                  showClear && (
                    <button
                      type="button"
                      onClick={() => onSelect(null)}
                      className="flex-1 min-h-[40px] inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#7f1d1d] bg-[#090607] text-xs font-semibold text-[#fda4af] hover:bg-[#2a1018] cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                      Desactivar
                    </button>
                  )
                ) : (
                  <button
                    type="button"
                    onClick={() => onSelect(preset.id)}
                    className="flex-1 min-h-[40px] inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#e11d48] text-white text-xs font-bold hover:bg-[#be123c] cursor-pointer"
                  >
                    <Flame className="w-3.5 h-3.5" />
                    Activar preset
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
