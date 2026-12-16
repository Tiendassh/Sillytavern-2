import { useEffect, useRef, useState } from 'react';
import {
  Camera,
  Download,
  Globe,
  ImagePlus,
  Images,
  Loader2,
  Plus,
  Trash2,
  Upload,
  UserCheck,
  Volume2,
  Wand2,
} from 'lucide-react';
import type {
  CharacterCard,
  UserPersona,
  WavVoiceAsset,
  WorldInfo,
} from '../types/tavern';
import { ELEVENLABS_PRESET_VOICES, PRESET_VOICES } from '../data/presets';
import {
  NSFW_PHI_PRESETS,
  buildNsfwPhiText,
  getNsfwPhiPreset,
  normalizeNsfwPhiLevel,
} from '../data/nsfwPhiPresets';
import { Avatar } from './Avatar';
import {
  exportCharacterCardV2,
  uploadAvatarImageFile,
  uploadWavVoiceFile,
} from '../utils/tavernHelpers';
import { apiFetch } from '../utils/telegram';

interface CharacterEditorViewProps {
  character: CharacterCard;
  charactersCount: number;
  worlds: WorldInfo[];
  wavVoices: WavVoiceAsset[];
  userPersona: UserPersona;
  onUpdateCharacter: (patch: Partial<CharacterCard>) => void;
  onCreateCharacter: () => void;
  onOpenImportModal: () => void;
  onImportJsonFile: (rawJson: string) => void;
  onDeleteCharacter: (id: string) => void;
  onCreateQuickWorld: (name: string) => string;
  onRefreshWavVoices: () => Promise<void>;
  onUpdateUserPersona: (patch: Partial<UserPersona>) => void;
  onTestCharacterVoice: (character: CharacterCard) => void;
  generatingPortrait?: boolean;
  onGeneratePortrait?: (character: CharacterCard) => Promise<string | void>;
  onOpenGallery?: (character: CharacterCard) => void;
}

export function CharacterEditorView({
  character,
  charactersCount,
  worlds,
  wavVoices,
  userPersona,
  onUpdateCharacter,
  onCreateCharacter,
  onOpenImportModal,
  onImportJsonFile,
  onDeleteCharacter,
  onCreateQuickWorld,
  onRefreshWavVoices,
  onUpdateUserPersona,
  onTestCharacterVoice,
  generatingPortrait = false,
  onGeneratePortrait,
  onOpenGallery,
}: CharacterEditorViewProps) {
  const jsonInputRef = useRef<HTMLInputElement | null>(null);
  const wavInputRef = useRef<HTMLInputElement | null>(null);
  const charAvatarInputRef = useRef<HTMLInputElement | null>(null);
  const userAvatarInputRef = useRef<HTMLInputElement | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [uploadingWav, setUploadingWav] = useState(false);
  const [wavError, setWavError] = useState<string | null>(null);
  const [uploadingCharAvatar, setUploadingCharAvatar] = useState(false);
  const [uploadingUserAvatar, setUploadingUserAvatar] = useState(false);
  const [avatarError, setAvatarError] = useState<string | null>(null);
  const [newWorldName, setNewWorldName] = useState('');
  const [showQuickWorld, setShowQuickWorld] = useState(false);
  const [elevenConfigured, setElevenConfigured] = useState(false);
  const [elevenVoices, setElevenVoices] = useState<
    Array<{ voice_id: string; name: string; category: string }>
  >(ELEVENLABS_PRESET_VOICES);
  const [cloningToEleven, setCloningToEleven] = useState(false);
  const [elevenCloneMsg, setElevenCloneMsg] = useState<string | null>(null);
  const [renderVoices, setRenderVoices] = useState<
    Array<{ id: string; name: string; aliases?: string[]; cloningEngine: string }>
  >([]);

  const loadElevenVoices = async (refresh = false) => {
    try {
      const res = await apiFetch(
        `/api/elevenlabs/voices${refresh ? '?refresh=1' : ''}`
      );
      if (!res.ok) return;
      const data = (await res.json()) as {
        configured?: boolean;
        voices?: Array<{ voice_id: string; name: string; category: string }>;
      };
      setElevenConfigured(Boolean(data.configured));
      if (Array.isArray(data.voices)) {
        const seen = new Set(data.voices.map((v) => v.voice_id));
        const presets = ELEVENLABS_PRESET_VOICES.filter((v) => !seen.has(v.voice_id));
        setElevenVoices([...presets, ...data.voices]);
      }
    } catch {
      // Ignore transient error
    }
  };

  const loadRenderVoices = async () => {
    try {
      const res = await apiFetch('/api/render/voices');
      if (!res.ok) return;
      const data = (await res.json()) as {
        voices?: Array<{ id: string; name: string; aliases?: string[]; cloningEngine: string }>;
      };
      if (Array.isArray(data.voices)) {
        setRenderVoices(data.voices.filter((v) => Boolean(v.id)));
      }
    } catch {
      // Ignore transient error
    }
  };

  useEffect(() => {
    void loadElevenVoices(false);
    void loadRenderVoices();
  }, []);

  const handleCloneWavToElevenLabs = async () => {
    if (!character.voiceWavFile) return;
    setCloningToEleven(true);
    setElevenCloneMsg(null);
    try {
      const res = await apiFetch('/api/elevenlabs/clone', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: character.name || character.voiceWavFile,
          voiceWavFile: character.voiceWavFile,
        }),
      });
      const data = (await res.json()) as {
        voice_id?: string;
        name?: string;
        error?: string;
      };
      if (!res.ok || !data.voice_id) {
        throw new Error(data.error || 'No se pudo clonar en ElevenLabs.');
      }
      await loadElevenVoices(true);
      onUpdateCharacter({ voiceId: data.voice_id });
      setElevenCloneMsg(
        `Voz clonada y asignada en ElevenLabs (${data.voice_id}).`
      );
    } catch (err) {
      setElevenCloneMsg(
        err instanceof Error ? err.message : 'Error clonando en ElevenLabs.'
      );
    } finally {
      setCloningToEleven(false);
    }
  };

  const handleUploadAvatar = async (
    file: File | undefined,
    target: 'character' | 'user'
  ) => {
    if (!file) return;
    setAvatarError(null);
    if (target === 'character') setUploadingCharAvatar(true);
    else setUploadingUserAvatar(true);

    try {
      const url = await uploadAvatarImageFile(
        file,
        target === 'character' ? character.name : userPersona.name
      );
      if (target === 'character') {
        onUpdateCharacter({ avatar: url });
      } else {
        onUpdateUserPersona({ avatar: url });
      }
    } catch (err) {
      setAvatarError(
        err instanceof Error ? err.message : 'No se pudo subir la foto.'
      );
    } finally {
      if (target === 'character') setUploadingCharAvatar(false);
      else setUploadingUserAvatar(false);
    }
  };

  const linkedWorld = worlds.find((w) => w.id === character.worldId);
  const selectedWavAsset = wavVoices.find(
    (w) => w.filename === character.voiceWavFile
  );

  const handleExportCard = () => {
    const json = exportCharacterCardV2(character, linkedWorld);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${character.name.toLowerCase().replace(/[^a-z0-9]+/g, '_')}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportJson = async (file: File | undefined) => {
    if (!file) return;
    setImportError(null);
    try {
      const text = await file.text();
      onImportJsonFile(text);
    } catch (err) {
      setImportError(
        err instanceof Error ? err.message : 'No se pudo leer el archivo JSON.'
      );
    }
  };

  const handleUploadWav = async (file: File | undefined) => {
    if (!file) return;
    setWavError(null);
    setUploadingWav(true);
    try {
      const uploaded = await uploadWavVoiceFile(file);
      await onRefreshWavVoices();
      onUpdateCharacter({ voiceWavFile: uploaded.filename });
    } catch (err) {
      setWavError(
        err instanceof Error ? err.message : 'No se pudo subir el archivo .wav.'
      );
    } finally {
      setUploadingWav(false);
    }
  };

  const handleDeleteWav = async (filename: string) => {
    setWavError(null);
    try {
      await apiFetch(`/api/wav-voices/${encodeURIComponent(filename)}`, {
        method: 'DELETE',
      });
      if (character.voiceWavFile === filename) {
        onUpdateCharacter({ voiceWavFile: '' });
      }
      await onRefreshWavVoices();
    } catch {
      setWavError('No se pudo eliminar el archivo .wav.');
    }
  };

  return (
    <div className="h-full overflow-y-auto px-6 py-8 bg-[#0d1117]">
      <div className="max-w-4xl mx-auto space-y-8">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="font-display text-2xl font-semibold text-slate-100">
              Personajes, Mundo Enlazado y Voz .wav
            </h1>
            <p className="mt-1 text-sm text-slate-400">
              Todo en un solo lugar: edita el personaje, elige su mundo y súbele un archivo .wav para Chatterbox.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <input
              ref={jsonInputRef}
              type="file"
              accept=".json,application/json"
              className="hidden"
              onChange={(e) => {
                void handleImportJson(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              onClick={onOpenImportModal}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-violet-400 text-slate-950 hover:bg-violet-300 whitespace-nowrap cursor-pointer"
            >
              <ImagePlus className="w-3.5 h-3.5" />
              <span>Cargar personaje (PNG)</span>
            </button>
            <button
              type="button"
              onClick={() => jsonInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-700 bg-slate-800/80 text-slate-200 hover:bg-slate-700/80 whitespace-nowrap cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>Importar workspace JSON</span>
            </button>
            <button
              type="button"
              onClick={handleExportCard}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-700 bg-slate-800/80 text-slate-200 hover:bg-slate-700/80 whitespace-nowrap cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Exportar ficha</span>
            </button>
            <button
              type="button"
              onClick={onCreateCharacter}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-violet-400 text-slate-950 hover:bg-violet-300 whitespace-nowrap cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Nuevo personaje</span>
            </button>
          </div>
        </div>

        {importError && (
          <div className="rounded-lg border border-red-800/70 bg-red-950/40 px-4 py-3 text-xs text-red-200">
            {importError}
          </div>
        )}

        {avatarError && (
          <div className="rounded-lg border border-red-800/70 bg-red-950/40 px-4 py-3 text-xs text-red-200">
            {avatarError}
          </div>
        )}

        {/* Tu Usuario */}
        <section className="rounded-xl border border-slate-800 bg-[#131922] p-6 space-y-4">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
            <UserCheck className="w-4 h-4 text-violet-300" />
            <span>01. Tu Usuario en el Chat ({userPersona.name || 'Tu perfil'})</span>
          </div>

          <div className="flex flex-col sm:flex-row items-start gap-5">
            <div className="flex flex-col items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => userAvatarInputRef.current?.click()}
                className="group relative rounded-xl overflow-hidden cursor-pointer"
                title="Cambiar foto de tu usuario"
              >
                <Avatar src={userPersona.avatar} name={userPersona.name} size="xl" />
                <span className="absolute inset-0 bg-black/50 opacity-0 group-hover:opacity-100 transition-opacity flex flex-col items-center justify-center text-xs font-medium text-white gap-1">
                  <Camera className="w-4 h-4" />
                  <span>Cambiar</span>
                </span>
              </button>
              <input
                ref={userAvatarInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                className="hidden"
                onChange={(e) => {
                  void handleUploadAvatar(e.target.files?.[0], 'user');
                  e.target.value = '';
                }}
              />
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={uploadingUserAvatar}
                  onClick={() => userAvatarInputRef.current?.click()}
                  className="px-2.5 py-1 text-[11px] font-medium rounded border border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700 cursor-pointer disabled:opacity-50"
                >
                  {uploadingUserAvatar ? 'Subiendo...' : 'Subir foto'}
                </button>
                {userPersona.avatar && (
                  <button
                    type="button"
                    onClick={() => onUpdateUserPersona({ avatar: '' })}
                    className="px-2 py-1 text-[11px] rounded border border-red-800/60 text-red-300 hover:bg-red-950/40 cursor-pointer"
                  >
                    Quitar
                  </button>
                )}
              </div>
            </div>

            <div className="flex-1 w-full space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">
                    Nombre con el que hablas
                  </label>
                  <input
                    type="text"
                    value={userPersona.name}
                    onChange={(e) =>
                      onUpdateUserPersona({ name: e.target.value })
                    }
                    placeholder="Tu nombre"
                    className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-violet-400"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">
                    URL de imagen de tu perfil (opcional)
                  </label>
                  <input
                    type="text"
                    value={userPersona.avatar}
                    onChange={(e) =>
                      onUpdateUserPersona({ avatar: e.target.value })
                    }
                    placeholder="Sube una foto o pega una URL..."
                    className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm font-mono-tabular text-slate-200 focus:outline-none focus:border-violet-400"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">
                  Descripción de tu usuario (lo que el personaje sabe sobre vos)
                </label>
                <textarea
                  value={userPersona.description}
                  onChange={(e) =>
                    onUpdateUserPersona({ description: e.target.value })
                  }
                  rows={2}
                  className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-violet-400"
                />
              </div>
            </div>
          </div>
        </section>

        {/* Active Character Card */}
        <section className="rounded-xl border border-slate-800 bg-[#131922] p-6 space-y-6">
          <div className="flex flex-wrap items-start justify-between gap-4 pb-5 border-b border-slate-800">
            <div className="flex flex-col sm:flex-row items-start sm:items-center gap-5">
              <div className="flex flex-col items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => charAvatarInputRef.current?.click()}
                  className="group relative rounded-xl overflow-hidden cursor-pointer"
                  title="Cambiar foto de perfil del personaje"
                >
                  <Avatar src={character.avatar} name={character.name} size="2xl" />
                  <span className="absolute inset-0 bg-black/50 opacity-0 group-hover:opacity-100 transition-opacity flex flex-col items-center justify-center text-xs font-semibold text-white gap-1.5">
                    <Camera className="w-5 h-5" />
                    <span>Cambiar foto</span>
                  </span>
                </button>
                <input
                  ref={charAvatarInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  className="hidden"
                  onChange={(e) => {
                    void handleUploadAvatar(e.target.files?.[0], 'character');
                    e.target.value = '';
                  }}
                />
                <div className="flex flex-wrap items-center justify-center gap-1.5">
                  <button
                    type="button"
                    disabled={uploadingCharAvatar || generatingPortrait}
                    onClick={() => charAvatarInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md bg-violet-400 text-slate-950 hover:bg-violet-300 cursor-pointer disabled:opacity-50"
                  >
                    <Camera className="w-3.5 h-3.5" />
                    <span>{uploadingCharAvatar ? 'Subiendo...' : 'Subir foto'}</span>
                  </button>
                  {onGeneratePortrait && (
                    <button
                      type="button"
                      disabled={generatingPortrait || uploadingCharAvatar}
                      onClick={() => {
                        setAvatarError(null);
                        void onGeneratePortrait(character).catch((err) => {
                          setAvatarError(
                            err instanceof Error
                              ? err.message
                              : 'No se pudo generar el retrato.'
                          );
                        });
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md border border-violet-400/50 bg-violet-400/15 text-violet-200 hover:bg-violet-400/25 cursor-pointer disabled:opacity-50"
                      title="Generar close-up portrait con Colab GPU o SD-Turbo local"
                    >
                      {generatingPortrait ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Wand2 className="w-3.5 h-3.5" />
                      )}
                      <span>
                        {generatingPortrait ? 'Generando...' : 'Generar retrato'}
                      </span>
                    </button>
                  )}
                  {onOpenGallery && (
                    <button
                      type="button"
                      onClick={() => onOpenGallery(character)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md border border-slate-600 bg-slate-800/70 text-slate-200 hover:border-violet-400/60 hover:text-violet-200 cursor-pointer"
                      title="Ver las fotos generadas de este personaje"
                    >
                      <Images className="w-3.5 h-3.5" />
                      <span>Galería</span>
                    </button>
                  )}
                  {character.avatar && (
                    <button
                      type="button"
                      onClick={() => onUpdateCharacter({ avatar: '' })}
                      className="px-2.5 py-1.5 text-xs rounded-md border border-red-800/60 text-red-300 hover:bg-red-950/40 cursor-pointer"
                    >
                      Quitar
                    </button>
                  )}
                </div>
              </div>

              <div>
                <h2 className="font-display text-xl font-semibold text-slate-100">
                  02. Ficha de {character.name}
                </h2>
                <p className="text-xs text-slate-400 mt-1">
                  {linkedWorld ? `Mundo: ${linkedWorld.name}` : 'Sin mundo asignado'} ·{' '}
                  {character.voiceWavFile ? `WAV: ${character.voiceWavFile}` : `Voz: ${character.voiceId}`}
                </p>
                <p className="text-xs text-slate-400 mt-2">
                  Haz clic en la foto grande para subir una imagen desde tu dispositivo o pega una URL abajo.
                </p>
              </div>
            </div>

            {charactersCount > 1 && (
              <button
                type="button"
                onClick={() => onDeleteCharacter(character.id)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-red-800/60 text-red-300 hover:bg-red-950/40 transition-colors cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Eliminar personaje</span>
              </button>
            )}
          </div>

          {/* World Assignment Block */}
          <div className="pt-1 pb-5 border-b border-slate-800 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
                <Globe className="w-4 h-4 text-violet-300" />
                <span>Mundo asignado automáticamente a {character.name}</span>
              </div>
              <button
                type="button"
                onClick={() => setShowQuickWorld((v) => !v)}
                className="text-xs text-violet-300 hover:text-violet-200 cursor-pointer"
              >
                {showQuickWorld ? 'Cerrar' : '+ Crear mundo nuevo aquí'}
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-end">
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">
                  Mundo activo en este chat
                </label>
                <select
                  value={character.worldId}
                  onChange={(e) =>
                    onUpdateCharacter({ worldId: e.target.value })
                  }
                  className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-violet-400"
                >
                  <option value="">Sin mundo asignado</option>
                  {worlds.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name} ({w.entries.length} datos)
                    </option>
                  ))}
                </select>
              </div>

              {linkedWorld && (
                <p className="text-xs text-slate-400 pb-2">
                  Cada vez que {userPersona.name} escriba a {character.name}, se inyectarán las reglas de{' '}
                  <span className="text-slate-200 font-medium">{linkedWorld.name}</span>.
                </p>
              )}
            </div>

            {showQuickWorld && (
              <div className="flex flex-col sm:flex-row gap-2 pt-2">
                <input
                  type="text"
                  value={newWorldName}
                  onChange={(e) => setNewWorldName(e.target.value)}
                  placeholder="Nombre del nuevo mundo (ej. Mundo de Cami)"
                  className="flex-1 rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-violet-400"
                />
                <button
                  type="button"
                  disabled={!newWorldName.trim()}
                  onClick={() => {
                    const createdId = onCreateQuickWorld(newWorldName.trim());
                    onUpdateCharacter({ worldId: createdId });
                    setNewWorldName('');
                    setShowQuickWorld(false);
                  }}
                  className="px-4 py-2 text-xs font-semibold rounded-lg bg-violet-400 text-slate-950 hover:bg-violet-300 disabled:opacity-40 whitespace-nowrap cursor-pointer"
                >
                  Crear y enlazar
                </button>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Nombre del personaje
              </label>
              <input
                type="text"
                value={character.name}
                onChange={(e) => onUpdateCharacter({ name: e.target.value })}
                className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-violet-400"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Subtítulo corto
              </label>
              <input
                type="text"
                value={character.tagline}
                onChange={(e) => onUpdateCharacter({ tagline: e.target.value })}
                className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-violet-400"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">
              URL de imagen / retrato (opcional)
            </label>
            <input
              type="text"
              value={character.avatar}
              onChange={(e) => onUpdateCharacter({ avatar: e.target.value })}
              placeholder="https://... o deja vacío para usar iniciales"
              className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm font-mono-tabular text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-violet-400"
            />
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Descripción
              </label>
              <textarea
                value={character.description}
                onChange={(e) =>
                  onUpdateCharacter({ description: e.target.value })
                }
                rows={4}
                className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-violet-400"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Personalidad
              </label>
              <textarea
                value={character.personality}
                onChange={(e) =>
                  onUpdateCharacter({ personality: e.target.value })
                }
                rows={4}
                className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-violet-400"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">
              Escenario inicial
            </label>
            <textarea
              value={character.scenario}
              onChange={(e) => onUpdateCharacter({ scenario: e.target.value })}
              rows={2}
              className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-violet-400"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">
              Diálogos de ejemplo (opcional)
            </label>
            <textarea
              value={character.exampleDialogs ?? character.exampleDialogue ?? ''}
              onChange={(e) =>
                onUpdateCharacter({ exampleDialogs: e.target.value })
              }
              rows={5}
              placeholder={'3 a 5 intercambios que muestren cómo habla y reacciona.\nEjemplo:\n{{user}}: Llegaste tarde otra vez.\n{{char}}: *Deja el paraguas en el piso.* "Y vos me esperaste. Qué detalle."'}
              className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-violet-400 font-mono-tabular"
            />
            <p className="mt-1.5 text-[11px] text-slate-400">
              Se agrega al prompt después del escenario: el modelo copia el registro y el ritmo,
              no el contenido. Usá 3 a 5 intercambios en formato {'{{user}}'}: ... / {'{{char}}'}: ...
            </p>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">
              Nota del autor (opcional)
            </label>
            <textarea
              value={character.authorNote ?? ''}
              onChange={(e) => onUpdateCharacter({ authorNote: e.target.value })}
              rows={4}
              placeholder={'Instrucciones de esta sesión que el modelo debe recordar.\nEjemplo: Tono irónico y bajo, sin dramatismo. Están en una reconciliación y ella vino a decir algo importante. No cerrar la escena.'}
              className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-violet-400"
            />
            <p className="mt-1.5 text-[11px] text-slate-400">
              Va como último bloque del system prompt, marcado como prioritario: tono, giro de
              trama o estado emocional que tiene que sostener toda la charla.
            </p>
          </div>

          <div className="rounded-xl border border-[#3b1a22] bg-[#130c0f] p-3 sm:p-4 space-y-3">
            <div className="text-xs font-semibold text-[#f7e9ec]">
              Prompt de imagen del personaje (SD)
            </div>
            <div>
              <label className="block text-xs font-medium text-[#e9cfd5] mb-1.5">
                Character Prompt Prefix
              </label>
              <textarea
                value={character.characterPromptPrefix ?? ''}
                onChange={(e) =>
                  onUpdateCharacter({ characterPromptPrefix: e.target.value })
                }
                rows={3}
                placeholder="1girl, long brown hair, green eyes, curvy body, white t-shirt, <lora:mi_lora:0.8>"
                className="w-full rounded-lg bg-[#090607] border border-[#3b1a22] px-3 py-2 text-xs font-mono-tabular text-[#f7e9ec] placeholder:text-[#7d6a70] focus:outline-none focus:border-[#e11d48]"
              />
              <p className="mt-1.5 text-[11px] text-[#b98b96]">
                Apariencia fija (cabello, ojos, cuerpo, ropa base, LoRA). Se antepone a cada foto/video
                del personaje para que el LLM sólo describa pose y escena.
              </p>
            </div>
            <div>
              <label className="block text-xs font-medium text-[#e9cfd5] mb-1.5">
                Negative Prompt del personaje (opcional)
              </label>
              <textarea
                value={character.negativePrompt ?? ''}
                onChange={(e) =>
                  onUpdateCharacter({ negativePrompt: e.target.value })
                }
                rows={2}
                placeholder="lowres, bad anatomy, extra fingers, blurry"
                className="w-full rounded-lg bg-[#090607] border border-[#3b1a22] px-3 py-2 text-xs font-mono-tabular text-[#f7e9ec] placeholder:text-[#7d6a70] focus:outline-none focus:border-[#e11d48]"
              />
              <p className="mt-1.5 text-[11px] text-[#b98b96]">
                Se combina con el Negative Prompt global y los negativos adultos existentes.
              </p>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">
              Primer saludo al abrir el chat (usa {'{{user}}'} para nombrar a {userPersona.name})
            </label>
            <textarea
              value={character.firstMessage}
              onChange={(e) =>
                onUpdateCharacter({ firstMessage: e.target.value })
              }
              rows={3}
              className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-violet-400"
            />
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Ejemplo de cómo habla (opcional)
              </label>
              <textarea
                value={character.exampleDialogue}
                onChange={(e) =>
                  onUpdateCharacter({ exampleDialogue: e.target.value })
                }
                rows={3}
                className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-violet-400"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Instrucción extra para este personaje (opcional)
              </label>
              <textarea
                value={character.systemPrompt}
                onChange={(e) =>
                  onUpdateCharacter({ systemPrompt: e.target.value })
                }
                rows={3}
                placeholder="Reglas adicionales de estilo o idioma..."
                className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-violet-400"
              />
            </div>
          </div>

          <div className="rounded-xl border border-[#3b1a22] bg-[#130c0f] p-3 sm:p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-semibold text-[#f7e9ec]">
                PHI NSFW del personaje (post-history instructions)
              </div>
              <span className="text-[10px] text-[#b98b96]">
                Se envía después de todo el historial
              </span>
            </div>
            <div>
              <label className="block text-xs font-medium text-[#e9cfd5] mb-1.5">
                Nivel NSFW para este personaje
              </label>
              <select
                value={normalizeNsfwPhiLevel(character.nsfwPhiLevel ?? 0)}
                onChange={(e) =>
                  onUpdateCharacter({
                    nsfwPhiLevel: normalizeNsfwPhiLevel(Number(e.target.value)),
                  })
                }
                className="w-full rounded-lg bg-[#090607] border border-[#3b1a22] px-3 py-2 text-xs text-[#f7e9ec] focus:outline-none focus:border-[#e11d48]"
              >
                <option value={0}>Usar nivel global</option>
                {NSFW_PHI_PRESETS.map((preset) => (
                  <option key={preset.id} value={preset.level}>
                    {preset.level} · {preset.name}
                  </option>
                ))}
              </select>
            </div>
            <label className="flex items-start gap-2 text-[11px] text-[#e9cfd5] cursor-pointer">
              <input
                type="checkbox"
                checked={character.postHistoryInstructionsEnabled === true}
                onChange={(e) => {
                  const checked = e.target.checked;
                  const level = normalizeNsfwPhiLevel(character.nsfwPhiLevel || 1) || 1;
                  const template = buildNsfwPhiText(level, {
                    includeControlNote: character.nsfwPhiControlNote !== false,
                  });
                  onUpdateCharacter({
                    postHistoryInstructionsEnabled: checked,
                    ...(checked && !character.postHistoryInstructions?.trim()
                      ? { postHistoryInstructions: template }
                      : {}),
                  });
                }}
                className="accent-rose-600 w-4 h-4 mt-0.5"
              />
              <span>
                Usar PHI del personaje (tiene prioridad sobre la PHI global cuando está activada).
              </span>
            </label>
            {(() => {
              const rawLevel = normalizeNsfwPhiLevel(character.nsfwPhiLevel ?? 0);
              const templateLevel = rawLevel > 0 ? rawLevel : 1;
              const preset = getNsfwPhiPreset(templateLevel);
              const includeControlNote = character.nsfwPhiControlNote !== false;
              const template = buildNsfwPhiText(templateLevel, {
                includeControlNote,
              });
              return (
                <div className="space-y-2">
                  <p className="text-[11px] leading-relaxed text-[#b98b96]">
                    {rawLevel > 0
                      ? preset?.description
                      : 'Sin override de nivel: usa el nivel global. La plantilla de abajo es la de referencia del Nivel 1.'}
                  </p>
                  <textarea
                    value={character.postHistoryInstructions ?? ''}
                    onChange={(e) =>
                      onUpdateCharacter({ postHistoryInstructions: e.target.value })
                    }
                    rows={6}
                    placeholder={template}
                    className="w-full rounded-lg bg-[#090607] border border-[#3b1a22] px-3 py-2 text-xs font-mono-tabular text-[#f7e9ec] placeholder:text-[#7d6a70] focus:outline-none focus:border-[#e11d48]"
                  />
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        onUpdateCharacter({
                          postHistoryInstructions: template,
                          postHistoryInstructionsEnabled: true,
                        })
                      }
                      className="px-2.5 py-1.5 text-[11px] font-medium rounded-md border border-[#3b1a22] text-[#fda4af] hover:bg-[#1a0d12] cursor-pointer"
                    >
                      Restaurar plantilla del nivel {templateLevel}
                    </button>
                    {preset?.controlNote && (
                      <label className="flex items-center gap-2 text-[11px] text-[#e9cfd5] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={includeControlNote}
                          onChange={(e) =>
                            onUpdateCharacter({ nsfwPhiControlNote: e.target.checked })
                          }
                          className="accent-rose-600 w-4 h-4"
                        />
                        <span>Incluir nota de control</span>
                      </label>
                    )}
                  </div>
                  {preset && (
                    <p className="text-[10px] text-[#b98b96]">
                      Sampler recomendado nivel {templateLevel}: temp{' '}
                      {preset.recommendedSampler.temperature} · top_p{' '}
                      {preset.recommendedSampler.topP} · maxTokens{' '}
                      {preset.recommendedSampler.maxTokens} · repeat_penalty{' '}
                      {preset.recommendedSampler.repeatPenalty}
                    </p>
                  )}
                </div>
              );
            })()}
          </div>

          {/* Chatterbox WAV Voice Profile */}
          <div className="pt-5 border-t border-slate-800 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h3 className="font-display text-sm font-semibold text-slate-100">
                  03. Voz del Personaje (Chatterbox archivo .wav)
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Sube un audio .wav limpio (5 a 15 segundos) para clonar la voz con Chatterbox.
                </p>
              </div>
              <button
                type="button"
                onClick={() => onTestCharacterVoice(character)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-md border border-violet-400/40 bg-violet-400/15 text-violet-200 hover:bg-violet-400/25 cursor-pointer"
              >
                <Volume2 className="w-3.5 h-3.5" />
                <span>Probar voz en el chat</span>
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-end">
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">
                  Archivo .wav guardado en el servidor
                </label>
                <div className="flex gap-2">
                  <select
                    value={character.voiceWavFile}
                    onChange={(e) =>
                      onUpdateCharacter({ voiceWavFile: e.target.value })
                    }
                    className="flex-1 rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm font-mono-tabular text-slate-100 focus:outline-none focus:border-violet-400"
                  >
                    <option value="">Sin archivo .wav (usar voz de respaldo)</option>
                    {wavVoices.map((v) => (
                      <option key={v.filename} value={v.filename}>
                        {v.filename} ({Math.round(v.sizeBytes / 1024)} KB)
                      </option>
                    ))}
                  </select>
                  {character.voiceWavFile && (
                    <button
                      type="button"
                      onClick={() => void handleDeleteWav(character.voiceWavFile)}
                      className="p-2 rounded-lg border border-red-800/60 text-red-300 hover:bg-red-950/40 cursor-pointer"
                      title="Eliminar este .wav del servidor"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                </div>
              </div>

              <div>
                <input
                  ref={wavInputRef}
                  type="file"
                  accept=".wav,audio/wav,audio/x-wav,audio/*"
                  className="hidden"
                  onChange={(e) => {
                    void handleUploadWav(e.target.files?.[0]);
                    e.target.value = '';
                  }}
                />
                <button
                  type="button"
                  disabled={uploadingWav}
                  onClick={() => wavInputRef.current?.click()}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg border border-slate-700 bg-slate-800/90 text-slate-100 hover:bg-slate-700 disabled:opacity-50 cursor-pointer"
                >
                  {uploadingWav ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Upload className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {uploadingWav ? 'Subiendo .wav...' : 'Subir archivo .wav nuevo'}
                  </span>
                </button>
              </div>
            </div>

            {wavError && (
              <p className="text-xs text-red-300">{wavError}</p>
            )}

            {selectedWavAsset && (
              <div className="space-y-1.5">
                <p className="text-xs text-slate-400 font-mono-tabular">
                  Muestra activa: {selectedWavAsset.filename}
                </p>
                <audio
                  controls
                  src={selectedWavAsset.url}
                  className="w-full h-9"
                />
              </div>
            )}

            {elevenConfigured && character.voiceWavFile && (
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  disabled={cloningToEleven}
                  onClick={() => void handleCloneWavToElevenLabs()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md border border-emerald-500/40 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25 disabled:opacity-50 cursor-pointer"
                >
                  {cloningToEleven && (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  )}
                  <span>Clonar este .wav en ElevenLabs</span>
                </button>
                {elevenCloneMsg && (
                  <span className="text-xs text-slate-300">{elevenCloneMsg}</span>
                )}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2">
                <label className="block text-xs font-medium text-slate-300">
                  Voz asignada (ElevenLabs clonada o voz integrada)
                </label>
                <select
                  value={character.voiceId}
                  onChange={(e) =>
                    onUpdateCharacter({ voiceId: e.target.value })
                  }
                  className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-violet-400"
                >
                  {renderVoices.length > 0 && (
                    <optgroup label="Render · Chatterbox / Replicate (Clonadas)">
                      {renderVoices.map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.aliases && v.aliases.length > 0
                            ? `${v.id} — ${v.aliases.join(", ")}`
                            : v.name}
                        </option>
                      ))}
                    </optgroup>
                  )}
                  {elevenVoices.length > 0 && (
                    <optgroup label="ElevenLabs (Clonadas y biblioteca)">
                      {elevenVoices.map((v) => (
                        <option key={v.voice_id} value={v.voice_id}>
                          {v.name} (
                          {v.category === 'cloned' || v.category === 'professional'
                            ? 'Clonada'
                            : v.category}
                          )
                        </option>
                      ))}
                    </optgroup>
                  )}
                  {character.voiceId &&
                    !renderVoices.some((v) => v.id === character.voiceId) &&
                    !elevenVoices.some((v) => v.voice_id === character.voiceId) &&
                    !PRESET_VOICES.some((v) => v.id === character.voiceId) && (
                      <option value={character.voiceId}>
                        {character.voiceId} (actual)
                      </option>
                    )}
                  <optgroup label="Voces Piper locales / Render">
                    {PRESET_VOICES.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.label}
                      </option>
                    ))}
                  </optgroup>
                </select>
                <input
                  type="text"
                  value={character.voiceId}
                  onChange={(e) =>
                    onUpdateCharacter({ voiceId: e.target.value })
                  }
                  placeholder="O pega aquí un voice_id de ElevenLabs..."
                  className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-1.5 text-xs font-mono-tabular text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-violet-400"
                />
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <div className="flex justify-between text-xs mb-1.5">
                    <span className="text-slate-300">Velocidad</span>
                    <span className="font-mono-tabular text-slate-400">
                      {character.voiceSpeed.toFixed(2)}x
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.7}
                    max={1.3}
                    step={0.05}
                    value={character.voiceSpeed}
                    onChange={(e) =>
                      onUpdateCharacter({ voiceSpeed: Number(e.target.value) })
                    }
                    className="w-full accent-violet-400 cursor-pointer"
                  />
                </div>

                <div>
                  <div className="flex justify-between text-xs mb-1.5">
                    <span className="text-slate-300">Expresividad</span>
                    <span className="font-mono-tabular text-slate-400">
                      {character.voiceExaggeration.toFixed(2)}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.1}
                    max={1.2}
                    step={0.05}
                    value={character.voiceExaggeration}
                    onChange={(e) =>
                      onUpdateCharacter({
                        voiceExaggeration: Number(e.target.value),
                      })
                    }
                    className="w-full accent-violet-400 cursor-pointer"
                  />
                </div>

                <div>
                  <div className="flex justify-between text-xs mb-1.5">
                    <span className="text-slate-300">Fidelidad CFG</span>
                    <span className="font-mono-tabular text-slate-400">
                      {character.voiceCfgWeight.toFixed(2)}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.1}
                    max={1.0}
                    step={0.05}
                    value={character.voiceCfgWeight}
                    onChange={(e) =>
                      onUpdateCharacter({
                        voiceCfgWeight: Number(e.target.value),
                      })
                    }
                    className="w-full accent-violet-400 cursor-pointer"
                  />
                </div>
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
