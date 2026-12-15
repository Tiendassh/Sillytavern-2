import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Download,
  ImageOff,
  Loader2,
  Play,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import { apiFetch } from '../utils/telegram';

export interface GaleriaItem {
  id: string;
  personajeId: string;
  mensajeId?: string;
  prompt: string;
  promptBase?: string;
  negativePrompt?: string;
  archivo: string;
  url: string;
  width?: number;
  height?: number;
  seed?: number;
  modelo?: string;
  motor?: 'colab' | 'sd-turbo' | string;
  tipo?: 'photo' | 'video';
  poster?: string;
  posterUrl?: string;
  durationSec?: number;
  fps?: number;
  frames?: number;
  trigger?: string;
  etiqueta?: string;
  createdAt: string;
}

interface PhotoGalleryModalProps {
  open: boolean;
  onClose: () => void;
  personajeId: string;
  personajeNombre: string;
  /** Cambia cuando se genera una foto nueva para forzar recarga. */
  refreshKey?: number;
}

function formatFecha(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('es-AR', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function PhotoGalleryModal({
  open,
  onClose,
  personajeId,
  personajeNombre,
  refreshKey = 0,
}: PhotoGalleryModalProps) {
  const [items, setItems] = useState<GaleriaItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!personajeId) return;
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch(
        `/api/galeria?personajeId=${encodeURIComponent(personajeId)}`
      );
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        items?: GaleriaItem[];
        error?: string;
      };
      if (!res.ok || !data.ok) {
        throw new Error(data.error || `No se pudo cargar la galería (${res.status}).`);
      }
      setItems(Array.isArray(data.items) ? data.items : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo cargar la galería.');
    } finally {
      setLoading(false);
    }
  }, [personajeId]);

  useEffect(() => {
    if (!open) {
      setActiveIndex(null);
      return;
    }
    void load();
  }, [open, refreshKey, load]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (activeIndex !== null) setActiveIndex(null);
        else onClose();
      }
      if (activeIndex === null) return;
      if (e.key === 'ArrowLeft') {
        setActiveIndex((i) => (i === null ? i : Math.max(0, i - 1)));
      }
      if (e.key === 'ArrowRight') {
        setActiveIndex((i) => (i === null ? i : Math.min(items.length - 1, i + 1)));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, activeIndex, items.length, onClose]);

  const activeItem = useMemo(
    () => (activeIndex !== null ? items[activeIndex] : null),
    [activeIndex, items]
  );

  const videos = useMemo(
    () => items.filter((it) => it.tipo === 'video').length,
    [items]
  );
  const fotos = items.length - videos;

  const handleDownload = (item: GaleriaItem) => {
    const a = document.createElement('a');
    a.href = item.url;
    a.download = item.archivo?.split('/').pop() || `${item.id}.png`;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  const handleDelete = async (item: GaleriaItem) => {
    if (
      !window.confirm(
        `¿Borrar este ${item.tipo === 'video' ? 'video' : 'contenido'} de la galería? El chat no se modifica.`
      )
    ) {
      return;
    }
    setDeletingId(item.id);
    try {
      const res = await apiFetch(
        `/api/galeria/${encodeURIComponent(item.id)}?borrarArchivo=1`,
        { method: 'DELETE' }
      );
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error || `No se pudo borrar (${res.status}).`);
      }
      setItems((prev) => prev.filter((it) => it.id !== item.id));
      setActiveIndex(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo borrar la foto.');
    } finally {
      setDeletingId(null);
    }
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center bg-[#f7e9ec]/35 backdrop-blur-sm p-0 sm:p-5"
      onClick={onClose}
    >
      <div
        className="candy-sheet w-full sm:max-w-5xl h-[92dvh] sm:h-[88dvh] rounded-t-[28px] sm:rounded-[28px] flex flex-col overflow-hidden bg-white"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={`Galería de ${personajeNombre}`}
      >
      <header className="shrink-0 flex items-center gap-2 px-4 pt-[max(0.9rem,env(safe-area-inset-top))] pb-3 border-b border-[#2e1a21] bg-white">
        <div className="min-w-0 flex-1">
          <h2 className="font-display text-base font-semibold text-slate-100 truncate">
            Galería de {personajeNombre}
          </h2>
          <p className="text-xs text-slate-400">
            {fotos} {fotos === 1 ? 'foto' : 'fotos'}
            {videos > 0 ? ` · ${videos} ${videos === 1 ? 'video' : 'videos'}` : ''}
            {' · '}tocá para ver
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          className="h-11 w-11 flex items-center justify-center rounded-xl border border-slate-700 bg-slate-900/80 text-slate-200 hover:border-violet-400/60 disabled:opacity-50 cursor-pointer"
          aria-label="Actualizar galería"
          title="Actualizar"
        >
          <RefreshCw className={`w-5 h-5 ${loading ? 'animate-spin' : ''}`} />
        </button>
        <button
          type="button"
          onClick={onClose}
          className="h-11 w-11 flex items-center justify-center rounded-xl border border-slate-700 bg-slate-900/80 text-slate-100 hover:border-violet-400/60 cursor-pointer"
          aria-label="Cerrar galería"
          title="Cerrar"
        >
          <X className="w-5 h-5" />
        </button>
      </header>

      <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-3 py-3 pb-[max(1rem,env(safe-area-inset-bottom))] bg-[#120c0f]">
        {error && (
          <div className="mx-1 mb-3 rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-200">
            {error}
          </div>
        )}

        {loading && items.length === 0 ? (
          <div className="h-40 flex items-center justify-center gap-2 text-slate-300 text-sm">
            <Loader2 className="w-4 h-4 animate-spin" />
            Cargando fotos…
          </div>
        ) : items.length === 0 ? (
          <div className="h-full min-h-[240px] flex flex-col items-center justify-center text-center px-6 gap-3">
            <div className="w-16 h-16 rounded-2xl bg-slate-900 border border-slate-700 flex items-center justify-center">
              <ImageOff className="w-7 h-7 text-slate-500" />
            </div>
            <p className="text-sm font-medium text-slate-200">
              Todavía no hay fotos de {personajeNombre}
            </p>
            <p className="text-xs text-slate-400 max-w-[280px]">
              En el chat escribí “Mandame una selfie” o “Mandame un video” (también
              “Send me a selfie / a video”) y aparece acá y en la conversación.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2">
            {items.map((item, idx) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveIndex(idx)}
                className="group relative aspect-[4/5] overflow-hidden rounded-xl border border-white/10 bg-slate-900 cursor-pointer focus:outline-none focus:ring-2 focus:ring-violet-400"
                aria-label={`Abrir ${item.tipo === 'video' ? 'video' : 'foto'}: ${item.etiqueta || 'contenido'}`}
              >
                {item.tipo === 'video' ? (
                  item.posterUrl ? (
                    <img
                      src={item.posterUrl}
                      alt={item.etiqueta || `Video de ${personajeNombre}`}
                      loading="lazy"
                      referrerPolicy="no-referrer"
                      className="absolute inset-0 w-full h-full object-cover transition-transform duration-200 group-hover:scale-105"
                    />
                  ) : (
                    <video
                      src={item.url}
                      muted
                      playsInline
                      preload="metadata"
                      className="absolute inset-0 w-full h-full object-cover"
                    />
                  )
                ) : (
                  <img
                    src={item.url}
                    alt={item.etiqueta || `Foto de ${personajeNombre}`}
                    loading="lazy"
                    referrerPolicy="no-referrer"
                    className="absolute inset-0 w-full h-full object-cover transition-transform duration-200 group-hover:scale-105"
                  />
                )}
                {item.tipo === 'video' && (
                  <span className="absolute top-1.5 right-1.5 flex items-center gap-1 rounded-full bg-black/70 px-1.5 py-0.5 text-[10px] font-medium text-white">
                    <Play className="w-3 h-3 fill-current" />
                    {item.durationSec ? `${item.durationSec.toFixed(1)}s` : 'video'}
                  </span>
                )}
                <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 to-transparent px-2 pt-6 pb-1.5 text-left">
                  <span className="block text-[11px] font-medium text-white truncate">
                    {item.etiqueta || (item.tipo === 'video' ? 'video' : 'foto')}
                  </span>
                  <span className="block text-[10px] text-white/60">
                    {formatFecha(item.createdAt)}
                    {item.motor === 'colab' ? ' · GPU' : ''}
                  </span>
                </span>
              </button>
            ))}
          </div>
        )}
      </div>

      {activeItem && (
        <div
          className="candy-visor fixed inset-0 z-[80] flex flex-col bg-black/95"
          role="dialog"
          aria-modal="true"
          aria-label="Foto ampliada"
          onClick={() => setActiveIndex(null)}
        >
          <div className="shrink-0 flex items-center justify-between gap-2 px-3 pt-[max(0.75rem,env(safe-area-inset-top))] pb-2">
            <div className="min-w-0">
              <div className="text-sm font-semibold text-slate-100 truncate">
                {personajeNombre}
              </div>
              <div className="text-xs text-slate-400">
                {formatFecha(activeItem.createdAt)}
                {activeItem.etiqueta ? ` · ${activeItem.etiqueta}` : ''}
              </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0" onClick={(e) => e.stopPropagation()}>
              <button
                type="button"
                onClick={() => handleDownload(activeItem)}
                className="h-11 w-11 flex items-center justify-center rounded-xl border border-slate-700 bg-slate-900/90 text-slate-100 hover:border-violet-400/60 cursor-pointer"
                aria-label="Descargar foto"
                title="Descargar"
              >
                <Download className="w-5 h-5" />
              </button>
              <button
                type="button"
                onClick={() => void handleDelete(activeItem)}
                disabled={deletingId === activeItem.id}
                className="h-11 w-11 flex items-center justify-center rounded-xl border border-slate-700 bg-slate-900/90 text-red-300 hover:border-red-400/60 disabled:opacity-50 cursor-pointer"
                aria-label="Borrar foto"
                title="Borrar"
              >
                {deletingId === activeItem.id ? (
                  <Loader2 className="w-5 h-5 animate-spin" />
                ) : (
                  <Trash2 className="w-5 h-5" />
                )}
              </button>
              <button
                type="button"
                onClick={() => setActiveIndex(null)}
                className="h-11 w-11 flex items-center justify-center rounded-xl border border-slate-700 bg-slate-900/90 text-slate-100 hover:border-violet-400/60 cursor-pointer"
                aria-label="Cerrar foto"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
          </div>

          <div className="flex-1 min-h-0 flex items-center justify-center p-2 relative">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setActiveIndex((i) => (i === null ? i : Math.max(0, i - 1)));
              }}
              disabled={activeIndex === 0}
              className="absolute left-1.5 z-10 h-11 w-11 flex items-center justify-center rounded-full bg-black/60 border border-white/20 text-white disabled:opacity-25 cursor-pointer"
              aria-label="Foto anterior"
            >
              <ChevronLeft className="w-6 h-6" />
            </button>
            {activeItem.tipo === 'video' ? (
              <video
                key={activeItem.id}
                src={activeItem.url}
                poster={activeItem.posterUrl}
                controls
                autoPlay
                muted
                loop
                playsInline
                preload="metadata"
                className="max-h-full max-w-full h-auto w-auto object-contain rounded-lg bg-black"
                onClick={(e) => e.stopPropagation()}
              />
            ) : (
              <img
                src={activeItem.url}
                alt={activeItem.etiqueta || `Foto de ${personajeNombre}`}
                referrerPolicy="no-referrer"
                className="max-h-full max-w-full object-contain rounded-lg"
                onClick={(e) => e.stopPropagation()}
              />
            )}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setActiveIndex((i) =>
                  i === null ? i : Math.min(items.length - 1, i + 1)
                );
              }}
              disabled={activeIndex === items.length - 1}
              className="absolute right-1.5 z-10 h-11 w-11 flex items-center justify-center rounded-full bg-black/60 border border-white/20 text-white disabled:opacity-25 cursor-pointer"
              aria-label="Foto siguiente"
            >
              <ChevronRight className="w-6 h-6" />
            </button>
          </div>

          <div className="shrink-0 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] text-[11px] text-slate-400 text-center">
            Deslizá o usá las flechas · tocá afuera para cerrar
          </div>
        </div>
      )}
      </div>
    </div>
  );
}
