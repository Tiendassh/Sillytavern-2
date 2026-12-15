import { useEffect, useState } from 'react';

interface AvatarProps {
  src?: string;
  name: string;
  size?: 'header' | 'msg' | 'sm' | 'md' | 'lg' | 'xl' | 'hero' | '2xl';
  shape?: 'circle' | 'rounded';
  speaking?: boolean;
  online?: boolean;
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
  'from-pink-400 via-fuchsia-500 to-violet-500 text-white',
  'from-rose-400 via-pink-500 to-fuchsia-500 text-white',
  'from-violet-400 via-purple-500 to-fuchsia-500 text-white',
  'from-fuchsia-400 via-pink-500 to-rose-400 text-white',
  'from-purple-400 via-violet-500 to-pink-400 text-white',
  'from-pink-300 via-rose-400 to-violet-400 text-white',
  'from-violet-300 via-fuchsia-400 to-pink-400 text-white',
  'from-rose-300 via-pink-400 to-purple-400 text-white',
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
  online = false,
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
    ? 'border-2 border-pink-400 ring-[3px] ring-pink-300/60 ring-offset-2 ring-offset-white'
    : 'border-2 border-white shadow-[0_2px_10px_rgba(190,110,180,0.18)]';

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
        {online && (
          <span
            aria-hidden="true"
            className="absolute bottom-0 right-0 z-20 h-3 w-3 rounded-full bg-emerald-400 border-2 border-white"
          />
        )}
      </div>
    ) : (
      <div
        className={`relative shrink-0 aspect-square ${radiusClass} ${ringClass} bg-pink-50 overflow-visible ${SIZE_CLASSES[size]} ${className}`}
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
        {online && (
          <span
            aria-hidden="true"
            className="absolute bottom-0 right-0 z-20 h-3 w-3 rounded-full bg-emerald-400 border-2 border-white"
          />
        )}
      </div>
    );

  return content;
}
