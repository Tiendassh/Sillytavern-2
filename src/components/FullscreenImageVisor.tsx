import { useEffect, useRef, useState } from 'react';
import { X, ZoomIn, ZoomOut, RotateCcw } from 'lucide-react';
import { Avatar } from './Avatar';

interface FullscreenImageVisorProps {
  isOpen: boolean;
  onClose: () => void;
  src?: string;
  title: string;
  subtitle?: string;
  tags?: string[];
  actionLabel?: string;
  onAction?: () => void;
}

export function FullscreenImageVisor({
  isOpen,
  onClose,
  src,
  title,
  subtitle,
  tags,
  actionLabel,
  onAction,
}: FullscreenImageVisorProps) {
  const [zoom, setZoom] = useState(1);
  const [dragY, setDragY] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const dragStartYRef = useRef<number | null>(null);
  const movedDuringPointerRef = useRef(false);

  useEffect(() => {
    if (!isOpen) {
      setZoom(1);
      setDragY(0);
      setIsDragging(false);
      return;
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const safeSrc =
    src &&
    (src.startsWith('/') ||
      src.startsWith('https://') ||
      src.startsWith('http://') ||
      src.startsWith('blob:') ||
      src.startsWith('data:image/'))
      ? src
      : '';

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (zoom > 1) return;
    dragStartYRef.current = e.clientY;
    movedDuringPointerRef.current = false;
    setIsDragging(true);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDragging || dragStartYRef.current === null || zoom > 1) return;
    const delta = e.clientY - dragStartYRef.current;
    if (Math.abs(delta) > 8) {
      movedDuringPointerRef.current = true;
    }
    setDragY(delta);
  };

  const handlePointerUp = () => {
    if (!isDragging) return;
    const finalDelta = dragY;
    dragStartYRef.current = null;
    setIsDragging(false);
    if (Math.abs(finalDelta) > 90) {
      setDragY(0);
      onClose();
    } else {
      setDragY(0);
    }
  };

  const backdropOpacity = Math.max(0.35, 0.94 - Math.min(0.6, Math.abs(dragY) / 360));

  return (
    <div
      className="candy-visor fixed inset-0 z-[80] flex flex-col justify-between select-none touch-none"
      style={{ backgroundColor: `rgba(5, 8, 13, ${backdropOpacity})` }}
      role="dialog"
      aria-modal="true"
      aria-label={`Visor de imagen: ${title}`}
      onClick={() => {
        if (!movedDuringPointerRef.current) {
          onClose();
        }
      }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
    >
      {/* Top Controls */}
      <div
        className="shrink-0 flex items-center justify-between gap-3 px-4 sm:px-6 py-4 z-10"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="min-w-0">
          <div className="font-display text-sm sm:text-base font-semibold text-slate-100 truncate">
            {title}
          </div>
          {subtitle && (
            <div className="text-xs text-slate-400 truncate mt-0.5">{subtitle}</div>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(1, Number((z - 0.5).toFixed(2))))}
            disabled={zoom <= 1}
            className="p-2 rounded-lg bg-slate-900/90 border border-slate-700 text-slate-200 hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
            aria-label="Alejar"
          >
            <ZoomOut className="w-4 h-4" />
          </button>
          <span className="text-xs font-mono-tabular text-slate-300 min-w-[42px] text-center">
            {zoom.toFixed(1)}x
          </span>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(3, Number((z + 0.5).toFixed(2))))}
            disabled={zoom >= 3}
            className="p-2 rounded-lg bg-slate-900/90 border border-slate-700 text-slate-200 hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
            aria-label="Acercar"
          >
            <ZoomIn className="w-4 h-4" />
          </button>
          {zoom !== 1 && (
            <button
              type="button"
              onClick={() => setZoom(1)}
              className="p-2 rounded-lg bg-slate-900/90 border border-slate-700 text-slate-200 hover:bg-slate-800 cursor-pointer"
              aria-label="Restablecer zoom"
            >
              <RotateCcw className="w-4 h-4" />
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-lg bg-slate-900/90 border border-slate-700 text-slate-100 hover:bg-slate-800 cursor-pointer"
            aria-label="Cerrar visor"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Image Stage */}
      <div
        className="flex-1 min-h-0 flex items-center justify-center p-4 overflow-hidden"
        style={{
          transform: `translateY(${dragY}px)`,
          transition: isDragging ? 'none' : 'transform 180ms ease-out',
        }}
      >
        <div
          onClick={(e) => e.stopPropagation()}
          onDoubleClick={(e) => {
            e.stopPropagation();
            setZoom((z) => (z > 1 ? 1 : 2));
          }}
          onWheel={(e) => {
            e.preventDefault();
            const delta = e.deltaY < 0 ? 0.25 : -0.25;
            setZoom((z) =>
              Math.min(3, Math.max(1, Number((z + delta).toFixed(2))))
            );
          }}
          className="max-h-full max-w-full flex items-center justify-center transition-transform duration-150 ease-out"
          style={{ transform: `scale(${zoom})` }}
        >
          {safeSrc ? (
            <img
              src={safeSrc}
              alt={title}
              referrerPolicy="no-referrer"
              draggable={false}
              className="max-h-[78dvh] max-w-[92vw] w-auto h-auto rounded-2xl border-2 border-slate-700/80 shadow-2xl object-contain"
            />
          ) : (
            <Avatar
              name={title}
              size="2xl"
              className="!w-56 !h-56 sm:!w-72 sm:!h-72 text-6xl"
            />
          )}
        </div>
      </div>

      {/* Footer Info & Actions */}
      <div
        className="shrink-0 flex flex-wrap items-center justify-between gap-3 px-4 sm:px-6 py-4 z-10"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
          <span>Tocá afuera, deslizá verticalmente o presioná Esc para cerrar</span>
          {tags && tags.length > 0 && (
            <span className="font-mono-tabular text-slate-300">
              · {tags.join(' · ')}
            </span>
          )}
        </div>

        {actionLabel && onAction && (
          <button
            type="button"
            onClick={() => {
              onClose();
              onAction();
            }}
            className="px-4 py-2 text-xs font-semibold rounded-lg bg-violet-400 text-slate-950 hover:bg-violet-300 cursor-pointer"
          >
            {actionLabel}
          </button>
        )}
      </div>
    </div>
  );
}
