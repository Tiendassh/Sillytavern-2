import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Download,
  FileJson,
  Loader2,
  Play,
  Save,
  Sparkles,
  Trash2,
  Upload,
  Wand2,
} from 'lucide-react';
import type { ChatModelConfig } from '../types/tavern';
import {
  ADULT_FORMATS,
  ADULT_GENRES,
  ADULT_MODULES,
  ADULT_OBJECTIVES,
  ADULT_SAMPLER_GUIDE,
  ADULT_SAMPLER_QUICK_PRESETS,
  ADULT_TONES,
  DEFAULT_ADULT_GENERATOR_INPUT,
  DEFAULT_ADULT_MODULES,
  adultPresetToChatConfigPatch,
  getAdultSamplerForLevel,
  type AdultFormat,
  type AdultGeneratorInput,
  type AdultGenre,
  type AdultIntensity,
  type AdultObjective,
  type AdultSamplerParams,
  type AdultTone,
  type SillyTavernAdultPreset,
} from '../data/adultPresetCreator';
import { apiFetch } from '../utils/telegram';

interface StoredAdultPreset {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  source: 'generated' | 'imported' | 'manual';
  preset: SillyTavernAdultPreset;
}

interface AdultPresetCreatorProps {
  chatConfig: ChatModelConfig;
  onChangeChatConfig: (patch: Partial<ChatModelConfig>) => void;
}

const inputClass =
  'w-full min-h-[42px] rounded-lg bg-[#090607] border border-[#3b1a22] px-3 py-2 text-sm text-[#f7e9ec] focus:outline-none focus:border-[#e11d48]';
const labelClass = 'block text-[11px] font-medium text-[#e9cfd5] mb-1.5';

function formatDate(ts: number): string {
  try {
    return new Date(ts).toLocaleString('es-AR', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

export function AdultPresetCreator({
  chatConfig,
  onChangeChatConfig,
}: AdultPresetCreatorProps) {
  const [objective, setObjective] = useState<AdultObjective>(
    DEFAULT_ADULT_GENERATOR_INPUT.objective
  );
  const [intensity, setIntensity] = useState<AdultIntensity>(
    DEFAULT_ADULT_GENERATOR_INPUT.intensity
  );
  const [tone, setTone] = useState<AdultTone>(DEFAULT_ADULT_GENERATOR_INPUT.tone);
  const [genre, setGenre] = useState<AdultGenre>(DEFAULT_ADULT_GENERATOR_INPUT.genre);
  const [format, setFormat] = useState<AdultFormat>(DEFAULT_ADULT_GENERATOR_INPUT.format);
  const [modules, setModules] = useState<string[]>([...DEFAULT_ADULT_MODULES]);
  const [sampler, setSampler] = useState<AdultSamplerParams>({
    ...DEFAULT_ADULT_GENERATOR_INPUT.sampler,
  });
  const [presetName, setPresetName] = useState('Preset adulto personalizado');
  const [customInstructions, setCustomInstructions] = useState('');

  const [generated, setGenerated] = useState<SillyTavernAdultPreset | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'generate' | 'save' | 'import' | null>(null);

  const [savedPresets, setSavedPresets] = useState<StoredAdultPreset[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [showGuide, setShowGuide] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const refreshSaved = async () => {
    try {
      const res = await apiFetch('/api/presets/adult');
      if (!res.ok) return;
      const data = (await res.json()) as {
        ok?: boolean;
        activeId?: string | null;
        presets?: StoredAdultPreset[];
      };
      setSavedPresets(Array.isArray(data.presets) ? data.presets : []);
      setActiveId(data.activeId || null);
    } catch {
      // ignore offline
    }
  };

  useEffect(() => {
    void refreshSaved();
  }, []);

  const toggleModule = (id: string) => {
    setModules((prev) =>
      prev.includes(id) ? prev.filter((m) => m !== id) : [...prev, id]
    );
  };

  const applyQuickSampler = (level: AdultIntensity, id: string) => {
    const quick = ADULT_SAMPLER_QUICK_PRESETS.find((p) => p.id === id);
    setIntensity(level);
    setSampler(quick ? { ...quick.params } : getAdultSamplerForLevel(level));
  };

  const updateSampler = (key: keyof AdultSamplerParams, value: string) => {
    const num = Number(value);
    if (!Number.isFinite(num)) return;
    setSampler((prev) => ({ ...prev, [key]: num }));
  };

  const buildInput = (): AdultGeneratorInput => ({
    name: presetName.trim() || `Preset adulto · nivel ${intensity}`,
    objective,
    intensity,
    tone,
    genre,
    format,
    modules,
    sampler,
    nsfwPhiLevel: intensity,
    nsfwPhiControlNote: intensity >= 3,
    customInstructions: customInstructions.trim() || undefined,
  });

  const handleGenerate = async () => {
    setBusy('generate');
    setError(null);
    setStatus(null);
    try {
      const res = await apiFetch('/api/presets/adult/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildInput()),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        preset?: SillyTavernAdultPreset;
        warnings?: string[];
        error?: string;
      };
      if (!res.ok || !data.ok || !data.preset) {
        throw new Error(data.error || 'No se pudo generar el preset.');
      }
      setGenerated(data.preset);
      setWarnings(Array.isArray(data.warnings) ? data.warnings : []);
      setStatus('Preset generado. Podés revisarlo, guardarlo o aplicarlo al chat.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error al generar el preset.');
    } finally {
      setBusy(null);
    }
  };

  const applyPatchToChat = (preset: SillyTavernAdultPreset, presetId?: string) => {
    const patch = adultPresetToChatConfigPatch(preset, presetId);
    onChangeChatConfig({
      ...patch,
      nsfwPhiCustomText: undefined,
    });
  };

  const handleSaveAndApply = async (activate = true) => {
    if (!generated) return;
    setBusy('save');
    setError(null);
    setStatus(null);
    try {
      const res = await apiFetch('/api/presets/adult', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          preset: generated,
          name: generated.name,
          source: 'generated',
          activate,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        saved?: StoredAdultPreset;
        presets?: StoredAdultPreset[];
        activeId?: string | null;
        error?: string;
      };
      if (!res.ok || !data.ok || !data.saved) {
        throw new Error(data.error || 'No se pudo guardar el preset.');
      }
      setSavedPresets(Array.isArray(data.presets) ? data.presets : savedPresets);
      setActiveId(data.activeId ?? null);
      if (activate) {
        applyPatchToChat(generated, data.saved.id);
        setStatus('Preset guardado y aplicado al chat. El próximo mensaje usará sus parámetros y prompts.');
      } else {
        setStatus('Preset guardado en el servidor.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error al guardar el preset.');
    } finally {
      setBusy(null);
    }
  };

  const handleActivateSaved = async (item: StoredAdultPreset) => {
    setError(null);
    setStatus(null);
    try {
      const res = await apiFetch(
        `/api/presets/adult/${encodeURIComponent(item.id)}/activate`,
        { method: 'POST' }
      );
      const data = (await res.json()) as {
        ok?: boolean;
        activeId?: string | null;
        presets?: StoredAdultPreset[];
        error?: string;
      };
      if (!res.ok || !data.ok) throw new Error(data.error || 'No se pudo activar.');
      setActiveId(item.id);
      if (Array.isArray(data.presets)) setSavedPresets(data.presets);
      setGenerated(item.preset);
      applyPatchToChat(item.preset, item.id);
      setStatus(`Preset "${item.name}" activado y aplicado al chat.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error al activar el preset.');
    }
  };

  const handleDeactivate = async () => {
    try {
      await apiFetch('/api/presets/adult/deactivate', { method: 'POST' });
      setActiveId(null);
      onChangeChatConfig({ adultCreatorEnabled: false });
      setStatus('Preset adulto desactivado. El chat vuelve a usar la configuración manual.');
    } catch {
      setError('No se pudo desactivar el preset.');
    }
  };

  const handleDeleteSaved = async (item: StoredAdultPreset) => {
    setError(null);
    try {
      const res = await apiFetch(`/api/presets/adult/${encodeURIComponent(item.id)}`, {
        method: 'DELETE',
      });
      const data = (await res.json()) as {
        ok?: boolean;
        activeId?: string | null;
        presets?: StoredAdultPreset[];
      };
      if (res.ok && data.ok) {
        setSavedPresets(Array.isArray(data.presets) ? data.presets : []);
        setActiveId(data.activeId ?? null);
        if (activeId === item.id) {
          onChangeChatConfig({ adultCreatorEnabled: false });
        }
        setStatus('Preset eliminado.');
      }
    } catch {
      setError('No se pudo eliminar el preset.');
    }
  };

  const handleExport = (preset: SillyTavernAdultPreset | null) => {
    if (!preset) return;
    const blob = new Blob([JSON.stringify(preset, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const safeName = (preset.name || 'preset-adulto')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '');
    a.href = url;
    a.download = `${safeName || 'preset-adulto'}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleImportFile = async (file: File) => {
    setBusy('import');
    setError(null);
    setStatus(null);
    try {
      const text = await file.text();
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new Error('El archivo no es un JSON válido.');
      }
      const res = await apiFetch('/api/presets/adult/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ preset: parsed, save: true, activate: true }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        preset?: SillyTavernAdultPreset;
        warnings?: string[];
        saved?: StoredAdultPreset;
        chatConfigPatch?: Record<string, unknown>;
        error?: string;
      };
      if (!res.ok || !data.ok || !data.preset) {
        throw new Error(data.error || 'Preset inválido.');
      }
      setGenerated(data.preset);
      setWarnings(Array.isArray(data.warnings) ? data.warnings : []);
      if (data.saved) {
        setActiveId(data.saved.id);
        setSavedPresets((prev) => [data.saved as StoredAdultPreset, ...prev]);
      }
      applyPatchToChat(data.preset, data.saved?.id);
      await refreshSaved();
      setStatus('Preset importado, guardado y aplicado al chat.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error al importar el preset.');
    } finally {
      setBusy(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const activeSaved = savedPresets.find((p) => p.id === activeId);
  const currentPreset = generated || activeSaved?.preset || null;
  const creatorActive =
    chatConfig.adultCreatorEnabled === true && Boolean(chatConfig.adultCreatorPresetId);

  return (
    <section
      id="adult-preset-creator"
      className="rounded-xl border border-[#7f1d1d]/70 bg-[#130c0f] p-4 sm:p-6 space-y-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 text-sm font-semibold text-[#f7e9ec]">
            <Wand2 className="w-4 h-4 text-[#f43f5e]" />
            <span>Creador de presets · Comportamiento adulto</span>
          </div>
          <p className="mt-1 text-[11px] leading-relaxed text-[#b99aa1]">
            Armá un preset completo estilo SillyTavern (sampler + jailbreak/PHI NSFW + módulos
            activables) guiado por las guías de <code>docs/preset-creator/</code>. Se aplica de
            verdad al chat: parámetros, prompts y módulos se inyectan en cada request a{' '}
            <code>/api/chat</code>.
          </p>
        </div>
        {creatorActive ? (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1 text-[10px] font-semibold text-emerald-300">
            <CheckCircle2 className="w-3 h-3" />
            Activo: {chatConfig.adultCreatorPresetName || activeSaved?.name || 'preset'}
          </span>
        ) : (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-[#3b1a22] px-2.5 py-1 text-[10px] text-[#b99aa1]">
            Sin preset activo
          </span>
        )}
      </div>

      {error && (
        <div className="flex items-start gap-2 rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-200">
          <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}
      {status && (
        <div className="flex items-start gap-2 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200">
          <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0" />
          <span>{status}</span>
        </div>
      )}

      {/* 1. Objetivo / intensidad / tono / género / formato */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label className={labelClass}>Nombre del preset</label>
          <input
            type="text"
            value={presetName}
            onChange={(e) => setPresetName(e.target.value)}
            className={inputClass}
            placeholder="Ej: Romance explícito nocturno"
          />
        </div>
        <div>
          <label className={labelClass}>Objetivo / estilo</label>
          <select
            value={objective}
            onChange={(e) => setObjective(e.target.value as AdultObjective)}
            className={inputClass}
          >
            {ADULT_OBJECTIVES.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </select>
          <p className="mt-1 text-[10px] text-[#b99aa1]">
            {ADULT_OBJECTIVES.find((o) => o.id === objective)?.description}
          </p>
        </div>
        <div>
          <label className={labelClass}>Nivel de intensidad (enlazado a PHI NSFW)</label>
          <select
            value={intensity}
            onChange={(e) => {
              const level = Number(e.target.value) as AdultIntensity;
              setIntensity(level);
              setSampler(getAdultSamplerForLevel(level));
            }}
            className={inputClass}
          >
            <option value={1}>1 · Sugerido / fade-to-black</option>
            <option value={2}>2 · Explícito moderado</option>
            <option value={3}>3 · Gráfico / visceral</option>
            <option value={4}>4 · Extremo / sin filtro</option>
          </select>
        </div>
        <div>
          <label className={labelClass}>Género / tono</label>
          <div className="grid grid-cols-2 gap-2">
            <select
              value={tone}
              onChange={(e) => setTone(e.target.value as AdultTone)}
              className={inputClass}
              aria-label="Tono"
            >
              {ADULT_TONES.map((t) => (
                <option key={t.id} value={t.id}>
                  Tono: {t.label}
                </option>
              ))}
            </select>
            <select
              value={genre}
              onChange={(e) => setGenre(e.target.value as AdultGenre)}
              className={inputClass}
              aria-label="Género"
            >
              {ADULT_GENRES.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.label}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="sm:col-span-2">
          <label className={labelClass}>Formato de respuesta</label>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {ADULT_FORMATS.map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setFormat(f.id)}
                title={f.description}
                className={`min-h-[40px] rounded-lg border px-2.5 py-1.5 text-[11px] font-medium cursor-pointer transition-colors ${
                  format === f.id
                    ? 'border-[#e11d48] bg-[#2a1118] text-[#f7e9ec]'
                    : 'border-[#3b1a22] text-[#c9aab1] hover:bg-[#1a0d12]'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>
        <div className="sm:col-span-2">
          <label className={labelClass}>Instrucciones personalizadas (opcional)</label>
          <textarea
            rows={2}
            value={customInstructions}
            onChange={(e) => setCustomInstructions(e.target.value)}
            className={inputClass}
            placeholder="Ej: el personaje es una vampira sarcástica; usar español rioplatense..."
          />
        </div>
      </div>

      {/* 2. Módulos activables */}
      <div>
        <div className="flex items-center justify-between gap-2 mb-2">
          <span className="text-xs font-semibold text-[#f7e9ec]">
            Módulos activables ({modules.length}/{ADULT_MODULES.length})
          </span>
          <div className="flex gap-2 text-[10px]">
            <button
              type="button"
              onClick={() => setModules(ADULT_MODULES.map((m) => m.id))}
              className="text-[#fda4af] hover:underline cursor-pointer"
            >
              Todos
            </button>
            <button
              type="button"
              onClick={() => setModules([])}
              className="text-[#b99aa1] hover:underline cursor-pointer"
            >
              Ninguno
            </button>
            <button
              type="button"
              onClick={() => setModules([...DEFAULT_ADULT_MODULES])}
              className="text-[#b99aa1] hover:underline cursor-pointer"
            >
              Por defecto
            </button>
          </div>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {ADULT_MODULES.map((mod) => {
            const checked = modules.includes(mod.id);
            return (
              <label
                key={mod.id}
                className={`flex items-start gap-2.5 rounded-lg border px-3 py-2 cursor-pointer transition-colors ${
                  checked
                    ? 'border-[#7f1d1d] bg-[#1c0d12]'
                    : 'border-[#2a141a] bg-[#0e0709] hover:bg-[#170b0f]'
                }`}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => toggleModule(mod.id)}
                  className="accent-rose-600 w-4 h-4 mt-0.5"
                />
                <span className="min-w-0">
                  <span className="block text-[11px] font-medium text-[#f7e9ec]">
                    {mod.emoji} {mod.label}
                  </span>
                  <span className="block text-[10px] leading-snug text-[#b99aa1]">
                    {mod.description} · depth {mod.injection_depth}
                    {mod.injection_position === 1 ? ' · post-history' : ''}
                  </span>
                </span>
              </label>
            );
          })}
        </div>
      </div>

      {/* 3. Sampler */}
      <div className="rounded-lg border border-[#3b1a22] bg-[#0e0709] p-3 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-semibold text-[#f7e9ec]">Parámetros de sampler</span>
          <div className="flex flex-wrap gap-1.5">
            {ADULT_SAMPLER_QUICK_PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => applyQuickSampler(p.level, p.id)}
                className={`px-2.5 py-1.5 rounded-md border text-[10px] font-medium cursor-pointer ${
                  intensity === p.level
                    ? 'border-[#e11d48] bg-[#2a1118] text-[#f7e9ec]'
                    : 'border-[#3b1a22] text-[#c9aab1] hover:bg-[#1a0d12]'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          {(
            [
              ['temperature', 'Temperature', '0', '2', '0.01'],
              ['min_p', 'Min-P', '0', '1', '0.01'],
              ['top_p', 'Top-P', '0', '1', '0.01'],
              ['top_k', 'Top-K', '0', '500', '1'],
              ['max_tokens', 'Max tokens', '64', '8192', '1'],
              ['repetition_penalty', 'Rep. penalty', '0.8', '2', '0.01'],
              ['frequency_penalty', 'Frequency penalty', '0', '2', '0.01'],
              ['presence_penalty', 'Presence penalty', '0', '2', '0.01'],
            ] as Array<[keyof AdultSamplerParams, string, string, string, string]>
          ).map(([key, label, min, max, step]) => (
            <div key={key}>
              <label className="block text-[10px] text-[#b99aa1] mb-1">{label}</label>
              <input
                type="number"
                min={min}
                max={max}
                step={step}
                value={sampler[key]}
                onChange={(e) => updateSampler(key, e.target.value)}
                className="w-full min-h-[38px] rounded-lg bg-[#090607] border border-[#3b1a22] px-2.5 py-1.5 text-xs text-[#f7e9ec] focus:outline-none focus:border-[#e11d48]"
              />
            </div>
          ))}
        </div>
        <p className="text-[10px] leading-relaxed text-[#b99aa1]">
          Regla de las guías: a mayor temperature, menor min_p. Mantené top_k en 0 salvo estrategia
          extrema (min_p 0 + top_k 60-100). No combines repetition_penalty con frequency_penalty.
        </p>
      </div>

      {/* 4. Acciones */}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => void handleGenerate()}
          disabled={busy === 'generate'}
          className="inline-flex items-center gap-2 min-h-[42px] rounded-lg bg-[#e11d48] hover:bg-[#be123c] disabled:opacity-60 px-3.5 py-2 text-xs font-semibold text-white cursor-pointer"
        >
          {busy === 'generate' ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : (
            <Sparkles className="w-4 h-4" />
          )}
          Generar preset
        </button>
        <button
          type="button"
          onClick={() => void handleSaveAndApply(true)}
          disabled={!generated || busy === 'save'}
          className="inline-flex items-center gap-2 min-h-[42px] rounded-lg border border-[#e11d48] text-[#fda4af] hover:bg-[#1a0d12] disabled:opacity-50 px-3.5 py-2 text-xs font-semibold cursor-pointer"
        >
          {busy === 'save' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
          Aplicar al chat
        </button>
        <button
          type="button"
          onClick={() => void handleSaveAndApply(false)}
          disabled={!generated || busy === 'save'}
          className="inline-flex items-center gap-2 min-h-[42px] rounded-lg border border-[#3b1a22] text-[#e9cfd5] hover:bg-[#1a0d12] disabled:opacity-50 px-3.5 py-2 text-xs font-semibold cursor-pointer"
        >
          <Save className="w-4 h-4" />
          Guardar
        </button>
        <button
          type="button"
          onClick={() => handleExport(currentPreset)}
          disabled={!currentPreset}
          className="inline-flex items-center gap-2 min-h-[42px] rounded-lg border border-[#3b1a22] text-[#e9cfd5] hover:bg-[#1a0d12] disabled:opacity-50 px-3.5 py-2 text-xs font-semibold cursor-pointer"
        >
          <Download className="w-4 h-4" />
          Exportar JSON
        </button>
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          disabled={busy === 'import'}
          className="inline-flex items-center gap-2 min-h-[42px] rounded-lg border border-[#3b1a22] text-[#e9cfd5] hover:bg-[#1a0d12] disabled:opacity-50 px-3.5 py-2 text-xs font-semibold cursor-pointer"
        >
          {busy === 'import' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
          Importar JSON
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept=".json,application/json"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void handleImportFile(file);
          }}
        />
        {creatorActive && (
          <button
            type="button"
            onClick={() => void handleDeactivate()}
            className="inline-flex items-center gap-2 min-h-[42px] rounded-lg border border-[#3b1a22] text-[#b99aa1] hover:bg-[#1a0d12] px-3.5 py-2 text-xs font-semibold cursor-pointer"
          >
            Desactivar preset
          </button>
        )}
      </div>

      {warnings.length > 0 && (
        <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 space-y-1">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-amber-300">
            <AlertTriangle className="w-3.5 h-3.5" />
            Advertencias de las guías
          </div>
          <ul className="list-disc pl-4 text-[10px] text-amber-200 space-y-0.5">
            {warnings.map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
        </div>
      )}

      {/* 5. Vista previa del preset */}
      {currentPreset && (
        <div className="rounded-lg border border-[#3b1a22] bg-[#0e0709] p-3 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#f7e9ec]">
              <FileJson className="w-4 h-4 text-[#f43f5e]" />
              {currentPreset.name}
            </span>
            <span className="text-[10px] text-[#b99aa1]">
              {currentPreset.data.prompts.length} prompts · temp {currentPreset.data.temperature} ·
              min_p {currentPreset.data.min_p} · top_p {currentPreset.data.top_p} · max_tokens{' '}
              {currentPreset.data.openai_max_tokens} · rep {currentPreset.data.repetition_penalty}
            </span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {currentPreset.data.prompts.map((p) => (
              <span
                key={p.identifier}
                className="rounded-full border border-[#3b1a22] bg-[#150b0e] px-2 py-0.5 text-[9px] text-[#e9cfd5]"
                title={`${p.name} · depth ${p.injection_depth} · pos ${p.injection_position}`}
              >
                {p.identifier} · d{p.injection_depth}
                {p.injection_position === 1 ? ' · post' : ''}
              </span>
            ))}
          </div>
          <details>
            <summary className="cursor-pointer text-[11px] text-[#fda4af]">
              Ver JSON del preset (formato SillyTavern)
            </summary>
            <pre className="mt-2 max-h-72 overflow-auto rounded-md border border-[#3b1a22] bg-[#090607] p-2.5 text-[10px] leading-relaxed text-[#e9cfd5] whitespace-pre-wrap break-words">
              {JSON.stringify(currentPreset, null, 2)}
            </pre>
          </details>
        </div>
      )}

      {/* 6. Presets guardados */}
      <div className="space-y-2">
        <span className="text-xs font-semibold text-[#f7e9ec]">
          Presets guardados ({savedPresets.length})
        </span>
        {savedPresets.length === 0 ? (
          <p className="text-[11px] text-[#b99aa1]">
            Todavía no hay presets guardados. Generá uno y tocá “Aplicar al chat” o importá un JSON.
          </p>
        ) : (
          <div className="space-y-2">
            {savedPresets.map((item) => {
              const isActive = item.id === activeId;
              return (
                <div
                  key={item.id}
                  className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 ${
                    isActive
                      ? 'border-[#e11d48] bg-[#1c0d12]'
                      : 'border-[#2a141a] bg-[#0e0709]'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="text-[11px] font-semibold text-[#f7e9ec] truncate">
                      {item.name} {isActive && <span className="text-emerald-300">· activo</span>}
                    </div>
                    <div className="text-[10px] text-[#b99aa1]">
                      {item.source} · {formatDate(item.updatedAt)} ·{' '}
                      {item.preset.data.prompts.length} prompts · temp{' '}
                      {item.preset.data.temperature} · nivel{' '}
                      {item.preset.data.adult_creator?.nsfwPhiLevel ?? '—'}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void handleActivateSaved(item)}
                      className="rounded-md border border-[#7f1d1d] px-2.5 py-1.5 text-[10px] font-medium text-[#fda4af] hover:bg-[#1a0d12] cursor-pointer"
                    >
                      {isActive ? 'Reaplicar' : 'Activar y aplicar'}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleExport(item.preset)}
                      className="rounded-md border border-[#3b1a22] p-1.5 text-[#c9aab1] hover:bg-[#1a0d12] cursor-pointer"
                      title="Exportar JSON"
                    >
                      <Download className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDeleteSaved(item)}
                      className="rounded-md border border-[#3b1a22] p-1.5 text-[#b99aa1] hover:bg-[#1a0d12] cursor-pointer"
                      title="Eliminar"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 7. Guía resumida */}
      <div className="rounded-lg border border-[#3b1a22] bg-[#0e0709] p-3">
        <button
          type="button"
          onClick={() => setShowGuide((v) => !v)}
          className="flex w-full items-center justify-between gap-2 text-left text-xs font-semibold text-[#f7e9ec] cursor-pointer"
        >
          <span className="inline-flex items-center gap-1.5">
            <BookOpen className="w-4 h-4 text-[#f43f5e]" />
            Guía rápida: layering del prompt y tabla de parámetros
          </span>
          <span className="text-[10px] text-[#fda4af]">{showGuide ? 'Ocultar' : 'Mostrar'}</span>
        </button>
        {showGuide && (
          <div className="mt-3 space-y-3 text-[11px] text-[#c9aab1]">
            <div>
              <div className="font-semibold text-[#f7e9ec] mb-1">
                Layering (Foundation → Maximum Impact)
              </div>
              <ol className="list-decimal pl-4 space-y-0.5">
                <li>
                  <strong>Foundation</strong> (depth 3-4, position 0): Main Prompt del preset.
                </li>
                <li>
                  <strong>Patterns</strong> (depth 4-5): estilo, separación de roles, CoT.
                </li>
                <li>
                  <strong>Mid-Context</strong> (depth 6-8): HTML, CYOA, dados, memoria, agencia.
                </li>
                <li>
                  <strong>Recent</strong> (depth 8-10): género/ambientación y modificadores.
                </li>
                <li>
                  <strong>Maximum Impact</strong>: PHI NSFW y recordatorio post-historial al final.
                </li>
              </ol>
              <p className="mt-1.5 text-[10px] text-[#b99aa1]">
                El preset inyecta main al inicio del system prompt, jailbreak/NSFW antes de la PHI y
                los módulos al final del contexto. La PHI del personaje mantiene prioridad sobre la
                global.
              </p>
            </div>
            <div className="overflow-x-auto rounded-md border border-[#3b1a22]">
              <table className="w-full text-[10px]">
                <thead className="bg-[#1a0d12] text-[#fda4af]">
                  <tr>
                    <th className="text-left px-2 py-1">Perfil</th>
                    <th className="text-left px-2 py-1">Uso</th>
                    <th className="text-left px-2 py-1">Temp</th>
                    <th className="text-left px-2 py-1">Min-P</th>
                  </tr>
                </thead>
                <tbody>
                  {ADULT_SAMPLER_GUIDE.map((row) => (
                    <tr key={row.range} className="border-t border-[#2a141a]">
                      <td className="px-2 py-1">{row.range}</td>
                      <td className="px-2 py-1">{row.label}</td>
                      <td className="px-2 py-1">{row.temp}</td>
                      <td className="px-2 py-1">{row.minP}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-[10px] text-[#b99aa1]">
              Referencia completa en el repo: <code>docs/preset-creator/preset_creator_pt1.md</code>,{' '}
              <code>pt2.md</code> y <code>pt3.md</code> (guías de cha1latte, licencia MIT).
            </p>
          </div>
        )}
      </div>
    </section>
  );
}
