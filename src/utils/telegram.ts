export interface TelegramWebAppUser {
  id: number;
  first_name?: string;
  last_name?: string;
  username?: string;
  language_code?: string;
}

export interface TelegramWebApp {
  initData: string;
  initDataUnsafe?: {
    user?: TelegramWebAppUser;
  };
  viewportStableHeight?: number;
  viewportHeight?: number;
  ready: () => void;
  expand: () => void;
  setHeaderColor?: (color: string) => void;
  setBackgroundColor?: (color: string) => void;
  onEvent?: (eventType: string, callback: () => void) => void;
  offEvent?: (eventType: string, callback: () => void) => void;
}

declare global {
  interface Window {
    Telegram?: {
      WebApp?: TelegramWebApp;
    };
  }
}

export function getTelegramWebApp(): TelegramWebApp | null {
  if (typeof window === 'undefined') return null;
  return window.Telegram?.WebApp ?? null;
}

export function getTelegramInitData(): string {
  return getTelegramWebApp()?.initData?.trim() || '';
}

export function getTelegramUser(): TelegramWebAppUser | null {
  return getTelegramWebApp()?.initDataUnsafe?.user ?? null;
}

export function initTelegramMiniApp(): () => void {
  const tg = getTelegramWebApp();
  if (!tg) return () => {};

  try {
    tg.ready();
    tg.expand();
    tg.setHeaderColor?.('#130c0f');
    tg.setBackgroundColor?.('#090607');
  } catch {
    // Ignore unsupported Telegram client methods
  }

  const syncViewportHeight = () => {
    const height = tg.viewportStableHeight || tg.viewportHeight;
    if (typeof height === 'number' && height > 200) {
      document.documentElement.style.setProperty(
        '--tg-viewport-stable-height',
        `${height}px`
      );
    }
  };

  syncViewportHeight();
  tg.onEvent?.('viewportChanged', syncViewportHeight);
  return () => {
    tg.offEvent?.('viewportChanged', syncViewportHeight);
  };
}

export function apiFetch(
  input: RequestInfo | URL,
  init: RequestInit = {}
): Promise<Response> {
  const initData = getTelegramInitData();
  if (!initData) {
    return fetch(input, init);
  }
  const headers = new Headers(init.headers);
  headers.set('X-Telegram-Init-Data', initData);
  return fetch(input, { ...init, headers });
}
