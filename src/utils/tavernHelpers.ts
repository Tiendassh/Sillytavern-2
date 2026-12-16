import type {
  CharacterCard,
  ChatSession,
  LorebookEntry,
  TtsConfig,
  TtsTextFilter,
  UnifiedWorkspaceBundle,
  UserPersona,
  WavVoiceAsset,
  WorldInfo,
} from '../types/tavern';
import { apiFetch } from './telegram';
import { stripEstadoForDisplay } from './roleplayCore';

export function applyTavernMacros(
  text: string,
  charName: string,
  userName: string
): string {
  return text
    .replace(/\{\{char\}\}/gi, charName)
    .replace(/\{\{user\}\}/gi, userName);
}

export interface TextSegment {
  type: 'action' | 'dialogue' | 'plain';
  text: string;
}

export function parseRoleplaySegments(raw: string): TextSegment[] {
  const segments: TextSegment[] = [];
  const regex = /(\*[^*\n]+\*|"[^"\n]+")/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null = regex.exec(raw);

  while (match !== null) {
    if (match.index > lastIndex) {
      segments.push({
        type: 'plain',
        text: raw.slice(lastIndex, match.index),
      });
    }
    const token = match[0];
    if (token.startsWith('*') && token.endsWith('*')) {
      segments.push({ type: 'action', text: token.slice(1, -1) });
    } else if (token.startsWith('"') && token.endsWith('"')) {
      segments.push({ type: 'dialogue', text: token });
    } else {
      segments.push({ type: 'plain', text: token });
    }
    lastIndex = regex.lastIndex;
    match = regex.exec(raw);
  }

  if (lastIndex < raw.length) {
    segments.push({ type: 'plain', text: raw.slice(lastIndex) });
  }

  return segments;
}

export function extractTextForSpeech(
  rawText: string,
  filter: TtsTextFilter
): string {
  const trimmed = stripEstadoForDisplay(rawText).trim();
  if (!trimmed) return '';

  if (filter === 'dialogue_only') {
    const quotes = Array.from(trimmed.matchAll(/"([^"]+)"/g))
      .map((m) => m[1].trim())
      .filter(Boolean);
    if (quotes.length > 0) {
      return quotes.join(' ');
    }
    return trimmed.replace(/\*[^*]+\*/g, '').replace(/\s+/g, ' ').trim();
  }

  if (filter === 'strip_asterisks') {
    const cleaned = trimmed
      .replace(/\*[^*\n]+\*/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    return cleaned || trimmed.replace(/\*/g, '').trim();
  }

  return trimmed.replace(/\*/g, '');
}

export interface TtsSynthesisResult {
  blobUrl: string;
  mimeType: string;
  latencyMs: number;
  bytes: number;
  warning?: string;
  engineUsed?: string;
}

export async function synthesizeSpeechAudio(params: {
  text: string;
  character: CharacterCard;
  ttsConfig: TtsConfig;
}): Promise<TtsSynthesisResult> {
  const { text, character, ttsConfig } = params;
  const spokenText = extractTextForSpeech(text, ttsConfig.textFilter);
  if (!spokenText) {
    throw new Error('No hay texto para sintetizar en este mensaje.');
  }

  const startedAt = performance.now();
  const res = await apiFetch('/api/tts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      engineMode: ttsConfig.engineMode,
      endpointUrl: ttsConfig.endpointUrl,
      text: spokenText,
      voice: character.voiceId.trim() || ttsConfig.defaultVoiceId.trim() || 'camila-ar',
      voiceWavFile: character.voiceWavFile.trim(),
      speed: character.voiceSpeed,
      exaggeration: character.voiceExaggeration,
      cfgWeight: character.voiceCfgWeight,
      responseFormat: ttsConfig.responseFormat,
    }),
  });

  if (!res.ok) {
    let message = `El servidor TTS devolvió ${res.status}`;
    try {
      const errJson = (await res.json()) as { error?: string };
      if (errJson.error) message = errJson.error;
    } catch {
      // ignore parse failure
    }
    throw new Error(message);
  }

  const blob = await res.blob();
  const headerLatency = Number(res.headers.get('x-tts-latency-ms'));
  const warning = res.headers.get('x-tts-warning') || undefined;
  const engineUsed = res.headers.get('x-tts-engine') || undefined;

  return {
    blobUrl: URL.createObjectURL(blob),
    mimeType: blob.type || res.headers.get('content-type') || 'audio/wav',
    latencyMs:
      Number.isFinite(headerLatency) && headerLatency > 0
        ? headerLatency
        : Math.round(performance.now() - startedAt),
    bytes: blob.size,
    warning,
    engineUsed,
  };
}

export async function uploadWavVoiceFile(
  file: File,
  preferredName?: string
): Promise<WavVoiceAsset> {
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  const base64 = btoa(binary);

  const safeBase = (preferredName || file.name || 'voz.wav')
    .trim()
    .replace(/\.wav$/i, '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-');
  const filename = `${safeBase || 'voz'}.wav`;

  const res = await apiFetch('/api/wav-voices/upload', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ filename, base64 }),
  });

  if (!res.ok) {
    let message = `No se pudo subir el archivo .wav (${res.status})`;
    try {
      const err = (await res.json()) as { error?: string };
      if (err.error) message = err.error;
    } catch {
      // ignore
    }
    throw new Error(message);
  }

  return (await res.json()) as WavVoiceAsset;
}

export async function uploadAvatarImageFile(
  file: File,
  preferredPrefix?: string
): Promise<string> {
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  const base64 = btoa(binary);

  const extMatch = file.name.match(/\.(png|jpe?g|webp|gif)$/i);
  const ext = extMatch ? extMatch[0].toLowerCase() : '.png';
  const base = (preferredPrefix || file.name.replace(/\.[^.]+$/, '') || 'avatar')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-');
  const filename = `${base || 'avatar'}${ext}`;

  const res = await apiFetch('/api/avatars/upload', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ filename, base64 }),
  });

  if (!res.ok) {
    let message = `No se pudo subir la imagen (${res.status})`;
    try {
      const err = (await res.json()) as { error?: string };
      if (err.error) message = err.error;
    } catch {
      // ignore
    }
    throw new Error(message);
  }

  const data = (await res.json()) as { url: string };
  return data.url;
}

export function normalizeCharacterCard(
  raw: Record<string, unknown>,
  fallbackWorldId = ''
): CharacterCard {
  const data =
    raw.data && typeof raw.data === 'object'
      ? (raw.data as Record<string, unknown>)
      : raw;

  const name =
    typeof data.name === 'string' && data.name.trim()
      ? data.name.trim()
      : 'Nuevo Personaje';
  const id =
    typeof data.id === 'string' && data.id.trim()
      ? data.id.trim()
      : `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${Date.now().toString(36)}`;

  return {
    id,
    name,
    tagline:
      typeof data.tagline === 'string' && data.tagline.trim()
        ? data.tagline.trim()
        : typeof data.creator_notes === 'string' && data.creator_notes.trim()
          ? data.creator_notes.trim().slice(0, 72)
          : 'Personaje importado',
    avatar:
      typeof data.avatar === 'string' && data.avatar.trim()
        ? data.avatar.trim()
        : '',
    description: typeof data.description === 'string' ? data.description : '',
    personality: typeof data.personality === 'string' ? data.personality : '',
    scenario: typeof data.scenario === 'string' ? data.scenario : '',
    firstMessage:
      typeof data.firstMessage === 'string'
        ? data.firstMessage
        : typeof data.first_mes === 'string'
          ? data.first_mes
          : `*${name} te mira con atención.* "Hola, {{user}}."`,
    exampleDialogue:
      typeof data.exampleDialogue === 'string'
        ? data.exampleDialogue
        : typeof data.exampleDialogs === 'string'
          ? data.exampleDialogs
          : typeof data.mes_example === 'string'
            ? data.mes_example
            : '',
    exampleDialogs:
      typeof data.exampleDialogs === 'string'
        ? data.exampleDialogs
        : typeof data.exampleDialogue === 'string'
          ? data.exampleDialogue
          : typeof data.mes_example === 'string'
            ? data.mes_example
            : '',
    authorNote:
      typeof data.authorNote === 'string'
        ? data.authorNote
        : typeof data.post_history_instructions === 'string'
          ? data.post_history_instructions
          : typeof data.creator_notes === 'string'
            ? data.creator_notes
            : '',
    systemPrompt:
      typeof data.systemPrompt === 'string'
        ? data.systemPrompt
        : typeof data.system_prompt === 'string'
          ? data.system_prompt
          : '',
    worldId:
      typeof data.worldId === 'string' && data.worldId.trim()
        ? data.worldId.trim()
        : fallbackWorldId,
    voiceWavFile:
      typeof data.voiceWavFile === 'string' ? data.voiceWavFile.trim() : '',
    voiceId:
      typeof data.voiceId === 'string' && data.voiceId.trim()
        ? data.voiceId.trim()
        : 'camila-ar',
    voiceSpeed: typeof data.voiceSpeed === 'number' ? data.voiceSpeed : 1.0,
    voiceExaggeration:
      typeof data.voiceExaggeration === 'number' ? data.voiceExaggeration : 0.5,
    voiceCfgWeight:
      typeof data.voiceCfgWeight === 'number' ? data.voiceCfgWeight : 0.5,
    adultPresetId:
      typeof data.adultPresetId === 'string' && data.adultPresetId.trim()
        ? data.adultPresetId.trim()
        : undefined,
    characterPromptPrefix:
      typeof data.characterPromptPrefix === 'string'
        ? data.characterPromptPrefix
        : undefined,
    negativePrompt:
      typeof data.negativePrompt === 'string' ? data.negativePrompt : undefined,
    nsfwPhiLevel:
      typeof data.nsfwPhiLevel === 'number' && Number.isFinite(data.nsfwPhiLevel)
        ? Math.min(4, Math.max(0, Math.round(data.nsfwPhiLevel)))
        : 0,
    postHistoryInstructions:
      typeof data.postHistoryInstructions === 'string'
        ? data.postHistoryInstructions
        : typeof data.post_history_instructions === 'string'
          ? data.post_history_instructions
          : undefined,
    postHistoryInstructionsEnabled:
      typeof data.postHistoryInstructionsEnabled === 'boolean'
        ? data.postHistoryInstructionsEnabled
        : undefined,
    nsfwPhiControlNote:
      typeof data.nsfwPhiControlNote === 'boolean'
        ? data.nsfwPhiControlNote
        : undefined,
  };
}

export function parseCharacterCardJson(
  rawJson: string,
  existingWorlds: WorldInfo[] = []
): { card: CharacterCard; extractedWorld?: WorldInfo } {
  const parsed = JSON.parse(rawJson) as Record<string, unknown>;
  const data =
    parsed.data && typeof parsed.data === 'object'
      ? (parsed.data as Record<string, unknown>)
      : parsed;

  let extractedWorld: WorldInfo | undefined;
  let linkedWorldId = '';

  const ext =
    data.extensions && typeof data.extensions === 'object'
      ? (data.extensions as Record<string, unknown>)
      : null;
  const charBook =
    data.character_book && typeof data.character_book === 'object'
      ? (data.character_book as Record<string, unknown>)
      : null;

  const worldNameFromExt =
    ext && typeof ext.world === 'string' ? ext.world.trim() : '';
  const worldNameFromBook =
    charBook && typeof charBook.name === 'string' ? charBook.name.trim() : '';
  const targetWorldName = worldNameFromBook || worldNameFromExt;

  if (charBook && Array.isArray(charBook.entries)) {
    const existing = existingWorlds.find(
      (w) => w.name.toLowerCase() === (targetWorldName || '').toLowerCase()
    );
    const worldId =
      existing?.id ||
      `mundo-${(targetWorldName || 'importado')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')}-${Date.now().toString(36)}`;

    const entries: LorebookEntry[] = charBook.entries
      .map((rawEntry, idx) => {
        const entry = rawEntry as Record<string, unknown>;
        const keys = Array.isArray(entry.keys)
          ? entry.keys.filter((k): k is string => typeof k === 'string' && k.trim().length > 0)
          : [];
        const content = typeof entry.content === 'string' ? entry.content.trim() : '';
        if (!content) return null;
        return {
          id: `lore-${idx}-${Date.now().toString(36)}`,
          name:
            typeof entry.comment === 'string' && entry.comment.trim()
              ? entry.comment.trim()
              : typeof entry.name === 'string' && entry.name.trim()
                ? entry.name.trim()
                : `Entrada ${idx + 1}`,
          keys: keys.length > 0 ? keys : ['mundo'],
          ...(Array.isArray(entry.triggers)
            ? {
                triggers: entry.triggers.filter(
                  (t): t is string => typeof t === 'string' && t.trim().length > 0
                ),
              }
            : {}),
          ...(typeof entry.depth === 'number' && Number.isFinite(entry.depth)
            ? { depth: Math.max(0, Math.round(entry.depth)) }
            : {}),
          content,
          enabled: entry.enabled !== false,
        };
      })
      .filter((e): e is LorebookEntry => Boolean(e));

    extractedWorld = {
      id: worldId,
      name: targetWorldName || 'Mundo importado',
      description:
        typeof charBook.description === 'string' ? charBook.description : '',
      entries,
    };
    linkedWorldId = worldId;
  } else if (targetWorldName) {
    const match = existingWorlds.find(
      (w) => w.name.toLowerCase() === targetWorldName.toLowerCase()
    );
    if (match) {
      linkedWorldId = match.id;
    } else {
      const worldId = `mundo-${targetWorldName
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')}-${Date.now().toString(36)}`;
      extractedWorld = {
        id: worldId,
        name: targetWorldName,
        description: 'Mundo creado al importar personaje.',
        entries: [],
      };
      linkedWorldId = worldId;
    }
  }

  const card = normalizeCharacterCard(parsed, linkedWorldId);
  return { card, extractedWorld };
}

export function exportCharacterCardV2(
  character: CharacterCard,
  linkedWorld?: WorldInfo
): string {
  return JSON.stringify(
    {
      spec: 'chara_card_v2',
      spec_version: '2.0',
      data: {
        name: character.name,
        description: character.description,
        personality: character.personality,
        scenario: character.scenario,
        first_mes: character.firstMessage,
        mes_example: character.exampleDialogs ?? character.exampleDialogue,
        post_history_instructions: character.authorNote || '',
        system_prompt: character.systemPrompt,
        creator_notes: character.tagline,
        extensions: {
          world: linkedWorld?.name || '',
          chatterbox_voice: {
            voiceWavFile: character.voiceWavFile,
            voiceId: character.voiceId,
            voiceSpeed: character.voiceSpeed,
            voiceExaggeration: character.voiceExaggeration,
            voiceCfgWeight: character.voiceCfgWeight,
          },
        },
        ...(linkedWorld
          ? {
              character_book: {
                name: linkedWorld.name,
                description: linkedWorld.description,
                entries: linkedWorld.entries.map((entry, idx) => ({
                  id: idx,
                  keys: entry.keys,
                  comment: entry.name,
                  content: entry.content,
                  enabled: entry.enabled,
                })),
              },
            }
          : {}),
      },
    },
    null,
    2
  );
}

export function buildUnifiedBundle(params: {
  usuario: UserPersona;
  mundos: WorldInfo[];
  personajes: CharacterCard[];
  chats: Record<string, ChatSession>;
  personajeActivoId: string;
}): UnifiedWorkspaceBundle {
  return {
    version: 1,
    usuario: params.usuario,
    mundos: params.mundos,
    personajes: params.personajes,
    chats: params.chats,
    personajeActivoId: params.personajeActivoId,
  };
}

export function parseUnifiedWorkspaceJson(rawJson: string): UnifiedWorkspaceBundle {
  const parsed = JSON.parse(rawJson) as Record<string, unknown>;

  // Support both our clean UnifiedWorkspaceBundle and SillyTavern V2 single-card JSON
  if (parsed.spec === 'chara_card_v2' || parsed.first_mes || (parsed.data && !parsed.personajes)) {
    const { card, extractedWorld } = parseCharacterCardJson(rawJson);
    const mundos = extractedWorld ? [extractedWorld] : [];
    return {
      version: 1,
      usuario: {
        name: 'Usuario',
        avatar: '',
        description: 'Usuario principal.',
      },
      mundos,
      personajes: [card],
      chats: {},
      personajeActivoId: card.id,
    };
  }

  const rawUsuario =
    parsed.usuario && typeof parsed.usuario === 'object'
      ? (parsed.usuario as Record<string, unknown>)
      : {};
  const rawName =
    typeof rawUsuario.name === 'string' && rawUsuario.name.trim()
      ? rawUsuario.name.trim()
      : typeof rawUsuario.nombre === 'string' && rawUsuario.nombre.trim()
        ? rawUsuario.nombre.trim()
        : '';
  const usuario: UserPersona = {
    name: rawName || 'Usuario',
    avatar: typeof rawUsuario.avatar === 'string' ? rawUsuario.avatar.trim() : '',
    description:
      typeof rawUsuario.description === 'string'
        ? rawUsuario.description
        : typeof rawUsuario.descripcion === 'string'
          ? rawUsuario.descripcion
          : '',
  };

  const rawMundos = Array.isArray(parsed.mundos)
    ? parsed.mundos
    : parsed.mundo && typeof parsed.mundo === 'object'
      ? [parsed.mundo]
      : [];

  const mundos: WorldInfo[] = rawMundos
    .map((m, idx) => {
      const obj = m as Record<string, unknown>;
      const name =
        typeof obj.name === 'string' && obj.name.trim()
          ? obj.name.trim()
          : typeof obj.nombre === 'string' && obj.nombre.trim()
            ? obj.nombre.trim()
            : `Mundo ${idx + 1}`;
      const id =
        typeof obj.id === 'string' && obj.id.trim()
          ? obj.id.trim()
          : name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
      const rawEntries = Array.isArray(obj.entries)
        ? obj.entries
        : Array.isArray(obj.entradas)
          ? obj.entradas
          : [];
      const entries: LorebookEntry[] = rawEntries
        .map((e, eIdx) => {
          const entry = e as Record<string, unknown>;
          const keys = Array.isArray(entry.keys)
            ? entry.keys.map(String)
            : Array.isArray(entry.claves)
              ? entry.claves.map(String)
              : [];
          const content =
            typeof entry.content === 'string'
              ? entry.content
              : typeof entry.texto === 'string'
                ? entry.texto
                : '';
          if (!content.trim()) return null;
          return {
            id:
              typeof entry.id === 'string' && entry.id.trim()
                ? entry.id.trim()
                : `lore-${idx}-${eIdx}`,
            name:
              typeof entry.name === 'string' && entry.name.trim()
                ? entry.name.trim()
                : typeof entry.titulo === 'string' && entry.titulo.trim()
                  ? entry.titulo.trim()
                  : `Entrada ${eIdx + 1}`,
            keys: keys.length > 0 ? keys : ['historia'],
            ...(Array.isArray(entry.triggers)
              ? {
                  triggers: entry.triggers
                    .map(String)
                    .filter((t) => t.trim().length > 0),
                }
              : {}),
            ...(typeof entry.depth === 'number' && Number.isFinite(entry.depth)
              ? { depth: Math.max(0, Math.round(entry.depth)) }
              : {}),
            content,
            enabled:
              typeof entry.enabled === 'boolean'
                ? entry.enabled
                : typeof entry.activa === 'boolean'
                  ? entry.activa
                  : true,
          };
        })
        .filter((x): x is LorebookEntry => Boolean(x));

      return {
        id,
        name,
        description:
          typeof obj.description === 'string'
            ? obj.description
            : typeof obj.descripcion === 'string'
              ? obj.descripcion
              : '',
        entries,
        ...(typeof obj.preferredChatPresetId === 'string' && obj.preferredChatPresetId.trim()
          ? { preferredChatPresetId: obj.preferredChatPresetId.trim() }
          : {}),
        ...(typeof obj.preferredImagePresetId === 'string' && obj.preferredImagePresetId.trim()
          ? { preferredImagePresetId: obj.preferredImagePresetId.trim() }
          : {}),
        ...(typeof obj.preferredTtsPresetId === 'string' && obj.preferredTtsPresetId.trim()
          ? { preferredTtsPresetId: obj.preferredTtsPresetId.trim() }
          : {}),
      };
    })
    .filter((w) => w.name.length > 0);

  const rawPersonajes = Array.isArray(parsed.personajes) ? parsed.personajes : [];
  const defaultWorldId = mundos[0]?.id || '';
  const personajes: CharacterCard[] = rawPersonajes.map((p) => {
    const obj = p as Record<string, unknown>;
    const mapped: Record<string, unknown> = {
      ...obj,
      name: obj.name ?? obj.nombre,
      description: obj.description ?? obj.descripcion,
      personality: obj.personality ?? obj.personalidad,
      scenario: obj.scenario ?? obj.escenario,
      firstMessage: obj.firstMessage ?? obj.primerMensaje,
      voiceWavFile: obj.voiceWavFile ?? obj.archivoWav,
      voiceId: obj.voiceId ?? obj.vozFallback,
    };
    let worldId = typeof obj.worldId === 'string' ? obj.worldId.trim() : '';
    if (!worldId && typeof obj.mundoNombre === 'string') {
      const found = mundos.find(
        (m) => m.name.toLowerCase() === String(obj.mundoNombre).trim().toLowerCase()
      );
      if (found) worldId = found.id;
    }
    return normalizeCharacterCard(mapped, worldId || defaultWorldId);
  });

  if (personajes.length === 0) {
    throw new Error('El archivo JSON no contiene ningún personaje en "personajes".');
  }

  const chats =
    parsed.chats && typeof parsed.chats === 'object'
      ? (parsed.chats as Record<string, ChatSession>)
      : {};

  const activeId =
    typeof parsed.personajeActivoId === 'string' &&
    personajes.some((p) => p.id === parsed.personajeActivoId)
      ? parsed.personajeActivoId
      : personajes[0].id;

  return {
    version: 1,
    usuario,
    mundos,
    personajes,
    chats,
    personajeActivoId: activeId,
  };
}
