import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  FileJson,
  Image as ImageIcon,
  Loader2,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { CharacterCard } from '../types/tavern';
import { apiFetch } from '../utils/telegram';

interface ImportCharactersModalProps {
  isOpen: boolean;
  onClose: () => void;
  onImported: (character: CharacterCard, created: boolean) => void;
}

interface ParsedCardPreview {
  name: string;
  description: string;
  firstMessage: string;
  tags: string[];
}

type ItemStatus = 'pending' | 'uploading' | 'success' | 'error';

interface ImportItem {
  id: string;
  file: File;
  kind: 'png' | 'json';
  previewUrl: string | null;
  name: string;
  description: string;
  status: ItemStatus;
  progress: number;
  error?: string;
  warnings?: string[];
  created?: boolean;
  retryable?: boolean;
}

const MAX_FILE_SIZE = 10 * 1024 * 1024;

const PNG_CARD_ERROR =
  'El PNG no contiene una tarjeta de personaje SillyTavern (chunk chara/ccv3).';

function base64ToUtf8(b64: string): string {
  const binary = atob(b64.replace(/\s+/g, ''));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder('utf-8').decode(bytes);
}

function tryParseJsonObject(text: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // intentar base64
  }
  return null;
}

function parseCardText(raw: string): ParsedCardPreview | null {
  const attempts = [raw.trim()];
  const compact = raw.replace(/\s+/g, '');
  if (/^[A-Za-z0-9+/=]+$/.test(compact)) {
    try {
      attempts.push(base64ToUtf8(compact));
    } catch {
      // ignorar
    }
  }
  for (const candidate of attempts) {
    const obj = tryParseJsonObject(candidate);
    if (!obj) continue;
    const data =
      obj.data && typeof obj.data === 'object' && !Array.isArray(obj.data)
        ? (obj.data as Record<string, unknown>)
        : obj;
    const str = (value: unknown): string =>
      typeof value === 'string' ? value.trim() : '';
    const name = str(data.name) || str(data.char_name);
    if (!name) return null;
    const tags = Array.isArray(data.tags)
      ? data.tags
          .map((tag) => str(tag))
          .filter(Boolean)
          .slice(0, 32)
      : typeof data.tags === 'string'
        ? data.tags
            .split(',')
            .map((tag) => tag.trim())
            .filter(Boolean)
            .slice(0, 32)
        : [];
    return {
      name,
      description: str(data.description) || str(data.descripcion),
      firstMessage:
        str(data.first_mes) || str(data.greeting) || str(data.saludo),
      tags,
    };
  }
  return null;
}

async function inflateZlib(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes as BlobPart])
    .stream()
    .pipeThrough(new DecompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function extractPngCard(
  buffer: ArrayBuffer
): Promise<{ hasChunk: boolean; card: ParsedCardPreview | null }> {
  const bytes = new Uint8Array(buffer);
  if (bytes.length < 16) return { hasChunk: false, card: null };
  const view = new DataView(buffer);
  if (view.getUint32(0, false) !== 0x89504e47) {
    return { hasChunk: false, card: null };
  }
  let offset = 8;
  const decoder = new TextDecoder('latin1');
  while (offset + 12 <= bytes.length) {
    const length = view.getUint32(offset, false);
    const type = decoder.decode(bytes.subarray(offset + 4, offset + 8));
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > bytes.length) break;
    if (type === 'tEXt' || type === 'zTXt' || type === 'iTXt') {
      const chunk = bytes.subarray(dataStart, dataEnd);
      const zero = chunk.indexOf(0);
      if (zero > 0) {
        const key = decoder.decode(chunk.subarray(0, zero));
        if (key === 'chara' || key === 'ccv3') {
          try {
            let payload: Uint8Array;
            if (type === 'tEXt') {
              payload = chunk.subarray(zero + 1);
            } else if (type === 'zTXt') {
              payload = await inflateZlib(chunk.subarray(zero + 2));
            } else {
              const compressed = chunk[zero + 1] === 1;
              let cursor = zero + 3;
              const langEnd = chunk.indexOf(0, cursor);
              if (langEnd < 0) break;
              cursor = langEnd + 1;
              const translatedEnd = chunk.indexOf(0, cursor);
              if (translatedEnd < 0) break;
              cursor = translatedEnd + 1;
              const body = chunk.subarray(cursor);
              payload = compressed ? await inflateZlib(body) : body;
            }
            const text = new TextDecoder('utf-8').decode(payload).trim();
            const card = parseCardText(text);
            return { hasChunk: true, card };
          } catch {
            return { hasChunk: true, card: null };
          }
        }
      }
    }
    if (type === 'IEND') break;
    offset = dataEnd + 4;
  }
  return { hasChunk: false, card: null };
}

export function ImportCharactersModal({
  isOpen,
  onClose,
  onImported,
}: ImportCharactersModalProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const itemsRef = useRef<ImportItem[]>([]);
  const [items, setItems] = useState<ImportItem[]>([]);
  const [dragActive, setDragActive] = useState(false);
  const [reading, setReading] = useState(false);
  const [importing, setImporting] = useState(false);
  const [summary, setSummary] = useState<{
    ok: number;
    updated: number;
    errors: number;
  } | null>(null);

  itemsRef.current = items;

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !importing) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, importing, onClose]);

  useEffect(
    () => () => {
      itemsRef.current.forEach((item) => {
        if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
      });
    },
    []
  );

  if (!isOpen) return null;

  const addFiles = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList);
    if (files.length === 0) return;
    setSummary(null);
    setReading(true);
    const additions: ImportItem[] = [];
    for (const file of files) {
      const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      const lower = file.name.toLowerCase();
      const isPng =
        file.type === 'image/png' || lower.endsWith('.png');
      const isJson =
        file.type === 'application/json' ||
        file.type === 'text/json' ||
        lower.endsWith('.json');
      const base: ImportItem = {
        id,
        file,
        kind: isPng ? 'png' : 'json',
        previewUrl: isPng ? URL.createObjectURL(file) : null,
        name: file.name.replace(/\.(png|json)$/i, ''),
        description: '',
        status: 'error',
        progress: 0,
      };
      if (!isPng && !isJson) {
        additions.push({
          ...base,
          error: 'Formato no soportado. Usá una tarjeta .png o .json.',
        });
        continue;
      }
      if (file.size > MAX_FILE_SIZE) {
        additions.push({
          ...base,
          error: 'El archivo supera el límite de 10 MB.',
        });
        continue;
      }
      try {
        let card: ParsedCardPreview | null = null;
        let error: string | undefined;
        if (isPng) {
          const result = await extractPngCard(await file.arrayBuffer());
          if (!result.hasChunk) {
            error = PNG_CARD_ERROR;
          } else if (!result.card) {
            error =
              'El PNG contiene una tarjeta SillyTavern dañada (JSON inválido).';
          } else {
            card = result.card;
          }
        } else {
          const text = await file.text();
          card = parseCardText(text);
          if (!card) {
            error =
              'El archivo no es un JSON de personaje válido o no tiene nombre.';
          }
        }
        if (error || !card) {
          additions.push({ ...base, error: error || 'Tarjeta inválida.' });
        } else {
          additions.push({
            ...base,
            name: card.name,
            description: card.description,
            status: 'pending',
            progress: 0,
            retryable: true,
          });
        }
      } catch {
        additions.push({
          ...base,
          error: 'No se pudo leer el archivo.',
        });
      }
    }
    setItems((prev) => [...prev, ...additions]);
    setReading(false);
  };

  const processItems = async (targets: ImportItem[]) => {
    if (targets.length === 0) return;
    setImporting(true);
    setSummary(null);
    let okCount = 0;
    let updatedCount = 0;
    let errorCount = 0;
    for (const target of targets) {
      setItems((prev) =>
        prev.map((item) =>
          item.id === target.id
            ? { ...item, status: 'uploading', progress: 35, error: undefined }
            : item
        )
      );
      const form = new FormData();
      form.append('file', target.file);
      try {
        const res = await apiFetch('/api/characters/import', {
          method: 'POST',
          body: form,
        });
        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          character?: CharacterCard;
          created?: boolean;
          warnings?: string[];
          error?: string;
        };
        if (!res.ok || !data.ok || !data.character) {
          throw new Error(
            data.error || `No se pudo importar (HTTP ${res.status}).`
          );
        }
        const created = Boolean(data.created);
        if (created) okCount += 1;
        else updatedCount += 1;
        setItems((prev) =>
          prev.map((item) =>
            item.id === target.id
              ? {
                  ...item,
                  status: 'success',
                  progress: 100,
                  name: data.character?.name || item.name,
                  warnings: data.warnings || [],
                  created,
                  error: undefined,
                }
              : item
          )
        );
        onImported(data.character, created);
      } catch (err) {
        errorCount += 1;
        const message =
          err instanceof Error ? err.message : 'No se pudo importar la tarjeta.';
        setItems((prev) =>
          prev.map((item) =>
            item.id === target.id
              ? {
                  ...item,
                  status: 'error',
                  progress: 0,
                  error: message,
                  retryable: true,
                }
              : item
          )
        );
      }
    }
    setSummary({ ok: okCount, updated: updatedCount, errors: errorCount });
    setImporting(false);
  };

  const handleImport = () => {
    const pending = items.filter((item) => item.status === 'pending');
    void processItems(pending);
  };

  const handleRetry = () => {
    const retryable = items.filter(
      (item) => item.status === 'error' && item.retryable
    );
    void processItems(retryable);
  };

  const removeItem = (id: string) => {
    setItems((prev) => {
      const target = prev.find((item) => item.id === id);
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((item) => item.id !== id);
    });
  };

  const clearAll = () => {
    items.forEach((item) => {
      if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
    });
    setItems([]);
    setSummary(null);
  };

  const pendingCount = items.filter((item) => item.status === 'pending').length;
  const retryCount = items.filter(
    (item) => item.status === 'error' && item.retryable
  ).length;

  return (
    <div
      className="fixed inset-0 z-[80] bg-black/75 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-label="Cargar personajes"
      onClick={(event) => {
        if (event.target === event.currentTarget && !importing) onClose();
      }}
    >
      <div className="candy-card w-full sm:max-w-2xl max-h-[94vh] sm:max-h-[90vh] flex flex-col overflow-hidden bg-[#130c0f] border border-[#3a1d26] rounded-b-none sm:rounded-3xl">
        <div className="flex items-start justify-between gap-3 px-4 sm:px-6 py-4 border-b border-[#2e1a21] bg-[#170e12]">
          <div className="min-w-0">
            <h2 className="font-display text-base sm:text-lg font-bold text-[#f7e9ec] flex items-center gap-2">
              <Upload className="w-4 h-4 text-[#f43f5e]" />
              Cargar personajes (PNG)
            </h2>
            <p className="mt-1 text-[11px] sm:text-xs text-[#b39aa1]">
              Tarjetas de personaje SillyTavern v2/v3 (.png con chunk
              chara/ccv3) o tarjetas .json. Máximo 10 MB por archivo.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={importing}
            className="w-9 h-9 shrink-0 rounded-full flex items-center justify-center text-[#b39aa1] hover:text-[#f7e9ec] hover:bg-[#2a141b] disabled:opacity-40 cursor-pointer"
            aria-label="Cerrar"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-4 space-y-4">
          <input
            ref={inputRef}
            type="file"
            accept=".png,.json,image/png,application/json"
            multiple
            className="hidden"
            onChange={(event) => {
              if (event.target.files) void addFiles(event.target.files);
              event.target.value = '';
            }}
          />

          <div
            onDragOver={(event) => {
              event.preventDefault();
              setDragActive(true);
            }}
            onDragLeave={() => setDragActive(false)}
            onDrop={(event) => {
              event.preventDefault();
              setDragActive(false);
              if (event.dataTransfer.files?.length) {
                void addFiles(event.dataTransfer.files);
              }
            }}
            className={`rounded-2xl border-2 border-dashed px-4 py-6 text-center transition-colors ${
              dragActive
                ? 'border-[#f43f5e] bg-[#2a1017]'
                : 'border-[#4a2530] bg-[#170e12]'
            }`}
          >
            <div className="mx-auto w-11 h-11 rounded-2xl candy-gradient flex items-center justify-center text-white shadow-[0_6px_18px_rgba(225,29,72,0.35)]">
              {reading ? (
                <Loader2 className="w-5 h-5 animate-spin" />
              ) : (
                <ImageIcon className="w-5 h-5" />
              )}
            </div>
            <p className="mt-3 text-sm font-semibold text-[#f7e9ec]">
              Arrastrá tus PNG o JSON acá
            </p>
            <p className="mt-1 text-[11px] text-[#b39aa1]">
              o elegí uno o varios archivos desde tu dispositivo
            </p>
            <button
              type="button"
              onClick={() => inputRef.current?.click()}
              disabled={reading || importing}
              className="candy-btn candy-btn--primary mt-3 !min-h-[40px] disabled:opacity-50"
            >
              <Upload className="w-4 h-4" />
              Seleccionar archivos
            </button>
          </div>

          {items.length > 0 && (
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-wide text-[#b39aa1]">
                {items.length} archivo{items.length === 1 ? '' : 's'}
              </span>
              <button
                type="button"
                onClick={clearAll}
                disabled={importing}
                className="text-[11px] text-[#fda4af] hover:text-[#fecdd3] disabled:opacity-40 cursor-pointer"
              >
                Quitar todos
              </button>
            </div>
          )}

          {items.length > 0 && (
            <ul className="space-y-2">
              {items.map((item) => (
                <li
                  key={item.id}
                  className="rounded-2xl border border-[#2e1a21] bg-[#170e12] p-3 flex items-start gap-3"
                >
                  <div className="w-14 h-14 shrink-0 rounded-xl overflow-hidden bg-[#241319] border border-[#3a1d26] flex items-center justify-center">
                    {item.previewUrl ? (
                      <img
                        src={item.previewUrl}
                        alt={`Vista previa de ${item.name}`}
                        className="w-full h-full object-cover"
                      />
                    ) : item.kind === 'json' ? (
                      <FileJson className="w-6 h-6 text-[#fda4af]" />
                    ) : (
                      <ImageIcon className="w-6 h-6 text-[#fda4af]" />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-[#f7e9ec] truncate">
                          {item.name}
                        </div>
                        <div className="text-[10px] text-[#9d848b] truncate">
                          {item.kind === 'png' ? 'Tarjeta PNG' : 'Tarjeta JSON'} ·{' '}
                          {item.file.name} ·{' '}
                          {(item.file.size / 1024).toFixed(0)} KB
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => removeItem(item.id)}
                        disabled={importing}
                        className="w-7 h-7 shrink-0 rounded-full flex items-center justify-center text-[#9d848b] hover:text-[#fda4af] hover:bg-[#2a141b] disabled:opacity-40 cursor-pointer"
                        aria-label={`Quitar ${item.name}`}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    {item.description && (
                      <p className="mt-1 text-[11px] text-[#b39aa1] line-clamp-2">
                        {item.description}
                      </p>
                    )}

                    <div className="mt-2 flex items-center gap-2 text-[11px]">
                      {item.status === 'pending' && (
                        <span className="text-[#fda4af]">Listo para importar</span>
                      )}
                      {item.status === 'uploading' && (
                        <span className="inline-flex items-center gap-1.5 text-[#fda4af]">
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          Importando...
                        </span>
                      )}
                      {item.status === 'success' && (
                        <span className="inline-flex items-center gap-1.5 text-emerald-300">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          {item.created
                            ? 'Importado correctamente'
                            : 'Ficha existente actualizada'}
                        </span>
                      )}
                      {item.status === 'error' && (
                        <span className="inline-flex items-start gap-1.5 text-rose-300">
                          <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                          <span>{item.error}</span>
                        </span>
                      )}
                    </div>

                    {item.status === 'uploading' && (
                      <div className="mt-2 h-1.5 rounded-full bg-[#2a141b] overflow-hidden">
                        <div
                          className="h-full candy-gradient transition-all duration-300"
                          style={{ width: `${item.progress}%` }}
                        />
                      </div>
                    )}

                    {item.warnings && item.warnings.length > 0 && (
                      <ul className="mt-1.5 space-y-0.5 text-[10px] text-amber-200/90">
                        {item.warnings.map((warning, index) => (
                          <li key={index}>• {warning}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}

          {summary && (
            <div
              className={`rounded-xl border px-3 py-2.5 text-xs ${
                summary.errors > 0 && summary.ok + summary.updated === 0
                  ? 'border-rose-800/70 bg-rose-950/30 text-rose-200'
                  : 'border-emerald-800/60 bg-emerald-950/25 text-emerald-200'
              }`}
            >
              {summary.ok + summary.updated > 0 &&
                `${summary.ok} importado${summary.ok === 1 ? '' : 's'}${
                  summary.updated > 0
                    ? `, ${summary.updated} actualizado${summary.updated === 1 ? '' : 's'}`
                    : ''
                }.`}
              {summary.errors > 0 &&
                ` ${summary.errors} archivo${summary.errors === 1 ? '' : 's'} con error.`}
            </div>
          )}
        </div>

        <div className="px-4 sm:px-6 py-3 border-t border-[#2e1a21] bg-[#170e12] flex flex-wrap items-center justify-end gap-2">
          {retryCount > 0 && !importing && (
            <button
              type="button"
              onClick={handleRetry}
              className="candy-btn candy-btn--soft !min-h-[40px]"
            >
              Reintentar fallidos ({retryCount})
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            disabled={importing}
            className="candy-btn candy-btn--soft !min-h-[40px] disabled:opacity-40"
          >
            {items.some((item) => item.status === 'success') ? 'Cerrar' : 'Cancelar'}
          </button>
          <button
            type="button"
            onClick={handleImport}
            disabled={pendingCount === 0 || importing || reading}
            className="candy-btn candy-btn--primary !min-h-[40px] disabled:opacity-40"
          >
            {importing ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Upload className="w-4 h-4" />
            )}
            {importing
              ? 'Importando...'
              : pendingCount > 0
                ? `Importar ${pendingCount} personaje${pendingCount === 1 ? '' : 's'}`
                : 'Importar'}
          </button>
        </div>
      </div>
    </div>
  );
}
