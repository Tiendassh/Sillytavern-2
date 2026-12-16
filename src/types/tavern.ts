export type ChatProvider = 'custom';

export type TtsEngineMode = 'chatterbox' | 'elevenlabs' | 'custom';

export type TtsTextFilter = 'all' | 'dialogue_only' | 'strip_asterisks';

export type EmotionalEnergy = 'alta' | 'media' | 'baja';

export interface LorebookEntry {
  id: string;
  name: string;
  keys: string[];
  /** Triggers condicionales (case-insensitive). Si hay triggers, se usan como condición de inyección. */
  triggers?: string[];
  /** Profundidad de inyección: 0 = al final (mini-PHI); >0 = antes de N mensajes del final. */
  depth?: number;
  content: string;
  enabled: boolean;
}

export interface WorldInfo {
  id: string;
  name: string;
  description: string;
  entries: LorebookEntry[];
  preferredChatPresetId?: string;
  preferredImagePresetId?: string;
  preferredTtsPresetId?: string;
}

export interface CharacterCard {
  id: string;
  name: string;
  tagline: string;
  avatar: string;
  description: string;
  personality: string;
  scenario: string;
  firstMessage: string;
  exampleDialogue: string;
  /** Bloque de diálogos de ejemplo (formato {{user}}: / {{char}}:). */
  exampleDialogs?: string;
  /** Nota del autor: instrucciones de sesión que el modelo debe recordar. */
  authorNote?: string;
  systemPrompt: string;
  /** Nivel NSFW PHI del personaje (0 = usar el global, 1..4 = override). */
  nsfwPhiLevel?: number;
  /** Post-history instructions propias del personaje (máxima prioridad). */
  postHistoryInstructions?: string;
  /** Si está activo, usa la PHI del personaje en lugar de la global. */
  postHistoryInstructionsEnabled?: boolean;
  /** Incluir nota de control en PHI de niveles 3/4 (default true). */
  nsfwPhiControlNote?: boolean;
  worldId: string;
  voiceWavFile: string;
  voiceId: string;
  voiceSpeed: number;
  voiceExaggeration: number;
  voiceCfgWeight: number;
  /** Id del preset de contenido adulto +18 activo para este personaje. */
  adultPresetId?: string;
  /** Prefijo SD fijo de apariencia del personaje (cabello, ojos, cuerpo, ropa base, LoRA). */
  characterPromptPrefix?: string;
  /** Negative prompt específico del personaje (se combina con el global). */
  negativePrompt?: string;
  /** Tags importados de la tarjeta de personaje (SillyTavern v2/v3). */
  tags?: string[];
}

export interface UserPersona {
  name: string;
  avatar: string;
  description: string;
}

export interface UserProfile {
  version: 1;
  nombre: string;
  apodo: string;
  como_me_llama: string;
  pronombres: string;
  edad: number | null;
  descripcion_fisica: string;
  como_hablo: string;
  gustos: string[];
  limites: string[];
  mood_base: string;
  aprendizajes: string[];
}

export interface EmotionalReading {
  lee: string;
  energia: EmotionalEnergy;
  adaptacion: string;
  intensidad: number;
  nombra: 'si' | 'no';
  source: 'model' | 'heuristic';
  updatedAt: number;
}

export type PhotoTriggerKind = 'explicit' | 'new_place' | 'milestone' | 'random';

/** Modo de medios del chat: sin medios, solo imagen, solo video o ambos. */
export type ChatMediaMode = 'off' | 'image' | 'video' | 'both';

/**
 * Proveedor de medios: 'colab' = GPU del Colab (imagen + video corto),
 * 'local' = alias histórico que hoy también usa el Colab con fallback a
 * sd-turbo, Colab y 'legacy' siguen existiendo.
 */
export type MediaProvider = 'legacy' | 'local' | 'colab' | 'local-slideshow';

export type AdultPresetCategory = 'realista' | 'cinematico' | 'intimo' | 'glamour';
export type AdultPresetScene =
  | 'dormitorio'
  | 'playa'
  | 'lluvia'
  | 'gimnasio'
  | 'ducha'
  | 'cocina'
  | 'balcon'
  | 'hotel'
  | 'estudio'
  | 'piscina'
  | 'oficina';
export type AdultPresetIntensity = 'sugerente' | 'sensual' | 'explicito';
export type AdultPresetFraming = 'retrato' | 'selfie' | 'cuerpo-entero' | 'plano-medio';

/** Preset de contenido adulto +18 aplicable a chat, imagen, video y vivo. */
export interface AdultPreset {
  id: string;
  name: string;
  description: string;
  /** Categoría de estilo visual. */
  category: AdultPresetCategory;
  /** Escena / locación sugerida. */
  scene: AdultPresetScene;
  intensity: AdultPresetIntensity;
  framing: AdultPresetFraming;
  outfit: string;
  /** Fragmento en inglés que se inyecta en prompts de imagen/video. */
  promptFragment: string;
  /** Fragmento negativo para motores de imagen. */
  negativeFragment: string;
  /** Directiva en español para el system prompt del chat. */
  chatDirective: string;
  icon: string;
  color: string;
  isBuiltin: boolean;
}

export interface PromptProfile {
  id: string;
  name: string;
  level: number;
  description: string;
  systemPrompt: string;
  postHistoryNote: string;
  mediaStyle: string;
  intensity: string;
}

export interface PromptProfilesFile {
  version?: number;
  updatedAt?: string;
  note?: string;
  rails?: Record<string, string>;
  profiles: PromptProfile[];
}

export interface MediaJobState {
  id: string;
  kind: 'video' | 'avatar-video';
  status: 'pending' | 'processing' | 'done' | 'error';
  url?: string;
  mediaId?: string;
  poster?: string;
  caption?: string;
  engine?: string;
  error?: string;
  costUsd?: number | null;
  elapsedMs?: number;
}

export interface MediaProviderStatus {
  ok: boolean;
  /** Flag único que decide si la UI muestra las acciones de medios. */
  available?: boolean;
  provider: string;
  hasKey: boolean;
  keyOk: boolean;
  balanceUsd: number | null;
  canGenerateImage: boolean;
  canGenerateVideo: boolean;
  imageModel: string;
  videoModel: string;
  reason: string;
}

export interface SceneState {
  version: 1;
  characterId: string;
  emotional: EmotionalReading;
  decayTurnsRemaining: number;
  turnsWithoutSignal: number;
  lugarActual: string;
  ropaActual: string;
  iluminacion: string;
  hitoRelacion: string;
  seenPlaces: string[];
  triggeredMilestones: string[];
  turnsSinceLastPhoto: number;
  hasSentPhotoBefore: boolean;
  turnCount: number;
}

export interface PhotoMessageData {
  media_id: string;
  url: string;
  caption?: string;
  tags: string[];
  trigger: PhotoTriggerKind;
  seed?: number;
  aspectRatio: '3:4';
  /** Motor real que generó la foto (colab = GPU). */
  motor?: 'colab' | 'sd-turbo' | string;
  width?: number;
  height?: number;
}

export interface VideoMessageData {
  media_id: string;
  url: string;
  caption?: string;
  tags: string[];
  trigger: PhotoTriggerKind;
  seed?: number;
  mime: string;
  /** Miniatura (primer frame) para el reproductor y la galería. */
  poster?: string;
  durationSec?: number;
  frames?: number;
  fps?: number;
  width?: number;
  height?: number;
  motor?: 'colab' | string;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  type?: 'text' | 'photo' | 'video';
  photo?: PhotoMessageData;
  video?: VideoMessageData;
  /** Mensaje temporal mientras se genera una foto pedida en el chat. */
  photoPending?: boolean;
  swipes: string[];
  swipeIndex: number;
  timestamp: number;
  modelUsed?: string;
}

export interface ChatSession {
  characterId: string;
  messages: ChatMessage[];
  updatedAt: number;
}

export interface TtsConfig {
  engineMode: TtsEngineMode;
  endpointUrl: string;
  autoPlay: boolean;
  textFilter: TtsTextFilter;
  defaultVoiceId: string;
  responseFormat: 'wav' | 'mp3';
}

export interface ChatModelConfig {
  provider: ChatProvider;
  customBaseUrl: string;
  customModel: string;
  openrouterPreset?: string;
  contextDepth: number;
  temperature: number;
  top_p?: number;
  maxTokens: number;
  globalSystemPrompt: string;
  postHistoryNote?: string;
  photoRandomChance?: number;
  /** Default 'image' para conservar el comportamiento actual. */
  mediaMode?: ChatMediaMode;
  /** Endpoint de Automatic1111 + AnimateDiff para video. Vacio = servicio Kaggle 'sd'. */
  videoEndpointUrl?: string;
  /** Proveedor de imagen/video (local/Colab por defecto). */
  mediaProvider?: MediaProvider;
  /** Id del perfil de rol activo (data/prompt-profiles.json). */
  promptProfile?: string;
  /** Modo adulto +18: inyecta directiva explícita y evita censura en medios. */
  adultMode?: boolean;
  /** Nivel de PHI NSFW global: 0 = off, 1..4 = plantilla. */
  nsfwPhiLevel?: number;
  /** Aplicar parámetros de sampler recomendados según nsfwPhiLevel. */
  nsfwPhiAutoSampler?: boolean;
  /** Texto PHI global personalizado (vacío = plantilla del nivel). */
  nsfwPhiCustomText?: string;
  /** Incluir nota de control en PHI de niveles 3/4 (default true). */
  nsfwPhiControlNote?: boolean;
  /** Sampler extendido (Creador de presets). */
  min_p?: number;
  top_k?: number;
  repeat_penalty?: number;
  frequency_penalty?: number;
  presence_penalty?: number;
  /** Preset adulto activo del Creador de presets (persistido en el servidor). */
  adultCreatorEnabled?: boolean;
  adultCreatorPresetId?: string;
  adultCreatorPresetName?: string;
}

export interface WavVoiceAsset {
  filename: string;
  sizeBytes: number;
  updatedAt: string;
  url: string;
}

export interface UnifiedWorkspaceBundle {
  version: number;
  usuario: UserPersona;
  mundos: WorldInfo[];
  personajes: CharacterCard[];
  chats: Record<string, ChatSession>;
  personajeActivoId?: string;
}

export type ImageGenSource = 'auto' | 'automatic1111';

export interface ImageGenConfig {
  source: ImageGenSource;
  endpointUrl: string;
  width: number;
  height: number;
  steps: number;
  cfgScale: number;
  samplerName: string;
  stylePrompt: string;
  negativePrompt: string;
  /** Plantilla editable para que el LLM convierta el contexto del chat en prompt SD. */
  sdPromptTemplate: string;
  /** Prefijo común que se antepone a cada prompt generado. Soporta {prompt}. */
  commonPromptPrefix: string;
  /** Preset de modelo de imagen (sdxl-realistic, pony-anime, illustrious, sd-turbo, custom). */
  modelPreset: string;
  /** Id de HuggingFace o alias que se envía al motor; vacío = default del preset. */
  model: string;
}

export interface SavedChatMotorPreset {
  id: string;
  label: string;
  provider: ChatProvider;
  customBaseUrl?: string;
  customModel?: string;
  openrouterPreset?: string;
  isBuiltin?: boolean;
}

export interface SavedImageMotorPreset {
  id: string;
  label: string;
  source: ImageGenSource;
  endpointUrl: string;
  width?: number;
  height?: number;
  steps?: number;
  cfgScale?: number;
  samplerName?: string;
  isBuiltin?: boolean;
}

export interface SavedTtsMotorPreset {
  id: string;
  label: string;
  engineMode: TtsEngineMode;
  endpointUrl: string;
  isBuiltin?: boolean;
}

export interface MotorPresetCollection {
  chatPresets: SavedChatMotorPreset[];
  imagePresets: SavedImageMotorPreset[];
  ttsPresets: SavedTtsMotorPreset[];
}

export interface ServerConfigInfo {
  hasElevenLabsKey?: boolean;
  hasChatterboxUrl: boolean;
  chatterboxUrlConfigured: string;
  hasCustomChatKey: boolean;
  hasOpenRouterKey?: boolean;
  openrouterEndpoint?: string;
  hasTtsApiKey: boolean;
  defaultTtsEngine: TtsEngineMode;
  defaultTtsEndpoint: string;
  defaultImageEndpointUrl?: string;
  defaultChatProvider?: ChatProvider;
  defaultCustomBaseUrl: string;
  defaultCustomModel: string;
  ollamaReachable?: boolean;
  installedOllamaModels?: string[];
  recommendedChatProvider?: ChatProvider;
  recommendedChatModel?: string;
  envCustomChatModel?: string;
  customChatModelValid?: boolean | null;
  customChatModelAlert?: string | null;
  activePort?: number;
  buildMode?: 'production' | 'development';
  buildTag?: string;
  lanUrls?: string[];
  studioConfig?: unknown;
  /** Presets +18 disponibles (informativo para la UI). */
  adultPresets?: AdultPreset[];
}

export interface ModelValidationResult {
  ok: boolean;
  reachable: boolean;
  isTunnel: boolean;
  baseUrl: string;
  configuredModel: string;
  envConfiguredModel: string;
  modelExists: boolean;
  matchedModel: string | null;
  availableModels: string[];
  alertSeverity: 'ok' | 'warning' | 'error';
  alertMessage: string;
}

export interface AutodetectProbeResult {
  provider?: ChatProvider;
  baseUrl: string;
  providerLabel: 'Ollama' | 'OpenRouter' | 'Custom';
  model: string;
  ok: boolean;
  status: number;
  latencyMs: number;
  error?: string;
  sample?: string;
}

export interface AutodetectChatResponse {
  ok: boolean;
  recommended: AutodetectProbeResult | null;
  working: AutodetectProbeResult[];
  failed: AutodetectProbeResult[];
  summary: string;
}
