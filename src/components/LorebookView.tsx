import { useState } from 'react';
import { BookOpen, Cpu, Globe, Plus, Trash2 } from 'lucide-react';
import type {
  CharacterCard,
  LorebookEntry,
  MotorPresetCollection,
  WorldInfo,
} from '../types/tavern';
import { DEFAULT_MOTOR_PRESET_COLLECTION } from '../data/presets';

interface LorebookViewProps {
  worlds: WorldInfo[];
  characters: CharacterCard[];
  motorPresets?: MotorPresetCollection;
  onChangeWorlds: (next: WorldInfo[]) => void;
}

export function LorebookView({
  worlds,
  characters,
  motorPresets = DEFAULT_MOTOR_PRESET_COLLECTION,
  onChangeWorlds,
}: LorebookViewProps) {
  const [selectedWorldId, setSelectedWorldId] = useState<string>(
    worlds[0]?.id || ''
  );
  const [newWorldName, setNewWorldName] = useState('');
  const [newWorldDesc, setNewWorldDesc] = useState('');

  const [newTitle, setNewTitle] = useState('');
  const [newKeys, setNewKeys] = useState('');
  const [newContent, setNewContent] = useState('');

  const activeWorld =
    worlds.find((w) => w.id === selectedWorldId) ?? worlds[0] ?? null;

  const handleCreateWorld = () => {
    const name = newWorldName.trim();
    if (!name) return;
    const id = `mundo-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${Date.now().toString(36)}`;
    const created: WorldInfo = {
      id,
      name,
      description: newWorldDesc.trim(),
      entries: [],
    };
    onChangeWorlds([created, ...worlds]);
    setSelectedWorldId(id);
    setNewWorldName('');
    setNewWorldDesc('');
  };

  const handleDeleteWorld = (worldId: string) => {
    const remaining = worlds.filter((w) => w.id !== worldId);
    onChangeWorlds(remaining);
    if (selectedWorldId === worldId) {
      setSelectedWorldId(remaining[0]?.id || '');
    }
  };

  const updateWorld = (worldId: string, patch: Partial<WorldInfo>) => {
    onChangeWorlds(
      worlds.map((w) => (w.id === worldId ? { ...w, ...patch } : w))
    );
  };

  const handleAddEntry = () => {
    if (!activeWorld) return;
    const name = newTitle.trim();
    const content = newContent.trim();
    const keys = newKeys
      .split(',')
      .map((k) => k.trim())
      .filter(Boolean);
    if (!name || !content) return;

    const entry: LorebookEntry = {
      id: `lore-${Date.now().toString(36)}`,
      name,
      keys: keys.length > 0 ? keys : [name.toLowerCase()],
      content,
      enabled: true,
    };

    updateWorld(activeWorld.id, {
      entries: [entry, ...activeWorld.entries],
    });
    setNewTitle('');
    setNewKeys('');
    setNewContent('');
  };

  const updateEntry = (entryId: string, patch: Partial<LorebookEntry>) => {
    if (!activeWorld) return;
    updateWorld(activeWorld.id, {
      entries: activeWorld.entries.map((e) =>
        e.id === entryId ? { ...e, ...patch } : e
      ),
    });
  };

  const deleteEntry = (entryId: string) => {
    if (!activeWorld) return;
    updateWorld(activeWorld.id, {
      entries: activeWorld.entries.filter((e) => e.id !== entryId),
    });
  };

  const linkedChars = activeWorld
    ? characters.filter((c) => c.worldId === activeWorld.id)
    : [];

  return (
    <div className="h-full overflow-y-auto px-6 py-8 bg-[#0d1117]">
      <div className="max-w-4xl mx-auto space-y-8">
        <div>
          <h1 className="font-display text-2xl font-semibold text-slate-100">
            Mundos e Historias
          </h1>
          <p className="mt-1.5 text-sm text-slate-400 max-w-2xl">
            Crea mundos (por ejemplo, Mundo de Cami) y agrégales lugares, personas o reglas. Cada personaje asignado a un mundo lo usa automáticamente en el chat.
          </p>
        </div>

        {/* Create New World */}
        <section className="rounded-xl border border-slate-800 bg-[#131922] p-6 space-y-4">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
            <Globe className="w-4 h-4 text-violet-300" />
            <span>Crear nuevo mundo</span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Nombre del mundo
              </label>
              <input
                type="text"
                value={newWorldName}
                onChange={(e) => setNewWorldName(e.target.value)}
                placeholder="Ej. Mundo de Cami"
                className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-violet-400"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Resumen del entorno (opcional)
              </label>
              <input
                type="text"
                value={newWorldDesc}
                onChange={(e) => setNewWorldDesc(e.target.value)}
                placeholder="Ej. Posadas, Misiones junto al río Paraná"
                className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-violet-400"
              />
            </div>
          </div>

          <div className="flex justify-end">
            <button
              type="button"
              onClick={handleCreateWorld}
              disabled={!newWorldName.trim()}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-violet-400 text-slate-950 hover:bg-violet-300 disabled:opacity-40 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Crear mundo</span>
            </button>
          </div>
        </section>

        {/* World Selector Tabs */}
        {worlds.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            {worlds.map((w) => {
              const isSelected = activeWorld?.id === w.id;
              return (
                <button
                  key={w.id}
                  type="button"
                  onClick={() => setSelectedWorldId(w.id)}
                  className={`px-3.5 py-2 text-xs font-medium rounded-lg border transition-colors cursor-pointer ${
                    isSelected
                      ? 'bg-violet-400 text-slate-950 border-violet-400 font-semibold'
                      : 'bg-[#131922] border-slate-800 text-slate-300 hover:border-slate-700'
                  }`}
                >
                  {w.name} ({w.entries.length})
                </button>
              );
            })}
          </div>
        )}

        {activeWorld ? (
          <>
            {/* Active World Header & Info */}
            <section className="rounded-xl border border-slate-800 bg-[#131922] p-6 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="flex-1 min-w-[240px] space-y-3">
                  <input
                    type="text"
                    value={activeWorld.name}
                    onChange={(e) =>
                      updateWorld(activeWorld.id, { name: e.target.value })
                    }
                    className="w-full bg-transparent font-display text-lg font-semibold text-slate-100 focus:outline-none focus:underline"
                  />
                  <input
                    type="text"
                    value={activeWorld.description}
                    onChange={(e) =>
                      updateWorld(activeWorld.id, { description: e.target.value })
                    }
                    placeholder="Descripción general del mundo..."
                    className="w-full rounded-lg bg-[#0d1117] border border-slate-800 px-3 py-2 text-sm text-slate-300 focus:outline-none focus:border-violet-400"
                  />
                  <p className="text-xs text-slate-400">
                    Personajes conectados:{' '}
                    {linkedChars.length > 0
                      ? linkedChars.map((c) => c.name).join(' · ')
                      : 'Ninguno todavía (asígnalo en Personajes y Voz)'}
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => handleDeleteWorld(activeWorld.id)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-red-800/60 text-red-300 hover:bg-red-950/40 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Borrar mundo</span>
                </button>
              </div>

              {/* Per-Collection (World) Motor Selectors */}
              <div className="pt-4 border-t border-slate-800 space-y-3">
                <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
                  <Cpu className="w-3.5 h-3.5 text-violet-300" />
                  <span>Motores preguardados para {activeWorld.name} (opcional)</span>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-[11px] font-medium text-slate-400 mb-1">
                      Completador de texto
                    </label>
                    <select
                      value={activeWorld.preferredChatPresetId || ''}
                      onChange={(e) =>
                        updateWorld(activeWorld.id, {
                          preferredChatPresetId: e.target.value || undefined,
                        })
                      }
                      className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-2.5 py-2 text-xs text-slate-100 focus:outline-none focus:border-violet-400"
                    >
                      <option value="">Usar configuración global</option>
                      {motorPresets.chatPresets.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-medium text-slate-400 mb-1">
                      Generador de imágenes
                    </label>
                    <select
                      value={activeWorld.preferredImagePresetId || ''}
                      onChange={(e) =>
                        updateWorld(activeWorld.id, {
                          preferredImagePresetId: e.target.value || undefined,
                        })
                      }
                      className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-2.5 py-2 text-xs text-slate-100 focus:outline-none focus:border-violet-400"
                    >
                      <option value="">Usar configuración global</option>
                      {motorPresets.imagePresets.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-medium text-slate-400 mb-1">
                      Motor de voz (TTS)
                    </label>
                    <select
                      value={activeWorld.preferredTtsPresetId || ''}
                      onChange={(e) =>
                        updateWorld(activeWorld.id, {
                          preferredTtsPresetId: e.target.value || undefined,
                        })
                      }
                      className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-2.5 py-2 text-xs text-slate-100 focus:outline-none focus:border-violet-400"
                    >
                      <option value="">Usar configuración global</option>
                      {motorPresets.ttsPresets.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>
            </section>

            {/* Add Entry to Active World */}
            <section className="rounded-xl border border-slate-800 bg-[#131922] p-6 space-y-4">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
                <BookOpen className="w-4 h-4 text-violet-300" />
                <span>Agregar dato a {activeWorld.name}</span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">
                    Título del lugar o regla
                  </label>
                  <input
                    type="text"
                    value={newTitle}
                    onChange={(e) => setNewTitle(e.target.value)}
                    placeholder="Ej. Costanera de Posadas"
                    className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-violet-400"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">
                    Palabras que lo activan (separadas por coma)
                  </label>
                  <input
                    type="text"
                    value={newKeys}
                    onChange={(e) => setNewKeys(e.target.value)}
                    placeholder="posadas, costanera, rio, mate"
                    className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-violet-400"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">
                  Texto del recuerdo o regla (puedes usar {'{{char}}'} y {'{{user}}'})
                </label>
                <textarea
                  value={newContent}
                  onChange={(e) => setNewContent(e.target.value)}
                  rows={3}
                  placeholder="Describe lo que debe recordar el personaje sobre este lugar o tema..."
                  className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-violet-400"
                />
              </div>

              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={handleAddEntry}
                  disabled={!newTitle.trim() || !newContent.trim()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-violet-400 text-slate-950 hover:bg-violet-300 disabled:opacity-40 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Agregar dato</span>
                </button>
              </div>
            </section>

            {/* Entries List */}
            <section className="space-y-4">
              {activeWorld.entries.length === 0 ? (
                <div className="rounded-xl border border-slate-800 bg-[#131922] p-8 text-center text-sm text-slate-400">
                  Este mundo todavía no tiene datos. Agrega el primero arriba.
                </div>
              ) : (
                activeWorld.entries.map((entry) => (
                  <div
                    key={entry.id}
                    className="rounded-xl border border-slate-800 bg-[#131922] p-5 space-y-3"
                  >
                    <div className="flex items-center justify-between gap-4">
                      <div className="min-w-0 flex-1">
                        <input
                          type="text"
                          value={entry.name}
                          onChange={(e) =>
                            updateEntry(entry.id, { name: e.target.value })
                          }
                          className="w-full bg-transparent font-display text-base font-semibold text-slate-100 focus:outline-none focus:underline"
                        />
                        <p className="text-xs text-slate-400 mt-0.5 font-mono-tabular">
                          Claves: {entry.keys.join(' · ')}
                        </p>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() =>
                            updateEntry(entry.id, { enabled: !entry.enabled })
                          }
                          className={`px-3 py-1.5 text-xs font-medium rounded-md border transition-colors cursor-pointer ${
                            entry.enabled
                              ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                              : 'bg-slate-800 border-slate-700 text-slate-400'
                          }`}
                        >
                          {entry.enabled ? 'Activo' : 'Pausado'}
                        </button>
                        <button
                          type="button"
                          onClick={() => deleteEntry(entry.id)}
                          className="p-2 text-slate-400 hover:text-red-300 rounded-md hover:bg-slate-800 cursor-pointer"
                          aria-label="Borrar entrada"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>

                    <textarea
                      value={entry.content}
                      onChange={(e) =>
                        updateEntry(entry.id, { content: e.target.value })
                      }
                      rows={2}
                      className="w-full rounded-lg bg-[#0d1117] border border-slate-800 px-3 py-2 text-sm text-slate-300 focus:outline-none focus:border-violet-400"
                    />
                  </div>
                ))
              )}
            </section>
          </>
        ) : (
          <div className="rounded-xl border border-slate-800 bg-[#131922] p-8 text-center text-sm text-slate-400">
            No hay mundos creados todavía. Crea uno arriba para empezar de cero.
          </div>
        )}
      </div>
    </div>
  );
}
