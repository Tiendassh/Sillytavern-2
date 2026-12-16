import type { ImageGenConfig } from '../types/tavern';

/* ---------------------------------------------------------------------------
   Controles de generación de imagen estilo SillyTavern.
   Fuente única de presets, defaults, validación y armado del prompt final.
   Se usa tanto en el frontend (UI) como en el backend (server.ts).
--------------------------------------------------------------------------- */

export const DEFAULT_SD_PROMPT_TEMPLATE = `Convertí el contexto de la conversación en un prompt corto para un modelo de imagen (Stable Diffusion).
Describí SOLO la escena actual que se ve en el chat: pose, expresión, encuadre, lugar, ropa e iluminación.
No inventes personajes, objetos, acciones ni detalles que no estén en el chat.
No repitas descripciones largas de apariencia fija (el prefijo del personaje ya las aporta).
Respondé únicamente con el prompt en inglés, en una sola línea, sin comillas, sin explicaciones y sin texto extra.`;

export const DEFAULT_REALISTIC_COMMON_PREFIX =
  'photorealistic, detailed skin, cinematic lighting, {prompt}';
export const DEFAULT_REALISTIC_NEGATIVE =
  'lowres, bad anatomy, extra fingers, blurry, watermark, text';
export const DEFAULT_ANIME_COMMON_PREFIX =
  'score_9, score_8_up, score_7_up, source_anime, masterpiece, best quality, {prompt}';
export const DEFAULT_ANIME_NEGATIVE =
  'score_3_up, score_2_up, score_1_up, lowres, bad anatomy, bad hands, text, error, watermark';

export type SdModelPresetId =
  | 'sdxl-realistic'
  | 'pony-anime'
  | 'illustrious'
  | 'sd-turbo'
  | 'custom';

export interface SdModelPreset {
  id: SdModelPresetId;
  label: string;
  shortLabel: string;
  /** Id de HuggingFace / repo que se envía como `model` al motor de imagen. */
  model: string;
  description: string;
  cfgScale: number;
  steps: number;
  samplerName: string;
  commonPromptPrefix: string;
  negativePrompt: string;
  /** Rango recomendado de pasos para mostrar en la UI. */
  stepsHint: string;
  cfgHint: string;
}

export const SD_SAMPLERS = [
  'DPM++ 2M Karras',
  'DPM++ SDE Karras',
  'DPM++ 2M',
  'Euler a',
  'Euler',
  'UniPC',
  'LCM',
] as const;

export const IMAGE_MODEL_PRESETS: SdModelPreset[] = [
  {
    id: 'sdxl-realistic',
    label: 'SDXL realista · RealVisXL V4 (recomendado)',
    shortLabel: 'SDXL realista',
    model: 'SG161222/RealVisXL_V4.0',
    description: 'Fotorrealista, piel y luz natural. CFG 5-7, 20-30 pasos.',
    cfgScale: 6,
    steps: 25,
    samplerName: 'DPM++ 2M Karras',
    commonPromptPrefix: DEFAULT_REALISTIC_COMMON_PREFIX,
    negativePrompt: DEFAULT_REALISTIC_NEGATIVE,
    stepsHint: '20-30 pasos',
    cfgHint: 'CFG 5-7',
  },
  {
    id: 'pony-anime',
    label: 'Pony / Anime XL · Pony Diffusion V6',
    shortLabel: 'Pony / Anime',
    model: 'AstraliteHeart/pony-diffusion-v6-xl',
    description: 'Anime/ilustración con tags score_9. CFG 6-8, 25-30 pasos.',
    cfgScale: 7,
    steps: 28,
    samplerName: 'Euler a',
    commonPromptPrefix: DEFAULT_ANIME_COMMON_PREFIX,
    negativePrompt: DEFAULT_ANIME_NEGATIVE,
    stepsHint: '25-30 pasos',
    cfgHint: 'CFG 6-8',
  },
  {
    id: 'illustrious',
    label: 'Illustrious / Anime XL v0.1',
    shortLabel: 'Illustrious',
    model: 'OnomaAIResearch/Illustrious-XL-v0.1',
    description: 'Anime XL con buena anatomía. CFG 5-7, 24-30 pasos.',
    cfgScale: 6,
    steps: 26,
    samplerName: 'Euler a',
    commonPromptPrefix:
      'masterpiece, best quality, amazing quality, very aesthetic, absurdres, {prompt}',
    negativePrompt:
      'lowres, bad anatomy, bad hands, text, error, missing fingers, extra digit, watermark, signature',
    stepsHint: '24-30 pasos',
    cfgHint: 'CFG 5-7',
  },
  {
    id: 'sd-turbo',
    label: 'SD-Turbo rápido · 4-8 pasos',
    shortLabel: 'SD-Turbo rápido',
    model: 'stabilityai/sd-turbo',
    description: 'Rápido para pruebas y fallback local. CFG 1, 4-8 pasos.',
    cfgScale: 1,
    steps: 6,
    samplerName: 'Euler a',
    commonPromptPrefix: 'photorealistic, detailed skin, natural lighting, {prompt}',
    negativePrompt: 'lowres, blurry, watermark, text',
    stepsHint: '4-8 pasos',
    cfgHint: 'CFG 1',
  },
  {
    id: 'custom',
    label: 'Personalizado · id de HuggingFace',
    shortLabel: 'Custom',
    model: '',
    description: 'Usá el id de HuggingFace que quieras (ej. Juggernaut XL).',
    cfgScale: 6,
    steps: 25,
    samplerName: 'DPM++ 2M Karras',
    commonPromptPrefix: DEFAULT_REALISTIC_COMMON_PREFIX,
    negativePrompt: DEFAULT_REALISTIC_NEGATIVE,
    stepsHint: '20-30 pasos',
    cfgHint: 'CFG 5-7',
  },
];

export function getSdModelPreset(id: unknown): SdModelPreset {
  const found = IMAGE_MODEL_PRESETS.find((p) => p.id === id);
  return found || IMAGE_MODEL_PRESETS[0];
}

export interface SdResolvedConfig {
  modelPreset: SdModelPresetId;
  model: string;
  cfgScale: number;
  steps: number;
  sampler: string;
  sdPromptTemplate: string;
  commonPromptPrefix: string;
  negativePrompt: string;
  stylePrompt: string;
}

function clampNum(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function strOr(value: unknown, fallback: string): string {
  return typeof value === 'string' ? value : fallback;
}

/**
 * Normaliza imageConfig con defaults seguros y rangos válidos.
 * Acepta objetos viejos (sin los campos nuevos) sin romper.
 */
export function normalizeImageGenConfig(input: Partial<ImageGenConfig> | undefined | null): ImageGenConfig {
  const raw = (input || {}) as Partial<ImageGenConfig>;
  const presetId: SdModelPresetId = IMAGE_MODEL_PRESETS.some(
    (p) => p.id === raw.modelPreset
  )
    ? (raw.modelPreset as SdModelPresetId)
    : 'sdxl-realistic';
  const preset = getSdModelPreset(presetId);
  const model = typeof raw.model === 'string' ? raw.model.trim() : '';
  return {
    source: raw.source === 'automatic1111' ? 'automatic1111' : 'auto',
    endpointUrl: typeof raw.endpointUrl === 'string' ? raw.endpointUrl : '',
    width: Math.round(clampNum(raw.width, 256, 1536, 832)),
    height: Math.round(clampNum(raw.height, 256, 1536, 1216)),
    steps: Math.round(clampNum(raw.steps, 1, 80, preset.steps)),
    cfgScale: clampNum(raw.cfgScale, 1, 20, preset.cfgScale),
    samplerName:
      typeof raw.samplerName === 'string' && raw.samplerName.trim()
        ? raw.samplerName.trim()
        : preset.samplerName,
    stylePrompt: strOr(
      raw.stylePrompt,
      'cinematic photo, 35mm, film grain, shallow depth of field, natural skin texture'
    ),
    negativePrompt: strOr(raw.negativePrompt, preset.negativePrompt),
    sdPromptTemplate: strOr(raw.sdPromptTemplate, DEFAULT_SD_PROMPT_TEMPLATE),
    commonPromptPrefix: strOr(raw.commonPromptPrefix, preset.commonPromptPrefix),
    modelPreset: presetId,
    model: model || preset.model,
  };
}

/**
 * Resuelve los parámetros efectivos de generación a partir de un imageConfig
 * parcial (body del request o settings). Si el campo viene undefined usa el
 * default del preset elegido; si viene string vacío lo respeta.
 */
export function resolveSdGenerationConfig(
  input: Partial<ImageGenConfig> | undefined | null
): SdResolvedConfig {
  const raw = (input || {}) as Partial<ImageGenConfig>;
  const presetId: SdModelPresetId = IMAGE_MODEL_PRESETS.some(
    (p) => p.id === raw.modelPreset
  )
    ? (raw.modelPreset as SdModelPresetId)
    : 'sdxl-realistic';
  const preset = getSdModelPreset(presetId);
  const rawModel = typeof raw.model === 'string' ? raw.model.trim() : '';
  const rawSampler = typeof raw.samplerName === 'string' ? raw.samplerName.trim() : '';
  return {
    modelPreset: presetId,
    model: rawModel || preset.model,
    cfgScale: clampNum(raw.cfgScale, 1, 20, preset.cfgScale),
    steps: Math.round(clampNum(raw.steps, 1, 80, preset.steps)),
    sampler: rawSampler || preset.samplerName,
    sdPromptTemplate: strOr(raw.sdPromptTemplate, DEFAULT_SD_PROMPT_TEMPLATE),
    commonPromptPrefix: strOr(raw.commonPromptPrefix, preset.commonPromptPrefix),
    negativePrompt: strOr(raw.negativePrompt, preset.negativePrompt),
    stylePrompt: strOr(
      raw.stylePrompt,
      'cinematic photo, 35mm, film grain, shallow depth of field, natural skin texture'
    ),
  };
}

/** Patch que aplica la UI al elegir un preset de modelo. */
export function presetConfigPatch(presetId: SdModelPresetId): Partial<ImageGenConfig> {
  const preset = getSdModelPreset(presetId);
  return {
    modelPreset: preset.id,
    model: preset.id === 'custom' ? '' : preset.model,
    cfgScale: preset.cfgScale,
    steps: preset.steps,
    samplerName: preset.samplerName,
    commonPromptPrefix: preset.commonPromptPrefix,
    negativePrompt: preset.negativePrompt,
  };
}

function cleanFragment(value?: string | null): string {
  return (value || '').replace(/\s+/g, ' ').trim();
}

/** Arma el prompt final SD respetando el orden pedido. */
export function buildSdFinalPrompt(params: {
  characterPromptPrefix?: string | null;
  commonPromptPrefix?: string | null;
  scenePrompt: string;
  stylePrompt?: string | null;
  extras?: Array<string | null | undefined>;
  freeMode?: boolean;
  rawLast?: boolean;
}): string {
  const scene = cleanFragment(params.scenePrompt);
  if (params.rawLast) {
    return scene;
  }
  const parts: string[] = [];
  const charPrefix = params.freeMode ? '' : cleanFragment(params.characterPromptPrefix);
  if (charPrefix) parts.push(charPrefix);

  const common = cleanFragment(params.commonPromptPrefix);
  if (common) {
    if (common.includes('{prompt}')) {
      const applied = common.replace(/\{prompt\}/g, scene).replace(/\s+/g, ' ').trim();
      if (applied) parts.push(applied);
    } else {
      parts.push(common);
      if (scene) parts.push(scene);
    }
  } else if (scene) {
    parts.push(scene);
  }

  if (!params.freeMode) {
    const style = cleanFragment(params.stylePrompt);
    if (style) {
      const soFar = parts.join(', ').toLowerCase();
      if (!soFar.includes(style.toLowerCase())) parts.push(style);
    }
  }

  for (const extra of params.extras || []) {
    const clean = cleanFragment(extra);
    if (clean) parts.push(clean);
  }
  return parts.filter(Boolean).join(', ');
}

/** Combina negativos (global + personaje + preset adulto + default adulto) sin duplicar tokens. */
export function combineNegativePrompts(parts: Array<string | null | undefined>): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of parts) {
    const clean = cleanFragment(part);
    if (!clean) continue;
    for (const token of clean.split(',')) {
      const t = token.replace(/\s+/g, ' ').trim();
      if (!t) continue;
      const key = t.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(t);
    }
  }
  return out.join(', ');
}

/** Tabla de referencia de parámetros recomendados (se muestra en la UI). */
export const SD_PARAMETER_GUIDE = [
  { model: 'SDXL realista (RealVisXL / Juggernaut)', cfg: '5-7', steps: '20-30', sampler: 'DPM++ 2M Karras' },
  { model: 'Pony / Anime XL', cfg: '6-8', steps: '25-30', sampler: 'Euler a / DPM++ 2M Karras' },
  { model: 'Illustrious / Anime XL', cfg: '5-7', steps: '24-30', sampler: 'Euler a' },
  { model: 'SD-Turbo / Lightning', cfg: '1', steps: '4-8', sampler: 'Euler a / LCM' },
];
