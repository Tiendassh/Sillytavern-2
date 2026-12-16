import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, Menu, MessageCircle, Plus, Search, Settings, SlidersHorizontal, Trash2, Upload, Users, X } from 'lucide-react';
import type {
  AutodetectChatResponse,
  CharacterCard,
  ChatMessage,
  ChatModelConfig,
  ChatSession,
  ImageGenConfig,
  MediaJobState,
  MediaProviderStatus,
  MotorPresetCollection,
  PromptProfilesFile,
  SceneState,
  ServerConfigInfo,
  TtsConfig,
  UnifiedWorkspaceBundle,
  UserPersona,
  UserProfile,
  WavVoiceAsset,
  WorldInfo,
} from './types/tavern';
import {
  CAMI_POST_HISTORY_NOTE,
  CAMI_ROLEPLAY_SYSTEM_PROMPT,
  createBlankWorkspaceState,
  DEFAULT_CHAT_CONFIG,
  DEFAULT_IMAGE_GEN_CONFIG,
  DEFAULT_MOTOR_PRESET_COLLECTION,
  DEFAULT_TTS_CONFIG,
  DEFAULT_USER_PERSONA,
  DEFAULT_WORLDS,
  mergeMotorPresetCollection,
  PRESET_CHARACTERS,
} from './data/presets';
import { getAdultPresetById } from './data/adultPresets';
import { normalizeImageGenConfig } from './data/sdPresets';
import { Avatar } from './components/Avatar';
import { ChatView } from './components/ChatView';
import { CharacterEditorView } from './components/CharacterEditorView';
import { LorebookView } from './components/LorebookView';
import { SettingsView } from './components/SettingsView';
import { ConfigMenuModal, type ConfigTabId } from './components/ConfigMenuModal';
import { FullscreenImageVisor } from './components/FullscreenImageVisor';
import { PhotoGalleryModal } from './components/PhotoGalleryModal';
import { ImportCharactersModal } from './components/ImportCharactersModal';
import {
  applyTavernMacros,
  buildUnifiedBundle,
  parseUnifiedWorkspaceJson,
  synthesizeSpeechAudio,
  type TtsSynthesisResult,
} from './utils/tavernHelpers';
import {
  createDefaultModelParams,
  createDefaultStudioConfig,
  migrateStudioConfig,
  resolveStopSequenceForRuntime,
  type OllamaStudioConfig,
} from './utils/ollamaConfigSchema';
import {
  advanceSceneStateAfterTurn,
  analyzeUserMessageHeuristically,
  createDefaultSceneState,
  createDefaultUserProfile,
  DEFAULT_OPENROUTER_MODEL,
  DEFAULT_PHOTO_RANDOM_CHANCE,
  evaluatePhotoTrigger,
  extractLearningsFromUserMessage,
  getCharacterAddressName,
  getUserUiName,
  isOpenRouterEndpoint,
  migrateSceneState,
  migrateUserProfile,
  normalizeChatBaseUrl,
  parseEstadoBlock,
  parsePhotoRequest,
  parseVideoRequest,
  serializeChatMessageForModel,
  stripEstadoForDisplay,
} from './utils/roleplayCore';
import { apiFetch, initTelegramMiniApp } from './utils/telegram';

type ActiveTab = 'chat' | 'characters' | 'worlds' | 'settings';

const STORAGE_KEYS = {
  characters: 'stv_v2_characters',
  activeCharId: 'stv_v2_active_char',
  worlds: 'stv_v2_worlds',
  sessions: 'stv_v2_sessions',
  userPersona: 'stv_v2_persona',
  userProfile: 'stv_v2_user_profile',
  sceneStates: 'stv_v2_scene_states',
  ttsConfig: 'stv_v2_tts_config',
  chatConfig: 'stv_v2_chat_config',
  imageConfig: 'stv_v2_image_config',
  motorPresets: 'stv_v2_motor_presets',
};

function normalizeMediaProvider(value: unknown): ChatModelConfig['mediaProvider'] {
  return value === 'legacy' || value === 'local-slideshow' ? value : 'local';
}

async function avatarToDataUrl(avatar?: string): Promise<string | undefined> {
  const raw = (avatar || '').trim();
  if (!raw) return undefined;
  if (raw.startsWith('data:image/')) return raw;
  try {
    const res = await fetch(raw);
    if (!res.ok) return /^https?:\/\//i.test(raw) ? raw : undefined;
    const blob = await res.blob();
    if (!blob.type.startsWith('image/')) return /^https?:\/\//i.test(raw) ? raw : undefined;
    return await new Promise<string | undefined>((resolve) => {
      const reader = new FileReader();
      reader.onload = () =>
        resolve(typeof reader.result === 'string' ? reader.result : undefined);
      reader.onerror = () => resolve(undefined);
      reader.readAsDataURL(blob);
    });
  } catch {
    return /^https?:\/\//i.test(raw) ? raw : undefined;
  }
}

function readStored<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function buildInitialGreeting(
  char: CharacterCard,
  userName: string
): ChatMessage {
  return {
    id: `msg-greet-${Date.now().toString(36)}`,
    role: 'assistant',
    swipes: [applyTavernMacros(char.firstMessage, char.name, userName)],
    swipeIndex: 0,
    timestamp: Date.now(),
  };
}

export default function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('chat');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [galleryOpen, setGalleryOpen] = useState(false);
  const [galleryCharId, setGalleryCharId] = useState<string | null>(null);
  const [galleryRefresh, setGalleryRefresh] = useState(0);
  const [charSearch, setCharSearch] = useState('');
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [importStatus, setImportStatus] = useState<
    { kind: 'ok' | 'error'; text: string } | null
  >(null);

  const [characters, setCharacters] = useState<CharacterCard[]>(() =>
    readStored(STORAGE_KEYS.characters, PRESET_CHARACTERS)
  );
  const [activeCharId, setActiveCharId] = useState<string>(() =>
    readStored(STORAGE_KEYS.activeCharId, PRESET_CHARACTERS[0].id)
  );
  const [worlds, setWorlds] = useState<WorldInfo[]>(() =>
    readStored(STORAGE_KEYS.worlds, DEFAULT_WORLDS)
  );
  const [userPersona, setUserPersona] = useState<UserPersona>(() => {
    const stored = readStored(STORAGE_KEYS.userPersona, DEFAULT_USER_PERSONA);
    const cleanName = stored.name?.trim() || 'Usuario';
    return { ...stored, name: cleanName };
  });
  const [userProfile, setUserProfile] = useState<UserProfile>(() =>
    migrateUserProfile(readStored(STORAGE_KEYS.userProfile, createDefaultUserProfile()))
  );
  const [sceneStates, setSceneStates] = useState<Record<string, SceneState>>(() =>
    readStored(STORAGE_KEYS.sceneStates, {})
  );
  const [ttsConfig, setTtsConfig] = useState<TtsConfig>(() =>
    readStored(STORAGE_KEYS.ttsConfig, DEFAULT_TTS_CONFIG)
  );
  const [chatConfig, setChatConfig] = useState<ChatModelConfig>(() => {
    const stored = readStored(STORAGE_KEYS.chatConfig, DEFAULT_CHAT_CONFIG);
    const cleanBase = normalizeChatBaseUrl(stored.customBaseUrl || '');
    return {
      ...DEFAULT_CHAT_CONFIG,
      ...stored,
      provider: 'custom',
      customBaseUrl: cleanBase || 'http://127.0.0.1:11434',
      customModel: (stored.customModel || '').trim() || 'llama3.2:3b',
      photoRandomChance:
        typeof stored.photoRandomChance === 'number'
          ? stored.photoRandomChance
          : DEFAULT_PHOTO_RANDOM_CHANCE,
      mediaMode:
        stored.mediaMode === 'off' ||
        stored.mediaMode === 'video' ||
        stored.mediaMode === 'both'
          ? stored.mediaMode
          : 'image',
      mediaProvider: normalizeMediaProvider(stored.mediaProvider),
      videoEndpointUrl: (stored.videoEndpointUrl || '').trim(),
      adultMode: stored.adultMode === true,
    };
  });
  const [imageConfig, setImageConfig] = useState<ImageGenConfig>(() =>
    normalizeImageGenConfig({
      ...DEFAULT_IMAGE_GEN_CONFIG,
      ...readStored(STORAGE_KEYS.imageConfig, DEFAULT_IMAGE_GEN_CONFIG),
    })
  );
  const [motorPresets, setMotorPresets] = useState<MotorPresetCollection>(() =>
    mergeMotorPresetCollection(
      readStored(STORAGE_KEYS.motorPresets, DEFAULT_MOTOR_PRESET_COLLECTION)
    )
  );
  const [sessions, setSessions] = useState<Record<string, ChatSession>>(() =>
    readStored(STORAGE_KEYS.sessions, {})
  );
  const [wavVoices, setWavVoices] = useState<WavVoiceAsset[]>([]);
  const [serverInfo, setServerInfo] = useState<ServerConfigInfo | null>(null);
  const [studioConfig, setStudioConfig] = useState<OllamaStudioConfig>(() =>
    createDefaultStudioConfig(chatConfig.customModel, characters)
  );
  const [configMenuOpen, setConfigMenuOpen] = useState(false);
  const [configMenuTab, setConfigMenuTab] = useState<ConfigTabId>('models');
  const [avatarVisorOpen, setAvatarVisorOpen] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);
  const [generatingPhoto, setGeneratingPhoto] = useState(false);
  const [generatingVideo, setGeneratingVideo] = useState(false);
  const [mediaJobLabel, setMediaJobLabel] = useState<string | null>(null);
  const [mediaJobElapsed, setMediaJobElapsed] = useState(0);
  const [promptProfiles, setPromptProfiles] = useState<PromptProfilesFile | null>(null);
  const [adultPresetNotice, setAdultPresetNotice] = useState<string | null>(null);
  const [mediaStatus, setMediaStatus] = useState<MediaProviderStatus | null>(null);
  const [autodetectingModel, setAutodetectingModel] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);
  const [serverHydrated, setServerHydrated] = useState(false);
  const [settingsHydrated, setSettingsHydrated] = useState(false);

  const abortControllerRef = useRef<AbortController | null>(null);

  // Audio playback state
  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const [activeMessageId, setActiveMessageId] = useState<string | null>(null);
  const [loadingMessageId, setLoadingMessageId] = useState<string | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [audioError, setAudioError] = useState<string | null>(null);
  const [audioWarning, setAudioWarning] = useState<string | null>(null);
  const [cachedAudio, setCachedAudio] = useState<
    Record<string, TtsSynthesisResult>
  >({});

  const activeCharacter = useMemo(
    () =>
      characters.find((c) => c.id === activeCharId) ??
      characters[0] ??
      PRESET_CHARACTERS[0],
    [characters, activeCharId]
  );

  const linkedWorld = useMemo(
    () => worlds.find((w) => w.id === activeCharacter.worldId),
    [worlds, activeCharacter.worldId]
  );

  const effectiveUiUserName = useMemo(
    () => getUserUiName(userProfile, userPersona.name),
    [userProfile, userPersona.name]
  );

  const effectiveAddressUserName = useMemo(
    () => getCharacterAddressName(userProfile, userPersona.name),
    [userProfile, userPersona.name]
  );

  const effectiveUserPersona = useMemo<UserPersona>(
    () => ({
      ...userPersona,
      name: effectiveUiUserName,
    }),
    [userPersona, effectiveUiUserName]
  );

  const activeSceneState = useMemo<SceneState>(
    () =>
      sceneStates[activeCharacter.id]
        ? migrateSceneState(sceneStates[activeCharacter.id], activeCharacter)
        : createDefaultSceneState(activeCharacter),
    [sceneStates, activeCharacter]
  );

  const unifiedBundle = useMemo(
    () =>
      buildUnifiedBundle({
        usuario: effectiveUserPersona,
        mundos: worlds,
        personajes: characters,
        chats: sessions,
        personajeActivoId: activeCharacter.id,
      }),
    [effectiveUserPersona, worlds, characters, sessions, activeCharacter.id]
  );

  const unifiedJsonPreview = useMemo(
    () => JSON.stringify(unifiedBundle, null, 2),
    [unifiedBundle]
  );

  const refreshWavVoices = useCallback(async () => {
    try {
      const res = await apiFetch('/api/wav-voices');
      if (!res.ok) return;
      const data = (await res.json()) as { voices?: WavVoiceAsset[] };
      if (Array.isArray(data.voices)) {
        setWavVoices(data.voices);
      }
    } catch {
      // Ignore transient errors
    }
  }, []);

  const applyBundleState = useCallback((bundle: UnifiedWorkspaceBundle) => {
    const cleanName = bundle.usuario.name?.trim() || 'Usuario';
    setUserPersona({ ...bundle.usuario, name: cleanName });
    setWorlds(bundle.mundos);
    setCharacters(bundle.personajes);
    setSessions(bundle.chats);
    setActiveCharId(bundle.personajeActivoId || bundle.personajes[0]?.id || '');
    setCachedAudio({});
    setAudioError(null);
    setAudioWarning(null);
    setChatError(null);
  }, []);

  // Persist locally
  useEffect(() => {
    localStorage.setItem(STORAGE_KEYS.characters, JSON.stringify(characters));
  }, [characters]);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEYS.activeCharId, JSON.stringify(activeCharId));
  }, [activeCharId]);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEYS.worlds, JSON.stringify(worlds));
  }, [worlds]);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEYS.userPersona, JSON.stringify(userPersona));
  }, [userPersona]);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEYS.userProfile, JSON.stringify(userProfile));
  }, [userProfile]);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEYS.sceneStates, JSON.stringify(sceneStates));
  }, [sceneStates]);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEYS.ttsConfig, JSON.stringify(ttsConfig));
  }, [ttsConfig]);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEYS.chatConfig, JSON.stringify(chatConfig));
  }, [chatConfig]);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEYS.imageConfig, JSON.stringify(imageConfig));
  }, [imageConfig]);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEYS.motorPresets, JSON.stringify(motorPresets));
  }, [motorPresets]);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEYS.sessions, JSON.stringify(sessions));
  }, [sessions]);

  // Sync unified workspace file to server so phone/PC/Telegram share workspace.json
  useEffect(() => {
    if (!serverHydrated) return;
    const timer = setTimeout(() => {
      void apiFetch('/api/workspace', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(unifiedBundle),
      }).catch(() => {
        // Ignore offline/transient save error
      });
    }, 500);
    return () => clearTimeout(timer);
  }, [unifiedBundle, serverHydrated]);

  // Sync ttsConfig, chatConfig, imageConfig & motorPresets to server so config persists across devices
  useEffect(() => {
    if (!settingsHydrated) return;
    const timer = setTimeout(() => {
      void apiFetch('/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ttsConfig, chatConfig, imageConfig, motorPresets }),
      }).catch(() => {
        // Ignore offline/transient save error
      });
    }, 500);
    return () => clearTimeout(timer);
  }, [ttsConfig, chatConfig, imageConfig, motorPresets, settingsHydrated]);

  // Initialize Telegram Mini App SDK (safe no-op in regular browsers)
  useEffect(() => initTelegramMiniApp(), []);

  // Load config, wav voices, saved settings, and server workspace on mount
  useEffect(() => {
    void refreshWavVoices();

    const hasLocalTtsConfig = Boolean(localStorage.getItem(STORAGE_KEYS.ttsConfig));
    const hasLocalChatConfig = Boolean(localStorage.getItem(STORAGE_KEYS.chatConfig));

    Promise.all([
      apiFetch('/api/config').then((res) => (res.ok ? res.json() : null)).catch(() => null),
      apiFetch('/api/settings').then((res) => (res.ok ? res.json() : null)).catch(() => null),
    ])
      .then(
        ([configData, settingsData]: [
          ServerConfigInfo | null,
          {
            settings?: {
              ttsConfig?: Partial<TtsConfig>;
              chatConfig?: Partial<ChatModelConfig>;
              imageConfig?: Partial<ImageGenConfig>;
              motorPresets?: Partial<MotorPresetCollection>;
            };
          } | null,
        ]) => {
          if (configData) {
            setServerInfo(configData);
          }

          const cleanEndpoint = (u?: string) =>
            u && !u.includes('ais-pre-') ? u : '';
          const savedTts = settingsData?.settings?.ttsConfig;
          const savedChat = settingsData?.settings?.chatConfig;
          const savedImage = settingsData?.settings?.imageConfig;
          const savedMotorPresets = settingsData?.settings?.motorPresets;

          if (savedMotorPresets) {
            setMotorPresets((prev) =>
              mergeMotorPresetCollection({
                chatPresets:
                  savedMotorPresets.chatPresets?.length
                    ? savedMotorPresets.chatPresets
                    : prev.chatPresets,
                imagePresets:
                  savedMotorPresets.imagePresets?.length
                    ? savedMotorPresets.imagePresets
                    : prev.imagePresets,
                ttsPresets:
                  savedMotorPresets.ttsPresets?.length
                    ? savedMotorPresets.ttsPresets
                    : prev.ttsPresets,
              })
            );
          }

          if (savedImage || configData?.defaultImageEndpointUrl) {
            setImageConfig((prev) =>
              normalizeImageGenConfig({
                ...DEFAULT_IMAGE_GEN_CONFIG,
                ...prev,
                ...(savedImage || {}),
                endpointUrl:
                  savedImage?.endpointUrl?.trim() ||
                  prev.endpointUrl.trim() ||
                  configData?.defaultImageEndpointUrl ||
                  '',
              })
            );
          }

          let hydratedStudio: OllamaStudioConfig | null = null;
          if (configData) {
            const fallbackModel =
              (savedChat?.customModel || '').trim() ||
              configData.defaultCustomModel ||
              'qwen-uncensored';
            hydratedStudio = migrateStudioConfig(
              configData.studioConfig ?? configData,
              fallbackModel,
              characters
            );
            setStudioConfig(hydratedStudio);
          }

          if (savedTts) {
            setTtsConfig((prev) => ({
              ...prev,
              ...savedTts,
              endpointUrl:
                cleanEndpoint(savedTts.endpointUrl) ||
                cleanEndpoint(prev.endpointUrl) ||
                cleanEndpoint(configData?.defaultTtsEndpoint),
            }));
          } else if (configData) {
            setTtsConfig((prev) => ({
              ...prev,
              engineMode: !hasLocalTtsConfig
                ? configData.defaultTtsEngine
                : prev.engineMode,
              endpointUrl:
                cleanEndpoint(prev.endpointUrl) ||
                cleanEndpoint(configData.defaultTtsEndpoint),
            }));
          }

          const resolveHydratedProvider = (
            _savedProvider?: string
          ): 'custom' => 'custom';

          if (hydratedStudio && configData?.studioConfig) {
            const activeParams = hydratedStudio.models[hydratedStudio.active_model];
            const activePrompt = hydratedStudio.prompts[activeCharId];
            setChatConfig((prev) => {
              const rawUrl = (
                savedChat?.customBaseUrl ||
                prev.customBaseUrl ||
                configData?.defaultCustomBaseUrl ||
                'http://127.0.0.1:11434'
              ).trim();
              const cleanUrl = normalizeChatBaseUrl(rawUrl);
              const savedModel = (savedChat?.customModel || '').trim();
              const studioModel = (hydratedStudio?.active_model || '').trim();
              const isOR = isOpenRouterEndpoint(cleanUrl);
              const installed = configData?.installedOllamaModels || [];
              const resolvedModel = isOR
                ? savedModel && savedModel !== 'qwen-uncensored'
                  ? savedModel
                  : DEFAULT_OPENROUTER_MODEL
                : savedModel && savedModel !== 'qwen-uncensored'
                  ? savedModel
                  : (installed[0] || studioModel || prev.customModel || 'qwen-uncensored');
              const resolvedProvider = resolveHydratedProvider(
                savedChat?.provider ?? (hasLocalChatConfig ? prev.provider : undefined)
              );
              return {
                ...prev,
                ...savedChat,
                provider: resolvedProvider,
                customBaseUrl: cleanUrl,
                customModel: resolvedModel,
                temperature: activeParams?.temperature ?? savedChat?.temperature ?? prev.temperature,
                maxTokens: activeParams?.max_tokens ?? savedChat?.maxTokens ?? prev.maxTokens,
                globalSystemPrompt:
                  activePrompt?.system_prompt ??
                  savedChat?.globalSystemPrompt ??
                  prev.globalSystemPrompt,
                postHistoryNote:
                  activePrompt?.post_history_instructions ??
                  savedChat?.postHistoryNote ??
                  prev.postHistoryNote,
                mediaMode: savedChat?.mediaMode ?? prev.mediaMode ?? 'image',
                mediaProvider: normalizeMediaProvider(savedChat?.mediaProvider ?? prev.mediaProvider),
                videoEndpointUrl:
                  savedChat?.videoEndpointUrl ?? prev.videoEndpointUrl ?? '',
              };
            });
          } else if (savedChat) {
            setChatConfig((prev) => {
              const rawUrl = (
                savedChat.customBaseUrl ||
                prev.customBaseUrl ||
                configData?.defaultCustomBaseUrl ||
                'http://127.0.0.1:11434'
              ).trim();
              const cleanUrl = normalizeChatBaseUrl(rawUrl);
              const savedModel = (savedChat.customModel || '').trim();
              const installed = configData?.installedOllamaModels || [];
              return {
                ...prev,
                ...savedChat,
                provider: resolveHydratedProvider(savedChat.provider),
                customBaseUrl: cleanUrl,
                customModel:
                  (savedModel && savedModel !== 'qwen-uncensored'
                    ? savedModel
                    : installed[0] || savedModel) ||
                  prev.customModel ||
                  configData?.defaultCustomModel ||
                  'llama3.2:3b',
                mediaMode: savedChat.mediaMode ?? prev.mediaMode ?? 'image',
                mediaProvider: normalizeMediaProvider(savedChat.mediaProvider ?? prev.mediaProvider),
                videoEndpointUrl:
                  savedChat.videoEndpointUrl ?? prev.videoEndpointUrl ?? '',
              };
            });
          } else if (configData) {
            setChatConfig((prev) => {
              const cleanUrl = normalizeChatBaseUrl(
                prev.customBaseUrl ||
                  configData.defaultCustomBaseUrl ||
                  'http://127.0.0.1:11434'
              );
              return {
                ...prev,
                provider: resolveHydratedProvider(
                  hasLocalChatConfig ? prev.provider : undefined
                ),
                customBaseUrl: cleanUrl,
                customModel:
                  configData.installedOllamaModels?.[0] ||
                  prev.customModel ||
                  configData.defaultCustomModel ||
                  'llama3.2:3b',
              };
            });
          }
        }
      )
      .finally(() => {
        setSettingsHydrated(true);
      });

    apiFetch('/api/profile')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { profile?: unknown } | null) => {
        if (data?.profile) {
          const migrated = migrateUserProfile(data.profile);
          setUserProfile(migrated);
          const uiName = getUserUiName(migrated);
          if (uiName !== 'Usuario') {
            setUserPersona((prev) => ({ ...prev, name: uiName }));
          }
        }
      })
      .catch(() => {});

    apiFetch('/api/scene-state')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { scenes?: Record<string, unknown> } | null) => {
        if (data?.scenes && typeof data.scenes === 'object') {
          const nextMap: Record<string, SceneState> = {};
          for (const [cid, val] of Object.entries(data.scenes)) {
            nextMap[cid] = migrateSceneState(val, { id: cid });
          }
          setSceneStates(nextMap);
        }
      })
      .catch(() => {});

    apiFetch('/api/workspace')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { workspace?: unknown } | null) => {
        if (data?.workspace) {
          try {
            const parsed = parseUnifiedWorkspaceJson(
              JSON.stringify(data.workspace)
            );
            applyBundleState(parsed);
          } catch {
            // Keep local state if malformed
          }
        }
      })
      .catch(() => {
        // Ignore startup fetch error
      })
      .finally(() => {
        setServerHydrated(true);
      });
  }, [applyBundleState, refreshWavVoices]);

  // Ensure active character always has an initialized session with greeting
  useEffect(() => {
    if (!sessions[activeCharacter.id]) {
      setSessions((prev) => ({
        ...prev,
        [activeCharacter.id]: {
          characterId: activeCharacter.id,
          messages: [
            buildInitialGreeting(activeCharacter, effectiveAddressUserName),
          ],
          updatedAt: Date.now(),
        },
      }));
    }
  }, [activeCharacter, sessions, effectiveAddressUserName]);

  // Attach HTMLAudioElement listeners once
  useEffect(() => {
    const audio = new Audio();
    audioElRef.current = audio;

    const onTimeUpdate = () => setCurrentTime(audio.currentTime);
    const onLoadedMetadata = () => setDuration(audio.duration || 0);
    const onEnded = () => {
      setIsPlaying(false);
      setCurrentTime(0);
    };
    const onPause = () => setIsPlaying(false);
    const onPlay = () => setIsPlaying(true);

    audio.addEventListener('timeupdate', onTimeUpdate);
    audio.addEventListener('loadedmetadata', onLoadedMetadata);
    audio.addEventListener('ended', onEnded);
    audio.addEventListener('pause', onPause);
    audio.addEventListener('play', onPlay);

    return () => {
      audio.pause();
      audio.removeEventListener('timeupdate', onTimeUpdate);
      audio.removeEventListener('loadedmetadata', onLoadedMetadata);
      audio.removeEventListener('ended', onEnded);
      audio.removeEventListener('pause', onPause);
      audio.removeEventListener('play', onPlay);
    };
  }, []);

  const currentMessages = sessions[activeCharacter.id]?.messages ?? [];

  const primeAudioForMobile = () => {
    if (!ttsConfig.autoPlay) return;
    const audio = audioElRef.current;
    if (!audio || !audio.paused) return;
    if (audio.src && !audio.src.startsWith('data:audio/wav;base64,UklGR')) return;
    audio.src =
      'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=';
    void audio
      .play()
      .then(() => {
        if (audio.src.startsWith('data:audio/wav;base64,UklGR')) {
          audio.pause();
          audio.removeAttribute('src');
        }
      })
      .catch(() => {
        if (audio.src.startsWith('data:audio/wav;base64,UklGR')) {
          audio.removeAttribute('src');
        }
      });
  };

  const playAudioBlob = async (cacheKey: string, blobUrl: string) => {
    const audio = audioElRef.current;
    if (!audio) return;
    audio.pause();
    audio.src = blobUrl;
    audio.currentTime = 0;
    setActiveMessageId(cacheKey);
    try {
      await audio.play();
      setAudioError(null);
    } catch (err) {
      setIsPlaying(false);
      const isAutoplayBlocked =
        err instanceof Error &&
        (err.name === 'NotAllowedError' || /user didn't interact|autoplay/i.test(err.message));
      if (isAutoplayBlocked) {
        setAudioWarning('Tocá el botón de parlante arriba para escuchar la voz.');
      }
    }
  };

  const resolveMotorsForCharacter = useCallback(
    (char: CharacterCard) => {
      const world = worlds.find((w) => w.id === char.worldId);
      const chatPreset = world?.preferredChatPresetId
        ? motorPresets.chatPresets.find((p) => p.id === world.preferredChatPresetId)
        : undefined;
      const imagePreset = world?.preferredImagePresetId
        ? motorPresets.imagePresets.find((p) => p.id === world.preferredImagePresetId)
        : undefined;
      const ttsPreset = world?.preferredTtsPresetId
        ? motorPresets.ttsPresets.find((p) => p.id === world.preferredTtsPresetId)
        : undefined;

      const resolvedChat: ChatModelConfig = chatPreset
        ? {
            ...chatConfig,
            provider: chatPreset.provider,
            ...(chatPreset.customBaseUrl !== undefined
              ? { customBaseUrl: chatPreset.customBaseUrl }
              : {}),
            ...(chatPreset.customModel !== undefined
              ? { customModel: chatPreset.customModel }
              : {}),
            ...(chatPreset.openrouterPreset !== undefined
              ? { openrouterPreset: chatPreset.openrouterPreset }
              : {}),
          }
        : chatConfig;

      const resolvedImage: ImageGenConfig = imagePreset
        ? {
            ...imageConfig,
            source: imagePreset.source,
            endpointUrl: imagePreset.endpointUrl,
            ...(imagePreset.width ? { width: imagePreset.width } : {}),
            ...(imagePreset.height ? { height: imagePreset.height } : {}),
            ...(imagePreset.steps ? { steps: imagePreset.steps } : {}),
            ...(imagePreset.cfgScale ? { cfgScale: imagePreset.cfgScale } : {}),
            ...(imagePreset.samplerName ? { samplerName: imagePreset.samplerName } : {}),
          }
        : imageConfig;

      const resolvedTts: TtsConfig = ttsPreset
        ? {
            ...ttsConfig,
            engineMode: ttsPreset.engineMode,
            endpointUrl: ttsPreset.endpointUrl,
          }
        : ttsConfig;

      return {
        chat: resolvedChat,
        image: resolvedImage,
        tts: resolvedTts,
      };
    },
    [worlds, motorPresets, chatConfig, imageConfig, ttsConfig]
  );

  const handlePlayMessageAudio = async (
    cacheKey: string,
    text: string,
    charOverride?: CharacterCard
  ) => {
    setAudioError(null);
    setAudioWarning(null);
    const existing = cachedAudio[cacheKey];
    if (existing) {
      if (existing.warning) setAudioWarning(existing.warning);
      await playAudioBlob(cacheKey, existing.blobUrl);
      return;
    }

    const targetChar = charOverride ?? activeCharacter;
    const { tts: resolvedTts } = resolveMotorsForCharacter(targetChar);

    setLoadingMessageId(cacheKey);
    try {
      const result = await synthesizeSpeechAudio({
        text,
        character: targetChar,
        ttsConfig: resolvedTts,
      });
      if (result.warning) {
        setAudioWarning(result.warning);
      }
      setCachedAudio((prev) => ({ ...prev, [cacheKey]: result }));
      await playAudioBlob(cacheKey, result.blobUrl);
    } catch (err) {
      setAudioError(
        err instanceof Error ? err.message : 'No se pudo generar el audio.'
      );
    } finally {
      setLoadingMessageId(null);
    }
  };

  const handleTogglePauseAudio = () => {
    const audio = audioElRef.current;
    if (!audio) return;
    if (audio.paused) {
      void audio.play();
    } else {
      audio.pause();
    }
  };

  const handleStopAudio = () => {
    const audio = audioElRef.current;
    if (audio) {
      audio.pause();
      audio.currentTime = 0;
    }
    setActiveMessageId(null);
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(0);
  };

  const handleSeekAudio = (time: number) => {
    const audio = audioElRef.current;
    if (!audio) return;
    audio.currentTime = time;
    setCurrentTime(time);
  };

  const updateSessionMessages = (
    charId: string,
    updater: (prev: ChatMessage[]) => ChatMessage[]
  ) => {
    setSessions((prev) => {
      const current = prev[charId]?.messages ?? [];
      return {
        ...prev,
        [charId]: {
          characterId: charId,
          messages: updater(current),
          updatedAt: Date.now(),
        },
      };
    });
  };

  const handleSaveUserProfile = useCallback(async (nextProfile: UserProfile) => {
    const normalized = migrateUserProfile(nextProfile);
    const res = await apiFetch('/api/profile', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(normalized),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      profile?: UserProfile;
      error?: string;
    };
    if (!res.ok) {
      throw new Error(data.error || `No se pudo guardar el perfil (${res.status}).`);
    }
    const saved = migrateUserProfile(data.profile ?? normalized);
    setUserProfile(saved);
    const nextUiName = getUserUiName(saved);
    setUserPersona((prev) => ({ ...prev, name: nextUiName }));
  }, []);

  const handleSaveSceneState = useCallback(async (nextScene: SceneState) => {
    const migrated = migrateSceneState(nextScene, { id: nextScene.characterId });
    setSceneStates((prev) => ({
      ...prev,
      [migrated.characterId]: migrated,
    }));
    await apiFetch('/api/scene-state', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        characterId: migrated.characterId,
        scene: migrated,
      }),
    }).catch(() => {});
  }, []);

  const runCompletionStream = async (params: {
    char: CharacterCard;
    historyForPrompt: ChatMessage[];
    targetMsgId: string;
    swipeIndex: number;
    continueMode?: boolean;
    isNewPlaceholder?: boolean;
  }) => {
    const {
      char,
      historyForPrompt,
      targetMsgId,
      swipeIndex,
      continueMode,
      isNewPlaceholder,
    } = params;
    setIsGenerating(true);
    setChatError(null);

    const controller = new AbortController();
    abortControllerRef.current = controller;

    const currentScene = sceneStates[char.id]
      ? migrateSceneState(sceneStates[char.id], char)
      : createDefaultSceneState(char);

    const charWorld = worlds.find((w) => w.id === char.worldId);
    const { chat: effectiveChat, image: effectiveImage } =
      resolveMotorsForCharacter(char);
    const contextWindow = historyForPrompt
      .slice(-effectiveChat.contextDepth)
      .map((m) => ({
        role: m.role,
        content: applyTavernMacros(
          serializeChatMessageForModel(m, char.name),
          char.name,
          effectiveAddressUserName
        ),
      }))
      .filter((m) => m.content.trim().length > 0);

    const lastUserMessage =
      [...historyForPrompt].reverse().find((m) => m.role === 'user')?.swipes[
        [...historyForPrompt].reverse().find((m) => m.role === 'user')?.swipeIndex ?? 0
      ] ?? '';

    const customBaseUrl = normalizeChatBaseUrl(effectiveChat.customBaseUrl);
    const isOR = isOpenRouterEndpoint(customBaseUrl);
    const rawChatModel = effectiveChat.customModel.trim();
    const rawStudioModel = studioConfig.active_model.trim();
    const modelName = isOR
      ? rawChatModel && rawChatModel !== 'qwen-uncensored'
        ? rawChatModel
        : DEFAULT_OPENROUTER_MODEL
      : rawChatModel || rawStudioModel || 'qwen-uncensored';
    const modelParams =
      studioConfig.models[modelName] ?? studioConfig.models[rawStudioModel];
    const charPrompt = studioConfig.prompts[char.id];
    const resolvedStops = (modelParams?.stop_sequences ?? [])
      .map((s) =>
        resolveStopSequenceForRuntime(s, char.name, effectiveAddressUserName)
      )
      .filter((s) => s.length > 0);

    let accumulated = '';
    const adultCreatorActive =
      effectiveChat.adultCreatorEnabled === true &&
      Boolean(effectiveChat.adultCreatorPresetId);

    try {
      const response = await apiFetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          provider: 'custom',
          model: modelName,
          customBaseUrl,
          allowFallback: false,
          adultMode: effectiveChat.adultMode === true,
          adultPresetId: char.adultPresetId || undefined,
          nsfwPhiLevel: effectiveChat.nsfwPhiLevel ?? 0,
          nsfwPhiAutoSampler: effectiveChat.nsfwPhiAutoSampler === true,
          nsfwPhiCustomText: effectiveChat.nsfwPhiCustomText || undefined,
          nsfwPhiControlNote: effectiveChat.nsfwPhiControlNote !== false,
          adultCreatorEnabled: effectiveChat.adultCreatorEnabled === true,
          adultChatPresetId: effectiveChat.adultCreatorPresetId,
          openrouterPreset: effectiveChat.openrouterPreset,
          temperature: adultCreatorActive
            ? effectiveChat.temperature
            : (modelParams?.temperature ?? effectiveChat.temperature),
          maxTokens: adultCreatorActive
            ? effectiveChat.maxTokens
            : (modelParams?.max_tokens ?? effectiveChat.maxTokens),
          top_p: adultCreatorActive
            ? effectiveChat.top_p
            : (modelParams?.top_p ?? effectiveChat.top_p),
          top_k: adultCreatorActive
            ? effectiveChat.top_k
            : (modelParams?.top_k ?? effectiveChat.top_k),
          min_p: adultCreatorActive
            ? effectiveChat.min_p
            : (modelParams?.min_p ?? effectiveChat.min_p),
          repeat_penalty: adultCreatorActive
            ? effectiveChat.repeat_penalty
            : (modelParams?.repeat_penalty ?? effectiveChat.repeat_penalty),
          repeat_last_n: modelParams?.repeat_last_n,
          frequency_penalty: adultCreatorActive
            ? effectiveChat.frequency_penalty
            : undefined,
          presence_penalty: adultCreatorActive
            ? effectiveChat.presence_penalty
            : undefined,
          num_ctx: modelParams?.num_ctx,
          seed: modelParams?.seed,
          stop: resolvedStops.length > 0 ? resolvedStops : undefined,
          globalSystemPrompt:
            charPrompt?.system_prompt ?? effectiveChat.globalSystemPrompt,
          postHistoryNote:
            charPrompt?.post_history_instructions ??
            effectiveChat.postHistoryNote ??
            CAMI_POST_HISTORY_NOTE,
          continueMode: Boolean(continueMode),
          character: {
            name: char.name,
            description: char.description,
            personality: char.personality,
            scenario: char.scenario,
            exampleDialogue: char.exampleDialogue,
            exampleDialogs: char.exampleDialogs ?? char.exampleDialogue,
            authorNote: char.authorNote,
            systemPrompt: char.systemPrompt,
            postHistoryInstructions: char.postHistoryInstructions,
            postHistoryInstructionsEnabled:
              char.postHistoryInstructionsEnabled === true,
            nsfwPhiLevel: char.nsfwPhiLevel ?? 0,
            nsfwPhiControlNote: char.nsfwPhiControlNote,
          },
          userPersona: {
            name: effectiveAddressUserName,
            description: userPersona.description,
          },
          userProfile,
          sceneState: currentScene,
          worldName: charWorld?.name || '',
          worldDescription: charWorld?.description || '',
          worldInfo: charWorld?.entries || [],
          messages: contextWindow,
        }),
      });

      if (!response.ok) {
        let message = `Error en el chat (${response.status})`;
        try {
          const errData = (await response.json()) as { error?: string };
          if (errData.error) message = errData.error;
        } catch {
          // ignore
        }
        throw new Error(message);
      }

      if (!response.body) {
        throw new Error('El servidor devolvió un stream vacío.');
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const events = buffer.split('\n\n');
        buffer = events.pop() ?? '';

        for (const evt of events) {
          const line = evt
            .split('\n')
            .find((l) => l.startsWith('data:'))
            ?.slice(5)
            .trim();
          if (!line) continue;

          try {
            const parsed = JSON.parse(line) as {
              token?: string;
              error?: string;
              done?: boolean;
              model?: string;
            };
            if (parsed.error) {
              throw new Error(parsed.error);
            }
            if (parsed.token) {
              accumulated += parsed.token;
              const visibleStreamText = stripEstadoForDisplay(accumulated);
              updateSessionMessages(char.id, (prev) =>
                prev.map((m) => {
                  if (m.id !== targetMsgId) return m;
                  const nextSwipes = [...m.swipes];
                  nextSwipes[swipeIndex] = visibleStreamText;
                  return {
                    ...m,
                    swipes: nextSwipes,
                    swipeIndex,
                    modelUsed: parsed.model || modelName,
                  };
                })
              );
            }
          } catch (innerErr) {
            if (innerErr instanceof Error && !innerErr.message.includes('JSON')) {
              throw innerErr;
            }
          }
        }
      }

      const parsedEstado = parseEstadoBlock(accumulated);
      const cleanFinalText =
        parsedEstado.cleanText || stripEstadoForDisplay(accumulated).trim();

      if (!cleanFinalText) {
        throw new Error('El modelo no devolvió texto visible.');
      }

      // Save strictly the cleaned text without <estado> into chat history
      updateSessionMessages(char.id, (prev) =>
        prev.map((m) => {
          if (m.id !== targetMsgId) return m;
          const nextSwipes = [...m.swipes];
          nextSwipes[swipeIndex] = cleanFinalText;
          return { ...m, swipes: nextSwipes, swipeIndex };
        })
      );

      // Block 3: Update persistent emotional scene state with heuristic fallback & 3-turn decay
      const heuristicResult = analyzeUserMessageHeuristically(
        lastUserMessage,
        currentScene.emotional
      );
      const triggerEval = evaluatePhotoTrigger({
        userMessage: lastUserMessage,
        assistantReply: cleanFinalText,
        sceneState: currentScene,
        randomChance:
          chatConfig.photoRandomChance ?? DEFAULT_PHOTO_RANDOM_CHANCE,
      });

      const explicitPhotoRequest =
        !parseVideoRequest(lastUserMessage).isVideoRequest &&
        parsePhotoRequest(lastUserMessage).isPhotoRequest;
      const nextScene = advanceSceneStateAfterTurn({
        prevState: currentScene,
        userText: lastUserMessage,
        parsedModelReading: parsedEstado.valid ? parsedEstado.reading : undefined,
        heuristicResult,
        sentPhotoThisTurn: false,
        detectedPlace: triggerEval.signals.place,
        detectedClothing: triggerEval.signals.clothing,
        detectedMilestone: triggerEval.signals.milestone,
      });
      void handleSaveSceneState(nextScene);

      // Block 2: Auto-extract non-conflicting user learnings (cap 20)
      if (lastUserMessage.trim()) {
        const nextLearnings = extractLearningsFromUserMessage(
          lastUserMessage,
          userProfile
        );
        if (nextLearnings.length !== userProfile.aprendizajes.length) {
          void handleSaveUserProfile({
            ...userProfile,
            aprendizajes: nextLearnings,
          }).catch(() => {});
        }
      }

      // Block 3 + TTS: speak strictly cleanFinalText (never <estado>)
      if (ttsConfig.autoPlay && cleanFinalText) {
        const cacheKey = `${targetMsgId}:${swipeIndex}`;
        void handlePlayMessageAudio(cacheKey, cleanFinalText, char);
      }

      // Block 5: Medios (imagen y/o video) segun mediaMode. El default sigue
      // siendo 'image'; 'off' no dispara nada y 'both' pide foto y video.
      const mediaMode = effectiveChat.mediaMode ?? 'image';
      const wantsImage = mediaMode === 'image' || mediaMode === 'both';
      const wantsVideo = mediaMode === 'video' || mediaMode === 'both';
      if (
        (wantsImage || wantsVideo) &&
        triggerEval.shouldTrigger &&
        triggerEval.trigger
      ) {
        const mediaTrigger = triggerEval.trigger;

        if (wantsImage && !explicitPhotoRequest) {
          const autoLegacy = effectiveChat.mediaProvider === 'legacy';
          const autoProfile = promptProfiles?.profiles?.find(
            (profile) => profile.id === effectiveChat.promptProfile
          );
          void avatarToDataUrl(char.avatar).then((avatarDataUrl) =>
            apiFetch(
              autoLegacy ? '/api/photos/generate' : '/api/image/generate',
              {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  character: char,
                  sceneState: nextScene,
                  trigger: mediaTrigger,
                  imageConfig: effectiveImage,
                  mediaProvider: autoLegacy ? 'legacy' : 'local',
                  promptProfile: effectiveChat.promptProfile,
                  mediaStyle: autoProfile?.mediaStyle,
                  adultMode: effectiveChat.adultMode === true,
                  adultPresetId: char.adultPresetId || undefined,
                  image: avatarDataUrl,
                  strength: 0.45,
                }),
              }
            )
          )
            .then((res) => (res.ok ? res.json() : null))
            .then(
              (data: { ok?: boolean; skipped?: boolean; photo?: ChatMessage['photo'] } | null) => {
                if (!data?.ok || !data.photo) return;
                const photoData = data.photo;
                const photoMsg: ChatMessage = {
                  id: `msg-photo-${Date.now().toString(36)}`,
                  role: 'assistant',
                  type: 'photo',
                  photo: photoData,
                  swipes: [photoData.caption || ''],
                  swipeIndex: 0,
                  timestamp: Date.now(),
                };
                updateSessionMessages(char.id, (prev) => [...prev, photoMsg]);
                void handleSaveSceneState({
                  ...nextScene,
                  hasSentPhotoBefore: true,
                  turnsSinceLastPhoto: 0,
                });
              }
            )
            .catch(() => {
              // Photo generation failed cleanly without breaking chat flow
            });
        }

        if (wantsVideo) {
          void avatarToDataUrl(char.avatar).then((avatarDataUrl) =>
            apiFetch('/api/video/generate', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                character: char,
                sceneState: nextScene,
                trigger: mediaTrigger,
                mediaProvider: effectiveChat.mediaProvider === 'legacy' ? 'legacy' : 'colab',
                videoEndpointUrl: effectiveChat.videoEndpointUrl || '',
                imageConfig: effectiveImage,
                promptProfile: effectiveChat.promptProfile,
                adultMode: effectiveChat.adultMode === true,
                adultPresetId: char.adultPresetId || undefined,
                image: avatarDataUrl,
                strength: 0.45,
              }),
            })
          )
            .then((res) => (res.ok ? res.json() : null))
            .then(
              (data: { ok?: boolean; video?: ChatMessage['video'] } | null) => {
                if (!data?.ok || !data.video) return;
                const videoData = data.video;
                const videoMsg: ChatMessage = {
                  id: `msg-video-${Date.now().toString(36)}`,
                  role: 'assistant',
                  type: 'video',
                  video: videoData,
                  swipes: [videoData.caption || ''],
                  swipeIndex: 0,
                  timestamp: Date.now(),
                };
                updateSessionMessages(char.id, (prev) => [...prev, videoMsg]);
                void handleSaveSceneState({
                  ...nextScene,
                  hasSentPhotoBefore: true,
                  turnsSinceLastPhoto: 0,
                });
              }
            )
            .catch(() => {
              // Video generation failed cleanly without breaking chat flow
            });
        }
      }
    } catch (err) {
      if (!stripEstadoForDisplay(accumulated).trim()) {
        // Remove empty placeholder/swipe so failed turns never jam the chat thread
        updateSessionMessages(char.id, (prev) => {
          if (isNewPlaceholder) {
            return prev.filter((m) => m.id !== targetMsgId);
          }
          return prev.map((m) => {
            if (m.id !== targetMsgId || m.swipes.length <= 1) return m;
            const nextSwipes = m.swipes.filter((_, idx) => idx !== swipeIndex);
            return {
              ...m,
              swipes: nextSwipes,
              swipeIndex: Math.min(nextSwipes.length - 1, Math.max(0, swipeIndex - 1)),
            };
          });
        });
      }
      if ((err as Error).name !== 'AbortError') {
        const msg =
          err instanceof Error ? err.message : 'No se pudo generar la respuesta.';
        setChatError(msg);
      }
    } finally {
      abortControllerRef.current = null;
      setIsGenerating(false);
    }
  };

  // Pedido de foto escrito en el chat (ES/EN): encola la generación sin
  // bloquear la respuesta del personaje y deja un aviso en el hilo.
  const handlePhotoRequest = useCallback(
    async (text: string, char: CharacterCard) => {
      const parsed = parsePhotoRequest(text);
      if (!parsed.isPhotoRequest) return;
      const currentScene = sceneStates[char.id]
        ? migrateSceneState(sceneStates[char.id], char)
        : createDefaultSceneState(char);
      const { image: effectiveImage } = resolveMotorsForCharacter(char);
      const placeholderId = `msg-photo-pending-${Date.now().toString(36)}`;
      const placeholder: ChatMessage = {
        id: placeholderId,
        role: "assistant",
        type: "text",
        swipes: ["Generando foto…"],
        swipeIndex: 0,
        timestamp: Date.now(),
        photoPending: true,
      };
      updateSessionMessages(char.id, (prev) => [...prev, placeholder]);

      const replacePending = (next: ChatMessage | null) => {
        updateSessionMessages(char.id, (prev) =>
          next
            ? prev.map((m) => (m.id === placeholderId ? next : m))
            : prev.filter((m) => m.id !== placeholderId)
        );
      };

      try {
        const avatarDataUrl = await avatarToDataUrl(char.avatar);
        const res = await apiFetch("/api/galeria/generate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            personaje: char,
            personajeId: char.id,
            sceneState: currentScene,
            mensajeUsuario: text,
            etiqueta: parsed.etiqueta,
            adultMode: chatConfig.adultMode === true,
            adultPresetId: char.adultPresetId || undefined,
            imageConfig: effectiveImage,
            image: avatarDataUrl,
            strength: 0.45,
          }),
        });
        const start = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          jobId?: string;
          error?: string;
        };
        if (!res.ok || !start.jobId) {
          throw new Error(start.error || `No se pudo pedir la foto (${res.status}).`);
        }

        const deadline = Date.now() + 180_000;
        let item: {
          id: string;
          url: string;
          seed?: number;
          etiqueta?: string;
        } | null = null;
        while (Date.now() < deadline) {
          await new Promise((r) => window.setTimeout(r, 1500));
          const jr = await apiFetch(`/api/galeria/job/${encodeURIComponent(start.jobId)}`);
          const jd = (await jr.json().catch(() => ({}))) as {
            status?: string;
            item?: { id: string; url: string; seed?: number; etiqueta?: string } | null;
            error?: string;
          };
          if (jd.status === "done" && jd.item?.url) {
            item = jd.item;
            break;
          }
          if (jd.status === "error") {
            throw new Error(jd.error || "El motor de imagen falló.");
          }
        }
        if (!item) throw new Error("La foto tardó demasiado. Probá de nuevo.");

        const caption = "Recién sacada para vos.";
        replacePending({
          id: `msg-photo-${Date.now().toString(36)}`,
          role: "assistant",
          type: "photo",
          photo: {
            media_id: item.id,
            url: item.url,
            caption,
            tags: ["galeria", item.etiqueta || parsed.etiqueta],
            trigger: "explicit",
            seed: item.seed,
            aspectRatio: "3:4",
          },
          swipes: [caption],
          swipeIndex: 0,
          timestamp: Date.now(),
        });
        setGalleryRefresh((n) => n + 1);
        void handleSaveSceneState({
          ...currentScene,
          hasSentPhotoBefore: true,
          turnsSinceLastPhoto: 0,
        });
      } catch (err) {
        replacePending(null);
        setChatError(
          err instanceof Error ? err.message : "No se pudo generar la foto."
        );
      }
    },
    [sceneStates, updateSessionMessages, handleSaveSceneState, resolveMotorsForCharacter, chatConfig]
  );

  // Pedido de video corto escrito en el chat (ES/EN). Primero el Colab:
  // si el pipeline de video no está cargado, contesta con un mensaje amable
  // (sin encolar un job condenado a fallar) y sugiere una foto.
  const handleVideoRequest = useCallback(
    async (text: string, char: CharacterCard) => {
      const parsed = parseVideoRequest(text);
      if (!parsed.isVideoRequest) return;
      const currentScene = sceneStates[char.id]
        ? migrateSceneState(sceneStates[char.id], char)
        : createDefaultSceneState(char);
      const placeholderId = `msg-video-pending-${Date.now().toString(36)}`;
      updateSessionMessages(char.id, (prev) => [
        ...prev,
        {
          id: placeholderId,
          role: "assistant",
          type: "text",
          swipes: ["Generando video… (puede tardar 1-2 min)"],
          swipeIndex: 0,
          timestamp: Date.now(),
        },
      ]);

      const replacePending = (next: ChatMessage | null) => {
        updateSessionMessages(char.id, (prev) =>
          next
            ? prev.map((m) => (m.id === placeholderId ? next : m))
            : prev.filter((m) => m.id !== placeholderId)
        );
      };

      try {
        const avatarDataUrl = await avatarToDataUrl(char.avatar);
        const res = await apiFetch("/api/video/generate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            personaje: char,
            personajeId: char.id,
            character: char,
            sceneState: currentScene,
            mensajeUsuario: text,
            mensajeId: placeholderId,
            mediaProvider: "colab",
            adultMode: chatConfig.adultMode === true,
            adultPresetId: char.adultPresetId || undefined,
            image: avatarDataUrl,
            strength: 0.45,
          }),
        });
        const start = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          jobId?: string;
          error?: string;
          mensajeAmable?: string;
          statusUrl?: string;
          video?: {
            url?: string;
            media_id?: string;
            caption?: string;
            poster?: string;
            mime?: string;
          };
        };
        if (res.ok && start.video?.url) {
          const caption = start.video.caption || "Recién grabado para vos.";
          replacePending({
            id: `msg-video-${Date.now().toString(36)}`,
            role: "assistant",
            type: "video",
            video: {
              media_id: start.video.media_id || `video-${Date.now()}`,
              url: start.video.url,
              caption,
              poster: start.video.poster || undefined,
              tags: ["galeria", "local", parsed.etiqueta],
              trigger: "explicit",
              mime: start.video.mime || "video/mp4",
              motor: "local-slideshow",
            },
            swipes: [caption],
            swipeIndex: 0,
            timestamp: Date.now(),
          });
          setGalleryRefresh((n) => n + 1);
          return;
        }
        if (res.status === 503) {
          replacePending({
            id: `msg-video-unavailable-${Date.now().toString(36)}`,
            role: "assistant",
            type: "text",
            swipes: [
              start.mensajeAmable ||
                "No puedo grabar video ahora. ¿Te mando una foto mientras tanto?",
            ],
            swipeIndex: 0,
            timestamp: Date.now(),
          });
          return;
        }
        if (!res.ok || !start.jobId) {
          throw new Error(start.error || `No se pudo pedir el video (${res.status}).`);
        }

        const deadline = Date.now() + 330_000;
        let done: {
          url?: string | null;
          mediaId?: string | null;
          poster?: string | null;
          durationSec?: number;
          frames?: number;
          fps?: number;
          caption?: string | null;
        } | null = null;
        while (Date.now() < deadline) {
          await new Promise((r) => window.setTimeout(r, 2500));
          const jr = await apiFetch(`/api/video/job/${encodeURIComponent(start.jobId)}`);
          const jd = (await jr.json().catch(() => ({}))) as {
            status?: string;
            job?: {
              status?: string;
              url?: string | null;
              mediaId?: string | null;
              poster?: string | null;
              durationSec?: number;
              frames?: number;
              fps?: number;
              caption?: string | null;
              error?: string;
            };
          };
          const job = jd.job;
          if (job?.status === "done" && job.url) {
            done = job;
            break;
          }
          if (job?.status === "error") {
            throw new Error(job.error || "El Colab no pudo completar el video.");
          }
        }
        if (!done?.url) throw new Error("El video tardó demasiado. Probá de nuevo.");

        const caption = done.caption || "Recién grabado para vos.";
        replacePending({
          id: `msg-video-${Date.now().toString(36)}`,
          role: "assistant",
          type: "video",
          video: {
            media_id: done.mediaId || `video-${Date.now()}`,
            url: done.url,
            caption,
            poster: done.poster || undefined,
            tags: ["galeria", "colab", parsed.etiqueta],
            trigger: "explicit",
            mime: "video/mp4",
            durationSec: done.durationSec,
            frames: done.frames,
            fps: done.fps,
            motor: "colab",
          },
          swipes: [caption],
          swipeIndex: 0,
          timestamp: Date.now(),
        });
        setGalleryRefresh((n) => n + 1);
        void handleSaveSceneState({
          ...currentScene,
          hasSentPhotoBefore: true,
          turnsSinceLastPhoto: 0,
        });
      } catch (err) {
        replacePending(null);
        setChatError(
          err instanceof Error ? err.message : "No se pudo generar el video."
        );
      }
    },
    [sceneStates, updateSessionMessages, handleSaveSceneState]
  );

  const handleGenerateManualPhoto = useCallback(
    async (mode: 'scene' | 'portrait' = 'scene', targetChar?: CharacterCard) => {
      const char = targetChar || activeCharacter;
      const currentScene = sceneStates[char.id]
        ? migrateSceneState(sceneStates[char.id], char)
        : createDefaultSceneState(char);
      const { image: effectiveImage } = resolveMotorsForCharacter(char);

      setGeneratingPhoto(true);
      setChatError(null);
      try {
        const useLegacy = chatConfig.mediaProvider === 'legacy';
        const activeProfile = promptProfiles?.profiles?.find(
          (profile) => profile.id === chatConfig.promptProfile
        );
        const avatarDataUrl = await avatarToDataUrl(char.avatar);
        const res = await apiFetch(
          useLegacy ? '/api/photos/generate' : '/api/image/generate',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              character: char,
              sceneState: currentScene,
              trigger: 'explicit',
              bypassCooldown: true,
              mode,
              imageConfig: effectiveImage,
              mediaProvider: useLegacy ? 'legacy' : 'local',
              promptProfile: chatConfig.promptProfile,
              mediaStyle: activeProfile?.mediaStyle,
              adultMode: chatConfig.adultMode === true,
              adultPresetId: char.adultPresetId || undefined,
              image: avatarDataUrl,
              strength: mode === 'portrait' ? 0.38 : 0.45,
              aspectRatio: mode === 'portrait' ? '1:1' : '3:4',
              chatContext: currentMessages
                .filter((m) => (m.swipes[m.swipeIndex] ?? '').trim().length > 0 && m.type !== 'photo' && m.type !== 'video')
                .slice(-8)
                .map((m) => ({
                  role: m.role,
                  content: (m.swipes[m.swipeIndex] ?? '').trim(),
                })),
              chatConfig: {
                customBaseUrl: chatConfig.customBaseUrl,
                customModel: chatConfig.customModel,
                openrouterPreset: chatConfig.openrouterPreset,
              },
            }),
          }
        );
        const rawText = await res.text();
        let data: {
          ok?: boolean;
          skipped?: boolean;
          reason?: string;
          cooldownRemaining?: number;
          photo?: ChatMessage['photo'];
          error?: string;
        } = {};
        if (rawText) {
          try {
            data = JSON.parse(rawText) as typeof data;
          } catch {
            throw new Error(
              `Respuesta inesperada del servidor (HTTP ${res.status}, no JSON). Recargá la app o revisá Configuración.`
            );
          }
        }
        if (data.skipped) {
          throw new Error(
            data.error ||
              `Generación omitida (${data.reason || 'cooldown'}).`
          );
        }
        if (!res.ok || !data.ok || !data.photo?.url) {
          throw new Error(
            data.error || `No se pudo generar la imagen (HTTP ${res.status}).`
          );
        }

        if (mode === 'portrait') {
          setCharacters((prev) =>
            prev.map((c) => (c.id === char.id ? { ...c, avatar: data.photo!.url } : c))
          );
          setGalleryRefresh((n) => n + 1);
          return data.photo.url;
        }

        const photoMsg: ChatMessage = {
          id: `msg-photo-${Date.now().toString(36)}`,
          role: 'assistant',
          type: 'photo',
          photo: data.photo,
          swipes: [data.photo.caption || ''],
          swipeIndex: 0,
          timestamp: Date.now(),
        };
        updateSessionMessages(char.id, (prev) => [...prev, photoMsg]);
        setGalleryRefresh((n) => n + 1);
        void handleSaveSceneState({
          ...currentScene,
          hasSentPhotoBefore: true,
          turnsSinceLastPhoto: 0,
        });
        return data.photo.url;
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : 'No se pudo generar la imagen.';
        if (mode === 'scene') {
          setChatError(msg);
          return undefined;
        }
        throw err;
      } finally {
        setGeneratingPhoto(false);
      }
    },
    [activeCharacter, sceneStates, resolveMotorsForCharacter, updateSessionMessages, handleSaveSceneState]
  );

  // Perfiles de rol (data/prompt-profiles.json), diagnóstico de medios y acciones
  // visibles del chat: foto, video y avatar animado por OpenRouter.
  useEffect(() => {
    let cancelled = false;
    apiFetch('/api/prompt-profiles')
      .then(async (res) => (res.ok ? ((await res.json()) as PromptProfilesFile) : null))
      .then((data) => {
        if (!cancelled) setPromptProfiles(data);
      })
      .catch(() => {
        if (!cancelled) setPromptProfiles(null);
      });
    apiFetch('/api/media/status')
      .then(async (res) =>
        res.ok ? ((await res.json()) as MediaProviderStatus) : null
      )
      .then((data) => {
        if (!cancelled) setMediaStatus(data);
      })
      .catch(() => {
        if (!cancelled) setMediaStatus(null);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleSelectPromptProfile = useCallback(
    (profileId: string) => {
      const profile = promptProfiles?.profiles?.find((item) => item.id === profileId);
      setChatConfig((prev) => {
        if (!profile) {
          return { ...prev, promptProfile: '', adultMode: false };
        }
        return {
          ...prev,
          promptProfile: profile.id,
          globalSystemPrompt: profile.systemPrompt,
          postHistoryNote: profile.postHistoryNote,
          adultMode: /adult|explicit|sin.?censura/i.test(profile.id) ? true : prev.adultMode,
        };
      });
      if (profile?.mediaStyle) {
        setImageConfig((prev) => ({ ...prev, stylePrompt: profile.mediaStyle }));
      }
    },
    [promptProfiles]
  );

  const handleSelectAdultPreset = useCallback(
    (presetId: string | null) => {
      const preset = presetId ? getAdultPresetById(presetId) : null;
      setCharacters((prev) =>
        prev.map((c) =>
          c.id === activeCharacter.id
            ? { ...c, adultPresetId: preset?.id }
            : c
        )
      );
      if (!preset) {
        setAdultPresetNotice(null);
        return;
      }
      const wasAdult = chatConfig.adultMode === true;
      if (!wasAdult) {
        setChatConfig((prev) => ({ ...prev, adultMode: true }));
        setAdultPresetNotice(
          `Preset "${preset.name}" activado. Se encendió automáticamente el Modo adulto +18.`
        );
      } else {
        setAdultPresetNotice(
          `Preset "${preset.name}" activado para ${activeCharacter.name}. Se aplica a chat, foto, video y vivo.`
        );
      }
    },
    [activeCharacter.id, activeCharacter.name, chatConfig.adultMode]
  );

  const appendMediaMessage = useCallback(
    (
      charId: string,
      payload: {
        type: 'photo' | 'video';
        url: string;
        mediaId: string;
        caption?: string;
        mime?: string;
        poster?: string;
      }
    ) => {
      const message: ChatMessage = {
        id: `msg-${payload.type}-${Date.now().toString(36)}`,
        role: 'assistant',
        type: payload.type,
        photo:
          payload.type === 'photo'
            ? {
                media_id: payload.mediaId,
                url: payload.url,
                caption: payload.caption,
                tags: ['local'],
                trigger: 'explicit',
                aspectRatio: '3:4',
              }
            : undefined,
        video:
          payload.type === 'video'
            ? {
                media_id: payload.mediaId,
                url: payload.url,
                caption: payload.caption,
                tags: ['local'],
                trigger: 'explicit',
                mime: payload.mime || 'video/mp4',
                poster: payload.poster,
              }
            : undefined,
        swipes: [payload.caption || ''],
        swipeIndex: 0,
        timestamp: Date.now(),
      };
      updateSessionMessages(charId, (prev) => [...prev, message]);
    },
    [updateSessionMessages]
  );

  const pollMediaJob = useCallback(
    async (jobId: string, label: string): Promise<MediaJobState> => {
      const startedAt = Date.now();
      setMediaJobLabel(label);
      setMediaJobElapsed(0);
      const timer = window.setInterval(() => {
        setMediaJobElapsed(Math.round((Date.now() - startedAt) / 1000));
      }, 1000);
      try {
        for (let attempt = 0; attempt < 160; attempt += 1) {
          await new Promise((resolve) => setTimeout(resolve, 4000));
          const res = await apiFetch(`/api/video/jobs/${encodeURIComponent(jobId)}`);
          const data = (await res.json().catch(() => null)) as
            | { ok?: boolean; job?: MediaJobState; error?: string }
            | null;
          if (!res.ok || !data) {
            throw new Error(
              data?.error || `No pude consultar el trabajo de video (HTTP ${res.status}).`
            );
          }
          const job = data.job;
          if (!job) throw new Error('Respuesta inválida del servidor al consultar el video.');
          if (job.status === 'done' && job.url) return job;
          if (job.status === 'error') {
            throw new Error(job.error || 'El servidor no pudo completar el video.');
          }
        }
        throw new Error(
          'El video tardó más de 10 minutos. Reintentá con un clip más corto (4-5 segundos).'
        );
      } finally {
        window.clearInterval(timer);
        setMediaJobLabel(null);
        setMediaJobElapsed(0);
      }
    },
    []
  );

  const handleGenerateVideo = useCallback(
    async (targetChar?: CharacterCard) => {
      const char = targetChar || activeCharacter;
      const currentScene = sceneStates[char.id]
        ? migrateSceneState(sceneStates[char.id], char)
        : createDefaultSceneState(char);
      const { image: effectiveImage } = resolveMotorsForCharacter(char);
      const activeProfile = promptProfiles?.profiles?.find(
        (profile) => profile.id === chatConfig.promptProfile
      );
      const provider = chatConfig.mediaProvider === 'legacy' ? 'legacy' : 'colab';

      setGeneratingVideo(true);
      setChatError(null);
      try {
        const avatarDataUrl = await avatarToDataUrl(char.avatar);
        const res = await apiFetch('/api/video/generate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            character: char,
            sceneState: currentScene,
            trigger: 'explicit',
            mediaProvider: provider,
            promptProfile: chatConfig.promptProfile,
            mediaStyle: activeProfile?.mediaStyle,
            imageConfig: effectiveImage,
            videoEndpointUrl: chatConfig.videoEndpointUrl || '',
            adultMode: chatConfig.adultMode === true,
            adultPresetId: char.adultPresetId || undefined,
            image: avatarDataUrl,
            strength: 0.45,
            duration: 5,
            resolution: '720p',
            aspectRatio: '9:16',
          }),
        });
        const data = (await res.json().catch(() => null)) as
          | {
              ok?: boolean;
              error?: string;
              jobId?: string;
              video?: { url?: string; media_id?: string; caption?: string; mime?: string; poster?: string };
            }
          | null;
        if (!res.ok || !data?.ok) {
          throw new Error(data?.error || `No se pudo generar el video (HTTP ${res.status}).`);
        }
        if (data.video?.url) {
          appendMediaMessage(char.id, {
            type: 'video',
            url: data.video.url,
            mediaId: data.video.media_id || `video-${Date.now()}`,
            caption: data.video.caption,
            mime: data.video.mime,
            poster: data.video.poster,
          });
          setGalleryRefresh((n) => n + 1);
          return;
        }
        if (!data.jobId) {
          throw new Error('El servidor no devolvió el trabajo de video.');
        }
        const job = await pollMediaJob(data.jobId, `Grabando video de ${char.name}`);
        appendMediaMessage(char.id, {
          type: 'video',
          url: job.url as string,
          mediaId: job.mediaId || `video-${Date.now()}`,
          caption: job.caption,
          poster: job.poster,
        });
      } catch (err) {
        setChatError(
          err instanceof Error ? err.message : 'No se pudo generar el video.'
        );
      } finally {
        setGeneratingVideo(false);
      }
    },
    [
      activeCharacter,
      sceneStates,
      resolveMotorsForCharacter,
      promptProfiles,
      chatConfig,
      appendMediaMessage,
      pollMediaJob,
    ]
  );

  // Modo libre /sd: genera imagen directo con el prompt del usuario o con el
  // último mensaje literal del chat (/sd raw_last), sin pasar por el LLM.
  const handleSdCommand = useCallback(
    async (rawText: string, char: CharacterCard): Promise<boolean> => {
      const trimmed = rawText.trim();
      if (!/^\/sd(\s|$)/i.test(trimmed)) return false;
      const rest = trimmed.replace(/^\/sd\s*/i, '').trim();
      const isRawLast = /^raw_last$/i.test(rest);
      const userMsg: ChatMessage = {
        id: `msg-u-${Date.now().toString(36)}`,
        role: 'user',
        swipes: [trimmed],
        swipeIndex: 0,
        timestamp: Date.now(),
      };
      const pendingId = `msg-sd-pending-${Date.now().toString(36)}`;
      const pending: ChatMessage = {
        id: pendingId,
        role: 'assistant',
        type: 'text',
        swipes: [isRawLast ? 'Generando imagen con el último mensaje…' : 'Generando imagen…'],
        swipeIndex: 0,
        timestamp: Date.now() + 1,
        photoPending: true,
      };
      updateSessionMessages(char.id, (prev) => [...prev, userMsg, pending]);
      const replacePending = (next: ChatMessage) => {
        updateSessionMessages(char.id, (prev) =>
          prev.map((m) => (m.id === pendingId ? next : m))
        );
      };
      const lastMsg = [...currentMessages]
        .reverse()
        .find(
          (m) =>
            m.type !== 'photo' &&
            m.type !== 'video' &&
            (m.swipes[m.swipeIndex] ?? '').trim().length > 0
        );
      const lastMessage = lastMsg ? (lastMsg.swipes[lastMsg.swipeIndex] ?? '').trim() : '';
      if (isRawLast && !lastMessage) {
        replacePending({
          id: `msg-sd-err-${Date.now().toString(36)}`,
          role: 'assistant',
          swipes: ['No hay mensaje previo en el chat para usar /sd raw_last.'],
          swipeIndex: 0,
          timestamp: Date.now(),
        });
        return true;
      }
      if (!isRawLast && !rest) {
        replacePending({
          id: `msg-sd-err-${Date.now().toString(36)}`,
          role: 'assistant',
          swipes: ['Uso: /sd <prompt> para generar con tu prompt, o /sd raw_last para usar el último mensaje del chat.'],
          swipeIndex: 0,
          timestamp: Date.now(),
        });
        return true;
      }
      try {
        const currentScene = sceneStates[char.id]
          ? migrateSceneState(sceneStates[char.id], char)
          : createDefaultSceneState(char);
        const { image: effectiveImage } = resolveMotorsForCharacter(char);
        const avatarDataUrl = await avatarToDataUrl(char.avatar);
        const res = await apiFetch('/api/image/generate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            character: char,
            sceneState: currentScene,
            trigger: 'explicit',
            bypassCooldown: true,
            mode: 'scene',
            imageConfig: effectiveImage,
            mediaProvider: chatConfig.mediaProvider === 'legacy' ? 'legacy' : 'local',
            promptProfile: chatConfig.promptProfile,
            adultMode: chatConfig.adultMode === true,
            adultPresetId: char.adultPresetId || undefined,
            image: avatarDataUrl,
            strength: 0.45,
            ...(isRawLast
              ? { rawLast: true, lastMessage }
              : { freePrompt: rest }),
            chatConfig: {
              customBaseUrl: chatConfig.customBaseUrl,
              customModel: chatConfig.customModel,
              openrouterPreset: chatConfig.openrouterPreset,
            },
          }),
        });
        const data = (await res.json().catch(() => null)) as
          | {
              ok?: boolean;
              photo?: ChatMessage['photo'];
              error?: string;
            }
          | null;
        if (!res.ok || !data?.ok || !data.photo?.url) {
          throw new Error(data?.error || `No se pudo generar la imagen (HTTP ${res.status}).`);
        }
        const photo = data.photo;
        replacePending({
          id: `msg-photo-${Date.now().toString(36)}`,
          role: 'assistant',
          type: 'photo',
          photo,
          swipes: [photo.caption || ''],
          swipeIndex: 0,
          timestamp: Date.now(),
        });
        setGalleryRefresh((n) => n + 1);
        void handleSaveSceneState({
          ...currentScene,
          hasSentPhotoBefore: true,
          turnsSinceLastPhoto: 0,
        });
      } catch (err) {
        replacePending({
          id: `msg-sd-err-${Date.now().toString(36)}`,
          role: 'assistant',
          swipes: [`No se pudo generar la imagen: ${err instanceof Error ? err.message : 'error desconocido'}`],
          swipeIndex: 0,
          timestamp: Date.now(),
        });
      }
      return true;
    },
    [
      currentMessages,
      sceneStates,
      chatConfig,
      resolveMotorsForCharacter,
      updateSessionMessages,
      handleSaveSceneState,
    ]
  );

  const handleSendMessage = async (text: string) => {
    primeAudioForMobile();
    if (/^\/sd(\s|$)/i.test(text.trim())) {
      await handleSdCommand(text, activeCharacter);
      return;
    }
    const char = activeCharacter;
    const cleanExisting = currentMessages.filter(
      (m) => (m.swipes[m.swipeIndex] ?? '').trim().length > 0
    );
    const userMsg: ChatMessage = {
      id: `msg-u-${Date.now().toString(36)}`,
      role: 'user',
      swipes: [text],
      swipeIndex: 0,
      timestamp: Date.now(),
    };
    const assistantMsgId = `msg-a-${(Date.now() + 1).toString(36)}`;
    const assistantPlaceholder: ChatMessage = {
      id: assistantMsgId,
      role: 'assistant',
      swipes: [''],
      swipeIndex: 0,
      timestamp: Date.now() + 1,
    };

    const nextHistory = [...cleanExisting, userMsg];
    updateSessionMessages(char.id, () => [...nextHistory, assistantPlaceholder]);

    // Pedido explícito de video (primero) o de foto: se encola aparte para no
    // bloquear la respuesta del personaje.
    if (parseVideoRequest(text).isVideoRequest) {
      void handleVideoRequest(text, char);
    } else if (parsePhotoRequest(text).isPhotoRequest) {
      void handlePhotoRequest(text, char);
    }

    await runCompletionStream({
      char,
      historyForPrompt: nextHistory,
      targetMsgId: assistantMsgId,
      swipeIndex: 0,
      isNewPlaceholder: true,
    });
  };

  const handleContinue = async () => {
    primeAudioForMobile();
    const char = activeCharacter;
    const cleanExisting = currentMessages.filter(
      (m) => (m.swipes[m.swipeIndex] ?? '').trim().length > 0
    );
    const assistantMsgId = `msg-a-${Date.now().toString(36)}`;
    const assistantPlaceholder: ChatMessage = {
      id: assistantMsgId,
      role: 'assistant',
      swipes: [''],
      swipeIndex: 0,
      timestamp: Date.now(),
    };
    const history = [...cleanExisting];
    updateSessionMessages(char.id, () => [...history, assistantPlaceholder]);

    await runCompletionStream({
      char,
      historyForPrompt: history,
      targetMsgId: assistantMsgId,
      swipeIndex: 0,
      continueMode: true,
      isNewPlaceholder: true,
    });
  };

  const handleRegenerateMessage = async (messageId: string) => {
    primeAudioForMobile();
    const char = activeCharacter;
    const idx = currentMessages.findIndex((m) => m.id === messageId);
    if (idx === -1) return;
    const target = currentMessages[idx];
    const nextSwipeIndex = target.swipes.length;

    updateSessionMessages(char.id, (prev) =>
      prev.map((m) =>
        m.id === messageId
          ? { ...m, swipes: [...m.swipes, ''], swipeIndex: nextSwipeIndex }
          : m
      )
    );

    const historyBefore = currentMessages
      .slice(0, idx)
      .filter((m) => (m.swipes[m.swipeIndex] ?? '').trim().length > 0);
    await runCompletionStream({
      char,
      historyForPrompt: historyBefore,
      targetMsgId: messageId,
      swipeIndex: nextSwipeIndex,
      continueMode: historyBefore.length === 0,
      isNewPlaceholder: false,
    });
  };

  const handleSwipeMessage = (messageId: string, direction: -1 | 1) => {
    updateSessionMessages(activeCharacter.id, (prev) =>
      prev.map((m) => {
        if (m.id !== messageId) return m;
        const nextIndex = Math.min(
          m.swipes.length - 1,
          Math.max(0, m.swipeIndex + direction)
        );
        return { ...m, swipeIndex: nextIndex };
      })
    );
  };

  const handleEditMessage = (messageId: string, nextText: string) => {
    updateSessionMessages(activeCharacter.id, (prev) =>
      prev.map((m) => {
        if (m.id !== messageId) return m;
        const nextSwipes = [...m.swipes];
        nextSwipes[m.swipeIndex] = nextText;
        return { ...m, swipes: nextSwipes };
      })
    );
  };

  const handleDeleteMessage = (messageId: string) => {
    updateSessionMessages(activeCharacter.id, (prev) =>
      prev.filter((m) => m.id !== messageId)
    );
  };

  const handleResetChat = () => {
    handleStopAudio();
    setChatError(null);
    setSessions((prev) => ({
      ...prev,
      [activeCharacter.id]: {
        characterId: activeCharacter.id,
        messages: [
          buildInitialGreeting(activeCharacter, effectiveAddressUserName),
        ],
        updatedAt: Date.now(),
      },
    }));
  };

  const handleCreateCharacter = () => {
    const id = `char-${Date.now().toString(36)}`;
    const newChar: CharacterCard = {
      id,
      name: 'Nuevo Personaje',
      tagline: 'Creado desde cero',
      avatar: '',
      description: '{{char}} es un personaje nuevo creado en SillyTavern Voz.',
      personality: 'Cercano, natural y expresivo.',
      scenario: 'Una charla tranquila con {{user}}.',
      firstMessage:
        '*{{char}} sonríe apenas llegás.* "Hola {{user}}, ¿en qué andamos hoy?"',
      exampleDialogue: '',
      systemPrompt: '',
      worldId: worlds[0]?.id || '',
      voiceWavFile: '',
      voiceId: ttsConfig.defaultVoiceId || 'camila-ar',
      voiceSpeed: 1.0,
      voiceExaggeration: 0.5,
      voiceCfgWeight: 0.5,
    };
    setCharacters((prev) => [newChar, ...prev]);
    setActiveCharId(id);
    setActiveTab('characters');
  };

  const handleImportedCharacter = (character: CharacterCard, created: boolean) => {
    setCharacters((prev) => {
      const exists = prev.some((c) => c.id === character.id);
      return exists
        ? prev.map((c) => (c.id === character.id ? character : c))
        : [character, ...prev];
    });
    setActiveCharId(character.id);
    setActiveTab('characters');
    setImportStatus({
      kind: 'ok',
      text: created
        ? `«${character.name}» importado con su avatar, diálogos de ejemplo y nota del autor.`
        : `«${character.name}» actualizado desde la tarjeta importada.`,
    });
  };

  const handleImportJsonBundleOrCard = (rawJson: string) => {
    const bundle = parseUnifiedWorkspaceJson(rawJson);
    applyBundleState(bundle);
  };

  const handleDeleteCharacter = (id: string) => {
    if (characters.length <= 1) return;
    const target = characters.find((c) => c.id === id);
    if (!window.confirm(`¿Borrar a ${target?.name || 'este personaje'} y su conversación?`)) return;
    const remaining = characters.filter((c) => c.id !== id);
    setCharacters(remaining);
    setSessions((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
    if (activeCharId === id) {
      setActiveCharId(remaining[0].id);
    }
    void apiFetch(`/api/characters/${encodeURIComponent(id)}`, { method: 'DELETE' }).catch(() => {});
  };

  const handleDeleteConversation = (id: string) => {
    const target = characters.find((c) => c.id === id);
    if (!window.confirm(`¿Borrar la conversación con ${target?.name || 'este personaje'}?`)) return;
    setSessions((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
    void apiFetch(`/api/chats/${encodeURIComponent(id)}`, { method: 'DELETE' }).catch(() => {});
  };

  const handleCreateQuickWorld = (name: string): string => {
    const id = `mundo-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${Date.now().toString(36)}`;
    setWorlds((prev) => [
      { id, name, description: '', entries: [] },
      ...prev,
    ]);
    return id;
  };

  const handleExportUnifiedJson = () => {
    const blob = new Blob([unifiedJsonPreview], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'mundo-unificado.json';
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleResetFromZero = async () => {
    handleStopAudio();
    Object.values(STORAGE_KEYS).forEach((k) => localStorage.removeItem(k));
    await apiFetch('/api/workspace', { method: 'DELETE' }).catch(() => {});
    const blank = createBlankWorkspaceState();
    applyBundleState(blank);
    setActiveTab('characters');
  };

  const handleRestoreStarterCami = async () => {
    handleStopAudio();
    Object.values(STORAGE_KEYS).forEach((k) => localStorage.removeItem(k));
    await apiFetch('/api/workspace', { method: 'DELETE' }).catch(() => {});
    setChatConfig((prev) => ({
      ...prev,
      customBaseUrl: normalizeChatBaseUrl(prev.customBaseUrl),
      customModel: prev.customModel.trim() || 'qwen-uncensored',
      temperature: 0.75,
      maxTokens: 260,
      globalSystemPrompt: CAMI_ROLEPLAY_SYSTEM_PROMPT,
      postHistoryNote: CAMI_POST_HISTORY_NOTE,
    }));
    applyBundleState({
      version: 1,
      usuario: DEFAULT_USER_PERSONA,
      mundos: DEFAULT_WORLDS,
      personajes: PRESET_CHARACTERS,
      chats: {},
      personajeActivoId: PRESET_CHARACTERS[0].id,
    });
    setActiveTab('chat');
  };

  const handleSaveStudioConfig = useCallback(
    async (next: OllamaStudioConfig) => {
      const res = await apiFetch('/api/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(next),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        fieldErrors?: Record<string, string>;
        studioConfig?: unknown;
      };
      if (!res.ok) {
        const firstFieldErr = data.fieldErrors
          ? Object.values(data.fieldErrors)[0]
          : undefined;
        throw new Error(
          firstFieldErr ||
            data.error ||
            `No se pudo guardar la configuración (${res.status})`
        );
      }
      const saved = migrateStudioConfig(
        data.studioConfig ?? next,
        next.active_model,
        characters
      );
      setStudioConfig(saved);
      const activeParams = saved.models[saved.active_model];
      const activeCharPrompt = saved.prompts[activeCharacter.id];
      setChatConfig((prev) => ({
        ...prev,
        customModel: saved.active_model || prev.customModel,
        temperature: activeParams?.temperature ?? prev.temperature,
        maxTokens: activeParams?.max_tokens ?? prev.maxTokens,
        globalSystemPrompt:
          activeCharPrompt?.system_prompt ?? prev.globalSystemPrompt,
        postHistoryNote:
          activeCharPrompt?.post_history_instructions ?? prev.postHistoryNote,
      }));
    },
    [activeCharacter.id, characters]
  );

  const handleAutodetectCompletador = useCallback(
    async (overrideBaseUrl?: string): Promise<AutodetectChatResponse> => {
      setAutodetectingModel(true);
      try {
        const targetBase = normalizeChatBaseUrl(
          overrideBaseUrl?.trim() || chatConfig.customBaseUrl
        );
        const res = await apiFetch('/api/chat/autodetect', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            baseUrl: targetBase,
            customModel: chatConfig.customModel,
            openrouterPreset: chatConfig.openrouterPreset,
          }),
        });
        const data = (await res.json().catch(() => null)) as AutodetectChatResponse | null;
        if (!data) {
          throw new Error(`Error al autodetectar completador (${res.status}).`);
        }
        if (!res.ok && !data.summary) {
          throw new Error(`No se pudo autodetectar completador (${res.status}).`);
        }

        if (data.recommended) {
          const rec = data.recommended;
          {
            setChatConfig((prev) => ({
              ...prev,
              provider: 'custom',
              customBaseUrl: normalizeChatBaseUrl(rec.baseUrl),
              customModel: rec.model,
            }));
            if (!isOpenRouterEndpoint(rec.baseUrl)) {
              setStudioConfig((prev) => ({
                ...prev,
                active_model: rec.model,
                models: {
                  ...prev.models,
                  [rec.model]: prev.models[rec.model] ?? createDefaultModelParams(),
                },
              }));
            }
          }
          setChatError(null);
        }
        return data;
      } finally {
        setAutodetectingModel(false);
      }
    },
    [chatConfig.provider, chatConfig.customBaseUrl, chatConfig.customModel, chatConfig.openrouterPreset]
  );

  const filteredCharacters = useMemo(() => {
    const q = charSearch.trim().toLowerCase();
    if (!q) return characters;
    return characters.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.tagline.toLowerCase().includes(q)
    );
  }, [characters, charSearch]);

  const navItems: Array<{
    id: ActiveTab;
    label: string;
    short: string;
    icon: typeof MessageCircle;
  }> = [
    { id: 'chat', label: 'Chat', short: 'Chat', icon: MessageCircle },
    { id: 'characters', label: 'Personajes', short: 'Personajes', icon: Users },
    { id: 'worlds', label: 'Mundos', short: 'Mundos', icon: BookOpen },
    { id: 'settings', label: 'Ajustes', short: 'Ajustes', icon: SlidersHorizontal },
  ];

  const activeNav = navItems.find((item) => item.id === activeTab) ?? navItems[0];

  return (
    <div className="candy-app h-[var(--tg-viewport-stable-height,100dvh)] flex overflow-hidden candy-shell text-[#f7e9ec]">
      {/* Sidebar: icon rail + character list */}
      <aside
        className={`${
          sidebarOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'
        } fixed lg:static inset-y-0 left-0 z-40 flex w-[min(92vw,360px)] lg:w-[336px] shrink-0 transition-transform duration-200 shadow-2xl lg:shadow-none`}
      >
        {/* Icon rail */}
        <div className="candy-rail w-[58px] lg:w-[68px] shrink-0 flex flex-col items-center py-4 gap-1.5">
          <div className="candy-gradient w-10 h-10 rounded-2xl flex items-center justify-center text-white font-display font-bold text-sm shadow-[0_6px_18px_rgba(244,63,142,0.3)] mb-3 select-none">
            ST
          </div>
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setActiveTab(item.id);
                  setSidebarOpen(false);
                }}
                className={`relative w-11 h-11 rounded-2xl flex items-center justify-center transition-all cursor-pointer ${
                  active
                    ? 'candy-gradient text-white shadow-[0_6px_18px_rgba(244,63,142,0.28)]'
                    : 'text-[#9d848b] hover:text-[#f43f5e] hover:bg-white/80'
                }`}
                aria-label={item.label}
                title={item.label}
              >
                <Icon className="w-5 h-5" />
              </button>
            );
          })}
          <div className="mt-auto flex flex-col items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setConfigMenuTab('profile');
                setConfigMenuOpen(true);
                setSidebarOpen(false);
              }}
              className="rounded-full cursor-pointer ring-2 ring-white shadow-[0_4px_14px_rgba(190,110,180,0.2)]"
              aria-label="Tu perfil"
              title="Tu perfil"
            >
              <Avatar src={userPersona.avatar} name={effectiveUiUserName} size="header" />
            </button>
          </div>
        </div>

        {/* Character list panel */}
        <div className="candy-sidebar flex-1 min-w-0 flex flex-col">
          <div className="px-4 pt-4 pb-3">
            <div className="flex items-center justify-between gap-2 mb-3">
              <div className="min-w-0">
                <div className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#8f7a81]">
                  {activeNav.label}
                </div>
                <div className="font-display text-lg font-bold text-[#f7e9ec] truncate">
                  {activeTab === 'chat' ? 'Tus personajes' : activeNav.label}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSidebarOpen(false)}
                className="lg:hidden w-10 h-10 rounded-full flex items-center justify-center text-[#9d848b] hover:bg-white cursor-pointer"
                aria-label="Cerrar panel"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="relative">
              <Search className="w-4 h-4 text-[#8f7a81] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={charSearch}
                onChange={(e) => setCharSearch(e.target.value)}
                placeholder="Buscar personaje..."
                className="w-full min-h-[44px] rounded-full bg-white border border-[#2e1a21] pl-10 pr-4 py-2 text-sm text-[#f7e9ec] placeholder:text-[#7d6a70] focus:outline-none focus:border-pink-300 focus:ring-2 focus:ring-rose-500/20 shadow-[0_2px_10px_rgba(190,110,180,0.06)]"
              />
            </div>
            <button
              type="button"
              onClick={() => {
                setImportModalOpen(true);
                setSidebarOpen(false);
              }}
              className="candy-btn candy-btn--soft mt-2.5 w-full !min-h-[40px]"
              aria-label="Cargar personajes (PNG)"
            >
              <Upload className="w-4 h-4" />
              <span>Cargar personajes (PNG)</span>
            </button>
          </div>

          <div className="flex-1 overflow-y-auto px-2.5 pb-3 grid grid-cols-2 gap-2 content-start lg:flex lg:flex-col lg:gap-1.5">
            {filteredCharacters.map((char) => {
              const isSelected = char.id === activeCharacter.id;
              const msgCount = sessions[char.id]?.messages.length ?? 1;
              const charWorld = worlds.find((w) => w.id === char.worldId);

              return (
                <div
                  key={char.id}
                  className={`group relative rounded-2xl border transition-all ${
                    isSelected
                      ? 'bg-[#1b0d12] border-pink-200 shadow-[0_4px_16px_rgba(244,63,142,0.12)]'
                      : 'bg-white/70 border-transparent hover:bg-white hover:border-[#2e1a21]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setActiveCharId(char.id);
                      setSidebarOpen(false);
                      if (activeTab !== 'characters') {
                        setActiveTab('chat');
                      }
                    }}
                    className="w-full min-w-0 text-left flex flex-col items-center text-center gap-2 p-2.5 min-h-[52px] cursor-pointer lg:flex-row lg:text-left lg:gap-3 lg:p-2.5"
                  >
                    <Avatar src={char.avatar} name={char.name} size="md" online />
                    <div className="min-w-0 w-full flex-1">
                      <div className="text-[13px] lg:text-sm font-semibold text-[#f7e9ec] truncate">
                        {char.name}
                      </div>
                      <div className="text-[11px] text-[#9d848b] truncate flex items-center justify-center gap-1 lg:justify-start">
                        <span className="hidden sm:inline lg:hidden">
                          {charWorld ? charWorld.name : 'Sin mundo'}
                        </span>
                        <span className="hidden lg:inline truncate">
                          {charWorld ? charWorld.name : 'Sin mundo'}
                        </span>
                        <span className="hidden lg:inline" aria-hidden="true">·</span>
                        <span className="hidden lg:inline shrink-0">{msgCount} msgs</span>
                      </div>
                      <div className="mt-1 inline-flex items-center gap-1 text-[10px] font-medium text-emerald-600">
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                        Online
                      </div>
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleDeleteCharacter(char.id);
                    }}
                    disabled={characters.length <= 1}
                    className="absolute top-1.5 right-1.5 lg:top-1/2 lg:-translate-y-1/2 lg:right-1.5 h-8 w-8 lg:h-9 lg:w-9 shrink-0 inline-flex items-center justify-center rounded-full bg-white/90 text-[#7d6a70] hover:text-rose-500 hover:bg-rose-50 disabled:opacity-30 cursor-pointer opacity-0 group-hover:opacity-100 focus:opacity-100 max-lg:opacity-100"
                    aria-label={`Borrar personaje ${char.name}`}
                    title="Borrar personaje"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              );
            })}
            {filteredCharacters.length === 0 && (
              <div className="col-span-2 lg:col-span-1 px-3 py-6 text-center text-xs text-[#9d848b]">
                Sin resultados
              </div>
            )}
          </div>

          <div className="p-3 border-t border-[#2e1a21] flex items-center gap-3 bg-white/60">
            <Avatar src={userPersona.avatar} name={effectiveUiUserName} size="md" />
            <div className="min-w-0 flex-1">
              <div className="text-xs font-semibold text-[#f7e9ec] truncate">
                {effectiveUiUserName}
              </div>
              <div className="text-[11px] text-[#9d848b] truncate">
                Tu perfil
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setConfigMenuTab('profile');
                setConfigMenuOpen(true);
                setSidebarOpen(false);
              }}
              className="text-[11px] font-semibold text-[#e11d48] hover:text-[#f43f5e] whitespace-nowrap shrink-0 cursor-pointer px-2.5 py-1.5 rounded-full bg-pink-50"
            >
              Editar
            </button>
          </div>
        </div>
      </aside>

      {/* Mobile sidebar backdrop */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 bg-[#f7e9ec]/35 backdrop-blur-[2px] z-30 lg:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      <div className="flex-1 min-w-0 flex flex-col min-h-0">
        {/* Top bar for non-chat views */}
        {activeTab !== 'chat' && (
          <header className="shrink-0 min-h-14 flex items-center justify-between gap-2 px-3 sm:px-5 py-2 border-b border-[#2e1a21] bg-white/80 backdrop-blur-xl">
            <div className="flex items-center gap-2 min-w-0">
              <button
                type="button"
                onClick={() => setSidebarOpen(true)}
                className="lg:hidden w-11 h-11 rounded-2xl flex items-center justify-center text-[#d3bcc2] hover:bg-pink-50 cursor-pointer shrink-0"
                aria-label="Abrir lista de personajes"
              >
                {sidebarOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
              </button>
              <h1 className="font-display text-base sm:text-lg font-bold text-[#f7e9ec] truncate">
                {activeNav.label}
              </h1>
            </div>

            <nav
              aria-label="Vistas principales"
              className="hidden md:flex items-center gap-1"
            >
              {navItems.map((item) => {
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setActiveTab(item.id)}
                    className={`min-h-[40px] px-3.5 rounded-full text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      active
                        ? 'bg-[#1b0d12] text-[#f43f5e] border border-pink-200'
                        : 'text-[#9d848b] hover:text-[#f43f5e] hover:bg-pink-50 border border-transparent'
                    }`}
                  >
                    {item.label}
                  </button>
                );
              })}
            </nav>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => setImportModalOpen(true)}
                className="candy-btn candy-btn--soft !min-h-[40px] !px-2.5 sm:!px-3.5"
                aria-label="Cargar personajes (PNG)"
                title="Cargar personajes (.png o .json)"
              >
                <Upload className="w-4 h-4" />
                <span className="hidden sm:inline">Importar PNG</span>
              </button>
              <button
                type="button"
                onClick={handleCreateCharacter}
                className="candy-btn candy-btn--primary !min-h-[40px] !px-2.5 sm:!px-3.5"
                aria-label="Nuevo personaje"
              >
                <Plus className="w-4 h-4" />
                <span className="hidden sm:inline">Nuevo</span>
              </button>
            </div>
          </header>
        )}

        {/* Active Viewport */}
        <main className="flex-1 min-w-0 flex flex-col min-h-0">
          {activeTab === 'chat' && (
            <ChatView
              character={activeCharacter}
              characters={characters}
              linkedWorld={linkedWorld}
              userPersona={effectiveUserPersona}
              messages={currentMessages}
              chatConfig={chatConfig}
              ttsConfig={ttsConfig}
              isGenerating={isGenerating}
              mediaAvailable={mediaStatus?.available === true}
              adultMode={chatConfig.adultMode === true}
              activeAdultPresetId={activeCharacter.adultPresetId || null}
              onSelectAdultPreset={handleSelectAdultPreset}
              adultPresetNotice={adultPresetNotice}
              generatingPhoto={generatingPhoto}
              onGeneratePhoto={() => void handleGenerateManualPhoto('scene').catch(() => {})}
              onOpenGallery={() => {
                setGalleryCharId(activeCharacter.id);
                setGalleryOpen(true);
              }}
              generatingVideo={generatingVideo}
              onGenerateVideo={() => void handleGenerateVideo()}
              onDeleteConversation={() => handleDeleteConversation(activeCharacter.id)}
              mediaJobLabel={mediaJobLabel}
              mediaJobElapsed={mediaJobElapsed}
              activePromptProfileName={
                promptProfiles?.profiles?.find(
                  (profile) => profile.id === chatConfig.promptProfile
                )?.name || null
              }
              chatError={chatError}
              onClearChatError={() => setChatError(null)}
              autodetectingModel={autodetectingModel}
              onAutodetectModel={() => handleAutodetectCompletador()}
              onSendMessage={(text) => void handleSendMessage(text)}
              onContinue={() => void handleContinue()}
              onStopGeneration={() => abortControllerRef.current?.abort()}
              onRegenerateMessage={(id) => void handleRegenerateMessage(id)}
              onSwipeMessage={handleSwipeMessage}
              onEditMessage={handleEditMessage}
              onDeleteMessage={handleDeleteMessage}
              onResetChat={handleResetChat}
              onToggleAutoPlay={() =>
                setTtsConfig((prev) => ({ ...prev, autoPlay: !prev.autoPlay }))
              }
              onSelectCharacter={(id) => setActiveCharId(id)}
              onCreateCharacter={handleCreateCharacter}
              onNavigateTab={(tab) => setActiveTab(tab)}
              onOpenConfigModal={(tab) => {
                setConfigMenuTab(tab);
                setConfigMenuOpen(true);
              }}
              onGoToCharacterEdit={() => setActiveTab('characters')}
              onOpenChatSettings={() => setActiveTab('settings')}
              onOpenSidebar={() => setSidebarOpen(true)}
              visorOpen={avatarVisorOpen}
              onOpenAvatarVisor={() => setAvatarVisorOpen(true)}
              onCloseAvatarVisor={() => setAvatarVisorOpen(false)}
              audioState={{
                activeMessageId,
                loadingMessageId,
                isPlaying,
                currentTime,
                duration,
                error: audioError,
                warning: audioWarning,
                cachedAudio,
              }}
              onPlayMessageAudio={(key, text) =>
                void handlePlayMessageAudio(key, text)
              }
              onTogglePauseAudio={handleTogglePauseAudio}
              onStopAudio={handleStopAudio}
              onSeekAudio={handleSeekAudio}
              onClearAudioError={() => {
                setAudioError(null);
                setAudioWarning(null);
              }}
            />
          )}

          {activeTab === 'characters' && (
            <CharacterEditorView
              character={activeCharacter}
              charactersCount={characters.length}
              worlds={worlds}
              wavVoices={wavVoices}
              userPersona={effectiveUserPersona}
              onUpdateCharacter={(patch) =>
                setCharacters((prev) =>
                  prev.map((c) =>
                    c.id === activeCharacter.id ? { ...c, ...patch } : c
                  )
                )
              }
              onCreateCharacter={handleCreateCharacter}
              onOpenImportModal={() => setImportModalOpen(true)}
              onImportJsonFile={handleImportJsonBundleOrCard}
              onDeleteCharacter={handleDeleteCharacter}
              onCreateQuickWorld={handleCreateQuickWorld}
              onRefreshWavVoices={refreshWavVoices}
              onUpdateUserPersona={(patch) => {
                setUserPersona((prev) => ({ ...prev, ...patch }));
                if (typeof patch.name === 'string') {
                  void handleSaveUserProfile({
                    ...userProfile,
                    nombre: patch.name.trim(),
                  }).catch(() => {});
                }
              }}
              onTestCharacterVoice={(char) => {
                setActiveTab('chat');
                void handlePlayMessageAudio(
                  `test-${char.id}-${Date.now()}`,
                  `Hola ${effectiveAddressUserName}, esta es mi voz en ${linkedWorld?.name || 'nuestro mundo'}.`,
                  char
                );
              }}
              generatingPortrait={generatingPhoto}
              onGeneratePortrait={(char) =>
                handleGenerateManualPhoto('portrait', char)
              }
              onOpenGallery={(char) => {
                setGalleryCharId(char.id);
                setGalleryOpen(true);
              }}
            />
          )}

          {activeTab === 'worlds' && (
            <LorebookView
              worlds={worlds}
              characters={characters}
              motorPresets={motorPresets}
              onChangeWorlds={setWorlds}
            />
          )}

          {activeTab === 'settings' && (
            <SettingsView
              ttsConfig={ttsConfig}
              chatConfig={chatConfig}
              imageConfig={imageConfig}
              motorPresets={motorPresets}
              serverInfo={serverInfo}
              activeCharacter={activeCharacter}
              unifiedJsonPreview={unifiedJsonPreview}
              onChangeTtsConfig={(patch) =>
                setTtsConfig((prev) => ({ ...prev, ...patch }))
              }
              onChangeChatConfig={(patch) => {
                setChatConfig((prev) => ({ ...prev, ...patch }));
                const nextModel = patch.customModel?.trim();
                const nextUrl = patch.customBaseUrl ?? chatConfig.customBaseUrl;
                if (nextModel && !isOpenRouterEndpoint(nextUrl)) {
                  setStudioConfig((prev) => ({
                    ...prev,
                    active_model: nextModel,
                  }));
                }
              }}
              onChangeImageConfig={(patch) =>
                setImageConfig((prev) => ({ ...prev, ...patch }))
              }
              onChangeMotorPresets={setMotorPresets}
              promptProfiles={promptProfiles}
              onSelectPromptProfile={handleSelectPromptProfile}
              onSelectAdultPreset={handleSelectAdultPreset}
              adultPresetNotice={adultPresetNotice}
              mediaStatus={mediaStatus}
              onRefreshMediaStatus={() => {
                apiFetch('/api/media/status')
                  .then(async (res) =>
                    res.ok ? ((await res.json()) as MediaProviderStatus) : null
                  )
                  .then((data) => setMediaStatus(data))
                  .catch(() => setMediaStatus(null));
              }}
              onExportUnifiedJson={handleExportUnifiedJson}
              onImportUnifiedJson={handleImportJsonBundleOrCard}
              onResetFromZero={handleResetFromZero}
              onRestoreStarterCami={handleRestoreStarterCami}
              autodetectingModel={autodetectingModel}
              onAutodetectModel={handleAutodetectCompletador}
            />
          )}
        </main>
      </div>

      {galleryOpen && galleryCharId && (
        <PhotoGalleryModal
          open={galleryOpen}
          onClose={() => setGalleryOpen(false)}
          personajeId={galleryCharId}
          personajeNombre={
            characters.find((c) => c.id === galleryCharId)?.name || "Personaje"
          }
          refreshKey={galleryRefresh}
        />
      )}

      <ConfigMenuModal
        isOpen={configMenuOpen}
        initialTab={configMenuTab}
        onClose={() => setConfigMenuOpen(false)}
        savedConfig={studioConfig}
        onSaveConfig={handleSaveStudioConfig}
        ollamaBaseUrl={chatConfig.customBaseUrl}
        chatProvider={chatConfig.provider}
        chatConfig={chatConfig}
        imageConfig={imageConfig}
        motorPresets={motorPresets}
        mediaStatus={mediaStatus}
        onChangeChatConfig={(patch) => {
          setChatConfig((prev) => ({ ...prev, ...patch }));
          const nextModel = patch.customModel?.trim();
          const nextUrl = patch.customBaseUrl ?? chatConfig.customBaseUrl;
          if (nextModel && !isOpenRouterEndpoint(nextUrl)) {
            setStudioConfig((prev) => ({
              ...prev,
              active_model: nextModel,
            }));
          }
        }}
        onChangeImageConfig={(patch) =>
          setImageConfig((prev) => ({ ...prev, ...patch }))
        }
        onChangeMotorPresets={setMotorPresets}
        autodetectingModel={autodetectingModel}
        onAutodetectModel={handleAutodetectCompletador}
        characters={characters}
        activeCharacter={activeCharacter}
        worlds={worlds}
        userPersona={effectiveUserPersona}
        userProfile={userProfile}
        onSaveUserProfile={handleSaveUserProfile}
        sceneState={activeSceneState}
        onSaveSceneState={handleSaveSceneState}
        photoRandomChance={
          chatConfig.photoRandomChance ?? DEFAULT_PHOTO_RANDOM_CHANCE
        }
        onChangePhotoRandomChance={(val) =>
          setChatConfig((prev) => ({ ...prev, photoRandomChance: val }))
        }
        sessions={sessions}
        contextDepth={chatConfig.contextDepth}
      />

      <ImportCharactersModal
        isOpen={importModalOpen}
        onClose={() => setImportModalOpen(false)}
        onImported={handleImportedCharacter}
      />

      {importStatus && (
        <div className="fixed bottom-5 left-1/2 -translate-x-1/2 z-50 max-w-[92vw] sm:max-w-md">
          <div
            className={
              'rounded-2xl border px-4 py-3 text-xs shadow-xl backdrop-blur ' +
              (importStatus.kind === 'ok'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                : 'border-rose-200 bg-rose-50 text-rose-700')
            }
          >
            <div className="flex items-start gap-2">
              <span className="flex-1">{importStatus.text}</span>
              <button
                type="button"
                onClick={() => setImportStatus(null)}
                className="text-[#9d848b] hover:text-[#f7e9ec] cursor-pointer"
                aria-label="Cerrar aviso"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>
      )}

      <FullscreenImageVisor
        isOpen={avatarVisorOpen}
        onClose={() => setAvatarVisorOpen(false)}
        src={activeCharacter.avatar}
        title={activeCharacter.name}
        subtitle={linkedWorld ? linkedWorld.name : activeCharacter.tagline}
        actionLabel="Cambiar foto de perfil"
        onAction={() => {
          setAvatarVisorOpen(false);
          setActiveTab('characters');
        }}
      />
    </div>
  );
}
