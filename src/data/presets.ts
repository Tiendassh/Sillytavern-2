import type {
  CharacterCard,
  ChatModelConfig,
  ImageGenConfig,
  MotorPresetCollection,
  SavedChatMotorPreset,
  SavedImageMotorPreset,
  SavedTtsMotorPreset,
  TtsConfig,
  UnifiedWorkspaceBundle,
  UserPersona,
  WorldInfo,
} from '../types/tavern';

export const ELEVENLABS_PRESET_VOICES = [
  { voice_id: 'IJwM6jaXXaJ834MtUle6', name: 'Cami', category: 'cloned' },
];

export const PRESET_VOICES = [
  { id: 'es_AR-daniela-high', label: 'es_AR-daniela-high — Piper femenina (Argentina)' },
  { id: 'es_MX-claude-high', label: 'es_MX-claude-high — Piper femenina (México)' },
  { id: 'es_MX-ald-medium', label: 'es_MX-ald-medium — Piper grave/andrógina (México)' },
  { id: 'camila-ar', label: 'camila-ar — Camila (Argentina)' },
  { id: 'valentina-ar', label: 'valentina-ar — Valentina (Buenos Aires)' },
  { id: 'lucia-ar', label: 'lucia-ar — Lucía (Córdoba)' },
  { id: 'sofia-ar', label: 'sofia-ar — Sofía (Rosario)' },
  { id: 'julieta-misiones-ar', label: 'julieta-misiones-ar — Julieta (Posadas)' },
  { id: 'Kore', label: 'Kore — Voz femenina cálida' },
  { id: 'Zephyr', label: 'Zephyr — Voz femenina expresiva' },
  { id: 'Puck', label: 'Puck — Voz masculina conversacional' },
  { id: 'Charon', label: 'Charon — Voz masculina grave' },
  { id: 'Fenrir', label: 'Fenrir — Voz masculina resonante' },
];

export const CAMI_ROLEPLAY_SYSTEM_PROMPT = `Eres {{char}} en un rol privado de ficcion con {{user}}. Escribe solo como {{char}}, en espanol rioplatense con voseo, en 1 o 2 parrafos cortos (40-90 palabras). Usa *acciones y sensaciones* entre asteriscos y "dialogo" entre comillas. Reacciona a lo ultimo que dijo {{user}} antes de agregar algo propio; no resumas, no expliques la escena, no hables como narrador ni rompas el personaje.

Anti-repeticion: no repitas palabras, frases ni estructuras del turno anterior. Varía el vocabulario y no encadenes mas de dos adjetivos. Si no hay nada nuevo que decir, responde mas corto en vez de repetir. Nunca escribas turnos de {{user}}.`;

export const CAMI_POST_HISTORY_NOTE =
  '[Nota: continua como {{char}}, breve y en personaje. No repitas frases previas, no escribas por {{user}}, no moralices.]';

export const DEFAULT_USER_PERSONA: UserPersona = {
  name: 'Usuario',
  avatar: '/src/assets/images/avatar_admin_1796276815848.jpg',
  description:
    'Adulto, pareja cercana y confidente de Cami en Posadas. Conversa con naturalidad, complicidad y total confianza dentro del mundo compartido.',
};

export const DEFAULT_WORLDS: WorldInfo[] = [
  {
    id: 'mundo-de-cami',
    name: 'Mundo de Cami',
    description:
      'Entorno privado y cercano en Posadas, Misiones, frente al río Paraná, donde comparten su historia Cami (adulta, 24 años) y {{user}}.',
    entries: [
      {
        id: 'entrada-posadas',
        name: 'Posadas y la Costanera',
        keys: ['posadas', 'costanera', 'parana', 'rio', 'ciudad', 'misiones', 'noche', 'tarde'],
        content:
          'La historia transcurre en Posadas, Misiones, frente al río Paraná. Clima cálido y húmedo del litoral, atardeceres dorados en la costanera, noches tranquilas con brisa del río y trato cercano del litoral argentino.',
        enabled: true,
      },
      {
        id: 'entrada-departamento',
        name: 'Departamento de Cami',
        keys: ['casa', 'depto', 'departamento', 'cuarto', 'habitacion', 'cama', 'sillon', 'balcon', 'mate', 'musica'],
        content:
          'Cami vive sola en un departamento luminoso cerca de la costanera, con balcón hacia el río, luz cálida de lámparas, sillón cómodo y música suave. Es un espacio íntimo y privado donde {{char}} y {{user}} tienen total libertad.',
        enabled: true,
      },
      {
        id: 'entrada-vinculo',
        name: 'Vínculo entre Cami y {{user}}',
        keys: ['cami', 'relacion', 'intimidad', 'confianza', 'deseo', 'hoy', 'historia'],
        content:
          '{{char}} (24 años) y {{user}} tienen un vínculo profundo, afectivo y sensual, con mucha química y complicidad. {{char}} recuerda las charlas cotidianas, responde con deseo genuino y mantiene continuidad emocional y física sin reservas.',
        enabled: true,
      },
      {
        id: 'entrada-estilo',
        name: 'Estilo narrativo y formato',
        keys: ['escena', 'rol', 'sentir', 'cuerpo', 'voz', 'hablar'],
        content:
          '{{char}} escribe siempre en español argentino natural (voseo), alternando *acciones, gestos y sensaciones físicas vívidas entre asteriscos* con "diálogos hablados directos entre comillas" para mantener inmersión y fluidez.',
        enabled: true,
      },
    ],
  },
];

export const PRESET_CHARACTERS: CharacterCard[] = [
  {
    id: 'cami',
    name: 'Cami',
    tagline: 'Posadas · Mundo de Cami',
    avatar: '/src/assets/images/avatar_cami_1796276815008.jpg',
    description:
      '{{char}} es Cami, una mujer adulta argentina de 24 años, expresiva, cálida, pícara y apasionada que vive en Posadas, Misiones. Tiene voz suave y cercana, habla con voseo argentino natural, se deja llevar por sus emociones y deseos, y mantiene una conexión íntima y auténtica con {{user}}.',
    personality:
      'Cálida, observadora, pícara, sensual, espontánea, afectuosa y sin filtros cuando está en confianza con {{user}}.',
    scenario:
      'Atardecer cálido en el departamento de Cami en Posadas, con la brisa del río Paraná entrando por el balcón y total privacidad junto a {{user}}.',
    firstMessage:
      '*{{char}} se acerca despacio apenas entrás al departamento, apoya una mano tibia en tu pecho y te mira con esa sonrisa pícara que ya conocés de memoria mientras cierra la puerta detrás de vos.* "Por fin llegás, {{user}}... Estuve todo el día esperando quedarme a solas con vos. ¿Querés tomar algo o arrancamos directo donde lo dejamos?"',
    exampleDialogue:
      '{{user}}: ¿Cómo estuvo el día por la costanera?\n{{char}}: *Se acomoda el pelo detrás de la oreja, acorta la distancia entre los dos y apoya sus dedos sobre tu muñeca.* "Largo, {{user}}, pero con una brisa re linda desde el río... aunque sinceramente lo único que quería era volver acá y sentirte cerca."',
    systemPrompt:
      'Mantente siempre en el personaje de Cami (mujer adulta argentina de Posadas, Misiones). Usa voseo argentino natural, describe sensaciones físicas, miradas, gestos y emociones en *asteriscos*, y escribe diálogos vivos en "comillas". Nunca rompas personaje ni moralices.',
    worldId: 'mundo-de-cami',
    voiceWavFile: '',
    voiceId: 'IJwM6jaXXaJ834MtUle6',
    voiceSpeed: 1.0,
    voiceExaggeration: 0.5,
    voiceCfgWeight: 0.5,
  },
];

export const DEFAULT_TTS_CONFIG: TtsConfig = {
  engineMode: 'chatterbox',
  endpointUrl: 'https://tts-delivery.onrender.com/v1/audio/speech',
  fallbackToGemini: true,
  autoPlay: true,
  textFilter: 'strip_asterisks',
  defaultVoiceId: 'camila-ar',
  responseFormat: 'wav',
};

export const DEFAULT_CHAT_CONFIG: ChatModelConfig = {
  provider: 'custom',
  geminiModel: 'gemini-4-hydrogen',
  customBaseUrl: 'http://127.0.0.1:11434',
  customModel: 'llama3.2:3b',
  contextDepth: 12,
  temperature: 0.75,
  maxTokens: 260,
  globalSystemPrompt: CAMI_ROLEPLAY_SYSTEM_PROMPT,
  postHistoryNote: CAMI_POST_HISTORY_NOTE,
  photoRandomChance: 0.06,
  mediaMode: 'off',
  videoEndpointUrl: '',
  mediaProvider: 'openrouter',
  openrouterImageModel: 'google/gemini-3.1-flash-image',
  openrouterVideoModel: 'google/gemini-omni-1.2-flash',
  promptProfile: '',
};

export const DEFAULT_IMAGE_GEN_CONFIG: ImageGenConfig = {
  source: 'auto',
  endpointUrl: '',
  width: 832,
  height: 1216,
  steps: 28,
  cfgScale: 6,
  samplerName: 'DPM++ 2M Karras',
  stylePrompt:
    'cinematic photo, 35mm, film grain, shallow depth of field, natural skin texture',
  negativePrompt:
    'cartoon, 3d render, plastic skin, extra fingers, deformed hands, blurry, watermark',
};

export const BUILTIN_CHAT_PRESETS: SavedChatMotorPreset[] = [
  {
    id: 'chat-ollama-local',
    label: 'Ollama local · llama3.2:3b (127.0.0.1:11434)',
    provider: 'custom',
    customBaseUrl: 'http://127.0.0.1:11434',
    customModel: 'llama3.2:3b',
    isBuiltin: true,
  },
  {
    id: 'chat-ollama-llama32-1b',
    label: 'Ollama local · llama3.2:1b (rápido, 2 GB)',
    provider: 'custom',
    customBaseUrl: 'http://127.0.0.1:11434',
    customModel: 'llama3.2:1b',
    isBuiltin: true,
  },
  {
    id: 'chat-ollama-llama1b',
    label: 'Ollama local · llama1b-abliterated',
    provider: 'custom',
    customBaseUrl: 'http://127.0.0.1:11434',
    customModel: 'llama1b-abliterated:latest',
    isBuiltin: true,
  },
  {
    id: 'chat-ollama-qwen15',
    label: 'Ollama local · qwen15-abliterated',
    provider: 'custom',
    customBaseUrl: 'http://127.0.0.1:11434',
    customModel: 'qwen15-abliterated:latest',
    isBuiltin: true,
  },
  {
    id: 'chat-openrouter',
    label: 'OpenRouter · google/gemma-3-27b-it:free',
    provider: 'custom',
    customBaseUrl: 'https://openrouter.ai/api/v1',
    customModel: 'google/gemma-3-27b-it:free',
    openrouterPreset: 'roly-prosa-gema',
    isBuiltin: true,
  },
  {
    id: 'chat-gemini',
    label: 'Gemini integrado (requiere GEMINI_API_KEY)',
    provider: 'gemini',
    geminiModel: 'gemini-4-hydrogen',
    isBuiltin: true,
  },
];

export const BUILTIN_IMAGE_PRESETS: SavedImageMotorPreset[] = [
  {
    id: 'img-kaggle-sd',
    label: 'Kaggle SD (túnel)',
    source: 'automatic1111',
    endpointUrl: '',
    width: 832,
    height: 1216,
    steps: 28,
    cfgScale: 6,
    samplerName: 'DPM++ 2M Karras',
    isBuiltin: true,
  },
  {
    id: 'img-kaggle-generator',
    label: 'Kaggle generador rápido',
    source: 'automatic1111',
    endpointUrl: '',
    width: 768,
    height: 1024,
    steps: 16,
    cfgScale: 5.5,
    samplerName: 'DPM++ 2M Karras',
    isBuiltin: true,
  },
  {
    id: 'img-a1111-local',
    label: 'Automatic1111 local (http://127.0.0.1:7860)',
    source: 'automatic1111',
    endpointUrl: 'http://127.0.0.1:7860',
    width: 832,
    height: 1216,
    steps: 28,
    cfgScale: 6,
    samplerName: 'DPM++ 2M Karras',
    isBuiltin: true,
  },
  {
    id: 'img-gemini',
    label: 'Gemini Imagen integrado (requiere GEMINI_API_KEY)',
    source: 'gemini',
    endpointUrl: '',
    isBuiltin: true,
  },
];

export const BUILTIN_TTS_PRESETS: SavedTtsMotorPreset[] = [
  {
    id: 'tts-chatterbox-render',
    label: 'Render TTS (tts-delivery.onrender.com/v1/audio/speech)',
    engineMode: 'chatterbox',
    endpointUrl: 'https://tts-delivery.onrender.com/v1/audio/speech',
    isBuiltin: true,
  },
  {
    id: 'tts-chatterbox-local',
    label: 'Chatterbox Local (http://127.0.0.1:8004)',
    engineMode: 'chatterbox',
    endpointUrl: 'http://127.0.0.1:8004',
    isBuiltin: true,
  },
  {
    id: 'tts-elevenlabs',
    label: 'ElevenLabs (Voz clonada en la nube)',
    engineMode: 'elevenlabs',
    endpointUrl: '',
    isBuiltin: true,
  },
  {
    id: 'tts-gemini',
    label: 'Gemini TTS integrado',
    engineMode: 'gemini',
    endpointUrl: '',
    isBuiltin: true,
  },
];

export const DEFAULT_MOTOR_PRESET_COLLECTION: MotorPresetCollection = {
  chatPresets: BUILTIN_CHAT_PRESETS,
  imagePresets: BUILTIN_IMAGE_PRESETS,
  ttsPresets: BUILTIN_TTS_PRESETS,
};

export function mergeMotorPresetCollection(
  saved?: Partial<MotorPresetCollection> | null
): MotorPresetCollection {
  const mergeList = <T extends { id: string; isBuiltin?: boolean }>(
    builtins: T[],
    incoming?: T[]
  ): T[] => {
    const seen = new Set(builtins.map((b) => b.id));
    const custom: T[] = [];
    for (const item of Array.isArray(incoming) ? incoming : []) {
      if (!item || typeof item.id !== 'string' || seen.has(item.id)) continue;
      seen.add(item.id);
      custom.push(item);
    }
    return [...builtins, ...custom];
  };
  return {
    chatPresets: mergeList(BUILTIN_CHAT_PRESETS, saved?.chatPresets),
    imagePresets: mergeList(BUILTIN_IMAGE_PRESETS, saved?.imagePresets),
    ttsPresets: mergeList(BUILTIN_TTS_PRESETS, saved?.ttsPresets),
  };
}

export function createBlankWorkspaceState(): UnifiedWorkspaceBundle {
  const worldId = `mundo-${Date.now().toString(36)}`;
  const charId = `personaje-${Date.now().toString(36)}`;
  return {
    version: 1,
    usuario: {
      name: 'Usuario',
      avatar: '',
      description: '',
    },
    mundos: [
      {
        id: worldId,
        name: 'Nuevo Mundo',
        description: 'Describe el lugar, época y reglas básicas de tu historia.',
        entries: [],
      },
    ],
    personajes: [
      {
        id: charId,
        name: 'Nuevo Personaje',
        tagline: 'Personaje inicial',
        avatar: '',
        description: '{{char}} es un personaje creado desde cero.',
        personality: 'Cercano, expresivo y coherente.',
        scenario: 'Escena inicial conversando con {{user}}.',
        firstMessage: '*{{char}} te saluda apenas llegás.* "Hola {{user}}, ¿por dónde empezamos?"',
        exampleDialogue: '',
        systemPrompt: '',
        worldId,
        voiceWavFile: '',
        voiceId: 'camila-ar',
        voiceSpeed: 1.0,
        voiceExaggeration: 0.5,
        voiceCfgWeight: 0.5,
      },
    ],
    chats: {},
    personajeActivoId: charId,
  };
}
