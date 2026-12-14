import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Edit3,
  Globe,
  Images,
  Loader2,
  Maximize2,
  Menu,
  Mic,
  MicOff,
  Pause,
  Play,
  Plus,
  RotateCcw,
  RefreshCw,
  Send,
  Settings,
  Sliders,
  Sparkles,
  Square,
  Trash2,
  User,
  Users,
  Video,
  Volume2,
  VolumeX,
  Wand2,
  X,
} from 'lucide-react';
import type {
  AutodetectChatResponse,
  CharacterCard,
  ChatMessage,
  ChatModelConfig,
  TtsConfig,
  UserPersona,
  WorldInfo,
} from '../types/tavern';
import { Avatar } from './Avatar';
import { FullscreenImageVisor } from './FullscreenImageVisor';
import {
  applyTavernMacros,
  parseRoleplaySegments,
  type TtsSynthesisResult,
} from '../utils/tavernHelpers';
import { stripEstadoForDisplay } from '../utils/roleplayCore';
import { apiFetch } from '../utils/telegram';

interface BrowserSpeechRecognition {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

interface ChatViewProps {
  character: CharacterCard;
  characters: CharacterCard[];
  linkedWorld?: WorldInfo;
  userPersona: UserPersona;
  messages: ChatMessage[];
  chatConfig: ChatModelConfig;
  ttsConfig: TtsConfig;
  isGenerating: boolean;
  /** Viene de GET /api/media/status (available). Si es false, no se muestran foto/video/avatar. */
  mediaAvailable?: boolean;
  generatingPhoto?: boolean;
  onGeneratePhoto?: () => void;
  onOpenGallery?: () => void;
  generatingVideo?: boolean;
  onGenerateVideo?: () => void;
  generatingAvatarVideo?: boolean;
  onGenerateAvatarVideo?: () => void;
  mediaJobLabel?: string | null;
  mediaJobElapsed?: number;
  activePromptProfileName?: string | null;
  chatError?: string | null;
  onClearChatError?: () => void;
  autodetectingModel?: boolean;
  onAutodetectModel?: () => Promise<AutodetectChatResponse>;
  onSendMessage: (text: string) => void;
  onContinue: () => void;
  onStopGeneration: () => void;
  onRegenerateMessage: (messageId: string) => void;
  onSwipeMessage: (messageId: string, direction: -1 | 1) => void;
  onEditMessage: (messageId: string, nextText: string) => void;
  onDeleteMessage: (messageId: string) => void;
  onResetChat: () => void;
  onToggleAutoPlay: () => void;
  onSelectCharacter: (charId: string) => void;
  onCreateCharacter: () => void;
  onNavigateTab: (tab: 'characters' | 'worlds' | 'settings') => void;
  onOpenConfigModal: (tab: 'models' | 'profile') => void;
  onGoToCharacterEdit: () => void;
  onOpenChatSettings: () => void;
  audioState: {
    activeMessageId: string | null;
    loadingMessageId: string | null;
    isPlaying: boolean;
    currentTime: number;
    duration: number;
    error: string | null;
    warning: string | null;
    cachedAudio: Record<string, TtsSynthesisResult>;
  };
  onPlayMessageAudio: (messageId: string, text: string) => void;
  onTogglePauseAudio: () => void;
  onStopAudio: () => void;
  onSeekAudio: (time: number) => void;
  onClearAudioError: () => void;
  visorOpen?: boolean;
  onOpenAvatarVisor?: () => void;
  onCloseAvatarVisor?: () => void;
}

function formatBroadcastClock(totalSec: number): string {
  const safe = Math.max(0, Math.floor(totalSec));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hrs > 0) {
    return `${hrs}:${mins.toString().padStart(2, '0')}:${secs
      .toString()
      .padStart(2, '0')}`;
  }
  return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
}

export function ChatView({
  character,
  characters,
  linkedWorld,
  userPersona,
  messages,
  chatConfig,
  ttsConfig,
  isGenerating,
  mediaAvailable = false,
  generatingPhoto = false,
  onGeneratePhoto,
  onOpenGallery,
  generatingVideo = false,
  onGenerateVideo,
  generatingAvatarVideo = false,
  onGenerateAvatarVideo,
  mediaJobLabel = null,
  mediaJobElapsed = 0,
  activePromptProfileName = null,
  chatError,
  onClearChatError,
  autodetectingModel = false,
  onAutodetectModel,
  onSendMessage,
  onContinue,
  onStopGeneration,
  onRegenerateMessage,
  onEditMessage,
  onDeleteMessage,
  onResetChat,
  onToggleAutoPlay,
  onSelectCharacter,
  onCreateCharacter,
  onNavigateTab,
  onOpenConfigModal,
  onGoToCharacterEdit,
  onOpenChatSettings,
  audioState,
  onPlayMessageAudio,
  onTogglePauseAudio,
  onStopAudio,
  onClearAudioError,
  visorOpen,
  onOpenAvatarVisor,
  onCloseAvatarVisor,
}: ChatViewProps) {
  const [input, setInput] = useState('');
  const [menuOpen, setMenuOpen] = useState(false);
  const [immersed, setImmersed] = useState(false);
  const [subtitleExpanded, setSubtitleExpanded] = useState(false);
  const [liveSeconds, setLiveSeconds] = useState(0);
  const [isListening, setIsListening] = useState(false);
  const [micHint, setMicHint] = useState<string | null>(null);
  const [autodetectBanner, setAutodetectBanner] = useState<string | null>(null);
  const [editingLast, setEditingLast] = useState(false);
  const [editDraft, setEditDraft] = useState('');
  const [internalPortraitVisorOpen, setInternalPortraitVisorOpen] = useState(false);
  const [suggestions, setSuggestions] = useState<
    Array<{ id: string; text: string; kind: "text" | "photo" }>
  >([]);
  const [suggestLoading, setSuggestLoading] = useState(false);
  const suggestionsCacheRef = useRef<
    Map<string, Array<{ id: string; text: string; kind: "text" | "photo" }>>
  >(new Map());
  const suggestAbortRef = useRef<AbortController | null>(null);
  const suggestDebounceRef = useRef<number | null>(null);

  // Mobile keyboard handling via visualViewport
  const [mobileViewport, setMobileViewport] = useState<{
    height: number | null;
    offsetTop: number;
  }>({ height: null, offsetTop: 0 });

  // Capa 0: preloaded image state so scene transitions never flicker
  const latestScenePhotoUrl = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const m = messages[i];
      if (m.type === 'photo' && m.photo?.url) {
        return m.photo.url;
      }
    }
    return '';
  }, [messages]);

  // Ultimo video generado: se muestra como tarjeta flotante sobre la escena.
  const latestVideo = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const m = messages[i];
      if (m.type === 'video' && m.video?.url) return m.video;
    }
    return null;
  }, [messages]);

  const targetSceneSrc = latestScenePhotoUrl || character.avatar || '';
  const [activeSceneSrc, setActiveSceneSrc] = useState<string>(targetSceneSrc);
  const [previousSceneSrc, setPreviousSceneSrc] = useState<string>('');
  const [sceneFadingIn, setSceneFadingIn] = useState(false);
  const [sceneImageFailed, setSceneImageFailed] = useState(false);

  const subtitleScrollRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const immerseTimerRef = useRef<number | null>(null);
  const autoCollapseTimerRef = useRef<number | null>(null);
  const speechRecRef = useRef<BrowserSpeechRecognition | null>(null);

  const isPortraitVisorOpen =
    typeof visorOpen === 'boolean' ? visorOpen : internalPortraitVisorOpen;

  const openPortraitVisor = () => {
    if (onOpenAvatarVisor) onOpenAvatarVisor();
    else setInternalPortraitVisorOpen(true);
  };

  const closePortraitVisor = () => {
    if (onCloseAvatarVisor) onCloseAvatarVisor();
    else setInternalPortraitVisorOpen(false);
  };

  // Preload next scene photo completely before switching active image
  useEffect(() => {
    setSceneImageFailed(false);
    if (!targetSceneSrc) {
      setActiveSceneSrc('');
      setPreviousSceneSrc('');
      return;
    }
    if (targetSceneSrc === activeSceneSrc) return;

    let cancelled = false;
    const preloader = new Image();
    preloader.referrerPolicy = 'no-referrer';
    preloader.src = targetSceneSrc;

    const commitSwap = () => {
      if (cancelled) return;
      setPreviousSceneSrc(activeSceneSrc);
      setActiveSceneSrc(targetSceneSrc);
      setSceneFadingIn(true);
      window.setTimeout(() => {
        if (!cancelled) {
          setSceneFadingIn(false);
          setPreviousSceneSrc('');
        }
      }, 450);
    };

    preloader.onload = () => {
      if (typeof preloader.decode === 'function') {
        preloader.decode().then(commitSwap, commitSwap);
      } else {
        commitSwap();
      }
    };
    preloader.onerror = () => {
      if (!cancelled && !activeSceneSrc) {
        setSceneImageFailed(true);
      }
    };

    return () => {
      cancelled = true;
    };
  }, [targetSceneSrc, activeSceneSrc]);

  // Decorative "EN VIVO" elapsed timer
  useEffect(() => {
    setLiveSeconds(0);
    const id = window.setInterval(() => {
      setLiveSeconds((s) => s + 1);
    }, 1000);
    return () => window.clearInterval(id);
  }, [character.id]);

  // visualViewport keyboard awareness on mobile so input never disappears under keyboard
  useEffect(() => {
    const syncViewport = () => {
      if (typeof window === 'undefined') return;
      if (window.innerWidth >= 640) {
        setMobileViewport({ height: null, offsetTop: 0 });
        return;
      }
      const vv = window.visualViewport;
      if (vv) {
        setMobileViewport({
          height: Math.round(vv.height),
          offsetTop: Math.round(vv.offsetTop),
        });
      } else {
        setMobileViewport({ height: null, offsetTop: 0 });
      }
    };

    syncViewport();
    window.addEventListener('resize', syncViewport);
    window.visualViewport?.addEventListener('resize', syncViewport);
    window.visualViewport?.addEventListener('scroll', syncViewport);
    return () => {
      window.removeEventListener('resize', syncViewport);
      window.visualViewport?.removeEventListener('resize', syncViewport);
      window.visualViewport?.removeEventListener('scroll', syncViewport);
    };
  }, []);

  // Immersion mode: tap on photo hides all UI; 3 seconds of inactivity restores it
  const clearImmerseTimer = useCallback(() => {
    if (immerseTimerRef.current !== null) {
      window.clearTimeout(immerseTimerRef.current);
      immerseTimerRef.current = null;
    }
  }, []);

  const scheduleImmerseRestore = useCallback(() => {
    clearImmerseTimer();
    immerseTimerRef.current = window.setTimeout(() => {
      setImmersed(false);
    }, 3000);
  }, [clearImmerseTimer]);

  useEffect(() => {
    if (!immersed) {
      clearImmerseTimer();
      return;
    }
    scheduleImmerseRestore();
    const handleActivity = () => {
      scheduleImmerseRestore();
    };
    window.addEventListener('pointermove', handleActivity, { passive: true });
    window.addEventListener('keydown', handleActivity);
    window.addEventListener('touchstart', handleActivity, { passive: true });
    return () => {
      clearImmerseTimer();
      window.removeEventListener('pointermove', handleActivity);
      window.removeEventListener('keydown', handleActivity);
      window.removeEventListener('touchstart', handleActivity);
    };
  }, [immersed, clearImmerseTimer, scheduleImmerseRestore]);

  // Subtitle auto-collapse 4 seconds after each message
  const lastMsgSignature = useMemo(() => {
    const last = messages[messages.length - 1];
    if (!last) return 'empty';
    return `${last.id}:${last.swipeIndex}:${(last.swipes[last.swipeIndex] || '').length}:${isGenerating ? 1 : 0}`;
  }, [messages, isGenerating]);

  useEffect(() => {
    if (autoCollapseTimerRef.current !== null) {
      window.clearTimeout(autoCollapseTimerRef.current);
    }
    autoCollapseTimerRef.current = window.setTimeout(() => {
      setSubtitleExpanded(false);
    }, 4000);
    return () => {
      if (autoCollapseTimerRef.current !== null) {
        window.clearTimeout(autoCollapseTimerRef.current);
      }
    };
  }, [lastMsgSignature]);

  // Keep subtitle stream pinned to the bottom (showing last 2 lines when collapsed)
  useEffect(() => {
    const el = subtitleScrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [lastMsgSignature, subtitleExpanded, isGenerating]);

  const handleToggleImmerse = () => {
    if (menuOpen) {
      setMenuOpen(false);
      return;
    }
    setImmersed((prev) => !prev);
  };

  const handleSubmit = () => {
    const trimmed = input.trim();
    if (!trimmed || isGenerating) return;
    onSendMessage(trimmed);
    setInput('');
  };

  const handleToggleMic = () => {
    setMicHint(null);
    if (isListening && speechRecRef.current) {
      speechRecRef.current.stop();
      setIsListening(false);
      return;
    }

    const SpeechCtor =
      (window as unknown as {
        SpeechRecognition?: new () => BrowserSpeechRecognition;
        webkitSpeechRecognition?: new () => BrowserSpeechRecognition;
      }).SpeechRecognition ||
      (window as unknown as {
        webkitSpeechRecognition?: new () => BrowserSpeechRecognition;
      }).webkitSpeechRecognition;

    if (!SpeechCtor) {
      setMicHint('Dictado por voz no disponible en este navegador');
      inputRef.current?.focus();
      window.setTimeout(() => setMicHint(null), 2600);
      return;
    }

    try {
      const rec = new SpeechCtor();
      rec.lang = 'es-AR';
      rec.interimResults = true;
      rec.continuous = false;
      const prefix = input.trim() ? `${input.trim()} ` : '';
      rec.onresult = (evt) => {
        let spoken = '';
        for (let i = 0; i < evt.results.length; i += 1) {
          spoken += evt.results[i][0]?.transcript || '';
        }
        setInput(`${prefix}${spoken}`.trimStart());
      };
      rec.onerror = () => {
        setIsListening(false);
      };
      rec.onend = () => {
        setIsListening(false);
        inputRef.current?.focus();
      };
      speechRecRef.current = rec;
      setIsListening(true);
      rec.start();
    } catch {
      setIsListening(false);
      inputRef.current?.focus();
    }
  };

  // Visible clean subtitle entries
  const subtitleEntries = useMemo(() => {
    return messages
      .map((msg) => {
        if (msg.photoPending) {
          const label = stripEstadoForDisplay(msg.swipes[msg.swipeIndex] ?? "").trim();
          return {
            id: msg.id,
            role: msg.role,
            text: label || "Generando foto…",
            isEmptyPending: false,
            isPhotoPending: true,
          };
        }
        if (msg.type === 'photo' && msg.photo) {
          const cap = stripEstadoForDisplay(
            applyTavernMacros(msg.photo.caption || '', character.name, userPersona.name)
          ).trim();
          return {
            id: msg.id,
            role: msg.role,
            text: cap || '[Nueva foto enviada]',
            isEmptyPending: false,
            isPhotoPending: false,
          };
        }
        if (msg.type === 'video' && msg.video) {
          const cap = stripEstadoForDisplay(
            applyTavernMacros(msg.video.caption || '', character.name, userPersona.name)
          ).trim();
          return {
            id: msg.id,
            role: msg.role,
            text: cap || '[Nuevo video enviado]',
            isEmptyPending: false,
            isPhotoPending: false,
          };
        }
        const raw = msg.swipes[msg.swipeIndex] ?? '';
        const clean = stripEstadoForDisplay(
          applyTavernMacros(raw, character.name, userPersona.name)
        ).trim();
        return {
          id: msg.id,
          role: msg.role,
          text: clean,
          isEmptyPending: msg.role === 'assistant' && !clean,
          isPhotoPending: false,
        };
      })
      .filter((item) => item.text.length > 0 || item.isEmptyPending);
  }, [messages, character.name, userPersona.name]);

  const lastAssistantMsg = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (
        messages[i].role === 'assistant' &&
        messages[i].type !== 'photo' &&
        messages[i].type !== 'video'
      ) {
        return messages[i];
      }
    }
    return null;
  }, [messages]);

  const lastMessage = messages[messages.length - 1] ?? null;

  const isSpeaking = Boolean(audioState.isPlaying && audioState.activeMessageId);
  const activeAudioCacheKey = lastAssistantMsg
    ? `${lastAssistantMsg.id}:${lastAssistantMsg.swipeIndex}`
    : null;
  const lastAssistantCleanText = lastAssistantMsg
    ? stripEstadoForDisplay(
        applyTavernMacros(
          lastAssistantMsg.swipes[lastAssistantMsg.swipeIndex] ?? '',
          character.name,
          userPersona.name
        )
      ).trim()
    : '';

  const suggestCacheKey = lastAssistantMsg
    ? `${character.id}:${lastAssistantMsg.id}:${lastAssistantMsg.swipeIndex}`
    : "";

  const requestSuggestions = useCallback(
    async (opts?: { force?: boolean }) => {
      if (!lastAssistantMsg || !lastAssistantCleanText.trim()) {
        setSuggestions([]);
        return;
      }
      const key = `${character.id}:${lastAssistantMsg.id}:${lastAssistantMsg.swipeIndex}`;
      if (!opts?.force) {
        const cacheHit = suggestionsCacheRef.current.get(key);
        if (cacheHit) {
          setSuggestions(cacheHit);
          return;
        }
      }
      suggestAbortRef.current?.abort();
      const controller = new AbortController();
      suggestAbortRef.current = controller;
      setSuggestLoading(true);
      try {
        const recent = messages.slice(-4).map((m) => ({
          role: m.role,
          content:
            m.type === "photo" || m.type === "video"
              ? ""
              : (m.swipes[m.swipeIndex] ?? "").replace(/<estado>[\s\S]*?<\/estado>/gi, "").slice(-600),
        }));
        const res = await apiFetch("/api/suggest", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            personajeId: character.id,
            chatId: character.id,
            personajeNombre: character.name,
            userName: userPersona.name,
            ultimosMensajes: recent,
            count: 3,
          }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          sugerencias?: string[];
          suggestions?: Array<{ id?: string; text?: string; kind?: string }>;
        };
        const rawItems = Array.isArray(data.suggestions) && data.suggestions.length > 0
          ? data.suggestions.map((it, idx) => ({
              id: it.id || `s${idx + 1}`,
              text: String(it.text || "").trim(),
              kind: it.kind === "photo" ? ("photo" as const) : ("text" as const),
            }))
          : (Array.isArray(data.sugerencias) ? data.sugerencias : []).map((text, idx) => ({
              id: `s${idx + 1}`,
              text: String(text || "").trim(),
              kind: "text" as const,
            }));
        const clean = rawItems.filter((it) => it.text.length > 0).slice(0, 3);
        if (clean.length > 0) {
          suggestionsCacheRef.current.set(key, clean);
          setSuggestions(clean);
        }
      } catch {
        // Fallback silencioso: sin chips si la red o Ollama fallan.
      } finally {
        if (suggestAbortRef.current === controller) {
          setSuggestLoading(false);
        }
      }
    },
    [character.id, character.name, lastAssistantCleanText, lastAssistantMsg, messages, userPersona.name]
  );

  // Limpia los chips al cambiar de mensaje del personaje.
  useEffect(() => {
    setSuggestions(suggestCacheKey ? suggestionsCacheRef.current.get(suggestCacheKey) || [] : []);
  }, [suggestCacheKey]);

  const scheduleSuggestions = useCallback(() => {
    if (suggestDebounceRef.current) window.clearTimeout(suggestDebounceRef.current);
    suggestDebounceRef.current = window.setTimeout(() => {
      void requestSuggestions();
    }, 550);
  }, [requestSuggestions]);

  useEffect(() => {
    return () => {
      if (suggestDebounceRef.current) window.clearTimeout(suggestDebounceRef.current);
      suggestAbortRef.current?.abort();
    };
  }, []);

  const statusDotClass = chatError || audioState.error
    ? 'bg-red-400'
    : isGenerating || isSpeaking
      ? 'bg-violet-300 animate-pulse'
      : 'bg-emerald-400';

  const showTypingDots =
    isGenerating &&
    (subtitleEntries.length === 0 ||
      subtitleEntries[subtitleEntries.length - 1]?.isEmptyPending);

  const mobileFrameStyle =
    mobileViewport.height !== null
      ? {
          height: `${mobileViewport.height}px`,
          transform:
            mobileViewport.offsetTop > 0
              ? `translateY(${mobileViewport.offsetTop}px)`
              : undefined,
        }
      : undefined;

  return (
    <div
      style={mobileFrameStyle}
      className="relative w-full h-[100dvh] bg-black overflow-hidden sm:flex sm:items-center sm:justify-center select-none"
    >
      {/* Desktop backdrop: blurred copy of active photo + pure black surround */}
      {activeSceneSrc && !sceneImageFailed && (
        <img
          src={activeSceneSrc}
          alt=""
          aria-hidden="true"
          referrerPolicy="no-referrer"
          className="hidden sm:block absolute inset-0 w-full h-full object-cover object-[50%_25%] scale-110 blur-[44px] opacity-40 pointer-events-none"
        />
      )}
      <div
        aria-hidden="true"
        className="hidden sm:block absolute inset-0 bg-black/55 pointer-events-none"
      />

      {/* Broadcast Stage: full mobile 100dvh, centered 480px 9:16 frame on desktop */}
      <div className="relative w-full h-full sm:w-[480px] sm:max-w-[calc(100dvh*9/16)] sm:h-auto sm:aspect-[9/16] sm:max-h-[100dvh] bg-[#0a0a0c] overflow-hidden sm:shadow-[0_0_90px_rgba(0,0,0,0.95)] sm:border sm:border-white/10">
        {/* CAPA 0: Full-bleed character/scene photo, 50% 25%, 40s Ken Burns drift, click = immersion */}
        <div
          role="button"
          tabIndex={0}
          aria-label="Alternar modo inmersión"
          onClick={handleToggleImmerse}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              handleToggleImmerse();
            }
          }}
          className="absolute inset-0 z-0 overflow-hidden bg-[#0a0a0c] cursor-pointer focus:outline-none"
        >
          {previousSceneSrc && (
            <img
              src={previousSceneSrc}
              alt=""
              aria-hidden="true"
              referrerPolicy="no-referrer"
              className="absolute inset-0 w-full h-full object-cover object-[50%_25%] animate-ken-burns pointer-events-none"
            />
          )}

          {activeSceneSrc && !sceneImageFailed ? (
            <img
              src={activeSceneSrc}
              alt={character.name}
              referrerPolicy="no-referrer"
              onError={() => setSceneImageFailed(true)}
              className={`absolute inset-0 w-full h-full object-cover object-[50%_25%] animate-ken-burns pointer-events-none transition-opacity duration-500 ${
                sceneFadingIn ? 'opacity-90' : 'opacity-100'
              }`}
            />
          ) : (
            <div className="absolute inset-0 bg-[radial-gradient(circle_at_50%_25%,rgba(167,139,250,0.22),rgba(10,10,12,0.98)_65%)]" />
          )}
        </div>

        {/* CAPA 1: Top & bottom scrim gradient (black 70% edges -> transparent center) */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-10"
          style={{
            background:
              'linear-gradient(to bottom, rgba(0,0,0,0.70) 0%, rgba(0,0,0,0) 28%, rgba(0,0,0,0) 62%, rgba(0,0,0,0.70) 100%)',
          }}
        />

        {/* Tarjeta de video generado (AnimateDiff): flota sobre la escena */}
        {latestVideo && !immersed && (
          <div className="absolute right-3 bottom-[172px] z-20 w-[124px] rounded-lg overflow-hidden border border-violet-400/50 bg-black/80 shadow-[0_8px_24px_rgba(0,0,0,0.55)]">
            <video
              key={latestVideo.media_id}
              src={latestVideo.url}
              controls
              muted
              loop
              playsInline
              preload="metadata"
              className="w-full h-auto block bg-black"
            />
          </div>
        )}

        {/* CAPA 2: 44 px translucent blurred top bar + small "EN VIVO" & timer below top-left */}
        <div
          className={`absolute top-0 inset-x-0 z-20 pt-[env(safe-area-inset-top)] transition-opacity duration-300 ${
            immersed ? 'opacity-0 pointer-events-none' : 'opacity-100'
          }`}
          onClick={(e) => e.stopPropagation()}
        >
          <header className="h-[44px] px-3 flex items-center justify-between gap-2.5 bg-[#0a0a0c]/50 backdrop-blur-md border-b border-white/10">
            <div className="flex items-center gap-2.5 min-w-0">
              <Avatar
                src={character.avatar}
                name={character.name}
                size="header"
                shape="circle"
                speaking={isSpeaking}
              />
              <span className="font-display text-sm font-semibold text-[#f2f2f2] truncate">
                {character.name}
              </span>
              {activePromptProfileName && (
                <span
                  className="hidden sm:inline-flex items-center max-w-[140px] truncate rounded-full border border-violet-400/40 bg-violet-400/10 px-2 py-0.5 text-[10px] font-medium text-violet-200"
                  title={`Perfil de rol activo: ${activePromptProfileName}`}
                >
                  Perfil: {activePromptProfileName}
                </span>
              )}
              <span
                aria-label="Estado de transmisión"
                className={`w-2 h-2 rounded-full shrink-0 ${statusDotClass}`}
              />
            </div>

            <div className="flex items-center gap-1 shrink-0">
              {onOpenGallery && (
                <button
                  type="button"
                  onClick={onOpenGallery}
                  className="w-9 h-9 flex items-center justify-center rounded-lg text-[#f2f2f2] hover:text-violet-300 hover:bg-white/10 transition-colors cursor-pointer shrink-0"
                  aria-label="Abrir galería de fotos"
                  title="Galería de fotos"
                >
                  <Images className="w-4 h-4" />
                </button>
              )}
              {mediaAvailable && onGeneratePhoto && (
                <button
                  type="button"
                  onClick={onGeneratePhoto}
                  disabled={generatingPhoto}
                  className="w-9 h-9 flex items-center justify-center rounded-lg text-[#f2f2f2] hover:text-violet-300 hover:bg-white/10 disabled:opacity-50 transition-colors cursor-pointer shrink-0"
                  aria-label="Mandame una foto"
                  title="Mandame una foto"
                >
                  {generatingPhoto ? (
                    <Loader2 className="w-4 h-4 animate-spin text-violet-300" />
                  ) : (
                    <Wand2 className="w-4 h-4" />
                  )}
                </button>
              )}
              {mediaAvailable && onGenerateVideo && (
                <button
                  type="button"
                  onClick={onGenerateVideo}
                  disabled={generatingVideo || Boolean(mediaJobLabel)}
                  className="w-9 h-9 flex items-center justify-center rounded-lg text-[#f2f2f2] hover:text-violet-300 hover:bg-white/10 disabled:opacity-50 transition-colors cursor-pointer shrink-0"
                  aria-label="Grabame un video"
                  title="Grabame un video"
                >
                  {generatingVideo ? (
                    <Loader2 className="w-4 h-4 animate-spin text-violet-300" />
                  ) : (
                    <Video className="w-4 h-4" />
                  )}
                </button>
              )}
              {mediaAvailable && onGenerateAvatarVideo && (
                <button
                  type="button"
                  onClick={onGenerateAvatarVideo}
                  disabled={generatingAvatarVideo || Boolean(mediaJobLabel)}
                  className="w-9 h-9 flex items-center justify-center rounded-lg text-[#f2f2f2] hover:text-violet-300 hover:bg-white/10 disabled:opacity-50 transition-colors cursor-pointer shrink-0"
                  aria-label="Generar avatar en video"
                  title="Generar avatar en video"
                >
                  {generatingAvatarVideo ? (
                    <Loader2 className="w-4 h-4 animate-spin text-violet-300" />
                  ) : (
                    <User className="w-4 h-4" />
                  )}
                </button>
              )}
              {lastAssistantMsg && activeAudioCacheKey && lastAssistantCleanText && (
                <button
                  type="button"
                  onClick={() => {
                    if (audioState.activeMessageId === activeAudioCacheKey) {
                      onTogglePauseAudio();
                    } else {
                      onPlayMessageAudio(activeAudioCacheKey, lastAssistantCleanText);
                    }
                  }}
                  disabled={audioState.loadingMessageId === activeAudioCacheKey}
                  className={`w-9 h-9 flex items-center justify-center rounded-lg transition-colors cursor-pointer shrink-0 ${
                    isSpeaking
                      ? 'bg-violet-400 text-[#0a0a0c]'
                      : audioState.warning || audioState.error
                        ? 'bg-violet-400/20 text-violet-200 border border-violet-400/50 animate-pulse'
                        : 'text-[#f2f2f2] hover:text-violet-300 hover:bg-white/10'
                  }`}
                  aria-label={isSpeaking ? 'Pausar voz' : 'Escuchar último mensaje'}
                  title={isSpeaking ? 'Pausar voz' : 'Escuchar último mensaje'}
                >
                  {audioState.loadingMessageId === activeAudioCacheKey ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : isSpeaking ? (
                    <Pause className="w-4 h-4" />
                  ) : (
                    <Volume2 className="w-4 h-4" />
                  )}
                </button>
              )}

              <button
                type="button"
                onClick={() => setMenuOpen(true)}
                className="w-10 h-10 -mr-1.5 flex items-center justify-center rounded-lg text-[#f2f2f2] hover:text-violet-300 hover:bg-white/10 transition-colors cursor-pointer shrink-0"
                aria-label="Abrir menú"
              >
                <Menu className="w-5 h-5" />
              </button>
            </div>
          </header>

          {/* Small decorative EN VIVO badge & timer top-left */}
          <div className="pointer-events-none px-3 pt-2 flex items-center gap-2 text-[11px] font-mono-tabular text-[#f2f2f2]/90">
            <span className="inline-flex items-center gap-1.5 px-1.5 py-0.5 rounded bg-black/55 backdrop-blur-sm border border-white/10 tracking-wide">
              <span className="w-1.5 h-1.5 rounded-full bg-violet-300" />
              <span className="font-semibold text-[#f2f2f2]">EN VIVO</span>
            </span>
            <span className="px-1.5 py-0.5 rounded bg-black/45 backdrop-blur-sm text-[#f2f2f2]/85">
              {formatBroadcastClock(liveSeconds)}
            </span>
          </div>
        </div>

        {/* CAPA 3 & CAPA 4 anchored at bottom */}
        <div
          className={`absolute bottom-0 inset-x-0 z-30 px-3 pb-[max(0.6rem,env(safe-area-inset-bottom))] transition-opacity duration-300 ${
            immersed ? 'opacity-0 pointer-events-none' : 'opacity-100'
          }`}
          onClick={(e) => e.stopPropagation()}
        >
          {/* CAPA 3: Frosted-glass subtitle zone (12vh collapsed / 30vh expanded, 2 visible lines when collapsed) */}
          <div
            onClick={() => setSubtitleExpanded((prev) => !prev)}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                setSubtitleExpanded((prev) => !prev);
              }
            }}
            aria-label={
              subtitleExpanded ? 'Contraer subtítulos' : 'Expandir subtítulos'
            }
            className={`mb-2 rounded-xl bg-[#0a0a0c]/50 backdrop-blur-md border border-white/10 px-3.5 py-2 transition-[max-height] duration-300 ease-out cursor-pointer overflow-hidden ${
              subtitleExpanded ? 'max-h-[30vh]' : 'max-h-[12vh]'
            }`}
          >
            <div
              ref={subtitleScrollRef}
              className={
                subtitleExpanded
                  ? 'max-h-[calc(30vh-16px)] overflow-y-auto space-y-2 pr-1'
                  : 'h-[42px] overflow-y-auto space-y-1.5 pr-1'
              }
            >
              {subtitleEntries.length === 0 && !showTypingDots ? (
                <p
                  className="text-white text-[15px] leading-[1.4]"
                  style={{ textShadow: '0 1px 4px rgba(0, 0, 0, 0.8)' }}
                >
                  Escribí o hablá para empezar con {character.name}.
                </p>
              ) : (
                subtitleEntries.map((entry) => {
                  if (entry.isEmptyPending) return null;
                  return (
                    entry.isPhotoPending ? (
                      <p
                        key={entry.id}
                        className="flex items-center gap-2 text-violet-200 text-[15px] leading-[1.4]"
                        style={{ textShadow: '0 1px 4px rgba(0, 0, 0, 0.8)' }}
                      >
                        <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                        <span>{entry.text} (puede tardar ~30 s)</span>
                      </p>
                    ) : (
                    <p
                      key={entry.id}
                      className="text-white text-[15px] leading-[1.4] whitespace-pre-wrap break-words"
                      style={{ textShadow: '0 1px 4px rgba(0, 0, 0, 0.8)' }}
                    >
                      {parseRoleplaySegments(entry.text).map((seg, segIdx) => {
                        if (seg.type === 'action') {
                          return (
                            <em key={segIdx} className="italic text-[#f2f2f2]/90">
                              *{seg.text}*
                            </em>
                          );
                        }
                        return <span key={segIdx}>{seg.text}</span>;
                      })}
                    </p>
                    )
                  );
                })
              )}

              {/* Three animated dots in place of subtitles while typing */}
              {showTypingDots && (
                <div
                  className="flex items-center gap-1.5 h-[21px]"
                  aria-label={`${character.name} está escribiendo`}
                >
                  <span
                    className="w-2 h-2 rounded-full bg-violet-300 animate-typing-dot"
                    style={{ animationDelay: '0ms' }}
                  />
                  <span
                    className="w-2 h-2 rounded-full bg-violet-300 animate-typing-dot"
                    style={{ animationDelay: '180ms' }}
                  />
                  <span
                    className="w-2 h-2 rounded-full bg-violet-300 animate-typing-dot"
                    style={{ animationDelay: '360ms' }}
                  />
                </div>
              )}
            </div>
          </div>

          {/* Progreso de generación de medios (video / avatar animado) */}
          {mediaJobLabel && (
            <div className="mb-1.5 px-3 py-2 rounded-lg bg-[#0a0a0c]/90 border border-violet-400/40 text-xs text-violet-100 flex items-center gap-2">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-violet-300 shrink-0" />
              <span className="min-w-0 flex-1 break-words">
                {mediaJobLabel} · {mediaJobElapsed}s
              </span>
              <span className="shrink-0 text-[10px] text-[#f2f2f2]/50">
                puede tardar ~1 min
              </span>
            </div>
          )}

          {/* Non-blocking voice/chat hint above input if active */}
          {(micHint || chatError || audioState.error || audioState.warning || autodetectBanner) && (
            <div className="mb-1.5 px-3 py-1.5 rounded-lg bg-[#0a0a0c]/90 border border-violet-400/40 text-xs text-violet-200 flex items-center justify-between gap-2">
              <span className="min-w-0 flex-1 break-words whitespace-normal line-clamp-3">
                {autodetectBanner || micHint || chatError || audioState.error || audioState.warning}
              </span>
              <div className="flex items-center gap-1.5 shrink-0">
                {(audioState.error || audioState.warning) &&
                  lastAssistantMsg &&
                  activeAudioCacheKey &&
                  lastAssistantCleanText && (
                    <button
                      type="button"
                      onClick={() =>
                        onPlayMessageAudio(activeAudioCacheKey, lastAssistantCleanText)
                      }
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-violet-400 text-slate-950 font-semibold hover:bg-violet-300 cursor-pointer"
                    >
                      <Volume2 className="w-3 h-3" />
                      <span>Escuchar</span>
                    </button>
                  )}
                {chatError && onAutodetectModel && (
                  <button
                    type="button"
                    disabled={autodetectingModel}
                    onClick={() => {
                      setAutodetectBanner(null);
                      void onAutodetectModel()
                        .then((res) => {
                          setAutodetectBanner(res.summary);
                        })
                        .catch((err) => {
                          setAutodetectBanner(
                            err instanceof Error
                              ? err.message
                              : 'No se pudo autodetectar.'
                          );
                        });
                    }}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-violet-400 text-slate-950 font-semibold hover:bg-violet-300 disabled:opacity-50 cursor-pointer"
                  >
                    {autodetectingModel ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <Sparkles className="w-3 h-3" />
                    )}
                    <span>
                      {autodetectingModel ? 'Probando...' : 'Autodetectar'}
                    </span>
                  </button>
                )}
                {(chatError || audioState.error || audioState.warning || autodetectBanner) && (
                  <button
                    type="button"
                    onClick={() => {
                      setAutodetectBanner(null);
                      onClearChatError?.();
                      onClearAudioError();
                    }}
                    className="text-[#f2f2f2]/70 hover:text-white shrink-0 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Sugerencias rápidas: se piden al enfocar el compositor o al tocar refrescar. */}
          {(suggestLoading || suggestions.length > 0) && !immersed && (
            <div className="mb-1.5 flex items-stretch gap-1.5">
              <div className="flex-1 min-w-0 flex gap-2 overflow-x-auto [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden">
                {suggestLoading && suggestions.length === 0 && (
                  <span className="inline-flex items-center gap-1.5 h-11 px-3 rounded-full bg-[#0a0a0c]/80 border border-white/15 text-[13px] text-[#f2f2f2]/80">
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-violet-300" />
                    Pensando respuestas…
                  </span>
                )}
                {suggestions.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setInput(item.text);
                      setSuggestions([]);
                      window.setTimeout(() => inputRef.current?.focus(), 0);
                    }}
                    className={`inline-flex items-center gap-1.5 h-11 shrink-0 max-w-[85%] px-3.5 rounded-full border text-[13px] leading-tight cursor-pointer ${
                      item.kind === "photo"
                        ? "border-violet-400/60 bg-violet-400/15 text-violet-100 hover:bg-violet-400/25"
                        : "border-white/20 bg-[#0a0a0c]/80 text-[#f2f2f2] hover:border-violet-300/70 hover:text-violet-100"
                    }`}
                    title="Tocar para completar el mensaje"
                  >
                    {item.kind === "photo" && <Images className="w-3.5 h-3.5 shrink-0" />}
                    <span className="truncate">{item.text}</span>
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => void requestSuggestions({ force: true })}
                disabled={suggestLoading || !lastAssistantMsg}
                className="h-11 w-11 shrink-0 flex items-center justify-center rounded-full bg-[#0a0a0c]/80 border border-white/15 text-[#f2f2f2] hover:border-violet-300/70 hover:text-violet-200 disabled:opacity-40 cursor-pointer"
                aria-label="Sugerir otras respuestas"
                title="Sugerir otras respuestas"
              >
                {suggestLoading ? (
                  <Loader2 className="w-4 h-4 animate-spin text-violet-300" />
                ) : (
                  <RefreshCw className="w-4 h-4" />
                )}
              </button>
            </div>
          )}

          {/* CAPA 4: 44 px input row, secondary send button, primary microphone button on right */}
          <div className="relative z-40 h-[44px] flex items-center gap-2">
            <input
              ref={inputRef}
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onFocus={() => {
                scheduleSuggestions();
                window.setTimeout(() => {
                  inputRef.current?.scrollIntoView({ block: "nearest" });
                }, 250);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleSubmit();
                }
              }}
              placeholder={`Mensaje a ${character.name}...`}
              className="flex-1 min-w-0 h-[44px] rounded-xl bg-[#0a0a0c]/70 backdrop-blur-md border border-white/15 px-3.5 text-[15px] text-[#f2f2f2] placeholder:text-[#f2f2f2]/45 focus:outline-none focus:border-violet-300/80"
            />

            {isGenerating ? (
              <button
                type="button"
                onClick={onStopGeneration}
                className="h-[44px] w-[44px] rounded-xl bg-red-600/85 text-white hover:bg-red-500 flex items-center justify-center shrink-0 transition-colors cursor-pointer"
                aria-label="Detener respuesta"
                title="Detener"
              >
                <Square className="w-4 h-4" />
              </button>
            ) : (
              <button
                type="button"
                onClick={handleSubmit}
                disabled={!input.trim()}
                className="h-[44px] w-[44px] rounded-xl bg-[#0a0a0c]/70 backdrop-blur-md border border-white/15 text-[#f2f2f2] hover:border-violet-300/70 hover:text-violet-200 disabled:opacity-40 flex items-center justify-center shrink-0 transition-colors cursor-pointer"
                aria-label="Enviar mensaje"
                title="Enviar"
              >
                <Send className="w-4 h-4" />
              </button>
            )}

            {/* Primary microphone button on the far right */}
            <button
              type="button"
              onClick={handleToggleMic}
              className={`h-[44px] w-[44px] rounded-xl flex items-center justify-center shrink-0 transition-colors cursor-pointer ${
                isListening
                  ? 'bg-red-500 text-white animate-pulse'
                  : 'bg-violet-400 text-[#0a0a0c] hover:bg-violet-300'
              }`}
              aria-label={isListening ? 'Detener dictado' : 'Hablar por micrófono'}
              title={isListening ? 'Detener dictado' : 'Dictar mensaje'}
            >
              {isListening ? (
                <MicOff className="w-5 h-5" />
              ) : (
                <Mic className="w-5 h-5" />
              )}
            </button>
          </div>
        </div>

        {/* Slide-over Menu Drawer triggered strictly by Capa 2 menu button */}
        {menuOpen && (
          <div
            className="absolute inset-0 z-50 bg-black/75 backdrop-blur-sm flex justify-end"
            onClick={() => {
              setMenuOpen(false);
              setEditingLast(false);
            }}
          >
            <div
              className="w-[86%] max-w-[340px] h-full bg-[#0a0a0c]/95 border-l border-white/10 flex flex-col overflow-hidden text-[#f2f2f2]"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="h-[44px] px-4 flex items-center justify-between border-b border-white/10 shrink-0">
                <span className="font-display text-sm font-semibold">Menú</span>
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    setEditingLast(false);
                  }}
                  className="p-1.5 rounded-lg text-[#f2f2f2]/75 hover:text-white hover:bg-white/10 cursor-pointer"
                  aria-label="Cerrar menú"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="flex-1 overflow-y-auto p-4 space-y-5">
                {/* Scene Controls */}
                <div className="space-y-2">
                  <div className="text-xs text-[#f2f2f2]/55 font-medium">
                    Escena y voz ({character.name})
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        onToggleAutoPlay();
                      }}
                      className={`flex items-center gap-2 px-3 py-2 text-xs rounded-lg border cursor-pointer ${
                        ttsConfig.autoPlay
                          ? 'border-violet-400/60 bg-violet-400/15 text-violet-200'
                          : 'border-white/10 bg-white/5 text-[#f2f2f2]/85'
                      }`}
                    >
                      {ttsConfig.autoPlay ? (
                        <Volume2 className="w-3.5 h-3.5" />
                      ) : (
                        <VolumeX className="w-3.5 h-3.5" />
                      )}
                      <span>{ttsConfig.autoPlay ? 'Voz auto: Sí' : 'Voz auto: No'}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setMenuOpen(false);
                        openPortraitVisor();
                      }}
                      className="flex items-center gap-2 px-3 py-2 text-xs rounded-lg border border-white/10 bg-white/5 text-[#f2f2f2]/85 hover:border-violet-300/50 cursor-pointer"
                    >
                      <Maximize2 className="w-3.5 h-3.5 text-violet-300" />
                      <span>Ver foto</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setMenuOpen(false);
                        onContinue();
                      }}
                      disabled={isGenerating}
                      className="flex items-center gap-2 px-3 py-2 text-xs rounded-lg border border-white/10 bg-white/5 text-[#f2f2f2]/85 hover:border-violet-300/50 disabled:opacity-40 cursor-pointer"
                    >
                      <Sparkles className="w-3.5 h-3.5 text-violet-300" />
                      <span>Continuar</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        if (lastAssistantMsg) {
                          setMenuOpen(false);
                          onRegenerateMessage(lastAssistantMsg.id);
                        }
                      }}
                      disabled={!lastAssistantMsg || isGenerating}
                      className="flex items-center gap-2 px-3 py-2 text-xs rounded-lg border border-white/10 bg-white/5 text-[#f2f2f2]/85 hover:border-violet-300/50 disabled:opacity-40 cursor-pointer"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>Regenerar</span>
                    </button>
                  </div>

                  {mediaAvailable && (onGeneratePhoto || onGenerateVideo || onGenerateAvatarVideo) && (
                    <div className="space-y-2 pt-1">
                      <div className="text-[11px] uppercase tracking-wide text-[#f2f2f2]/50">
                        Medios de {character.name}
                      </div>

                      {onGeneratePhoto && (
                        <button
                          type="button"
                          onClick={() => {
                            setMenuOpen(false);
                            onGeneratePhoto();
                          }}
                          disabled={generatingPhoto}
                          className="w-full flex items-center justify-center gap-2 px-3 py-2 text-sm font-medium rounded-lg border border-violet-400/40 bg-violet-400/15 text-violet-200 hover:bg-violet-400/25 disabled:opacity-40 cursor-pointer"
                        >
                          {generatingPhoto ? (
                            <Loader2 className="w-4 h-4 animate-spin" />
                          ) : (
                            <Wand2 className="w-4 h-4" />
                          )}
                          <span>{generatingPhoto ? 'Sacando la foto...' : 'Mandame una foto'}</span>
                        </button>
                      )}

                      {onGenerateVideo && (
                        <button
                          type="button"
                          onClick={() => {
                            setMenuOpen(false);
                            onGenerateVideo();
                          }}
                          disabled={generatingVideo || Boolean(mediaJobLabel)}
                          className="w-full flex items-center justify-center gap-2 px-3 py-2 text-sm font-medium rounded-lg border border-violet-400/40 bg-violet-400/15 text-violet-200 hover:bg-violet-400/25 disabled:opacity-40 cursor-pointer"
                        >
                          {generatingVideo ? (
                            <Loader2 className="w-4 h-4 animate-spin" />
                          ) : (
                            <Video className="w-4 h-4" />
                          )}
                          <span>
                            {generatingVideo
                              ? `Grabando video... ${mediaJobElapsed}s`
                              : 'Grabame un video'}
                          </span>
                        </button>
                      )}

                      {onGenerateAvatarVideo && (
                        <button
                          type="button"
                          onClick={() => {
                            setMenuOpen(false);
                            onGenerateAvatarVideo();
                          }}
                          disabled={generatingAvatarVideo || Boolean(mediaJobLabel)}
                          className="w-full flex items-center justify-center gap-2 px-3 py-2 text-sm font-medium rounded-lg border border-white/15 bg-white/5 text-[#f2f2f2]/90 hover:border-violet-300/50 disabled:opacity-40 cursor-pointer"
                        >
                          {generatingAvatarVideo ? (
                            <Loader2 className="w-4 h-4 animate-spin text-violet-300" />
                          ) : (
                            <User className="w-4 h-4 text-violet-300" />
                          )}
                          <span>
                            {generatingAvatarVideo
                              ? `Animando el avatar... ${mediaJobElapsed}s`
                              : 'Generar avatar en video'}
                          </span>
                        </button>
                      )}
                    </div>
                  )}

                  {lastAssistantMsg && activeAudioCacheKey && lastAssistantCleanText && (
                    <div className="flex items-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => {
                          if (audioState.activeMessageId === activeAudioCacheKey) {
                            onTogglePauseAudio();
                          } else {
                            onPlayMessageAudio(activeAudioCacheKey, lastAssistantCleanText);
                          }
                        }}
                        className="flex-1 flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium rounded-lg bg-violet-400 text-[#0a0a0c] hover:bg-violet-300 cursor-pointer"
                      >
                        {isSpeaking ? (
                          <Pause className="w-3.5 h-3.5" />
                        ) : (
                          <Play className="w-3.5 h-3.5" />
                        )}
                        <span>{isSpeaking ? 'Pausar voz' : 'Escuchar último'}</span>
                      </button>

                      {audioState.activeMessageId && (
                        <button
                          type="button"
                          onClick={onStopAudio}
                          className="p-2 rounded-lg border border-white/15 bg-white/5 hover:bg-white/10 cursor-pointer"
                          aria-label="Detener audio"
                        >
                          <Square className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  )}

                  {/* Edit/Delete latest message from menu */}
                  {lastMessage && !editingLast && (
                    <div className="flex items-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => {
                          setEditDraft(
                            stripEstadoForDisplay(
                              lastMessage.swipes[lastMessage.swipeIndex] ?? ''
                            )
                          );
                          setEditingLast(true);
                        }}
                        className="flex-1 flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs rounded-lg border border-white/10 bg-white/5 text-[#f2f2f2]/80 hover:text-white cursor-pointer"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                        <span>Editar último</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          onDeleteMessage(lastMessage.id);
                          setMenuOpen(false);
                        }}
                        disabled={isGenerating}
                        className="flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs rounded-lg border border-white/10 bg-white/5 text-red-300 hover:bg-red-950/40 disabled:opacity-40 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Borrar</span>
                      </button>
                    </div>
                  )}

                  {editingLast && lastMessage && (
                    <div className="space-y-2 pt-1">
                      <textarea
                        value={editDraft}
                        onChange={(e) => setEditDraft(e.target.value)}
                        rows={3}
                        className="w-full rounded-lg bg-black/70 border border-white/15 px-3 py-2 text-xs text-[#f2f2f2] focus:outline-none focus:border-violet-300"
                      />
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            onEditMessage(lastMessage.id, editDraft);
                            setEditingLast(false);
                          }}
                          className="flex items-center gap-1 px-3 py-1.5 text-xs font-medium rounded-lg bg-violet-400 text-[#0a0a0c] cursor-pointer"
                        >
                          <Check className="w-3.5 h-3.5" />
                          <span>Guardar</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingLast(false)}
                          className="px-3 py-1.5 text-xs rounded-lg bg-white/10 text-[#f2f2f2] cursor-pointer"
                        >
                          Cancelar
                        </button>
                      </div>
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      onResetChat();
                    }}
                    disabled={isGenerating}
                    className="w-full flex items-center justify-center gap-2 px-3 py-2 text-xs rounded-lg border border-white/10 bg-white/5 text-[#f2f2f2]/80 hover:text-white disabled:opacity-40 cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Reiniciar escena</span>
                  </button>
                </div>

                {/* Characters Switcher */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs text-[#f2f2f2]/55 font-medium">
                      Personajes
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setMenuOpen(false);
                        onCreateCharacter();
                      }}
                      className="inline-flex items-center gap-1 text-xs text-violet-300 hover:text-violet-200 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Nuevo</span>
                    </button>
                  </div>
                  <div className="space-y-1 max-h-48 overflow-y-auto pr-1">
                    {characters.map((c) => {
                      const active = c.id === character.id;
                      return (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => {
                            onSelectCharacter(c.id);
                            setMenuOpen(false);
                          }}
                          className={`w-full flex items-center gap-2.5 p-2 rounded-lg text-left transition-colors cursor-pointer ${
                            active
                              ? 'bg-violet-400/15 border border-violet-400/40'
                              : 'hover:bg-white/5 border border-transparent'
                          }`}
                        >
                          <Avatar src={c.avatar} name={c.name} size="header" />
                          <div className="min-w-0 flex-1">
                            <div className="text-xs font-medium text-[#f2f2f2] truncate">
                              {c.name}
                            </div>
                            <div className="text-[11px] text-[#f2f2f2]/55 truncate">
                              {c.tagline}
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Settings & Workspace Navigation */}
                <div className="space-y-1.5 pt-2 border-t border-white/10">
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      onOpenConfigModal('profile');
                    }}
                    className="w-full flex items-center gap-2.5 px-3 py-2 text-xs rounded-lg hover:bg-white/5 text-[#f2f2f2] cursor-pointer"
                  >
                    <User className="w-4 h-4 text-violet-300" />
                    <span>Tu perfil ({userPersona.name})</span>
                  </button>
                  {onAutodetectModel && (
                    <button
                      type="button"
                      disabled={autodetectingModel}
                      onClick={() => {
                        setMenuOpen(false);
                        setAutodetectBanner(null);
                        void onAutodetectModel()
                          .then((res) => {
                            setAutodetectBanner(res.summary);
                          })
                          .catch((err) => {
                            setAutodetectBanner(
                              err instanceof Error
                                ? err.message
                                : 'No se pudo autodetectar.'
                            );
                          });
                      }}
                      className="w-full flex items-center gap-2.5 px-3 py-2 text-xs font-semibold rounded-lg bg-violet-400/15 border border-violet-400/40 text-violet-200 hover:bg-violet-400/25 disabled:opacity-50 cursor-pointer"
                    >
                      {autodetectingModel ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <Sparkles className="w-4 h-4 text-violet-300" />
                      )}
                      <span>
                        {autodetectingModel
                          ? 'Autodetectando completador...'
                          : 'Autodetectar completador'}
                      </span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      onOpenConfigModal('models');
                    }}
                    className="w-full flex items-center gap-2.5 px-3 py-2 text-xs rounded-lg hover:bg-white/5 text-[#f2f2f2] cursor-pointer"
                  >
                    <Settings className="w-4 h-4 text-violet-300" />
                    <span>
                      Configurar (
                      {chatConfig.provider === 'gemini'
                        ? chatConfig.geminiModel || 'Gemini'
                        : chatConfig.customModel || 'modelo'}
                      )
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      onNavigateTab('characters');
                    }}
                    className="w-full flex items-center gap-2.5 px-3 py-2 text-xs rounded-lg hover:bg-white/5 text-[#f2f2f2] cursor-pointer"
                  >
                    <Users className="w-4 h-4 text-[#f2f2f2]/70" />
                    <span>Personajes y Voz</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      onNavigateTab('worlds');
                    }}
                    className="w-full flex items-center gap-2.5 px-3 py-2 text-xs rounded-lg hover:bg-white/5 text-[#f2f2f2] cursor-pointer"
                  >
                    <Globe className="w-4 h-4 text-[#f2f2f2]/70" />
                    <span>Mundos</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      onOpenChatSettings();
                    }}
                    className="w-full flex items-center gap-2.5 px-3 py-2 text-xs rounded-lg hover:bg-white/5 text-[#f2f2f2] cursor-pointer"
                  >
                    <Sliders className="w-4 h-4 text-[#f2f2f2]/70" />
                    <span>Motores (Llama / SD / Voz) y Backup</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Fullscreen Visor (fallback if not controlled by App) */}
      {!onOpenAvatarVisor && (
        <FullscreenImageVisor
          isOpen={isPortraitVisorOpen}
          onClose={closePortraitVisor}
          src={targetSceneSrc || character.avatar}
          title={character.name}
          subtitle={linkedWorld ? linkedWorld.name : undefined}
          actionLabel="Cambiar foto de perfil"
          onAction={onGoToCharacterEdit}
        />
      )}
    </div>
  );
}
