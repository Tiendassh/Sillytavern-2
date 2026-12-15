import { useEffect, useMemo, useState } from 'react';
import {
  Camera,
  Check,
  Edit3,
  Heart,
  Plus,
  RotateCcw,
  Save,
  ShieldAlert,
  Sparkles,
  Trash2,
  UserCheck,
  X,
} from 'lucide-react';
import type { CharacterCard, SceneState, UserProfile } from '../types/tavern';
import {
  buildDistilledUserSheet,
  DEFAULT_PHOTO_RANDOM_CHANCE,
  getCharacterAddressName,
  getUserUiName,
  MAX_USER_LEARNINGS,
  migrateUserProfile,
  PHOTO_COOLDOWN_TURNS,
} from '../utils/roleplayCore';

interface UserProfilePanelProps {
  profile: UserProfile;
  activeCharacter: CharacterCard;
  sceneState?: SceneState;
  photoRandomChance?: number;
  onSaveProfile: (next: UserProfile) => Promise<void>;
  onSaveSceneState?: (next: SceneState) => Promise<void>;
  onChangePhotoRandomChance?: (val: number) => void;
}

const MOOD_PRESETS = [
  'tranquilo',
  'relajado',
  'cariñoso',
  'juguetón',
  'apasionado',
  'cansado',
  'reflexivo',
];

export function UserProfilePanel({
  profile,
  activeCharacter,
  sceneState,
  photoRandomChance = DEFAULT_PHOTO_RANDOM_CHANCE,
  onSaveProfile,
  onSaveSceneState,
  onChangePhotoRandomChance,
}: UserProfilePanelProps) {
  const [draft, setDraft] = useState<UserProfile>(() => migrateUserProfile(profile));
  const [gustoInput, setGustoInput] = useState('');
  const [limiteInput, setLimiteInput] = useState('');
  const [learningInput, setLearningInput] = useState('');
  const [editingLearningIdx, setEditingLearningIdx] = useState<number | null>(null);
  const [editingLearningDraft, setEditingLearningDraft] = useState('');

  const [lugarDraft, setLugarDraft] = useState(sceneState?.lugarActual || '');
  const [ropaDraft, setRopaDraft] = useState(sceneState?.ropaActual || '');
  const [luzDraft, setLuzDraft] = useState(sceneState?.iluminacion || '');

  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);

  useEffect(() => {
    setDraft(migrateUserProfile(profile));
  }, [profile]);

  useEffect(() => {
    if (!sceneState) return;
    setLugarDraft(sceneState.lugarActual);
    setRopaDraft(sceneState.ropaActual);
    setLuzDraft(sceneState.iluminacion);
  }, [sceneState]);

  const isProfileDirty = useMemo(
    () => JSON.stringify(migrateUserProfile(profile)) !== JSON.stringify(draft),
    [profile, draft]
  );

  const isSceneDirty = useMemo(() => {
    if (!sceneState) return false;
    return (
      lugarDraft.trim() !== sceneState.lugarActual.trim() ||
      ropaDraft.trim() !== sceneState.ropaActual.trim() ||
      luzDraft.trim() !== sceneState.iluminacion.trim()
    );
  }, [sceneState, lugarDraft, ropaDraft, luzDraft]);

  const charName = activeCharacter.name.trim() || 'Cami';
  const uiName = getUserUiName(draft);
  const addressName = getCharacterAddressName(draft);
  const distilledSheet = useMemo(() => buildDistilledUserSheet(draft), [draft]);

  const handleAddTag = (field: 'gustos' | 'limites', raw: string) => {
    const clean = raw.replace(/\s+/g, ' ').trim();
    if (!clean) return;
    setDraft((prev) => {
      if (prev[field].some((x) => x.toLowerCase() === clean.toLowerCase())) {
        return prev;
      }
      return {
        ...prev,
        [field]: [...prev[field], clean].slice(0, 30),
      };
    });
    if (field === 'gustos') setGustoInput('');
    else setLimiteInput('');
  };

  const handleRemoveTag = (field: 'gustos' | 'limites', idx: number) => {
    setDraft((prev) => ({
      ...prev,
      [field]: prev[field].filter((_, i) => i !== idx),
    }));
  };

  const handleAddLearning = () => {
    const clean = learningInput.replace(/\s+/g, ' ').trim();
    if (!clean) return;
    setDraft((prev) => {
      if (prev.aprendizajes.length >= MAX_USER_LEARNINGS) return prev;
      if (prev.aprendizajes.some((a) => a.toLowerCase() === clean.toLowerCase())) {
        return prev;
      }
      return {
        ...prev,
        aprendizajes: [...prev.aprendizajes, clean.slice(0, 110)],
      };
    });
    setLearningInput('');
  };

  const handleSaveAll = async () => {
    setSaving(true);
    setErrorMsg(null);
    setSavedMsg(null);
    try {
      const normalized = migrateUserProfile(draft);
      await onSaveProfile(normalized);
      if (sceneState && onSaveSceneState && isSceneDirty) {
        await onSaveSceneState({
          ...sceneState,
          lugarActual: lugarDraft.trim() || sceneState.lugarActual,
          ropaActual: ropaDraft.trim() || sceneState.ropaActual,
          iluminacion: luzDraft.trim() || sceneState.iluminacion,
        });
      }
      setSavedMsg('Perfil guardado y aplicado a todos los chats.');
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'No se pudo guardar tu perfil.'
      );
    } finally {
      setSaving(false);
    }
  };

  const handleDiscardAll = () => {
    setDraft(migrateUserProfile(profile));
    if (sceneState) {
      setLugarDraft(sceneState.lugarActual);
      setRopaDraft(sceneState.ropaActual);
      setLuzDraft(sceneState.iluminacion);
    }
    setSavedMsg(null);
    setErrorMsg(null);
  };

  return (
    <div className="space-y-6">
      {/* Header Summary */}
      <section className="rounded-xl border border-slate-800 bg-[#131922] p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <UserCheck className="w-4 h-4 text-violet-300" />
            <h3 className="text-sm sm:text-base font-semibold text-slate-100">
              Tu perfil ({uiName})
            </h3>
          </div>
          <p className="text-xs text-slate-400">
            Reemplaza a "admin" en toda la interfaz y se inyecta como ficha compacta de 4–6 líneas en cada turno.{' '}
            <span className="text-violet-200 font-medium">
              {charName} te llamará "{addressName}"
            </span>
            .
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {(isProfileDirty || isSceneDirty) && (
            <button
              type="button"
              onClick={handleDiscardAll}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-700 text-slate-300 hover:bg-slate-800 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Descartar</span>
            </button>
          )}
          <button
            type="button"
            disabled={saving || (!isProfileDirty && !isSceneDirty)}
            onClick={() => void handleSaveAll()}
            className="inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold rounded-md bg-violet-400 text-slate-950 hover:bg-violet-300 disabled:opacity-40 cursor-pointer"
          >
            <Save className="w-3.5 h-3.5" />
            <span>{saving ? 'Guardando...' : 'Guardar perfil'}</span>
          </button>
        </div>
      </section>

      {errorMsg && (
        <div className="rounded-lg border border-red-800/70 bg-red-950/40 px-4 py-2.5 text-xs text-red-200">
          {errorMsg}
        </div>
      )}
      {savedMsg && (
        <div className="rounded-lg border border-emerald-700/60 bg-emerald-950/30 px-4 py-2.5 text-xs text-emerald-200">
          {savedMsg}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
        {/* Left: Core Identity + Physical + Voice Style */}
        <div className="space-y-5">
          <section className="rounded-xl border border-slate-800 bg-[#131922] p-5 space-y-4">
            <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              Identidad y trato
            </h4>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1">
                  Nombre visible
                </label>
                <input
                  type="text"
                  value={draft.nombre}
                  onChange={(e) =>
                    setDraft((prev) => ({ ...prev, nombre: e.target.value }))
                  }
                  placeholder="Tu nombre"
                  className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-violet-400"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1">
                  Apodo
                </label>
                <input
                  type="text"
                  value={draft.apodo}
                  onChange={(e) =>
                    setDraft((prev) => ({ ...prev, apodo: e.target.value }))
                  }
                  placeholder="Ej. Fran, Nacho..."
                  className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-violet-400"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1">
                  Cómo me llama {charName}
                </label>
                <input
                  type="text"
                  value={draft.como_me_llama}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      como_me_llama: e.target.value,
                    }))
                  }
                  placeholder="Si queda vacío usa apodo o nombre"
                  className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-violet-400"
                />
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1">
                    Pronombres
                  </label>
                  <input
                    type="text"
                    value={draft.pronombres}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        pronombres: e.target.value,
                      }))
                    }
                    placeholder="él / ella / elle"
                    className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-violet-400"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1">
                    Edad
                  </label>
                  <input
                    type="number"
                    min={18}
                    max={120}
                    value={draft.edad ?? ''}
                    onChange={(e) => {
                      const val = e.target.value.trim();
                      if (!val) {
                        setDraft((prev) => ({ ...prev, edad: null }));
                        return;
                      }
                      const num = Number(val);
                      if (Number.isFinite(num)) {
                        setDraft((prev) => ({
                          ...prev,
                          edad: Math.round(num),
                        }));
                      }
                    }}
                    placeholder="Ej. 27"
                    className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm font-mono-tabular text-slate-100 focus:outline-none focus:border-violet-400"
                  />
                </div>
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Mood base
              </label>
              <div className="flex flex-wrap gap-1.5 mb-2">
                {MOOD_PRESETS.map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() =>
                      setDraft((prev) => ({ ...prev, mood_base: m }))
                    }
                    className={`px-2.5 py-1 text-xs rounded-md border cursor-pointer ${
                      draft.mood_base.toLowerCase() === m
                        ? 'bg-violet-400 text-slate-950 border-violet-300 font-semibold'
                        : 'bg-[#0d1117] text-slate-300 border-slate-700 hover:border-slate-500'
                    }`}
                  >
                    {m}
                  </button>
                ))}
              </div>
              <input
                type="text"
                value={draft.mood_base}
                onChange={(e) =>
                  setDraft((prev) => ({ ...prev, mood_base: e.target.value }))
                }
                placeholder="tranquilo"
                className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-violet-400"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">
                Descripción física breve
              </label>
              <textarea
                rows={2}
                value={draft.descripcion_fisica}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    descripcion_fisica: e.target.value,
                  }))
                }
                placeholder="Rasgos físicos cortos que el personaje tenga presentes..."
                className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-violet-400"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">
                Cómo hablo (tono y estilo)
              </label>
              <textarea
                rows={2}
                value={draft.como_hablo}
                onChange={(e) =>
                  setDraft((prev) => ({ ...prev, como_hablo: e.target.value }))
                }
                placeholder="Ej. Directo, voseo argentino, mensajes cortos..."
                className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-violet-400"
              />
            </div>
          </section>

          {/* Gustos & Limites */}
          <section className="rounded-xl border border-slate-800 bg-[#131922] p-5 space-y-4">
            <div>
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-200 mb-2">
                <Heart className="w-3.5 h-3.5 text-violet-300" />
                <span>Gustos ({draft.gustos.length})</span>
              </div>
              <div className="flex gap-2 mb-2">
                <input
                  type="text"
                  value={gustoInput}
                  onChange={(e) => setGustoInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleAddTag('gustos', gustoInput);
                    }
                  }}
                  placeholder="Agregar gusto y pulsar Enter..."
                  className="flex-1 rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-1.5 text-xs text-slate-100 focus:outline-none focus:border-violet-400"
                />
                <button
                  type="button"
                  onClick={() => handleAddTag('gustos', gustoInput)}
                  className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700 cursor-pointer"
                >
                  Agregar
                </button>
              </div>
              {draft.gustos.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {draft.gustos.map((g, i) => (
                    <button
                      key={`${g}-${i}`}
                      type="button"
                      onClick={() => handleRemoveTag('gustos', i)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs rounded-md border border-slate-700 bg-[#0d1117] text-slate-200 hover:border-red-700 hover:text-red-200 cursor-pointer"
                    >
                      <span>{g}</span>
                      <X className="w-3 h-3 text-slate-400" />
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="pt-3 border-t border-slate-800">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-red-300 mb-1">
                <ShieldAlert className="w-3.5 h-3.5" />
                <span>Límites estrictos ({draft.limites.length})</span>
              </div>
              <p className="text-[11px] text-slate-400 mb-2">
                Se inyectan siempre en cada turno y el personaje jamás los cruza.
              </p>
              <div className="flex gap-2 mb-2">
                <input
                  type="text"
                  value={limiteInput}
                  onChange={(e) => setLimiteInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleAddTag('limites', limiteInput);
                    }
                  }}
                  placeholder="Agregar límite estricto y pulsar Enter..."
                  className="flex-1 rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-1.5 text-xs text-slate-100 focus:outline-none focus:border-red-500"
                />
                <button
                  type="button"
                  onClick={() => handleAddTag('limites', limiteInput)}
                  className="px-3 py-1.5 text-xs font-medium rounded-lg border border-red-800/60 bg-red-950/30 text-red-200 hover:bg-red-950/50 cursor-pointer"
                >
                  Agregar
                </button>
              </div>
              {draft.limites.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {draft.limites.map((lim, i) => (
                    <button
                      key={`${lim}-${i}`}
                      type="button"
                      onClick={() => handleRemoveTag('limites', i)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs rounded-md border border-red-800/50 bg-red-950/25 text-red-200 hover:bg-red-950/50 cursor-pointer"
                    >
                      <span>{lim}</span>
                      <X className="w-3 h-3" />
                    </button>
                  ))}
                </div>
              )}
            </div>
          </section>
        </div>

        {/* Right: Learnings (max 20) + Live Distilled Sheet + Scene & Photos */}
        <div className="space-y-5">
          {/* Distilled Sheet Live Preview */}
          <section className="rounded-xl border border-slate-800 bg-[#131922] p-5 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-200">
                Ficha destilada inyectada en cada turno
              </span>
              <span className="text-[11px] font-mono-tabular text-slate-400">
                {distilledSheet.split('\n').length} líneas (máx. 6)
              </span>
            </div>
            <pre className="rounded-lg border border-slate-800 bg-[#0d1117] p-3 text-xs text-violet-200/90 whitespace-pre-wrap leading-relaxed font-sans">
              {distilledSheet}
            </pre>
            <p className="text-[11px] text-slate-500">
              Los campos vacíos se omiten automáticamente sin dejar huecos y nunca se envía el JSON completo al modelo.
            </p>
          </section>

          {/* Learnings */}
          <section className="rounded-xl border border-slate-800 bg-[#131922] p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
                <Sparkles className="w-3.5 h-3.5 text-violet-300" />
                <span>Aprendizajes automáticos y manuales</span>
              </div>
              <span className="text-xs font-mono-tabular text-slate-400">
                {draft.aprendizajes.length} / {MAX_USER_LEARNINGS}
              </span>
            </div>
            <p className="text-[11px] text-slate-400">
              El panel amplía esta lista solo cuando cuentas algo nuevo sin contradecir tus campos fijos. Podés editar o borrar cualquier línea.
            </p>

            <div className="flex gap-2">
              <input
                type="text"
                value={learningInput}
                onChange={(e) => setLearningInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleAddLearning();
                  }
                }}
                disabled={draft.aprendizajes.length >= MAX_USER_LEARNINGS}
                placeholder="Agregar aprendizaje de una línea..."
                className="flex-1 rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-1.5 text-xs text-slate-100 focus:outline-none focus:border-violet-400 disabled:opacity-50"
              />
              <button
                type="button"
                disabled={
                  !learningInput.trim() ||
                  draft.aprendizajes.length >= MAX_USER_LEARNINGS
                }
                onClick={handleAddLearning}
                className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700 disabled:opacity-40 cursor-pointer"
              >
                <Plus className="w-3 h-3" />
                <span>Sumar</span>
              </button>
            </div>

            {draft.aprendizajes.length === 0 ? (
              <div className="rounded-lg border border-slate-800 bg-[#0d1117] px-3 py-4 text-center text-xs text-slate-500">
                Todavía no hay aprendizajes guardados.
              </div>
            ) : (
              <ul className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
                {draft.aprendizajes.map((item, idx) => (
                  <li
                    key={`${idx}-${item}`}
                    className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-[#0d1117] px-2.5 py-1.5 text-xs"
                  >
                    {editingLearningIdx === idx ? (
                      <div className="flex-1 flex items-center gap-1.5">
                        <input
                          type="text"
                          value={editingLearningDraft}
                          onChange={(e) => setEditingLearningDraft(e.target.value)}
                          autoFocus
                          className="flex-1 rounded bg-[#131922] border border-violet-400/60 px-2 py-1 text-xs text-slate-100 focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            const clean = editingLearningDraft.trim();
                            if (clean) {
                              setDraft((prev) => ({
                                ...prev,
                                aprendizajes: prev.aprendizajes.map((v, i) =>
                                  i === idx ? clean.slice(0, 110) : v
                                ),
                              }));
                            }
                            setEditingLearningIdx(null);
                          }}
                          className="p-1 text-emerald-400 hover:text-emerald-300 cursor-pointer"
                          title="Guardar línea"
                        >
                          <Check className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ) : (
                      <>
                        <span className="text-slate-200 truncate">{item}</span>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingLearningIdx(idx);
                              setEditingLearningDraft(item);
                            }}
                            className="p-1 text-slate-400 hover:text-violet-200 cursor-pointer"
                            title="Editar"
                          >
                            <Edit3 className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setDraft((prev) => ({
                                ...prev,
                                aprendizajes: prev.aprendizajes.filter(
                                  (_, i) => i !== idx
                                ),
                              }))
                            }
                            className="p-1 text-slate-400 hover:text-red-300 cursor-pointer"
                            title="Borrar"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      </>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* Scene & Photo Controls */}
          {sceneState && (
            <section className="rounded-xl border border-slate-800 bg-[#131922] p-5 space-y-3.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
                  <Camera className="w-3.5 h-3.5 text-violet-300" />
                  <span>Escena actual y fotos de {charName}</span>
                </div>
                <span className="text-[11px] font-mono-tabular text-slate-400">
                  Cooldown:{' '}
                  {sceneState.hasSentPhotoBefore
                    ? `${Math.min(sceneState.turnsSinceLastPhoto, PHOTO_COOLDOWN_TURNS)}/${PHOTO_COOLDOWN_TURNS} turnos`
                    : 'Listo (0 fotos previas)'}
                </span>
              </div>

              <div className="grid grid-cols-1 gap-2.5 text-xs">
                <div>
                  <label className="block text-slate-400 mb-1">
                    Lugar actual de la escena
                  </label>
                  <input
                    type="text"
                    value={lugarDraft}
                    onChange={(e) => setLugarDraft(e.target.value)}
                    className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-1.5 text-xs text-slate-100 focus:outline-none focus:border-violet-400"
                  />
                </div>
                <div>
                  <label className="block text-slate-400 mb-1">
                    Vestimenta en escena
                  </label>
                  <input
                    type="text"
                    value={ropaDraft}
                    onChange={(e) => setRopaDraft(e.target.value)}
                    className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-1.5 text-xs text-slate-100 focus:outline-none focus:border-violet-400"
                  />
                </div>
                <div>
                  <label className="block text-slate-400 mb-1">Iluminación</label>
                  <input
                    type="text"
                    value={luzDraft}
                    onChange={(e) => setLuzDraft(e.target.value)}
                    className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-1.5 text-xs text-slate-100 focus:outline-none focus:border-violet-400"
                  />
                </div>
              </div>

              {onChangePhotoRandomChance && (
                <div className="pt-2 border-t border-slate-800 space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-slate-300">
                      Probabilidad de foto espontánea (respetando cooldown de {PHOTO_COOLDOWN_TURNS} turnos)
                    </span>
                    <span className="font-mono-tabular text-violet-200">
                      {Math.round(photoRandomChance * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={25}
                    step={1}
                    value={Math.round(photoRandomChance * 100)}
                    onChange={(e) =>
                      onChangePhotoRandomChance(Number(e.target.value) / 100)
                    }
                    className="w-full accent-violet-400 cursor-pointer"
                  />
                </div>
              )}
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
