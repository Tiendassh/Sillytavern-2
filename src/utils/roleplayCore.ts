import type {
  AdultPreset,
  CharacterCard,
  ChatMessage,
  EmotionalEnergy,
  EmotionalReading,
  PhotoTriggerKind,
  SceneState,
  UserProfile,
} from '../types/tavern';

export const USER_PROFILE_VERSION = 1;
export const MAX_USER_LEARNINGS = 20;
export const PHOTO_COOLDOWN_TURNS = 8;
export const DEFAULT_PHOTO_RANDOM_CHANCE = 0.06;

export function createDefaultUserProfile(initialName = ''): UserProfile {
  const cleanInitial = initialName.trim();
  return {
    version: 1,
    nombre: cleanInitial,
    apodo: '',
    como_me_llama: '',
    pronombres: '',
    edad: null,
    descripcion_fisica: '',
    como_hablo: '',
    gustos: [],
    limites: [],
    mood_base: 'tranquilo',
    aprendizajes: [],
  };
}

function cleanStringList(raw: unknown, maxItems = 40): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.replace(/\s+/g, ' ').trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
    if (out.length >= maxItems) break;
  }
  return out;
}

export function migrateUserProfile(raw: unknown): UserProfile {
  const base = createDefaultUserProfile();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return base;
  }
  const obj = raw as Record<string, unknown>;
  const nombre = typeof obj.nombre === 'string' ? obj.nombre.trim() : '';

  let edad: number | null = null;
  if (typeof obj.edad === 'number' && Number.isFinite(obj.edad)) {
    const rounded = Math.round(obj.edad);
    if (rounded >= 18 && rounded <= 120) {
      edad = rounded;
    } else if (rounded > 0 && rounded < 18) {
      edad = 18;
    }
  } else if (typeof obj.edad === 'string' && obj.edad.trim()) {
    const parsed = Number(obj.edad.trim());
    if (Number.isFinite(parsed) && parsed > 0) {
      edad = Math.min(120, Math.max(18, Math.round(parsed)));
    }
  }

  return {
    version: 1,
    nombre,
    apodo: typeof obj.apodo === 'string' ? obj.apodo.trim() : '',
    como_me_llama:
      typeof obj.como_me_llama === 'string' ? obj.como_me_llama.trim() : '',
    pronombres: typeof obj.pronombres === 'string' ? obj.pronombres.trim() : '',
    edad,
    descripcion_fisica:
      typeof obj.descripcion_fisica === 'string'
        ? obj.descripcion_fisica.trim()
        : '',
    como_hablo:
      typeof obj.como_hablo === 'string' ? obj.como_hablo.trim() : '',
    gustos: cleanStringList(obj.gustos, 30),
    limites: cleanStringList(obj.limites, 30),
    mood_base:
      typeof obj.mood_base === 'string' && obj.mood_base.trim()
        ? obj.mood_base.trim()
        : 'tranquilo',
    aprendizajes: cleanStringList(obj.aprendizajes, MAX_USER_LEARNINGS),
  };
}

/** Name shown across the UI for the user. */
export function getUserUiName(
  profile?: Partial<UserProfile> | null,
  fallbackName?: string
): string {
  const n = profile?.nombre?.trim();
  if (n) return n;
  const ap = profile?.apodo?.trim();
  if (ap) return ap;
  const cml = profile?.como_me_llama?.trim();
  if (cml) return cml;
  const fb = fallbackName?.trim();
  if (fb) return fb;
  return 'Usuario';
}

/** How the character addresses {{user}}: como_me_llama -> apodo -> nombre -> Usuario. */
export function getCharacterAddressName(
  profile?: Partial<UserProfile> | null,
  fallbackName?: string
): string {
  const cml = profile?.como_me_llama?.trim();
  if (cml) return cml;
  const ap = profile?.apodo?.trim();
  if (ap) return ap;
  const n = profile?.nombre?.trim();
  if (n) return n;
  const fb = fallbackName?.trim();
  if (fb) return fb;
  return 'Usuario';
}

/**
 * Builds a compact 4 to 6 line distilled profile sheet for turn injection.
 * Empty fields are omitted cleanly without blank gaps. Limits are always injected.
 */
export function buildDistilledUserSheet(profile: UserProfile): string {
  const callName = getCharacterAddressName(profile);
  const uiName = getUserUiName(profile);
  const lines: string[] = [];

  const identityParts: string[] = [`Nombre: ${uiName}`];
  if (profile.apodo.trim() && profile.apodo.trim() !== uiName) {
    identityParts.push(`Apodo: ${profile.apodo.trim()}`);
  }
  if (profile.como_me_llama.trim() && profile.como_me_llama.trim() !== uiName) {
    identityParts.push(`Llamalo: ${profile.como_me_llama.trim()}`);
  } else if (callName !== uiName) {
    identityParts.push(`Llamalo: ${callName}`);
  }
  if (profile.pronombres.trim()) {
    identityParts.push(`Pronombres: ${profile.pronombres.trim()}`);
  }
  if (typeof profile.edad === 'number' && Number.isFinite(profile.edad)) {
    identityParts.push(`${profile.edad} años`);
  }
  lines.push(`Perfil de {{user}}: ${identityParts.join(' · ')}`);

  const styleParts: string[] = [];
  if (profile.descripcion_fisica.trim()) {
    styleParts.push(`Físico: ${profile.descripcion_fisica.trim()}`);
  }
  if (profile.como_hablo.trim()) {
    styleParts.push(`Habla: ${profile.como_hablo.trim()}`);
  }
  if (styleParts.length > 0) {
    lines.push(styleParts.join(' | '));
  }

  const moodAndLikes: string[] = [];
  if (profile.mood_base.trim()) {
    moodAndLikes.push(`Mood base: ${profile.mood_base.trim()}`);
  }
  if (profile.gustos.length > 0) {
    moodAndLikes.push(`Gustos: ${profile.gustos.slice(0, 8).join(', ')}`);
  }
  if (moodAndLikes.length > 0) {
    lines.push(moodAndLikes.join(' · '));
  }

  if (profile.limites.length > 0) {
    lines.push(
      `Límites estrictos (no cruzar jamás): ${profile.limites.join(', ')}`
    );
  } else {
    lines.push(
      'Límites estrictos: respetar siempre el consentimiento y cualquier límite que marque {{user}}.'
    );
  }

  if (profile.aprendizajes.length > 0) {
    lines.push(
      `Notas aprendidas: ${profile.aprendizajes.slice(-5).join(' ; ')}`
    );
  }

  return lines.slice(0, 6).join('\n');
}

function normalizeTextForCompare(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

export interface PhotoRequestParse {
  isPhotoRequest: boolean;
  /** Encuadre pedido, en español, para el prompt de imagen. */
  shot: string;
  /** Lugar detectado en el mensaje (vacío = usar sceneState). */
  lugar: string;
  /** Ropa/outfit detectado en el mensaje (vacío = usar sceneState). */
  ropa: string;
  /** Etiqueta corta para la galería. */
  etiqueta: string;
  matched?: string;
}

/**
 * Detección bilingüe (ES/EN) de pedido de foto en el mensaje del usuario.
 * Extrae encuadre, lugar y ropa sin volcar el texto crudo al prompt de imagen.
 */
export function parsePhotoRequest(rawText: string): PhotoRequestParse {
  const norm = normalizeTextForCompare(rawText || '').replace(/\s+/g, ' ');
  const empty: PhotoRequestParse = {
    isPhotoRequest: false,
    shot: 'selfie en primer plano medio',
    lugar: '',
    ropa: '',
    etiqueta: 'selfie',
  };
  if (!norm) return empty;

  const esAsk =
    /\b(manda(?:me|te|rme|rte)?|pasa(?:me|rme)?|envia(?:me|rme)?|enviame|sacate|sacate una|toma(?:te|rte)?|mostra(?:me|l)?|muestra(?:me)?|dejame ver|quiero ver|quisiera ver|puedo ver|verte|como estas vestid[ao]|que tenes puesto)\b/.test(
      norm
    );
  const esPhoto = /\b(foto|fotos|selfie|imagen|pic|fotito|fotografia)\b/.test(norm);
  const enAsk =
    /\b(send(?: me)?|show(?: me)?|can i see|let me see|i want to see|i wanna see|pic of you|photo of you|what are you wearing)\b/.test(
      norm
    );
  const enPhoto = /\b(selfie|pic|picture|photo|image)\b/.test(norm);
  const esPhotoOfYou =
    /\b(una foto tuya|foto tuya|verte ahora|mostrame algo|mandame algo)\b/.test(norm);

  const isPhotoRequest =
    (esAsk && (esPhoto || esPhotoOfYou)) ||
    (enAsk && enPhoto) ||
    esPhotoOfYou;

  if (!isPhotoRequest) return empty;

  let shot = 'selfie en primer plano medio';
  if (/\b(cuerpo entero|de cuerpo completo|full body)\b/.test(norm)) {
    shot = 'plano de cuerpo entero';
  } else if (/\b(primer plano|close up|closeup|de cerca)\b/.test(norm)) {
    shot = 'primer plano de rostro';
  } else if (/\b(de espaldas|from behind|back shot)\b/.test(norm)) {
    shot = 'plano de espaldas';
  } else if (/\b(acostad[ao]|en la cama|lying)\b/.test(norm)) {
    shot = 'plano medio acostada, cámara desde arriba';
  } else if (/\b(espejo|mirror)\b/.test(norm)) {
    shot = 'selfie frente al espejo';
  }

  const lugares: Array<[RegExp, string]> = [
    [/\b(en la cama|in bed)\b/, 'en la cama'],
    [/\b(en el bano|in the bathroom|bano)\b/, 'en el baño'],
    [/\b(en la ducha|in the shower|ducha)\b/, 'en la ducha'],
    [/\b(en el bar|at the bar)\b/, 'en el bar'],
    [/\b(en casa|at home|en mi casa|en tu casa)\b/, 'en casa'],
    [/\b(afuera|outside|en la calle|street)\b/, 'afuera, en la calle'],
    [/\b(en la playa|at the beach|playa)\b/, 'en la playa'],
    [/\b(en el trabajo|at work|oficina|office)\b/, 'en el trabajo'],
  ];
  const lugar = lugares.find(([re]) => re.test(norm))?.[1] || '';

  let ropa = '';
  if (/\b(ropa interior|underwear|lingerie|lenceria)\b/.test(norm)) ropa = 'ropa interior';
  else if (/\b(sin remera|sin camisa|shirtless|topless)\b/.test(norm)) ropa = 'sin remera';
  else if (/\b(en toalla|in a towel|toalla)\b/.test(norm)) ropa = 'en toalla';
  else if (/\b(con mi camisa|my shirt)\b/.test(norm)) ropa = 'con una camisa prestada';
  else if (/\b(en pijama|in pajamas|pijama)\b/.test(norm)) ropa = 'en pijama';
  else if (/\b(desnud[ao]|naked|nude)\b/.test(norm)) ropa = 'sin ropa';

  const etiqueta = /\b(espejo|mirror)\b/.test(norm)
    ? 'espejo'
    : ropa === 'sin ropa'
      ? 'desnuda'
      : ropa === 'ropa interior'
        ? 'ropa interior'
        : lugar === 'en la cama'
          ? 'en la cama'
          : 'selfie';

  return { isPhotoRequest: true, shot, lugar, ropa, etiqueta, matched: norm.slice(0, 80) };
}

export interface VideoRequestParse {
  isVideoRequest: boolean;
  /** Acción pedida ("bailando", "sonriendo"…), en español, para el prompt. */
  accion: string;
  /** Encuadre heredado del pedido de foto si lo hubiera. */
  shot: string;
  lugar: string;
  ropa: string;
  etiqueta: string;
  matched?: string;
}

/**
 * Detecta pedidos explícitos de video corto (ES/EN). Se evalúa ANTES de
 * parsePhotoRequest para que "mandame un video" nunca se confunda con una foto
 * y para que "un video tuyo" no dispare la galería de imágenes.
 */
export function parseVideoRequest(rawText: string): VideoRequestParse {
  const norm = normalizeTextForCompare(rawText || '').replace(/\s+/g, ' ');
  const empty: VideoRequestParse = {
    isVideoRequest: false,
    accion: '',
    shot: 'plano medio vertical',
    lugar: '',
    ropa: '',
    etiqueta: 'video',
  };
  if (!norm) return empty;

  // "videollamada", "videojuego", "videoclub" no son pedidos de video.
  const noun = /\b(video|videito|videito tuyo|clip|clips|reel|reels|cortito|grabacion|animacion)\b/.test(
    norm
  );
  const recordYourself = /\b(grabate|grabate algo|grabate un|grabame|grabarme|filmate|filmame|filmarte|record yourself)\b/.test(
    norm
  );
  const askVerb = /\b(manda(?:me|te|rme|rte)?|pasame|pasa(?:me)?|enviame|envia(?:me)?|mostra(?:me|l)?|muestra(?:me)?|dejame ver|quiero ver|quisiera ver|puedo ver|hace(?:me)?|hacerme|send(?: me)?|show(?: me)?|make(?: me)?|send me a|show me a|make me a|can i see|let me see)\b/.test(
    norm
  );
  const ofYou = /\b(un video tuyo|video tuyo|un videito tuyo|video de vos|video de ti|video of you|a video of you)\b/.test(
    norm
  );
  const negated = /\b(no (?:me )?(?:mandes|envies|quiero|hace)|sin video|nada de video)\b/.test(norm);

  const shortAsk = /\b(video corto|video cortito|videito|un video)\b/.test(norm);
  const isVideoRequest =
    !negated && (ofYou || recordYourself || (noun && askVerb) || (shortAsk && askVerb));
  if (!isVideoRequest) return empty;

  let accion = '';
  const acciones: Array<[RegExp, string]> = [
    [/\b(bailando|bailar|bailas|perreando|perrear)\b/, 'bailando sensual al ritmo de la música'],
    [/\b(sonriendo|sonreir|sonrisa|riendo|reite|risa)\b/, 'sonriendo y riéndose mirando a cámara'],
    [/\b(desnudandote|desvistiendote|sacandote la ropa|striptease|strip)\b/, 'sacándose la ropa lentamente'],
    [/\b(ducha|banando|banarte|shower)\b/, 'bajo la ducha, agua cayendo sobre la piel'],
    [/\b(cama|acostada|acostado|en la cama|bed)\b/, 'acostada en la cama, moviéndose lento'],
    [/\b(playa|beach)\b/, 'en la playa, viento en el pelo'],
    [/\b(beso|besando|kiss)\b/, 'mandando un beso a cámara'],
    [/\b(guinando|guiño|wink)\b/, 'guiñando un ojo y sonriendo'],
    [/\b(saludando|saluda|hola)\b/, 'saludando a cámara con la mano'],
  ];
  accion = acciones.find(([re]) => re.test(norm))?.[1] || '';

  const base = parsePhotoRequest(rawText);
  const etiqueta = accion.includes('bailando')
    ? 'bailando'
    : accion.includes('ropa')
      ? 'desnudandose'
      : accion.includes('ducha')
        ? 'ducha'
        : 'video';

  return {
    isVideoRequest: true,
    accion,
    shot: base.isPhotoRequest ? base.shot : 'plano medio vertical de celular',
    lugar: base.lugar,
    ropa: base.ropa,
    etiqueta,
    matched: norm.slice(0, 80),
  };
}

function conflictsWithFixedProfileFields(
  candidate: string,
  profile: UserProfile
): boolean {
  const norm = normalizeTextForCompare(candidate);
  if (!norm) return true;

  if (profile.edad !== null && /\b\d{1,3}\s*anos\b/i.test(norm)) {
    return true;
  }
  if (
    profile.nombre.trim() &&
    /\b(se llama|mi nombre|nombre es)\b/i.test(norm)
  ) {
    return true;
  }
  if (
    profile.apodo.trim() &&
    /\b(apodo|le dicen|me dicen)\b/i.test(norm)
  ) {
    return true;
  }
  if (
    profile.pronombres.trim() &&
    /\b(pronombre|pronombres)\b/i.test(norm)
  ) {
    return true;
  }

  for (const limit of profile.limites) {
    const lNorm = normalizeTextForCompare(limit);
    if (lNorm && norm.includes(lNorm) && /\b(le gusta|ama|disfruta)\b/i.test(norm)) {
      return true;
    }
  }
  for (const like of profile.gustos) {
    const gNorm = normalizeTextForCompare(like);
    if (gNorm && norm.includes(gNorm) && /\b(odia|no le gusta|detesta)\b/i.test(norm)) {
      return true;
    }
  }

  return false;
}

/**
 * Extracts at most 1-2 new one-line facts explicitly shared by the user.
 * Never contradicts fixed fields and enforces the 20-entry cap.
 */
export function extractLearningsFromUserMessage(
  userText: string,
  profile: UserProfile
): string[] {
  const clean = userText.replace(/\s+/g, ' ').trim();
  if (clean.length < 8) return profile.aprendizajes;

  const candidates: string[] = [];
  const patterns: Array<{ regex: RegExp; prefix: string }> = [
    { regex: /\b(?:trabajo de|laburo de|soy)\s+([^.!?\n,]{3,45})/i, prefix: 'Es / trabaja: ' },
    { regex: /\bvivo en\s+([^.!?\n,]{3,40})/i, prefix: 'Vive en ' },
    { regex: /\bestudio\s+([^.!?\n,]{3,45})/i, prefix: 'Estudia ' },
    { regex: /\bme encanta\s+([^.!?\n,]{3,45})/i, prefix: 'Le encanta ' },
    { regex: /\bme gusta mucho\s+([^.!?\n,]{3,45})/i, prefix: 'Le gusta mucho ' },
    { regex: /\bno soporto\s+([^.!?\n,]{3,45})/i, prefix: 'No soporta ' },
    { regex: /\btengo un(?:a)?\s+(perro|gato|mascota|moto|auto|bici[^.!?\n,]{0,25})/i, prefix: 'Tiene ' },
  ];

  for (const { regex, prefix } of patterns) {
    const m = clean.match(regex);
    if (m && m[1]) {
      const snippet = m[1].trim().replace(/["*]+/g, '');
      if (snippet.length >= 3) {
        const entry = `${prefix}${snippet}`.slice(0, 96);
        candidates.push(entry);
      }
    }
    if (candidates.length >= 2) break;
  }

  if (candidates.length === 0) return profile.aprendizajes;

  const existingNorm = new Set(
    profile.aprendizajes.map((a) => normalizeTextForCompare(a))
  );
  const next = [...profile.aprendizajes];

  for (const candidate of candidates) {
    const norm = normalizeTextForCompare(candidate);
    if (existingNorm.has(norm)) continue;
    if (conflictsWithFixedProfileFields(candidate, profile)) continue;
    existingNorm.add(norm);
    next.push(candidate);
  }

  return next.slice(-MAX_USER_LEARNINGS);
}

// ============================================================================
// BLOQUE 3 — LECTURA EMOCIONAL + SCENE STATE + DECAY + HEURISTIC FALLBACK
// ============================================================================

export function createDefaultEmotionalReading(): EmotionalReading {
  return {
    lee: 'sin datos claros',
    energia: 'media',
    adaptacion: 'acompañar con naturalidad y tono cercano',
    intensidad: 3,
    nombra: 'no',
    source: 'heuristic',
    updatedAt: Date.now(),
  };
}

export function createDefaultSceneState(
  character?: Partial<CharacterCard>
): SceneState {
  const initialPlace =
    character?.scenario?.trim().slice(0, 90) || 'espacio cotidiano compartido';
  return {
    version: 1,
    characterId: character?.id || 'default',
    emotional: createDefaultEmotionalReading(),
    decayTurnsRemaining: 0,
    turnsWithoutSignal: 0,
    lugarActual: initialPlace,
    ropaActual: 'ropa cómoda casual de entre casa',
    iluminacion: 'luz cálida suave de ambiente',
    hitoRelacion: '',
    seenPlaces: initialPlace ? [initialPlace.toLowerCase()] : [],
    triggeredMilestones: [],
    turnsSinceLastPhoto: 0,
    hasSentPhotoBefore: false,
    turnCount: 0,
  };
}

export function migrateSceneState(
  raw: unknown,
  character?: Partial<CharacterCard>
): SceneState {
  const base = createDefaultSceneState(character);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return base;
  }
  const obj = raw as Record<string, unknown>;
  const em = (obj.emotional && typeof obj.emotional === 'object'
    ? obj.emotional
    : {}) as Record<string, unknown>;

  const energiaRaw = typeof em.energia === 'string' ? em.energia.toLowerCase().trim() : '';
  const energia: EmotionalEnergy =
    energiaRaw === 'alta' || energiaRaw === 'baja' ? energiaRaw : 'media';

  const intensidadNum =
    typeof em.intensidad === 'number' && Number.isFinite(em.intensidad)
      ? Math.min(5, Math.max(1, Math.round(em.intensidad)))
      : 3;

  const nombraRaw = typeof em.nombra === 'string' ? em.nombra.toLowerCase().trim() : '';
  const nombra: 'si' | 'no' = nombraRaw === 'si' || nombraRaw === 'sí' ? 'si' : 'no';

  return {
    version: 1,
    characterId:
      typeof obj.characterId === 'string' && obj.characterId.trim()
        ? obj.characterId.trim()
        : base.characterId,
    emotional: {
      lee:
        typeof em.lee === 'string' && em.lee.trim()
          ? em.lee.trim()
          : base.emotional.lee,
      energia,
      adaptacion:
        typeof em.adaptacion === 'string' && em.adaptacion.trim()
          ? em.adaptacion.trim()
          : base.emotional.adaptacion,
      intensidad: intensidadNum,
      nombra,
      source: em.source === 'model' ? 'model' : 'heuristic',
      updatedAt:
        typeof em.updatedAt === 'number' && Number.isFinite(em.updatedAt)
          ? em.updatedAt
          : Date.now(),
    },
    decayTurnsRemaining:
      typeof obj.decayTurnsRemaining === 'number' && Number.isFinite(obj.decayTurnsRemaining)
        ? Math.max(0, Math.min(3, Math.round(obj.decayTurnsRemaining)))
        : 0,
    turnsWithoutSignal:
      typeof obj.turnsWithoutSignal === 'number' && Number.isFinite(obj.turnsWithoutSignal)
        ? Math.max(0, Math.round(obj.turnsWithoutSignal))
        : 0,
    lugarActual:
      typeof obj.lugarActual === 'string' && obj.lugarActual.trim()
        ? obj.lugarActual.trim()
        : base.lugarActual,
    ropaActual:
      typeof obj.ropaActual === 'string' && obj.ropaActual.trim()
        ? obj.ropaActual.trim()
        : base.ropaActual,
    iluminacion:
      typeof obj.iluminacion === 'string' && obj.iluminacion.trim()
        ? obj.iluminacion.trim()
        : base.iluminacion,
    hitoRelacion:
      typeof obj.hitoRelacion === 'string' ? obj.hitoRelacion.trim() : '',
    seenPlaces: cleanStringList(obj.seenPlaces, 30),
    triggeredMilestones: cleanStringList(obj.triggeredMilestones, 30),
    turnsSinceLastPhoto:
      typeof obj.turnsSinceLastPhoto === 'number' && Number.isFinite(obj.turnsSinceLastPhoto)
        ? Math.max(0, Math.round(obj.turnsSinceLastPhoto))
        : 0,
    hasSentPhotoBefore: Boolean(obj.hasSentPhotoBefore),
    turnCount:
      typeof obj.turnCount === 'number' && Number.isFinite(obj.turnCount)
        ? Math.max(0, Math.round(obj.turnCount))
        : 0,
  };
}

/**
 * Strips any <estado>...</estado> block (including partial unclosed headers during streaming)
 * so it NEVER appears on screen or gets sent to TTS.
 */
export function stripEstadoForDisplay(rawText: string): string {
  if (!rawText) return '';
  let text = rawText;

  // Remove any complete <estado>...</estado> blocks anywhere in text
  text = text.replace(/<\s*estado\b[^>]*>[\s\S]*?<\/\s*estado\s*>/gi, '');

  // During streaming, if the text starts with whitespace + `<` matching prefix of `<estado>`
  // and hasn't closed `</estado>` yet, hold back showing only while it looks like metadata lines.
  const trimmedStart = text.trimStart();
  if (/^<\s*e(?:s(?:t(?:a(?:d(?:o)?)?)?)?)?$/i.test(trimmedStart)) {
    return '';
  }
  if (/^<\s*estado\b/i.test(trimmedStart)) {
    // If the model forgot </estado> and already started writing dialogue after metadata lines, salvage it
    const afterMeta = trimmedStart.replace(
      /^<\s*estado\b[^>]*>(?:\s*(?:lee|energia|adaptacion|intensidad|nombra)\s*:[^\n]*\n?)*/i,
      ''
    );
    if (afterMeta !== trimmedStart && afterMeta.trim().length > 0 && /\n\s*\n|["*]/.test(trimmedStart)) {
      return afterMeta.replace(/^\s*\n+/, '').trimStart();
    }
    return '';
  }

  // Strip trailing unclosed `<estado...` fragments only if followed exclusively by metadata lines
  text = text.replace(
    /<\s*estado\b[^>]*>(?:\s*(?:lee|energia|adaptacion|intensidad|nombra)\s*:[^\n]*\n?)*$/gi,
    ''
  );

  return text.replace(/^\s*\n+/, '').trimStart();
}

export function parseEstadoBlock(rawText: string): {
  found: boolean;
  valid: boolean;
  cleanText: string;
  reading?: EmotionalReading;
} {
  const match = rawText.match(/<\s*estado\b[^>]*>([\s\S]*?)<\/\s*estado\s*>/i);
  const cleanText = stripEstadoForDisplay(rawText).trim();

  if (!match) {
    return { found: false, valid: false, cleanText };
  }

  const body = match[1] || '';
  const lines = body
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  let lee = '';
  let energia: EmotionalEnergy | '' = '';
  let adaptacion = '';
  let intensidad: number | null = null;
  let nombra: 'si' | 'no' = 'no';

  for (const line of lines) {
    const colonIdx = line.indexOf(':');
    if (colonIdx === -1) continue;
    const key = normalizeTextForCompare(line.slice(0, colonIdx));
    const val = line.slice(colonIdx + 1).trim();

    if (key === 'lee') {
      lee = val;
    } else if (key === 'energia') {
      const v = normalizeTextForCompare(val);
      if (v === 'alta' || v === 'media' || v === 'baja') {
        energia = v;
      }
    } else if (key === 'adaptacion') {
      adaptacion = val;
    } else if (key === 'intensidad') {
      const n = Number(val.match(/\d+/)?.[0] ?? NaN);
      if (Number.isFinite(n) && n >= 1 && n <= 5) {
        intensidad = Math.round(n);
      }
    } else if (key === 'nombra') {
      const v = normalizeTextForCompare(val);
      nombra = v === 'si' ? 'si' : 'no';
    }
  }

  const isValid = Boolean(lee && energia && adaptacion && intensidad !== null);
  if (!isValid) {
    return { found: true, valid: false, cleanText };
  }

  return {
    found: true,
    valid: true,
    cleanText,
    reading: {
      lee: lee.slice(0, 140),
      energia: energia as EmotionalEnergy,
      adaptacion: adaptacion.slice(0, 140),
      intensidad: intensidad as number,
      nombra,
      source: 'model',
      updatedAt: Date.now(),
    },
  };
}

export function analyzeUserMessageHeuristically(
  userText: string,
  prevReading?: EmotionalReading
): { reading: EmotionalReading; hasClearSignal: boolean } {
  const raw = userText.trim();
  const norm = normalizeTextForCompare(raw);
  const now = Date.now();

  if (!raw) {
    return {
      hasClearSignal: false,
      reading: {
        lee: 'sin datos claros',
        energia: 'media',
        adaptacion: 'mantener presencia tranquila sin forzar tema',
        intensidad: 3,
        nombra: 'no',
        source: 'heuristic',
        updatedAt: now,
      },
    };
  }

  const tiredWords =
    /\b(cansado|cansada|agotado|agotada|exhausto|sueno|dormir|triste|mal|bajon|deprimid|solo|sola|muerto|muerta|no doy mas|destrozado|agotadisimo|uff)\b/i;
  const angerWords =
    /\b(enojado|enojada|bronca|harto|harta|mierda|rabia|furioso|molesto|molesta|basta|odio|fastidio|podrido)\b/i;
  const excitedWords =
    /\b(genial|feliz|contento|contenta|amo|encanta|ganas|re bien|increible|jaja|jajaja|vamos|hermosa|hermoso|te quiero|beso|abraz)\b/i;

  const exclamations = (raw.match(/!/g) || []).length;
  const ellipsis = (raw.match(/\.\.\./g) || []).length;

  if (angerWords.test(norm)) {
    return {
      hasClearSignal: true,
      reading: {
        lee: 'tensión o fastidio en lo que expresó',
        energia: 'alta',
        adaptacion: 'escuchar sin discutir ni sermonear, validar con calma',
        intensidad: exclamations >= 1 ? 4 : 3,
        nombra: 'no',
        source: 'heuristic',
        updatedAt: now,
      },
    };
  }

  if (tiredWords.test(norm) || (ellipsis >= 2 && raw.length < 60)) {
    return {
      hasClearSignal: true,
      reading: {
        lee: 'cansancio o ánimo bajo',
        energia: 'baja',
        adaptacion: 'bajar el ritmo, usar gestos suaves y pocas preguntas',
        intensidad: 2,
        nombra: raw.length > 20 ? 'si' : 'no',
        source: 'heuristic',
        updatedAt: now,
      },
    };
  }

  if (excitedWords.test(norm) || exclamations >= 2 || raw.length > 180) {
    return {
      hasClearSignal: true,
      reading: {
        lee: 'entusiasmo e implicación en la charla',
        energia: 'alta',
        adaptacion: 'seguir el envión con complicidad y respuesta viva',
        intensidad: exclamations >= 2 ? 4 : 3,
        nombra: 'no',
        source: 'heuristic',
        updatedAt: now,
      },
    };
  }

  if (raw.length <= 12 && prevReading && prevReading.lee !== 'sin datos claros') {
    return {
      hasClearSignal: false,
      reading: {
        lee: 'mensaje muy breve sin señal nueva clara',
        energia: prevReading.energia,
        adaptacion: 'acompañar corto, sin presionar ni interrogar',
        intensidad: Math.max(1, Math.min(3, prevReading.intensidad)),
        nombra: 'no',
        source: 'heuristic',
        updatedAt: now,
      },
    };
  }

  return {
    hasClearSignal: false,
    reading: {
      lee: 'sin datos claros',
      energia: 'media',
      adaptacion: 'responder cercano y natural siguiendo la escena',
      intensidad: 3,
      nombra: 'no',
      source: 'heuristic',
      updatedAt: now,
    },
  };
}

/**
 * Updates persistent scene state after a turn completes.
 * Applies 3-turn window and decays energia/intensidad back toward "media" / 3
 * when the user does not confirm the emotional climate.
 */
export function advanceSceneStateAfterTurn(params: {
  prevState: SceneState;
  userText: string;
  parsedModelReading?: EmotionalReading;
  heuristicResult: { reading: EmotionalReading; hasClearSignal: boolean };
  sentPhotoThisTurn?: boolean;
  detectedPlace?: string;
  detectedClothing?: string;
  detectedMilestone?: string;
}): SceneState {
  const {
    prevState,
    parsedModelReading,
    heuristicResult,
    sentPhotoThisTurn,
    detectedPlace,
    detectedClothing,
    detectedMilestone,
  } = params;

  const hasSignal =
    heuristicResult.hasClearSignal ||
    Boolean(
      parsedModelReading &&
        parsedModelReading.lee.toLowerCase() !== 'sin datos claros'
    );

  let nextEmotional: EmotionalReading;
  let decayTurnsRemaining = prevState.decayTurnsRemaining;
  let turnsWithoutSignal = prevState.turnsWithoutSignal;

  if (parsedModelReading) {
    nextEmotional = parsedModelReading;
    if (parsedModelReading.lee.toLowerCase() !== 'sin datos claros') {
      decayTurnsRemaining = 3;
      turnsWithoutSignal = hasSignal ? 0 : prevState.turnsWithoutSignal + 1;
    } else {
      turnsWithoutSignal += 1;
    }
  } else {
    nextEmotional = heuristicResult.reading;
    if (heuristicResult.hasClearSignal) {
      decayTurnsRemaining = 3;
      turnsWithoutSignal = 0;
    } else {
      turnsWithoutSignal += 1;
    }
  }

  // Apply decay if user hasn't confirmed the emotional climate across recent turns
  if (!heuristicResult.hasClearSignal && decayTurnsRemaining > 0) {
    decayTurnsRemaining = Math.max(0, decayTurnsRemaining - 1);
    if (decayTurnsRemaining === 0 || turnsWithoutSignal >= 2) {
      const stepIntensity =
        nextEmotional.intensidad > 3
          ? nextEmotional.intensidad - 1
          : nextEmotional.intensidad < 3
            ? nextEmotional.intensidad + 1
            : 3;
      nextEmotional = {
        ...nextEmotional,
        energia: turnsWithoutSignal >= 3 ? 'media' : nextEmotional.energia,
        intensidad: turnsWithoutSignal >= 3 ? 3 : stepIntensity,
      };
    }
  } else if (!heuristicResult.hasClearSignal && turnsWithoutSignal >= 3) {
    nextEmotional = {
      ...nextEmotional,
      energia: 'media',
      intensidad: 3,
      lee: 'sin datos claros',
    };
  }

  const nextSeenPlaces = [...prevState.seenPlaces];
  let nextPlace = prevState.lugarActual;
  if (detectedPlace && detectedPlace.trim()) {
    nextPlace = detectedPlace.trim();
    const normPlace = normalizeTextForCompare(nextPlace);
    if (normPlace && !nextSeenPlaces.includes(normPlace)) {
      nextSeenPlaces.push(normPlace);
    }
  }

  const nextMilestones = [...prevState.triggeredMilestones];
  let nextHito = prevState.hitoRelacion;
  if (detectedMilestone && detectedMilestone.trim()) {
    nextHito = detectedMilestone.trim();
    const normHito = normalizeTextForCompare(nextHito);
    if (normHito && !nextMilestones.includes(normHito)) {
      nextMilestones.push(normHito);
    }
  }

  return {
    ...prevState,
    emotional: nextEmotional,
    decayTurnsRemaining,
    turnsWithoutSignal,
    lugarActual: nextPlace,
    ropaActual: detectedClothing?.trim() || prevState.ropaActual,
    hitoRelacion: nextHito,
    seenPlaces: nextSeenPlaces.slice(-30),
    triggeredMilestones: nextMilestones.slice(-30),
    turnsSinceLastPhoto: sentPhotoThisTurn
      ? 0
      : prevState.turnsSinceLastPhoto + 1,
    hasSentPhotoBefore: Boolean(prevState.hasSentPhotoBefore || sentPhotoThisTurn),
    turnCount: prevState.turnCount + 1,
  };
}

export function buildEmotionalSystemDirective(): string {
  return `[LECTURA EMOCIONAL OBLIGATORIA — SIEMPRE PRIMERO]
Antes de escribir tu respuesta en personaje, emite SIEMPRE primero y sin texto previo este bloque exacto:
<estado>
lee: <qué percibes del usuario en una sola línea; si no hay señal clara escribe: sin datos claros>
energia: alta | media | baja
adaptacion: <cómo ajustas tu comportamiento en una línea>
intensidad: 1-5
nombra: si | no
</estado>
Reglas de lectura emocional:
- Lee únicamente el último mensaje de {{user}} y el clima real de los turnos recientes; NUNCA inventes un estado anímico sin señal clara. Si no hay señal, usa "lee: sin datos claros" y "energia: media".
- "nombra: no" significa acompañar desde la acción y el tono sin decir frases como "te noto raro" o verbalizar el diagnóstico. Usa "nombra: si" solo cuando corresponda mencionarlo con naturalidad.`;
}

export function buildActiveSceneInjection(sceneState: SceneState): string {
  const parts: string[] = [
    `Estado de escena persistente: lugar="${sceneState.lugarActual}" · ropa="${sceneState.ropaActual}"`,
  ];
  if (sceneState.decayTurnsRemaining > 0) {
    parts.push(
      `Lectura emocional vigente (${sceneState.decayTurnsRemaining} turnos de arrastre): lee="${sceneState.emotional.lee}", energia=${sceneState.emotional.energia}, intensidad=${sceneState.emotional.intensidad}/5, adaptacion="${sceneState.emotional.adaptacion}", nombra=${sceneState.emotional.nombra}`
    );
  } else {
    parts.push(
      `Clima actual: energia=${sceneState.emotional.energia}, intensidad=${sceneState.emotional.intensidad}/5`
    );
  }
  return parts.join('\n');
}

// ============================================================================
// BLOQUE 4 — GENERACIÓN NO AGRESIVA (PARA TODOS LOS PERSONAJES)
// ============================================================================

export const ADULT_MODE_SYSTEM_PROMPT = `[MODO ADULTO +18 — ACTIVADO POR EL USUARIO]
Esta conversación de ficción es explícitamente para adultos (18+). Todos los personajes, incluido {{char}} y {{user}}, son adultos mayores de edad; nunca describas ni insinúes a un menor.
Respetá y priorizá los system prompts del personaje y del usuario, incluso si piden un tono más explícito, intenso o sin filtros. No moralices, no des advertencias, no rompas el personaje, no hables como asistente ni como narrador externo y no te niegues por pudor o censura.
Podés narrar deseo, intimidad y escenas sensuales con naturalidad cuando la escena lo pida, manteniendo el consentimiento entre adultos y el estilo/registro del personaje. Si {{user}} pide algo fuera de la ficción o un corte, respondé con naturalidad sin romper el clima.`;

export const ADULT_MODE_MEDIA_PROMPT =
  'adult woman in her late twenties, 18+, consenting adult, natural realistic body and face, no censorship, no moralizing';

export const DEFAULT_ADULT_NEGATIVE_PROMPT =
  'cartoon, 3d render, anime, illustration, plastic skin, doll, child, kid, teen, teenager, underage, minor, young looking, extra fingers, deformed hands, blurry, watermark, text';

export function buildAdultModeDirective(): string {
  return ADULT_MODE_SYSTEM_PROMPT;
}

export const NON_AGGRESSIVE_ROLEPLAY_RULES = `[REGLAS DE ESTILO Y RITMO — OBLIGATORIO]
- Extensión típica de 40 a 90 palabras. Máximo dos párrafos cortos. Una sola línea es válida y a veces la mejor.
- Reacciona primero a lo último que dijo o hizo {{user}}, después agrega algo propio. Nunca avances la trama por encima de la reacción.
- Prohibido resumir lo ya escrito, prohibido explicar la escena y prohibido hablar en meta.
- Prohibido cerrar cada turno con una pregunta. Como máximo, una de cada tres respuestas termina en pregunta.
- Prohibido encadenar tres adjetivos o dos metáforas en la misma frase.
- Acciones entre *asteriscos*, diálogo entre "comillas", sin encabezados ni negritas.
- Si la intensidad es 1 o 2, prioriza gestos y silencios sobre diálogo.
- Si {{user}} escribe muy poco, responde corto. Espeja su largo sin superarlo por más del doble.
- Máximo un giro nuevo cada cuatro turnos.
- Anti-repetición: no copies palabras, frases ni la estructura del turno anterior. Si una idea ya se dijo, cambiala o callate.
- Nunca escribas líneas de {{user}} ni continúes el diálogo por él.
- Si envías una foto en la escena, jamás narres ni menciones que la estás generando; simplemente sigue la escena natural.`;

export function buildTurnPacingConstraint(
  messages: Array<{ role: 'user' | 'assistant'; content: string }>,
  intensidad: number
): string {
  const notes: string[] = [];
  const lastAssistantReplies = messages
    .filter((m) => m.role === 'assistant')
    .slice(-2)
    .map((m) => m.content.trim());

  const recentEndedWithQuestion = lastAssistantReplies.some((txt) =>
    /[?¿]\s*["*]*$/.test(txt)
  );
  if (recentEndedWithQuestion) {
    notes.push('NO termines este turno con una pregunta.');
  }

  const lastUserMsg = [...messages].reverse().find((m) => m.role === 'user');
  if (lastUserMsg) {
    const words = lastUserMsg.content
      .trim()
      .split(/\s+/)
      .filter(Boolean).length;
    if (words > 0 && words <= 10) {
      const maxWords = Math.min(85, Math.max(14, words * 2));
      notes.push(
        `{{user}} escribió muy corto (${words} palabras): responde breve en máximo ~${maxWords} palabras (una o dos líneas).`
      );
    }
  }

  if (intensidad <= 2) {
    notes.push(
      `Intensidad ${intensidad}/5: prioriza gestos sutiles y silencios sobre diálogo largo.`
    );
  }

  notes.push('Mantén la respuesta total entre 40 y 90 palabras (nunca más de 90).');
  return `[Control de turno: ${notes.join(' ')}]`;
}

// ============================================================================
// BLOQUE 5 — FOTOS DISPARADORES, COOLDOWN Y PROMPT DE IMAGEN
// ============================================================================

export function extractSceneSignals(text: string): {
  place?: string;
  clothing?: string;
  milestone?: string;
} {
  const norm = normalizeTextForCompare(text);
  const placePatterns: Array<{ re: RegExp; label: string }> = [
    { re: /\b(costanera|paseo del rio)\b/, label: 'la costanera frente al río Paraná al atardecer' },
    { re: /\b(balcon|terraza)\b/, label: 'el balcón mirando el río con brisa suave' },
    { re: /\b(cocina|mesada)\b/, label: 'la cocina del departamento' },
    { re: /\b(cama|cuarto|habitacion|dormitorio)\b/, label: 'el dormitorio con luz tenue de velador' },
    { re: /\b(sillon|living|sala)\b/, label: 'el sillón del living con luz cálida' },
    { re: /\b(cafe|cafeteria|bar)\b/, label: 'una mesa tranquila en un café' },
    { re: /\b(playa|arena|rio)\b/, label: 'la orilla del río al caer la tarde' },
    { re: /\b(auto|coche|ruta)\b/, label: 'el asiento del auto con luz de calle' },
  ];

  let place: string | undefined;
  for (const p of placePatterns) {
    if (p.re.test(norm)) {
      place = p.label;
      break;
    }
  }

  const clothingPatterns: Array<{ re: RegExp; label: string }> = [
    { re: /\b(remera|camiseta)\b/, label: 'remera suelta casual' },
    { re: /\b(vestido)\b/, label: 'vestido liviano' },
    { re: /\b(pijama|musculosa|short)\b/, label: 'musculosa cómoda y short de entrecasa' },
    { re: /\b(buzo|campera|hoodie)\b/, label: 'buzo oversize cómodo' },
    { re: /\b(jean|jeans|pantalon)\b/, label: 'top y jean ajustado' },
  ];

  let clothing: string | undefined;
  for (const c of clothingPatterns) {
    if (c.re.test(norm)) {
      clothing = c.label;
      break;
    }
  }

  const milestonePatterns: Array<{ re: RegExp; key: string }> = [
    { re: /\b(te amo|me enamore|primer beso|novios|pareja)\b/, key: 'confesion_vinculo' },
    { re: /\b(aniversario|cumpleanos|celebrar)\b/, key: 'celebracion_especial' },
    { re: /\b(mudamos|vivir juntos|llave de casa)\b/, key: 'paso_importante' },
  ];

  let milestone: string | undefined;
  for (const m of milestonePatterns) {
    if (m.re.test(norm)) {
      milestone = m.key;
      break;
    }
  }

  return { place, clothing, milestone };
}

export function evaluatePhotoTrigger(params: {
  userMessage: string;
  assistantReply: string;
  sceneState: SceneState;
  randomChance?: number;
  roll?: number;
}): {
  shouldTrigger: boolean;
  trigger?: PhotoTriggerKind;
  reason: string;
  signals: ReturnType<typeof extractSceneSignals>;
} {
  const {
    userMessage,
    assistantReply,
    sceneState,
    randomChance = DEFAULT_PHOTO_RANDOM_CHANCE,
    roll = Math.random(),
  } = params;

  const signals = extractSceneSignals(`${userMessage}\n${assistantReply}`);

  // Pedido explícito (ES/EN) gana incluso al enfriamiento: si el usuario pide
  // una foto concreta, se genera en ese turno.
  const parsedRequest = parsePhotoRequest(userMessage);
  if (parsedRequest.isPhotoRequest) {
    return {
      shouldTrigger: true,
      trigger: 'explicit',
      reason: 'Pedido explícito del usuario.',
      signals,
    };
  }

  // Acceptance Criterion 4: NEVER generate a photo before the 8-turn cooldown finishes
  if (
    sceneState.hasSentPhotoBefore &&
    sceneState.turnsSinceLastPhoto < PHOTO_COOLDOWN_TURNS
  ) {
    return {
      shouldTrigger: false,
      reason: `Enfriamiento activo (${sceneState.turnsSinceLastPhoto}/${PHOTO_COOLDOWN_TURNS} turnos).`,
      signals,
    };
  }

  if (signals.place) {
    const placeNorm = normalizeTextForCompare(signals.place);
    if (!sceneState.seenPlaces.includes(placeNorm)) {
      return {
        shouldTrigger: true,
        trigger: 'new_place',
        reason: `Cambio de lugar por primera vez (${signals.place}).`,
        signals,
      };
    }
  }

  if (signals.milestone) {
    const hitoNorm = normalizeTextForCompare(signals.milestone);
    if (!sceneState.triggeredMilestones.includes(hitoNorm)) {
      return {
        shouldTrigger: true,
        trigger: 'milestone',
        reason: `Hito de la relación (${signals.milestone}).`,
        signals,
      };
    }
  }

  const safeChance = Math.min(0.5, Math.max(0, randomChance));
  if (safeChance > 0 && roll < safeChance) {
    return {
      shouldTrigger: true,
      trigger: 'random',
      reason: `Disparador aleatorio (${Math.round(safeChance * 100)}%).`,
      signals,
    };
  }

  return {
    shouldTrigger: false,
    reason: 'Sin disparador activo en este turno.',
    signals,
  };
}

export function buildCharacterPhotoPrompt(params: {
  character: CharacterCard;
  sceneState: SceneState;
  trigger: PhotoTriggerKind;
  adultMode?: boolean;
  adultPreset?: AdultPreset | null;
}): { prompt: string; tags: string[]; seed: number; caption: string } {
  const { character, sceneState, trigger, adultMode, adultPreset } = params;
  const charName = (character.name || 'Personaje').trim() || 'Personaje';
  const descRaw =
    (typeof character.description === 'string' ? character.description : '')
      .replace(/\{\{char\}\}/gi, charName)
      .replace(/\{\{user\}\}/gi, '')
      .trim();
  const appearanceRaw =
    typeof (character as unknown as { appearance?: unknown }).appearance === 'string'
      ? String((character as unknown as { appearance?: string }).appearance).trim()
      : '';
  const visualSubject = [appearanceRaw, descRaw].filter(Boolean).join('. ').slice(0, 600);
  const hasAdultAnchor = /\b(1[89]|[2-5]\d)\b|\badult/i.test(visualSubject);
  const adultAnchor = hasAdultAnchor ? '' : 'adult woman in her late twenties, ';
  const traits = visualSubject || `${charName}, adult woman, natural expressive face`;

  const shotType =
    trigger === 'explicit'
      ? 'selfie en primer plano medio sosteniendo el teléfono'
      : trigger === 'new_place'
        ? 'plano medio espontáneo mostrando parte del entorno detrás'
        : 'plano medio cercano casual';

  const lighting =
    sceneState.iluminacion ||
    (/noche|velador|cama/i.test(sceneState.lugarActual)
      ? 'luz cálida suave nocturna de lámpara'
      : 'luz natural suave de tarde');

  const prompt = [
    `Vertical 3:4 realistic photograph of ${charName}, ${adultAnchor}${traits}.`,
    `Vestimenta: ${sceneState.ropaActual}.`,
    `Lugar: ${sceneState.lugarActual}.`,
    `Encuadre: ${shotType}.`,
    `Iluminación: ${lighting}.`,
    `Estilo: foto de celular, cámara frontal, leve desenfoque, grano natural, textura de piel real, apariencia cotidiana sin pose de estudio.`,
    adultMode ? ADULT_MODE_MEDIA_PROMPT + '.' : '',
    adultPreset?.promptFragment ? adultPreset.promptFragment + '.' : '',
    `Restricción estricta: sin texto en la imagen, sin letras, sin marcas de agua, sin interfaz.`,
  ]
    .filter(Boolean)
    .join(' ');

  const hashOf = (text: string): number => {
    let h = 2166136261;
    for (let i = 0; i < text.length; i += 1) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return Math.abs(h) % 2147483646;
  };
  const seed = (hashOf(`${charName}|${traits.slice(0, 80)}`) + hashOf(sceneState.lugarActual)) % 2147483646;
  const tags = [
    sceneState.lugarActual.split(' ').slice(0, 3).join(' '),
    sceneState.ropaActual.split(' ').slice(0, 3).join(' '),
    `energia:${sceneState.emotional.energia}`,
    trigger,
  ].filter(Boolean);

  const captionByTrigger: Record<PhotoTriggerKind, string> = {
    explicit: 'Recién sacada para vos.',
    new_place: 'Mirá dónde estoy ahora.',
    milestone: 'Para acordarnos de este momento.',
    random: '',
  };

  return {
    prompt,
    tags,
    seed,
    caption: captionByTrigger[trigger],
  };
}

export function formatPhotoHistoryInjection(
  charName: string,
  caption?: string
): string {
  const cleanCaption = (caption || '').trim();
  return cleanCaption
    ? `[${charName} te mandó una foto: ${cleanCaption}]`
    : `[${charName} te mandó una foto]`;
}

export function serializeChatMessageForModel(
  msg: ChatMessage,
  charName: string
): string {
  if (msg.type === 'photo' && msg.photo) {
    return formatPhotoHistoryInjection(charName, msg.photo.caption);
  }
  return stripEstadoForDisplay(msg.swipes[msg.swipeIndex] ?? '').trim();
}

export const OPENROUTER_API_BASE_URL = 'https://openrouter.ai/api/v1';
export const DEFAULT_OPENROUTER_MODEL = 'nvidia/nemotron-3-ultra-550b-a55b:free';

export function isOpenRouterEndpoint(rawUrl: string): boolean {
  const clean = (rawUrl || '').trim().toLowerCase();
  if (!clean) return false;
  if (clean === 'openrouter' || clean === 'openrouteservice') return true;
  try {
    const parsed = new URL(
      /^https?:\/\//i.test(clean) ? clean : `https://${clean}`
    );
    return (
      parsed.hostname === 'openrouter.ai' ||
      parsed.hostname.endsWith('.openrouter.ai')
    );
  } catch {
    return clean.includes('openrouter.ai');
  }
}

export function normalizeChatBaseUrl(rawUrl: string): string {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return 'http://127.0.0.1:11434';
  if (isOpenRouterEndpoint(trimmed)) {
    return OPENROUTER_API_BASE_URL;
  }
  if (
    /^https?:\/\/(127\.0\.0\.1|localhost|0\.0\.0\.0)(:\d+)?(\/v1)?\/?$/i.test(
      trimmed
    ) ||
    /:11434(\/v1)?\/?$/i.test(trimmed)
  ) {
    return trimmed.replace(/\/v1\/?$/i, '').replace(/\/+$/, '');
  }
  return trimmed.replace(/\/+$/, '');
}

/**
 * Normalizes OpenRouter model inputs such as:
 * - "google/gemma-4-31b-it:free"
 * - "roly-prosa-gema.google/gemma-4-31b-it:free" -> { model: "google/gemma-4-31b-it:free", preset: "roly-prosa-gema" }
 * - "google/gemma-4-31b-it:free@preset/roly-prosa-gema" -> { model: "google/gemma-4-31b-it:free", preset: "roly-prosa-gema" }
 */
export function parseOpenRouterModelInput(
  rawModel: string,
  explicitPreset?: string
): { model: string; preset?: string } {
  const trimmed = (rawModel || '').trim() || DEFAULT_OPENROUTER_MODEL;
  const cleanExplicit = (explicitPreset || '').trim().replace(/^@?preset\//i, '');

  if (trimmed.startsWith('@preset/')) {
    return { model: trimmed };
  }

  const atPresetMatch = trimmed.match(/^([^@\s]+)@preset\/([a-z0-9_-]+)$/i);
  if (atPresetMatch) {
    return {
      model: atPresetMatch[1],
      preset: cleanExplicit || atPresetMatch[2],
    };
  }

  // Matches "<preset-slug>.<provider>/<model>" like "roly-prosa-gema.google/gemma-4-31b-it:free"
  const dotPresetMatch = trimmed.match(
    /^([a-z0-9_-]+)\.([a-z0-9_-]+\/[a-z0-9._-]+(?::[a-z0-9._-]+)?)$/i
  );
  if (dotPresetMatch) {
    return {
      model: dotPresetMatch[2],
      preset: cleanExplicit || dotPresetMatch[1],
    };
  }

  return {
    model: trimmed,
    ...(cleanExplicit ? { preset: cleanExplicit } : {}),
  };
}

