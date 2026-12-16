import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Edit3,
  Flame,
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
  Radio,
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
import { getAdultPresetById } from '../data/adultPresets';
import { AdultPresetPicker } from './AdultPresetPicker';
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
  adultMode?: boolean;
  activeAdultPresetId?: string | null;
  onSelectAdultPreset?: (presetId: string | null) => void;
  adultPresetNotice?: string | null;
  generatingPhoto?: boolean;
  onGeneratePhoto?: () => void;
  onOpenGallery?: () => void;
  generatingVideo?: boolean;
  onGenerateVideo?: () => void;
  onDeleteConversation?: () => void;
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
  onOpenSidebar?: () => void;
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

interface LiveVideoSegment {
  n: number;
  url: string;
  poster?: string | null;
  durationSec?: number;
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
  adultMode = false,
  activeAdultPresetId = null,
  onSelectAdultPreset,
  adultPresetNotice = null,
  generatingPhoto = false,
  onGeneratePhoto,
  onOpenGallery,
  generatingVideo = false,
  onGenerateVideo,
  onDeleteConversation,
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
  onOpenSidebar,
  audioState,
  onPlayMessageAudio,
  onTogglePauseAudio,
  onStopAudio,
  onClearAudioError,
  visorOpen,
  onOpenAvatarVisor,
  onCloseAvatarVisor,
}: ChatViewProps) {
  const activeAdultPreset = activeAdultPresetId
    ? getAdultPresetById(activeAdultPresetId)
    : character.adultPresetId
      ? getAdultPresetById(character.adultPresetId)
      : null;
  const [input, setInput] = useState('');
  const [menuOpen, setMenuOpen] = useState(false);
  const [presetSheetOpen, setPresetSheetOpen] = useState(false);
  const [immersed, setImmersed] = useState(false);
  const [subtitleExpanded, setSubtitleExpanded] = useState(false);
  const [liveSeconds, setLiveSeconds] = useState(0);
  const [liveSession, setLiveSession] = useState<{ id: string } | null>(null);
  const [liveStatus, setLiveStatus] = useState<string | null>(null);
  const [liveStarting, setLiveStarting] = useState(false);
  const [liveError, setLiveError] = useState<string | null>(null);
  const [liveElapsed, setLiveElapsed] = useState(0);
  const [liveSlots, setLiveSlots] = useState<{ a: LiveVideoSegment | null; b: LiveVideoSegment | null }>({
    a: null,
    b: null,
  });
  const [liveFront, setLiveFront] = useState<'a' | 'b'>('a');
  const [liveCrossfade, setLiveCrossfade] = useState(false);
  const liveFrontRef = useRef<'a' | 'b'>('a');
  const liveSwappingRef = useRef(false);
  const liveAckRef = useRef(-1);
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

  // -----------------------------------------------------------------------
  // Video en vivo del personaje (stream de segmentos MP4 encadenados)
  // -----------------------------------------------------------------------
  const resetLivePlayer = () => {
    setLiveSlots({ a: null, b: null });
    setLiveFront('a');
    liveFrontRef.current = 'a';
    liveSwappingRef.current = false;
    liveAckRef.current = -1;
    setLiveCrossfade(false);
  };

  const handleStartLive = async () => {
    if (liveStarting || liveSession) return;
    setLiveStarting(true);
    setLiveError(null);
    setLiveStatus('starting');
    setLiveElapsed(0);
    resetLivePlayer();
    try {
      const res = await apiFetch('/api/video/live/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          character,
          adultMode: adultMode === true,
          adultPresetId: activeAdultPresetId || character.adultPresetId || undefined,
          strength: 0.45,
        }),
      });
      const data = (await res.json().catch(() => null)) as
        | { ok?: boolean; id?: string; sessionId?: string; error?: string }
        | null;
      const id = data?.id || data?.sessionId;
      if (!res.ok || !data?.ok || !id) {
        throw new Error(data?.error || `No se pudo iniciar el vivo (HTTP ${res.status}).`);
      }
      setLiveSession({ id });
    } catch (err) {
      setLiveStatus('error');
      setLiveError(err instanceof Error ? err.message : 'No se pudo iniciar el video en vivo.');
      setLiveStarting(false);
    }
  };

  const handleStopLive = async () => {
    const id = liveSession?.id;
    if (id) {
      try {
        await apiFetch(`/api/video/live/${id}/stop`, { method: 'POST' });
      } catch {
        // La sesión se limpia igual en el cliente.
      }
    }
    setLiveSession(null);
    setLiveStarting(false);
    setLiveStatus(null);
    setLiveError(null);
    setLiveElapsed(0);
    resetLivePlayer();
  };

  const handleLiveCanPlay = (slotKey: 'a' | 'b') => {
    if (liveSwappingRef.current) return;
    if (liveFrontRef.current === slotKey) return;
    const candidate = liveSlots[slotKey];
    if (!candidate) return;
    const oldKey = slotKey === 'a' ? 'b' : 'a';
    const oldN = liveSlots[oldKey]?.n;
    liveSwappingRef.current = true;
    setLiveCrossfade(true);
    window.setTimeout(() => {
      liveFrontRef.current = slotKey;
      setLiveFront(slotKey);
      setLiveCrossfade(false);
      liveSwappingRef.current = false;
      if (liveSession?.id && candidate.n > liveAckRef.current) {
        liveAckRef.current = candidate.n;
        void apiFetch(`/api/video/live/${liveSession.id}/ack`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ n: candidate.n }),
        }).catch(() => {});
      }
      window.setTimeout(() => {
        setLiveSlots((prev) => {
          if (oldN !== undefined && prev[oldKey]?.n === oldN) {
            return { ...prev, [oldKey]: null };
          }
          return prev;
        });
      }, 700);
    }, 550);
  };

  useEffect(() => {
    if (!liveSession) return;
    setLiveElapsed(0);
    const timer = window.setInterval(() => setLiveElapsed((s) => s + 1), 1000);
    return () => window.clearInterval(timer);
  }, [liveSession?.id]);

  useEffect(() => {
    if (!liveSession) return;
    let cancelled = false;
    const poll = async () => {
      try {
        const res = await apiFetch(`/api/video/live/${liveSession.id}/status`);
        const data = (await res.json().catch(() => null)) as
          | {
              ok?: boolean;
              status?: string;
              current?: LiveVideoSegment | null;
              next?: LiveVideoSegment | null;
              error?: string | null;
            }
          | null;
        if (cancelled) return;
        if (!res.ok || !data) {
          setLiveError(data?.error || `No se pudo consultar el vivo (HTTP ${res.status}).`);
          return;
        }
        if (typeof data.status === 'string') setLiveStatus(data.status);
        if (data.error) setLiveError(data.error);
        if (data.status === 'error' && !data.current) {
          setLiveError(data.error || 'La GPU no pudo generar el video en vivo.');
        }
        const current = data.current || null;
        const next = data.next || null;
        setLiveSlots((prev) => {
          const fk = liveFrontRef.current;
          const ok = fk === 'a' ? 'b' : 'a';
          const updated = { ...prev };
          let changed = false;
          const frontSeg = updated[fk];
          if (current && !frontSeg) {
            updated[fk] = current;
            changed = true;
          } else if (current && frontSeg && current.n > frontSeg.n && !liveSwappingRef.current) {
            updated[ok] = current;
            changed = true;
          }
          const active = updated[fk];
          if (next && active && next.n > active.n && !liveSwappingRef.current) {
            if (!updated[ok] || updated[ok]?.n !== next.n) {
              updated[ok] = next;
              changed = true;
            }
          }
          return changed ? updated : prev;
        });
      } catch (err) {
        if (!cancelled) {
          setLiveError(err instanceof Error ? err.message : 'Error de conexión con el vivo.');
        }
      }
    };
    void poll();
    const id = window.setInterval(() => void poll(), 2000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [liveSession?.id]);

  useEffect(() => {
    const id = liveSession?.id;
    return () => {
      if (id) {
        void apiFetch(`/api/video/live/${id}/stop`, { method: 'POST' }).catch(() => {});
      }
    };
  }, [liveSession?.id]);

  useEffect(() => {
    setLiveSession(null);
    setLiveStarting(false);
    setLiveStatus(null);
    setLiveError(null);
    setLiveElapsed(0);
    resetLivePlayer();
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
  const heroVoiceText =
    lastAssistantCleanText ||
    stripEstadoForDisplay(
      applyTavernMacros(character.firstMessage || '', character.name, userPersona.name)
    ).trim();
  const heroVoiceKey = lastAssistantMsg
    ? `${lastAssistantMsg.id}:${lastAssistantMsg.swipeIndex}`
    : `hero-${character.id}`;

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
      ? 'bg-rose-600 animate-pulse'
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

  const chatEntries = useMemo(() => {
    return messages
      .map((msg) => {
        const raw = msg.swipes[msg.swipeIndex] ?? '';
        const clean = stripEstadoForDisplay(
          applyTavernMacros(raw, character.name, userPersona.name)
        ).trim();
        return {
          id: msg.id,
          role: msg.role,
          swipeIndex: msg.swipeIndex,
          text: clean,
          photo: msg.type === 'photo' ? msg.photo : undefined,
          video: msg.type === 'video' ? msg.video : undefined,
          photoPending: Boolean(msg.photoPending),
        };
      })
      .filter(
        (entry) =>
          entry.text.length > 0 ||
          Boolean(entry.photo) ||
          Boolean(entry.video) ||
          entry.photoPending
      );
  }, [messages, character.name, userPersona.name]);

  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [chatEntries.length, isGenerating, suggestions.length]);

  const openAvatar = () => {
    if (onOpenAvatarVisor) onOpenAvatarVisor();
    else setInternalPortraitVisorOpen(true);
  };

  const lastAssistantBubbleText = (entry: { id: string; swipeIndex: number; text: string }) => {
    const key = `${entry.id}:${entry.swipeIndex}`;
    const isThisPlaying = audioState.activeMessageId === key;
    const isLoading = audioState.loadingMessageId === key;
    return (
      <button
        type="button"
        onClick={() => {
          if (isThisPlaying) onTogglePauseAudio();
          else onPlayMessageAudio(key, entry.text);
        }}
        disabled={isLoading}
        className={`mt-1.5 inline-flex items-center gap-1.5 h-8 px-2.5 rounded-full text-[11px] font-semibold transition-colors cursor-pointer ${
          isThisPlaying
            ? 'candy-gradient text-white'
            : 'bg-[#1b0d12] text-[#f43f5e] hover:bg-pink-100'
        }`}
        aria-label={isThisPlaying ? 'Pausar voz' : 'Escuchar mensaje'}
        title={isThisPlaying ? 'Pausar voz' : 'Escuchar mensaje'}
      >
        {isLoading ? (
          <Loader2 className="w-3.5 h-3.5 animate-spin" />
        ) : isThisPlaying ? (
          <Pause className="w-3.5 h-3.5" />
        ) : (
          <Volume2 className="w-3.5 h-3.5" />
        )}
        <span>{isThisPlaying ? 'Pausar' : 'Escuchar'}</span>
      </button>
    );
  };

  return (
    <div
      style={mobileFrameStyle}
      className="relative w-full h-full min-h-0 flex flex-col overflow-hidden bg-[#090607] select-none"
    >
      {/* Fondo suave con la escena activa (foto del personaje) */}
      {activeSceneSrc && !sceneImageFailed && (
        <img
          src={activeSceneSrc}
          alt=""
          aria-hidden="true"
          referrerPolicy="no-referrer"
          className="absolute inset-0 w-full h-full object-cover object-[50%_25%] opacity-[0.14] blur-2xl scale-110 pointer-events-none"
        />
      )}
      <div
        aria-hidden="true"
        className="absolute inset-0 pointer-events-none bg-gradient-to-b from-white/55 via-[#090607]/85 to-[#090607]"
      />

      {/* Header del chat */}
      <header className="relative z-20 shrink-0 h-[60px] px-2.5 sm:px-5 flex items-center justify-between gap-2 bg-white/85 backdrop-blur-xl border-b border-[#2e1a21]">
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={onOpenSidebar}
            className="lg:hidden w-11 h-11 -ml-1 rounded-2xl flex items-center justify-center text-[#d3bcc2] hover:bg-pink-50 cursor-pointer shrink-0"
            aria-label="Abrir personajes"
          >
            <Menu className="w-5 h-5" />
          </button>
          <button
            type="button"
            onClick={openAvatar}
            className="flex items-center gap-2.5 min-w-0 cursor-pointer rounded-full pr-2 hover:bg-pink-50/70 transition-colors"
            title={`Ver foto de ${character.name}`}
          >
            <Avatar
              src={character.avatar}
              name={character.name}
              size="header"
              shape="circle"
              speaking={isSpeaking}
              online
            />
            <div className="min-w-0 text-left">
              <div className="font-display text-sm sm:text-base font-bold text-[#f7e9ec] truncate leading-tight">
                {character.name}
              </div>
              <div className="flex items-center gap-1.5 text-[11px] font-medium text-[#9d848b] leading-tight">
                <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${statusDotClass}`} />
                <span className="truncate">
                  {isGenerating ? 'Escribiendo…' : 'Online'}
                </span>
                {activePromptProfileName && (
                  <span className="hidden md:inline text-[#f43f5e] truncate">
                    · {activePromptProfileName}
                  </span>
                )}
              </div>
            </div>
          </button>
        </div>

        <div className="flex items-center gap-0.5 sm:gap-1 shrink-0">
          {onOpenGallery && (
            <button
              type="button"
              onClick={onOpenGallery}
              className="hidden sm:flex w-11 h-11 items-center justify-center rounded-full text-[#fda4af] hover:bg-pink-50 hover:text-[#f43f5e] transition-colors cursor-pointer shrink-0"
              aria-label="Abrir galería de fotos"
              title="Galería"
            >
              <Images className="w-5 h-5" />
            </button>
          )}
          {mediaAvailable && onGeneratePhoto && (
            <button
              type="button"
              onClick={onGeneratePhoto}
              disabled={generatingPhoto}
              className="w-11 h-11 flex items-center justify-center rounded-full text-[#fda4af] hover:bg-pink-50 hover:text-[#f43f5e] disabled:opacity-50 transition-colors cursor-pointer shrink-0"
              aria-label="Mandame una foto"
              title="Mandame una foto"
            >
              {generatingPhoto ? (
                <Loader2 className="w-5 h-5 animate-spin text-[#e11d48]" />
              ) : (
                <Wand2 className="w-5 h-5" />
              )}
            </button>
          )}
          {mediaAvailable && onGenerateVideo && (
            <button
              type="button"
              onClick={onGenerateVideo}
              disabled={generatingVideo || Boolean(mediaJobLabel)}
              className="w-11 h-11 flex items-center justify-center rounded-full text-[#fda4af] hover:bg-pink-50 hover:text-[#f43f5e] disabled:opacity-50 transition-colors cursor-pointer shrink-0"
              aria-label="Grabame un video"
              title="Grabame un video"
            >
              {generatingVideo ? (
                <Loader2 className="w-5 h-5 animate-spin text-[#e11d48]" />
              ) : (
                <Video className="w-5 h-5" />
              )}
            </button>
          )}
          {mediaAvailable && (
            <button
              type="button"
              onClick={() => void handleStartLive()}
              disabled={liveStarting || Boolean(liveSession)}
              className={`hidden sm:flex w-11 h-11 items-center justify-center rounded-full transition-colors cursor-pointer shrink-0 disabled:opacity-60 ${
                liveSession
                  ? 'bg-[#e11d48] text-white shadow-[0_0_18px_rgba(225,29,72,0.55)]'
                  : 'text-[#fda4af] hover:bg-[#1f0c12] hover:text-[#fecdd3]'
              }`}
              aria-label="Transmitir en vivo"
              title={liveSession ? 'En vivo' : 'Transmitir en vivo'}
            >
              {liveStarting ? (
                <Loader2 className="w-5 h-5 animate-spin" />
              ) : (
                <Radio className="w-5 h-5" />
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
              className={`hidden md:flex w-11 h-11 items-center justify-center rounded-full transition-colors cursor-pointer shrink-0 ${
                isSpeaking
                  ? 'candy-gradient text-white'
                  : 'text-[#fda4af] hover:bg-pink-50 hover:text-[#f43f5e]'
              }`}
              aria-label={isSpeaking ? 'Pausar voz' : 'Escuchar último mensaje'}
              title={isSpeaking ? 'Pausar voz' : 'Escuchar último mensaje'}
            >
              {audioState.loadingMessageId === activeAudioCacheKey ? (
                <Loader2 className="w-5 h-5 animate-spin" />
              ) : isSpeaking ? (
                <Pause className="w-5 h-5" />
              ) : (
                <Volume2 className="w-5 h-5" />
              )}
            </button>
          )}
          <button
            type="button"
            onClick={() => setMenuOpen(true)}
            className="w-11 h-11 -mr-1 flex items-center justify-center rounded-full text-[#fda4af] hover:bg-pink-50 hover:text-[#f43f5e] transition-colors cursor-pointer shrink-0"
            aria-label="Abrir menú"
          >
            <Menu className="w-5 h-5" />
          </button>
        </div>
      </header>

      {/* Lista de mensajes */}
      <div className="relative z-10 flex-1 min-h-0 overflow-y-auto overscroll-contain px-3 sm:px-6 py-4">
        <div className="mx-auto w-full max-w-2xl space-y-3">
          <section className="candy-card overflow-hidden mb-1 candy-msg-in">
            <div className="relative h-24 sm:h-28 candy-gradient">
              <div className="absolute inset-0 opacity-30 bg-[radial-gradient(circle_at_20%_20%,#fff_0%,transparent_45%)]" />
              <div className="absolute right-3 top-3 flex items-center gap-1.5">
                {adultMode && (
                  <span className="px-2 py-0.5 rounded-full bg-white/90 text-[#f43f5e] text-[10px] font-bold tracking-wide">
                    +18 ADULTOS
                  </span>
                )}
                <span className="px-2 py-0.5 rounded-full bg-white/25 text-white text-[10px] font-semibold backdrop-blur">
                  En línea
                </span>
              </div>
            </div>
            <div className="px-4 pb-4 -mt-9 relative">
              <div className="flex items-end gap-3">
                <button
                  type="button"
                  onClick={openAvatar}
                  className="relative rounded-full ring-4 ring-white shadow-[0_8px_24px_rgba(190,110,180,0.25)] cursor-pointer shrink-0"
                  title={`Ver foto de ${character.name}`}
                >
                  <Avatar
                    src={character.avatar}
                    name={character.name}
                    size="lg"
                    className="!w-20 !h-20 sm:!w-24 sm:!h-24"
                    online
                  />
                </button>
                <div className="min-w-0 flex-1 pb-0.5">
                  <h2 className="font-display text-lg sm:text-xl font-extrabold text-[#f7e9ec] truncate">
                    {character.name}
                  </h2>
                  <p className="text-[11px] sm:text-xs text-[#9d848b] truncate">
                    {character.tagline || 'Compañía cercana, charla libre'}
                  </p>
                </div>
              </div>

              <div className="mt-2.5 flex flex-wrap gap-1.5">
                <span className="candy-chip px-2.5 py-1 rounded-full text-[10px] font-semibold border">
                  {linkedWorld?.name || 'Mundo propio'}
                </span>
                {adultMode && (
                  <span className="candy-chip px-2.5 py-1 rounded-full text-[10px] font-semibold border">
                    Rol +18
                  </span>
                )}
                {activeAdultPreset && (
                  <button
                    type="button"
                    onClick={() => setPresetSheetOpen(true)}
                    className="candy-chip inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-bold border border-[#e11d48]/70 bg-[#1f0c12] text-[#fecdd3] cursor-pointer"
                    title="Cambiar preset +18"
                  >
                    <span>{activeAdultPreset.icon}</span>
                    <span className="max-w-[130px] truncate">{activeAdultPreset.name}</span>
                  </button>
                )}
                {mediaAvailable && (
                  <span className="candy-chip px-2.5 py-1 rounded-full text-[10px] font-semibold border">
                    Foto y video
                  </span>
                )}
                <span className="candy-chip px-2.5 py-1 rounded-full text-[10px] font-semibold border">
                  Voz natural
                </span>
              </div>

              <p className="mt-2.5 text-xs leading-relaxed text-[#d3bcc2] line-clamp-3">
                {applyTavernMacros(
                  (character.description || character.scenario || character.tagline || 'Escribile para empezar una charla en personaje.').replace(/\{\{char\}\}/gi, character.name).replace(/\{\{user\}\}/gi, userPersona.name),
                  character.name,
                  userPersona.name
                )}
              </p>

              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => {
                    inputRef.current?.focus();
                    inputRef.current?.scrollIntoView({ block: 'center' });
                  }}
                  className="candy-btn candy-btn--primary min-h-[42px] !px-4 text-xs"
                >
                  <Sparkles className="w-4 h-4" />
                  <span>Chatear ahora</span>
                </button>
                {mediaAvailable && onGeneratePhoto && (
                  <button
                    type="button"
                    onClick={onGeneratePhoto}
                    disabled={generatingPhoto}
                    className="candy-btn candy-btn--soft min-h-[42px] !px-3.5 text-xs disabled:opacity-50"
                  >
                    {generatingPhoto ? (
                      <Loader2 className="w-4 h-4 animate-spin text-[#e11d48]" />
                    ) : (
                      <Wand2 className="w-4 h-4 text-[#e11d48]" />
                    )}
                    <span>{generatingPhoto ? 'Generando…' : 'Pedir foto'}</span>
                  </button>
                )}
                {mediaAvailable && onGenerateVideo && (
                  <button
                    type="button"
                    onClick={onGenerateVideo}
                    disabled={generatingVideo || Boolean(mediaJobLabel)}
                    className="candy-btn candy-btn--soft min-h-[42px] !px-3.5 text-xs disabled:opacity-50"
                  >
                    {generatingVideo ? (
                      <Loader2 className="w-4 h-4 animate-spin text-[#f43f5e]" />
                    ) : (
                      <Video className="w-4 h-4 text-[#f43f5e]" />
                    )}
                    <span>{generatingVideo ? 'Grabando…' : 'Pedir video'}</span>
                  </button>
                )}
                {mediaAvailable && (
                  <button
                    type="button"
                    onClick={() => void handleStartLive()}
                    disabled={liveStarting || Boolean(liveSession)}
                    className={`candy-btn min-h-[42px] !px-3.5 text-xs disabled:opacity-50 ${
                      liveSession
                        ? 'candy-btn--primary'
                        : 'candy-btn--soft'
                    }`}
                  >
                    {liveStarting ? (
                      <Loader2 className="w-4 h-4 animate-spin text-[#f43f5e]" />
                    ) : (
                      <Radio className={`w-4 h-4 ${liveSession ? 'text-white' : 'text-[#f43f5e]'}`} />
                    )}
                    <span>{liveSession ? 'En vivo…' : liveStarting ? 'Conectando…' : 'En vivo'}</span>
                  </button>
                )}
                {onSelectAdultPreset && (
                  <button
                    type="button"
                    onClick={() => setPresetSheetOpen(true)}
                    className={`candy-btn min-h-[42px] !px-3.5 text-xs ${
                      activeAdultPresetId ? 'candy-btn--primary' : 'candy-btn--soft'
                    }`}
                  >
                    <Flame className={`w-4 h-4 ${activeAdultPresetId ? 'text-white' : 'text-[#f43f5e]'}`} />
                    <span>{activeAdultPresetId ? 'Preset +18' : 'Presets +18'}</span>
                  </button>
                )}
                {heroVoiceText && (
                  <button
                    type="button"
                    onClick={() => {
                      if (audioState.activeMessageId === heroVoiceKey) onTogglePauseAudio();
                      else onPlayMessageAudio(heroVoiceKey, heroVoiceText);
                    }}
                    disabled={audioState.loadingMessageId === heroVoiceKey}
                    className="candy-btn candy-btn--soft min-h-[42px] !px-3.5 text-xs disabled:opacity-50"
                  >
                    {audioState.loadingMessageId === heroVoiceKey ? (
                      <Loader2 className="w-4 h-4 animate-spin text-[#f43f5e]" />
                    ) : audioState.activeMessageId === heroVoiceKey && isSpeaking ? (
                      <Pause className="w-4 h-4 text-[#f43f5e]" />
                    ) : (
                      <Volume2 className="w-4 h-4 text-[#f43f5e]" />
                    )}
                    <span>{isSpeaking && audioState.activeMessageId === heroVoiceKey ? 'Pausar voz' : 'Escuchar voz'}</span>
                  </button>
                )}
                {onOpenGallery && (
                  <button
                    type="button"
                    onClick={onOpenGallery}
                    className="candy-btn candy-btn--soft min-h-[42px] !px-3.5 text-xs"
                  >
                    <Images className="w-4 h-4 text-[#f43f5e]" />
                    <span>Galería</span>
                  </button>
                )}
              </div>
            </div>
          </section>

          {(liveSession || liveStarting || liveError) && (
            <section className="candy-card overflow-hidden candy-msg-in border border-[#7f1d1d]/70">
              <div className="relative bg-black">
                <div className="relative w-full max-w-[300px] mx-auto aspect-[9/16] overflow-hidden bg-black">
                  {(['a', 'b'] as const).map((slotKey) => {
                    const seg = liveSlots[slotKey];
                    if (!seg) return null;
                    const isFront = liveFront === slotKey;
                    return (
                      <video
                        key={slotKey}
                        src={seg.url}
                        poster={seg.poster || undefined}
                        autoPlay
                        muted
                        loop
                        playsInline
                        preload="auto"
                        onCanPlay={() => handleLiveCanPlay(slotKey)}
                        className="absolute inset-0 w-full h-full object-cover transition-opacity duration-500"
                        style={{
                          opacity: isFront ? 1 : liveCrossfade ? 1 : 0,
                          zIndex: isFront ? 1 : liveCrossfade ? 2 : 0,
                        }}
                      />
                    );
                  })}
                  {!liveSlots.a && !liveSlots.b && (
                    <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-center px-5">
                      {liveError ? (
                        <>
                          <Radio className="w-8 h-8 text-[#f43f5e]" />
                          <p className="text-xs text-[#fda4af] leading-relaxed">{liveError}</p>
                          <button
                            type="button"
                            onClick={() => {
                              setLiveError(null);
                              if (liveSession) void handleStopLive();
                            }}
                            className="mt-1 px-3 py-1.5 rounded-full border border-[#4a1f2b] text-[11px] font-semibold text-[#d3bcc2] cursor-pointer"
                          >
                            Cerrar
                          </button>
                        </>
                      ) : (
                        <>
                          <Loader2 className="w-7 h-7 animate-spin text-[#f43f5e]" />
                          <p className="text-sm font-semibold text-[#f7e9ec]">
                            Conectando con la GPU…
                          </p>
                          <p className="text-[11px] text-[#9d848b]">
                            El primer segmento en vivo tarda ~1 minuto
                          </p>
                        </>
                      )}
                    </div>
                  )}
                  <div className="absolute top-2 left-2 z-10 flex items-center gap-1.5 px-2 py-1 rounded-full bg-black/70 border border-[#e11d48]/60 backdrop-blur">
                    <span className="w-2 h-2 rounded-full bg-[#f43f5e] live-dot-pulse" />
                    <span className="text-[10px] font-bold tracking-wider text-white">EN VIVO</span>
                  </div>
                  <div className="absolute top-2 right-2 z-10 px-2 py-1 rounded-full bg-black/70 text-[10px] font-mono-tabular text-white/90">
                    {formatBroadcastClock(liveElapsed)}
                  </div>
                  {liveSession && (
                    <button
                      type="button"
                      onClick={() => void handleStopLive()}
                      className="absolute bottom-2 right-2 z-10 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[#e11d48] hover:bg-[#be123c] text-white text-[11px] font-bold shadow-lg cursor-pointer"
                    >
                      <Square className="w-3 h-3" />
                      Detener
                    </button>
                  )}
                </div>
              </div>
              <div className="px-4 py-2.5 flex items-center justify-between gap-2 text-[11px] text-[#9d848b]">
                <span className="truncate">{character.name} transmitiendo en vivo</span>
                <span>
                  {liveError || liveStatus === 'error'
                    ? 'Sin señal'
                    : liveSlots.a || liveSlots.b
                      ? 'Streaming GPU'
                      : 'Preparando…'}
                </span>
              </div>
              {liveError && (liveSlots.a || liveSlots.b) && (
                <div className="px-4 pb-3 text-xs text-[#fda4af]">{liveError}</div>
              )}
            </section>
          )}

          {chatEntries.map((entry) => {
            const isUser = entry.role === 'user';
            if (entry.photoPending) {
              return (
                <div key={entry.id} className="candy-msg-in flex justify-start">
                  <div className="candy-bubble--assistant rounded-3xl px-4 py-3 max-w-[85%] sm:max-w-[75%]">
                    <div className="flex items-center gap-2 text-[13px] text-[#fda4af]">
                      <Loader2 className="w-4 h-4 animate-spin text-[#e11d48] shrink-0" />
                      <span>{entry.text || 'Generando foto…'}</span>
                    </div>
                  </div>
                </div>
              );
            }

            if (entry.photo) {
              return (
                <div key={entry.id} className="candy-msg-in flex justify-start">
                  <div className="max-w-[85%] sm:max-w-[75%]">
                    <div className="candy-bubble--assistant rounded-3xl overflow-hidden p-1.5">
                      <img
                        src={entry.photo.url}
                        alt={entry.photo.caption || `Foto de ${character.name}`}
                        referrerPolicy="no-referrer"
                        className="w-full max-w-[260px] max-h-[360px] object-cover rounded-[20px] block bg-pink-50"
                      />
                      {entry.text && (
                        <p className="px-3 pt-2 pb-2 text-[13px] leading-relaxed text-[#ecd8dd]">
                          {entry.text}
                        </p>
                      )}
                    </div>
                    {onOpenGallery && (
                      <button
                        type="button"
                        onClick={onOpenGallery}
                        className="mt-1.5 ml-1 inline-flex items-center gap-1.5 text-[11px] font-semibold text-[#f43f5e] hover:text-[#f43f5e] cursor-pointer"
                      >
                        <Images className="w-3.5 h-3.5" />
                        Ver galería
                      </button>
                    )}
                  </div>
                </div>
              );
            }

            if (entry.video) {
              return (
                <div key={entry.id} className="candy-msg-in flex justify-start">
                  <div className="max-w-[85%] sm:max-w-[75%]">
                    <div className="candy-bubble--assistant rounded-3xl overflow-hidden p-1.5">
                      <video
                        src={entry.video.url}
                        poster={entry.video.poster}
                        controls
                        muted
                        loop
                        playsInline
                        preload="metadata"
                        className="w-full max-w-[240px] aspect-[9/16] object-cover rounded-[20px] block bg-black"
                      />
                      {entry.text && (
                        <p className="px-3 pt-2 pb-2 text-[13px] leading-relaxed text-[#ecd8dd]">
                          {entry.text}
                        </p>
                      )}
                    </div>
                  </div>
                </div>
              );
            }

            return (
              <div
                key={entry.id}
                className={`candy-msg-in flex ${isUser ? 'justify-end' : 'justify-start'}`}
              >
                <div
                  className={`max-w-[86%] sm:max-w-[75%] rounded-3xl px-4 py-2.5 ${
                    isUser
                      ? 'candy-bubble--user'
                      : 'candy-bubble--assistant'
                  }`}
                >
                  {isUser ? (
                    <p className="text-[14px] leading-relaxed whitespace-pre-wrap break-words text-white">
                      {entry.text}
                    </p>
                  ) : (
                    <>
                      <p className="text-[14px] leading-relaxed whitespace-pre-wrap break-words text-[#f7e9ec]">
                        {parseRoleplaySegments(entry.text).map((seg, segIdx) => {
                          if (seg.type === 'action') {
                            return (
                              <em key={segIdx} className="italic text-[#9d848b]">
                                *{seg.text}*
                              </em>
                            );
                          }
                          return <span key={segIdx}>{seg.text}</span>;
                        })}
                      </p>
                      {entry.text && lastAssistantBubbleText(entry)}
                    </>
                  )}
                </div>
              </div>
            );
          })}

          {showTypingDots && (
            <div className="candy-msg-in flex justify-start">
              <div className="candy-bubble--assistant rounded-3xl px-4 py-3 flex items-center gap-1.5">
                <span
                  className="w-2 h-2 rounded-full bg-[#e11d48] animate-typing-dot"
                  style={{ animationDelay: '0ms' }}
                />
                <span
                  className="w-2 h-2 rounded-full bg-[#e11d48] animate-typing-dot"
                  style={{ animationDelay: '180ms' }}
                />
                <span
                  className="w-2 h-2 rounded-full bg-[#e11d48] animate-typing-dot"
                  style={{ animationDelay: '360ms' }}
                />
              </div>
            </div>
          )}
          <div ref={messagesEndRef} />
        </div>
      </div>

      {/* Composer fijo abajo */}
      <div className="relative z-20 shrink-0 px-3 sm:px-6 pb-[max(0.65rem,env(safe-area-inset-bottom))] pt-1.5 bg-gradient-to-t from-[#090607] via-[#090607]/95 to-transparent">
        <div className="mx-auto w-full max-w-2xl space-y-1.5">
          {mediaJobLabel && (
            <div className="px-3 py-2 rounded-2xl bg-white/95 border border-pink-200 text-xs text-[#fda4af] flex items-center gap-2 shadow-sm">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-[#e11d48] shrink-0" />
              <span className="min-w-0 flex-1 break-words">
                {mediaJobLabel} · {mediaJobElapsed}s
              </span>
            </div>
          )}

          {(micHint || chatError || audioState.error || audioState.warning || autodetectBanner) && (
            <div className="px-3 py-2 rounded-2xl bg-white/95 border border-pink-200 text-xs text-[#fda4af] flex items-center justify-between gap-2 shadow-sm">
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
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full candy-gradient text-white font-semibold cursor-pointer"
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
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full candy-gradient text-white font-semibold disabled:opacity-50 cursor-pointer"
                  >
                    {autodetectingModel ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <Sparkles className="w-3 h-3" />
                    )}
                    <span>{autodetectingModel ? 'Probando...' : 'Autodetectar'}</span>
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
                    className="text-[#9d848b] hover:text-[#f7e9ec] shrink-0 cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>
          )}

          {(suggestLoading || suggestions.length > 0) && (
            <div className="flex items-stretch gap-1.5">
              <div className="flex-1 min-w-0 flex gap-2 overflow-x-auto no-scrollbar pb-0.5">
                {suggestLoading && suggestions.length === 0 && (
                  <span className="inline-flex items-center gap-1.5 h-10 px-3.5 rounded-full candy-chip text-[12px]">
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-[#e11d48]" />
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
                    className="candy-chip inline-flex items-center gap-1.5 h-10 shrink-0 max-w-[80%] px-3.5 rounded-full border text-[12px] font-medium leading-tight cursor-pointer"
                    title="Tocar para completar el mensaje"
                  >
                    {item.kind === 'photo' && (
                      <Images className="w-3.5 h-3.5 shrink-0 text-[#f43f5e]" />
                    )}
                    <span className="truncate">{item.text}</span>
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => void requestSuggestions({ force: true })}
                disabled={suggestLoading || !lastAssistantMsg}
                className="h-10 w-10 shrink-0 flex items-center justify-center rounded-full candy-chip disabled:opacity-40 cursor-pointer"
                aria-label="Sugerir otras respuestas"
                title="Sugerir otras respuestas"
              >
                {suggestLoading ? (
                  <Loader2 className="w-4 h-4 animate-spin text-[#e11d48]" />
                ) : (
                  <RefreshCw className="w-4 h-4" />
                )}
              </button>
            </div>
          )}

          {/* Ayuda de modo libre /sd */}
          {/^\/sd(\s|$)/i.test(input.trim()) && (
            <div className="rounded-2xl border border-[#3b1a22] bg-[#130c0f] px-3 py-2 text-[11px] text-[#e9cfd5] leading-relaxed">
              <span className="font-semibold text-[#fda4af]">Modo libre:</span>{' '}
              <span className="font-mono">/sd &lt;prompt&gt;</span> genera la imagen con tu prompt exacto
              (sin LLM ni prefijo del personaje; suma el Common Prompt Prefix global).{' '}
              <span className="font-mono">/sd raw_last</span> usa el último mensaje del chat tal cual.
            </div>
          )}
          {!/^\/sd(\s|$)/i.test(input.trim()) && (
            <div className="flex justify-end pr-1 -mb-1 text-[10px] text-[#9d848b] select-none">
              /sd prompt · /sd raw_last
            </div>
          )}

          {/* Input fijo con botón circular */}
          <div className="flex items-end gap-2">
            <div className="flex-1 min-w-0 flex items-center gap-1 rounded-[26px] bg-white border border-[#2e1a21] shadow-[0_6px_24px_rgba(190,110,180,0.14)] pl-4 pr-1.5 py-1.5">
              <input
                ref={inputRef}
                type="text"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onFocus={() => {
                  scheduleSuggestions();
                  window.setTimeout(() => {
                    inputRef.current?.scrollIntoView({ block: 'nearest' });
                  }, 250);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleSubmit();
                  }
                }}
                placeholder={`Mensaje a ${character.name}...`}
                className="flex-1 min-w-0 h-[42px] bg-transparent border-0 px-0 text-[15px] text-[#f7e9ec] placeholder:text-[#7d6a70] focus:outline-none"
              />
              <button
                type="button"
                onClick={handleToggleMic}
                className={`h-11 w-11 rounded-full flex items-center justify-center shrink-0 transition-colors cursor-pointer ${
                  isListening
                    ? 'bg-red-500 text-white animate-pulse'
                    : 'text-[#fda4af] hover:bg-pink-50 hover:text-[#f43f5e]'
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

            {isGenerating ? (
              <button
                type="button"
                onClick={onStopGeneration}
                className="h-12 w-12 rounded-full bg-red-500 text-white hover:bg-red-600 flex items-center justify-center shrink-0 shadow-[0_6px_18px_rgba(239,68,68,0.3)] transition-colors cursor-pointer"
                aria-label="Detener respuesta"
                title="Detener"
              >
                <Square className="w-4 h-4 fill-current" />
              </button>
            ) : (
              <button
                type="button"
                onClick={handleSubmit}
                disabled={!input.trim()}
                className="candy-gradient h-12 w-12 rounded-full text-white disabled:opacity-40 disabled:shadow-none flex items-center justify-center shrink-0 shadow-[0_6px_18px_rgba(244,63,142,0.32)] transition-all hover:scale-[1.03] cursor-pointer"
                aria-label="Enviar mensaje"
                title="Enviar"
              >
                <Send className="w-5 h-5" />
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Menú: bottom-sheet en móvil, panel lateral en desktop */}
      {menuOpen && (
        <div
          className="absolute inset-0 z-50 bg-[#f7e9ec]/35 backdrop-blur-sm flex items-end sm:items-stretch sm:justify-end"
          onClick={() => {
            setMenuOpen(false);
            setEditingLast(false);
          }}
        >
          <div
            className="candy-sheet w-full sm:w-[360px] max-h-[88dvh] sm:max-h-none sm:h-full rounded-t-[28px] sm:rounded-none sm:rounded-l-[28px] flex flex-col overflow-hidden text-[#f7e9ec]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="h-[52px] px-4 flex items-center justify-between border-b border-[#2e1a21] shrink-0">
              <span className="font-display text-sm font-bold">Opciones</span>
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  setEditingLast(false);
                }}
                className="w-10 h-10 rounded-full flex items-center justify-center text-[#9d848b] hover:text-[#f7e9ec] hover:bg-pink-50 cursor-pointer"
                aria-label="Cerrar menú"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-5">
              <div className="space-y-2">
                <div className="text-[11px] uppercase tracking-wide text-[#8f7a81] font-semibold">
                  Escena y voz
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => onToggleAutoPlay()}
                    className={`flex items-center gap-2 px-3 py-2 text-xs font-medium rounded-2xl border cursor-pointer ${
                      ttsConfig.autoPlay
                        ? 'border-pink-200 bg-[#1b0d12] text-[#f43f5e]'
                        : 'border-[#2e1a21] bg-white text-[#d3bcc2]'
                    }`}
                  >
                    {ttsConfig.autoPlay ? (
                      <Volume2 className="w-4 h-4" />
                    ) : (
                      <VolumeX className="w-4 h-4" />
                    )}
                    <span>{ttsConfig.autoPlay ? 'Voz auto: Sí' : 'Voz auto: No'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      openPortraitVisor();
                    }}
                    className="min-h-[44px] flex items-center gap-2 px-3 py-2 text-xs font-medium rounded-2xl border border-[#2e1a21] bg-white text-[#d3bcc2] hover:border-pink-200 cursor-pointer"
                  >
                    <Maximize2 className="w-4 h-4 text-[#f43f5e]" />
                    <span>Ver foto</span>
                  </button>

                  {onOpenGallery && (
                    <button
                      type="button"
                      onClick={() => {
                        setMenuOpen(false);
                        onOpenGallery();
                      }}
                      className="min-h-[44px] flex items-center gap-2 px-3 py-2 text-xs font-medium rounded-2xl border border-[#2e1a21] bg-white text-[#d3bcc2] hover:border-pink-200 cursor-pointer"
                    >
                      <Images className="w-4 h-4 text-[#f43f5e]" />
                      <span>Galería</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      onContinue();
                    }}
                    disabled={isGenerating}
                    className="min-h-[44px] flex items-center gap-2 px-3 py-2 text-xs font-medium rounded-2xl border border-[#2e1a21] bg-white text-[#d3bcc2] hover:border-pink-200 disabled:opacity-40 cursor-pointer"
                  >
                    <Sparkles className="w-4 h-4 text-[#f43f5e]" />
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
                    className="min-h-[44px] flex items-center gap-2 px-3 py-2 text-xs font-medium rounded-2xl border border-[#2e1a21] bg-white text-[#d3bcc2] hover:border-pink-200 disabled:opacity-40 cursor-pointer"
                  >
                    <RotateCcw className="w-4 h-4" />
                    <span>Regenerar</span>
                  </button>
                </div>

                {mediaAvailable && (onGeneratePhoto || onGenerateVideo) && (
                  <div className="space-y-2 pt-1">
                    <div className="text-[11px] uppercase tracking-wide text-[#8f7a81] font-semibold">
                      Medios
                    </div>

                    {onGeneratePhoto && (
                      <button
                        type="button"
                        onClick={() => {
                          setMenuOpen(false);
                          onGeneratePhoto();
                        }}
                        disabled={generatingPhoto}
                        className="w-full min-h-[44px] flex items-center justify-center gap-2 px-3 py-2 text-sm font-semibold rounded-2xl candy-gradient text-white disabled:opacity-40 cursor-pointer"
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
                        className="w-full min-h-[44px] flex items-center justify-center gap-2 px-3 py-2 text-sm font-semibold rounded-2xl border border-pink-200 bg-[#1b0d12] text-[#f43f5e] hover:bg-pink-100 disabled:opacity-40 cursor-pointer"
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

                    {mediaAvailable && (
                      <button
                        type="button"
                        onClick={() => {
                          setMenuOpen(false);
                          void handleStartLive();
                        }}
                        disabled={liveStarting || Boolean(liveSession)}
                        className="w-full min-h-[44px] flex items-center justify-center gap-2 px-3 py-2 text-sm font-semibold rounded-2xl border border-[#7f1d1d] bg-[#1f0c12] text-[#fda4af] hover:bg-[#2a1018] disabled:opacity-40 cursor-pointer"
                      >
                        {liveStarting ? (
                          <Loader2 className="w-4 h-4 animate-spin" />
                        ) : (
                          <Radio className="w-4 h-4" />
                        )}
                        <span>{liveSession ? 'Transmitiendo en vivo…' : 'Transmitir en vivo'}</span>
                      </button>
                    )}

                    {onSelectAdultPreset && (
                      <button
                        type="button"
                        onClick={() => {
                          setMenuOpen(false);
                          setPresetSheetOpen(true);
                        }}
                        className="w-full min-h-[44px] flex items-center justify-center gap-2 px-3 py-2 text-sm font-semibold rounded-2xl border border-[#e11d48]/70 bg-[#1b0a10] text-[#fda4af] hover:bg-[#2a1018] cursor-pointer"
                      >
                        <Flame className="w-4 h-4" />
                        <span>
                          {activeAdultPreset
                            ? `Preset +18: ${activeAdultPreset.name}`
                            : 'Presets +18 / Contenido adulto'}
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
                      className="min-h-[44px] flex-1 flex items-center justify-center gap-2 px-3 py-2 text-xs font-semibold rounded-2xl candy-gradient text-white cursor-pointer"
                    >
                      {isSpeaking ? (
                        <Pause className="w-4 h-4" />
                      ) : (
                        <Play className="w-4 h-4" />
                      )}
                      <span>{isSpeaking ? 'Pausar voz' : 'Escuchar último'}</span>
                    </button>

                    {audioState.activeMessageId && (
                      <button
                        type="button"
                        onClick={onStopAudio}
                        className="p-2.5 rounded-2xl border border-[#2e1a21] bg-white hover:bg-pink-50 cursor-pointer"
                        aria-label="Detener audio"
                      >
                        <Square className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                )}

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
                      className="flex-1 min-h-[44px] flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium rounded-2xl border border-[#2e1a21] bg-white text-[#d3bcc2] hover:border-pink-200 cursor-pointer"
                    >
                      <Edit3 className="w-4 h-4" />
                      <span>Editar último</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onDeleteMessage(lastMessage.id);
                        setMenuOpen(false);
                      }}
                      disabled={isGenerating}
                      className="min-h-[44px] flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium rounded-2xl border border-rose-200 bg-rose-50 text-rose-600 hover:bg-rose-100 disabled:opacity-40 cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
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
                      className="w-full rounded-2xl bg-[#120c0f] border border-[#2e1a21] px-3 py-2 text-xs text-[#f7e9ec] focus:outline-none focus:border-pink-300"
                    />
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          onEditMessage(lastMessage.id, editDraft);
                          setEditingLast(false);
                        }}
                        className="flex items-center gap-1 px-3 py-2 text-xs font-semibold rounded-full candy-gradient text-white cursor-pointer"
                      >
                        <Check className="w-3.5 h-3.5" />
                        <span>Guardar</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingLast(false)}
                        className="px-3 py-2 text-xs font-medium rounded-full bg-[#1b0d12] text-[#d3bcc2] cursor-pointer"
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
                  className="w-full min-h-[44px] flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium rounded-2xl border border-[#2e1a21] bg-white text-[#d3bcc2] hover:border-pink-200 disabled:opacity-40 cursor-pointer"
                >
                  <RotateCcw className="w-4 h-4" />
                  <span>Reiniciar escena</span>
                </button>

                {onDeleteConversation && (
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      onDeleteConversation();
                    }}
                    disabled={isGenerating}
                    className="w-full min-h-[44px] flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium rounded-2xl border border-rose-200 bg-rose-50 text-rose-600 hover:bg-rose-100 disabled:opacity-40 cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                    <span>Borrar conversación</span>
                  </button>
                )}
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] uppercase tracking-wide text-[#8f7a81] font-semibold">
                    Personajes
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      onCreateCharacter();
                    }}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-[#e11d48] hover:text-[#f43f5e] cursor-pointer"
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
                        className={`w-full flex items-center gap-2.5 p-2 rounded-2xl text-left transition-colors cursor-pointer ${
                          active
                            ? 'bg-[#1b0d12] border border-pink-200'
                            : 'hover:bg-pink-50/60 border border-transparent'
                        }`}
                      >
                        <Avatar src={c.avatar} name={c.name} size="header" online />
                        <div className="min-w-0 flex-1">
                          <div className="text-xs font-semibold text-[#f7e9ec] truncate">
                            {c.name}
                          </div>
                          <div className="text-[11px] text-[#9d848b] truncate">
                            {c.tagline}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-1.5 pt-2 border-t border-[#2e1a21]">
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    onOpenConfigModal('profile');
                  }}
                  className="w-full min-h-[44px] flex items-center gap-2.5 px-3 py-2 text-xs font-medium rounded-2xl hover:bg-pink-50 text-[#ecd8dd] cursor-pointer"
                >
                  <User className="w-4 h-4 text-[#f43f5e]" />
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
                    className="w-full min-h-[44px] flex items-center gap-2.5 px-3 py-2 text-xs font-semibold rounded-2xl bg-[#1b0d12] border border-pink-200 text-[#f43f5e] hover:bg-pink-100 disabled:opacity-50 cursor-pointer"
                  >
                    {autodetectingModel ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Sparkles className="w-4 h-4 text-[#f43f5e]" />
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
                  className="w-full min-h-[44px] flex items-center gap-2.5 px-3 py-2 text-xs font-medium rounded-2xl hover:bg-pink-50 text-[#ecd8dd] cursor-pointer"
                >
                  <Settings className="w-4 h-4 text-[#f43f5e]" />
                  <span>
                    Configurar (
                    {chatConfig.customModel || 'modelo'}
                    )
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    onNavigateTab('characters');
                  }}
                  className="w-full min-h-[44px] flex items-center gap-2.5 px-3 py-2 text-xs font-medium rounded-2xl hover:bg-pink-50 text-[#ecd8dd] cursor-pointer"
                >
                  <Users className="w-4 h-4 text-[#9d848b]" />
                  <span>Personajes y Voz</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    onNavigateTab('worlds');
                  }}
                  className="w-full min-h-[44px] flex items-center gap-2.5 px-3 py-2 text-xs font-medium rounded-2xl hover:bg-pink-50 text-[#ecd8dd] cursor-pointer"
                >
                  <Globe className="w-4 h-4 text-[#9d848b]" />
                  <span>Mundos</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    if (typeof window !== 'undefined') {
                      window.location.hash = '#adult-preset-creator';
                    }
                    onOpenChatSettings();
                  }}
                  className="w-full min-h-[44px] flex items-center gap-2.5 px-3 py-2 text-xs font-medium rounded-2xl hover:bg-pink-50 text-[#ecd8dd] cursor-pointer"
                >
                  <Wand2 className="w-4 h-4 text-[#f43f5e]" />
                  <span>Creador de presets adulto</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    onOpenChatSettings();
                  }}
                  className="w-full min-h-[44px] flex items-center gap-2.5 px-3 py-2 rounded-2xl hover:bg-pink-50 text-xs font-medium text-[#ecd8dd] cursor-pointer"
                >
                  <Sliders className="w-4 h-4 text-[#9d848b]" />
                  <span>Motores y Backup</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Bottom-sheet de Presets +18 accesible desde el chat */}
      {presetSheetOpen && (
        <div className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center">
          <button
            type="button"
            aria-label="Cerrar presets +18"
            onClick={() => setPresetSheetOpen(false)}
            className="absolute inset-0 bg-black/75 backdrop-blur-sm cursor-pointer"
          />
          <div className="relative w-full sm:max-w-2xl max-h-[88dvh] overflow-y-auto rounded-t-[28px] sm:rounded-3xl border border-[#7f1d1d]/70 bg-[#090607] text-[#f7e9ec] shadow-2xl p-4 sm:p-5">
            <div className="flex items-start justify-between gap-3 mb-3">
              <div>
                <h3 className="flex items-center gap-2 text-base font-bold text-[#f7e9ec]">
                  <Flame className="w-4 h-4 text-[#f43f5e]" />
                  Presets +18 / Contenido adulto
                </h3>
                <p className="text-[11px] text-[#b99aa1] mt-1">
                  Se aplican al chat, foto, video y vivo de {character.name}. Solo adultos 18+.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPresetSheetOpen(false)}
                className="w-10 h-10 rounded-full flex items-center justify-center border border-[#3b1520] bg-[#130c0f] text-[#fda4af] hover:bg-[#2a1018] cursor-pointer shrink-0"
                aria-label="Cerrar"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {adultPresetNotice && (
              <div className="mb-3 rounded-lg border border-[#e11d48]/60 bg-[#1b0a10] px-3 py-2 text-[11px] text-[#fecdd3]">
                {adultPresetNotice}
              </div>
            )}
            {onSelectAdultPreset ? (
              <AdultPresetPicker
                selectedId={activeAdultPresetId || character.adultPresetId || null}
                onSelect={onSelectAdultPreset}
              />
            ) : (
              <p className="text-xs text-[#b99aa1]">
                El selector de presets no está disponible en esta vista.
              </p>
            )}
          </div>
        </div>
      )}

      {/* Fullscreen Visor (fallback si no lo controla App) */}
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
