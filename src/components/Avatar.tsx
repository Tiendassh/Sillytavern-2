import { useEffect, useState } from 'react';

interface AvatarProps {
  src?: string;
  name: string;
  size?: 'header' | 'msg' | 'sm' | 'md' | 'lg' | 'xl' | 'hero' | '2xl';
  shape?: 'circle' | 'rounded';
  speaking?: boolean;
  className?: string;
}

const SIZE_CLASSES: Record<NonNullable<AvatarProps['size']>, string> = {
  header: 'w-8 h-8 text-xs',
  msg: 'w-9 h-9 text-xs',
  sm: 'w-9 h-9 text-xs',
  md: 'w-12 h-12 text-sm',
  lg: 'w-16 h-16 text-lg',
  xl: 'w-24 h-24 text-2xl',
  hero: 'w-[88px] h-[88px] md:w-32 md:h-32 text-2xl md:text-3xl',
  '2xl': 'w-32 h-32 sm:w-36 sm:h-36 text-3xl',
};

const AVATAR_COLOR_PALETTES = [
  'from-violet-700/90 via-violet-900 to-slate-950 text-violet-100',
  'from-rose-700/90 via-rose-950 to-slate-950 text-rose-100',
  'from-emerald-700/90 via-emerald-950 to-slate-950 text-emerald-100',
  'from-indigo-700/90 via-indigo-950 to-slate-950 text-indigo-100',
  'from-violet-700/90 via-violet-950 to-slate-950 text-violet-100',
  'from-cyan-700/90 via-cyan-950 to-slate-950 text-cyan-100',
  'from-violet-700/90 via-violet-950 to-slate-950 text-violet-100',
  'from-teal-700/90 via-teal-950 to-slate-950 text-teal-100',
];

function deriveColorPalette(name: string): string {
  const clean = name.trim().toLowerCase() || 'personaje';
  let hash = 0;
  for (let i = 0; i < clean.length; i += 1) {
    hash = (hash * 31 + clean.charCodeAt(i)) >>> 0;
  }
  return AVATAR_COLOR_PALETTES[hash % AVATAR_COLOR_PALETTES.length];
}

export function Avatar({
  src,
  name,
  size = 'md',
  shape = 'circle',
  speaking = false,
  className = '',
}: AvatarProps) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  const initials =
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase() ?? '')
      .join('') || '?';

  const safeSrc =
    src &&
    (src.startsWith('/') ||
      src.startsWith('https://') ||
      src.startsWith('http://') ||
      src.startsWith('blob:') ||
      src.startsWith('data:image/'))
      ? src
      : '';

  const radiusClass = shape === 'circle' ? 'rounded-full' : 'rounded-xl';
  const paletteClass = deriveColorPalette(name);

  const ringClass = speaking
    ? 'border-2 border-violet-300 ring-[3px] ring-violet-300/75 ring-offset-2 ring-offset-[#0d1117]'
    : 'border-2 border-slate-700/80';

  const content =
    !safeSrc || failed ? (
      <div
        aria-label={name}
        className={`relative shrink-0 aspect-square ${radiusClass} bg-gradient-to-br ${paletteClass} ${ringClass} flex items-center justify-center font-display font-semibold select-none ${SIZE_CLASSES[size]} ${className}`}
      >
        {speaking && (
          <span
            aria-hidden="true"
            className={`pointer-events-none absolute -inset-1 ${radiusClass} border-2 border-violet-300/75 animate-ping`}
          />
        )}
        <span className="relative z-10">{initials}</span>
      </div>
    ) : (
      <div
        className={`relative shrink-0 aspect-square ${radiusClass} ${ringClass} bg-slate-900 overflow-visible ${SIZE_CLASSES[size]} ${className}`}
      >
        {speaking && (
          <span
            aria-hidden="true"
            className={`pointer-events-none absolute -inset-1 ${radiusClass} border-2 border-violet-300/80 animate-pulse`}
          />
        )}
        <img
          src={safeSrc}
          alt={name}
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
          className={`w-full h-full ${radiusClass} object-cover object-[50%_20%] block`}
        />
      </div>
    );

  return content;
}
