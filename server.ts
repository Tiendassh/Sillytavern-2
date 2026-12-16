import dotenv from 'dotenv';
dotenv.config({ override: true });
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import multer from 'multer';
import dns from 'node:dns/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import type {
  AdultPreset,
  CharacterCard,
  ImageGenConfig,
  PhotoTriggerKind,
  SceneState,
  UserProfile,
} from './src/types/tavern.ts';
import {
  ADULT_MODE_MEDIA_PROMPT,
  buildActiveSceneInjection,
  buildAdultModeDirective,
  buildCharacterPhotoPrompt,
  buildDistilledUserSheet,
  buildEmotionalSystemDirective,
  buildTurnPacingConstraint,
  createDefaultUserProfile,
  DEFAULT_ADULT_NEGATIVE_PROMPT,
  DEFAULT_OPENROUTER_MODEL,
  getCharacterAddressName,
  migrateSceneState,
  migrateUserProfile,
  NON_AGGRESSIVE_ROLEPLAY_RULES,
  isOpenRouterEndpoint,
  normalizeChatBaseUrl,
  OPENROUTER_API_BASE_URL,
  parseOpenRouterModelInput,
  parsePhotoRequest,
  parseVideoRequest,
  PHOTO_COOLDOWN_TURNS,
  stripEstadoForDisplay,
} from './src/utils/roleplayCore.ts';
import {
  colabGenerateImage,
  colabGenerateVideo,
  colabLogOnce,
  describeColabForPanel,
  getColabConfig,
  getColabHealth,
  invalidateColabHealth,
} from './src/utils/colabMedia.ts';
import {
  ADULT_PRESETS,
  coerceAdultPreset,
} from './src/data/adultPresets.ts';
import {
  buildSdFinalPrompt,
  combineNegativePrompts,
  resolveSdGenerationConfig,
  type SdResolvedConfig,
} from './src/data/sdPresets.ts';
import {
  buildNsfwPhiText,
  getNsfwPhiSamplerForLevel,
  normalizeNsfwPhiLevel,
} from './src/data/nsfwPhiPresets.ts';
import {
  adultPresetToChatConfigPatch,
  buildAdultPreset,
  normalizeImportedAdultPreset,
  type SillyTavernAdultPreset,
} from './src/data/adultPresetCreator.ts';

/**
 * Resuelve el preset +18 desde el body (por id u objeto adultPreset) o, como
 * fallback, desde el personaje (adultPresetId persistido por personaje).
 */
function resolveAdultPresetFromBody(body: {
  adultPresetId?: string;
  adultPreset?: unknown;
  character?: { adultPresetId?: string };
  personaje?: { adultPresetId?: string };
}): AdultPreset | null {
  const direct =
    coerceAdultPreset(body.adultPreset) ||
    coerceAdultPreset(body.adultPresetId) ||
    coerceAdultPreset(body.character?.adultPresetId) ||
    coerceAdultPreset(body.personaje?.adultPresetId);
  return direct;
}

const IS_PROD =
  process.env.NODE_ENV === 'production' || process.argv.includes('--prod');
const portArg = process.argv.find((arg) => /^--port=\d+$/.test(arg));
const explicitPort = portArg ? Number(portArg.split('=')[1]) : NaN;
const PORT =
  Number.isFinite(explicitPort) && explicitPort > 0
    ? explicitPort
    : Number(process.env.PORT) || (IS_PROD ? 8010 : 3000);

const DATA_DIR = path.resolve(process.cwd(), 'data');
const VOICES_DIR = path.resolve(DATA_DIR, 'voices');
const AVATARS_DIR = path.resolve(DATA_DIR, 'avatars');
const PHOTOS_DIR = path.resolve(DATA_DIR, 'photos');
const VIDEOS_DIR = path.resolve(DATA_DIR, 'videos');
// Adaptador de medios locales (SD-Turbo + ffmpeg) en la misma VPS.
const LOCAL_MEDIA_BASE = (process.env.LOCAL_MEDIA_URL || 'http://127.0.0.1:8022').replace(/\/+$/, '');
const LOCAL_MEDIA_TIMEOUT_MS = 600_000;
const TELEGRAM_DATA_DIR = path.resolve(DATA_DIR, 'telegram');
const MEDIA_DIR = path.resolve(DATA_DIR, 'media');
const GALERIA_FILE = path.resolve(DATA_DIR, 'galeria.json');
const WORKSPACE_FILE = path.resolve(DATA_DIR, 'workspace.json');
const SETTINGS_FILE = path.resolve(DATA_DIR, 'settings.json');
const ADULT_CHAT_PRESETS_FILE = path.resolve(DATA_DIR, 'adult-chat-presets.json');

interface StoredAdultChatPreset {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  source: 'generated' | 'imported' | 'manual';
  preset: SillyTavernAdultPreset;
}

interface AdultChatPresetLibrary {
  activeId: string | null;
  presets: StoredAdultChatPreset[];
}

function adultChatPresetsFileForUser(telegramUserId?: number): string {
  return telegramUserId
    ? path.join(TELEGRAM_DATA_DIR, `adult-chat-presets-${telegramUserId}.json`)
    : ADULT_CHAT_PRESETS_FILE;
}

function readAdultChatPresetLibrary(telegramUserId?: number): AdultChatPresetLibrary {
  const file = adultChatPresetsFileForUser(telegramUserId);
  try {
    if (!fs.existsSync(file)) return { activeId: null, presets: [] };
    const parsed = JSON.parse(fs.readFileSync(file, 'utf-8')) as Partial<AdultChatPresetLibrary>;
    const presets = Array.isArray(parsed.presets)
      ? parsed.presets.filter(
          (item): item is StoredAdultChatPreset =>
            Boolean(
              item &&
                typeof item === 'object' &&
                typeof (item as StoredAdultChatPreset).id === 'string' &&
                (item as StoredAdultChatPreset).preset &&
                typeof (item as StoredAdultChatPreset).preset === 'object'
            )
        )
      : [];
    const activeId =
      typeof parsed.activeId === 'string' && presets.some((p) => p.id === parsed.activeId)
        ? parsed.activeId
        : null;
    return { activeId, presets };
  } catch {
    return { activeId: null, presets: [] };
  }
}

function writeAdultChatPresetLibrary(
  library: AdultChatPresetLibrary,
  telegramUserId?: number
): void {
  const file = adultChatPresetsFileForUser(telegramUserId);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(library, null, 2), 'utf-8');
}

function resolveChatAdultPresetFromBody(
  body: {
    adultCreatorEnabled?: boolean;
    adultChatPresetId?: string;
    adultChatPreset?: unknown;
  },
  telegramUserId?: number
): SillyTavernAdultPreset | null {
  if (body.adultCreatorEnabled === false) return null;
  if (body.adultChatPreset) {
    const normalized = normalizeImportedAdultPreset(body.adultChatPreset);
    if (normalized.ok && normalized.preset) return normalized.preset;
  }
  const library = readAdultChatPresetLibrary(telegramUserId);
  const requestedId =
    typeof body.adultChatPresetId === 'string' && body.adultChatPresetId.trim()
      ? body.adultChatPresetId.trim()
      : '';
  const targetId = requestedId && requestedId !== 'active' ? requestedId : library.activeId;
  if (!targetId) return null;
  const found = library.presets.find((item) => item.id === targetId);
  return found ? found.preset : null;
}
const OLLAMA_CONFIG_FILE = path.resolve(DATA_DIR, 'ollama-config.json');
const USER_PROFILE_FILE = path.resolve(DATA_DIR, 'user-profile.json');
const SCENE_STATE_FILE = path.resolve(DATA_DIR, 'scene-state.json');
const KAGGLE_SERVICES_FILE = path.resolve(DATA_DIR, 'kaggle-services.json');

function ensureDataDirs(): void {
  fs.mkdirSync(VOICES_DIR, { recursive: true });
  fs.mkdirSync(AVATARS_DIR, { recursive: true });
  fs.mkdirSync(PHOTOS_DIR, { recursive: true });
  fs.mkdirSync(VIDEOS_DIR, { recursive: true });
  fs.mkdirSync(TELEGRAM_DATA_DIR, { recursive: true });
  fs.mkdirSync(MEDIA_DIR, { recursive: true });
}

/* ---------------------------------------------------------------------------
   Galería de fotos por personaje (data/galeria.json + data/media/<id>/)
--------------------------------------------------------------------------- */

export interface GaleriaItem {
  id: string;
  personajeId: string;
  mensajeId?: string;
  prompt: string;
  promptBase?: string;
  negativePrompt?: string;
  archivo: string;
  url: string;
  width?: number;
  height?: number;
  seed?: number;
  modelo?: string;
  /** Motor real que generó el archivo: 'colab' (GPU) o 'sd-turbo' (VPS). */
  motor?: 'colab' | 'sd-turbo' | 'local-slideshow';
  /** photo (default) | video */
  tipo?: 'photo' | 'video';
  /** Miniatura (primer frame) de un video. */
  poster?: string;
  posterUrl?: string;
  durationSec?: number;
  fps?: number;
  frames?: number;
  trigger?: string;
  etiqueta?: string;
  createdAt: string;
}

interface GaleriaStore {
  version: number;
  seeds: Record<string, number>;
  items: GaleriaItem[];
}

function emptyGaleriaStore(): GaleriaStore {
  return { version: 1, seeds: {}, items: [] };
}

function readGaleriaStore(): GaleriaStore {
  try {
    if (!fs.existsSync(GALERIA_FILE)) return emptyGaleriaStore();
    const parsed = JSON.parse(fs.readFileSync(GALERIA_FILE, 'utf-8')) as Partial<GaleriaStore>;
    return {
      version: 1,
      seeds: parsed && typeof parsed.seeds === 'object' && parsed.seeds ? parsed.seeds : {},
      items: Array.isArray(parsed?.items) ? (parsed!.items as GaleriaItem[]) : [],
    };
  } catch {
    return emptyGaleriaStore();
  }
}

function writeGaleriaStore(store: GaleriaStore): void {
  ensureDataDirs();
  const tmp = `${GALERIA_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2), 'utf-8');
  fs.renameSync(tmp, GALERIA_FILE);
}

function stableSeedFromKey(key: string): number {
  let hash = 2166136261;
  for (let i = 0; i < key.length; i += 1) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return Math.abs(hash % 2147483000) + 1;
}

function gallerySeedFor(personajeId: string): number {
  const store = readGaleriaStore();
  const existing = store.seeds?.[personajeId];
  if (typeof existing === 'number' && existing > 0) return existing;
  const seed = stableSeedFromKey(`galeria:${personajeId}`);
  store.seeds = { ...(store.seeds || {}), [personajeId]: seed };
  writeGaleriaStore(store);
  return seed;
}

function registerGaleriaItem(item: GaleriaItem): GaleriaItem {
  const store = readGaleriaStore();
  if (!store.items.some((it) => it.id === item.id)) {
    store.items.push(item);
    writeGaleriaStore(store);
  }
  return item;
}

function mediaPathFor(personajeId: string, filename: string): string {
  return path.resolve(MEDIA_DIR, personajeId, filename);
}

function safePersonajeSlug(personajeId: string): string {
  return (personajeId || 'sin-personaje').replace(/[^a-zA-Z0-9_-]+/g, '-');
}

function migrateLegacyPhotos(): void {
  try {
    if (!fs.existsSync(WORKSPACE_FILE)) return;
    const ws = JSON.parse(fs.readFileSync(WORKSPACE_FILE, "utf-8")) as {
      chats?: Record<string, { messages?: Array<any> }>;
    };
    const store = readGaleriaStore();
    let added = 0;
    for (const [charId, chat] of Object.entries(ws.chats || {})) {
      const slug = safePersonajeSlug(charId);
      for (const msg of chat?.messages || []) {
        if (msg?.type !== "photo" || !msg?.photo?.url) continue;
        const url = String(msg.photo.url);
        const m = url.match(/\/api\/photos\/file\/([^/?#]+)/);
        if (!m) continue;
        const filename = path.basename(decodeURIComponent(m[1]));
        const src = path.resolve(PHOTOS_DIR, filename);
        if (!src.startsWith(PHOTOS_DIR + path.sep) || !fs.existsSync(src)) continue;
        const id = `img_${slug}_${filename.replace(/\.[a-z0-9]+$/i, "")}`;
        if (store.items.some((it) => it.id === id)) continue;
        const dir = path.resolve(MEDIA_DIR, slug);
        fs.mkdirSync(dir, { recursive: true });
        const target = path.resolve(dir, filename);
        if (!fs.existsSync(target)) fs.copyFileSync(src, target);
        store.items.push({
          id,
          personajeId: charId,
          mensajeId: msg.id,
          prompt: "",
          promptBase: "Foto previa importada desde data/photos",
          archivo: path.relative(DATA_DIR, target),
          url: `/api/galeria/file/${encodeURIComponent(slug)}/${encodeURIComponent(filename)}`,
          modelo: "sd-turbo",
          trigger: msg.photo.trigger || "legacy",
          etiqueta: "historial",
          createdAt: new Date(Number(msg.timestamp) || Date.now()).toISOString(),
        });
        added += 1;
      }
    }
    if (added > 0) {
      writeGaleriaStore(store);
      console.log(`[galeria] migradas ${added} fotos previas`);
    }
  } catch (err) {
    console.warn(
      "[galeria] no se pudieron migrar fotos previas:",
      err instanceof Error ? err.message : String(err)
    );
  }
}

function buildGalleryPrompt(params: {
  character: CharacterCard;
  scene: SceneState;
  request: ReturnType<typeof parsePhotoRequest>;
  adultMode?: boolean;
  adultPreset?: AdultPreset | null;
}): {
  prompt: string;
  promptBase: string;
  negativePrompt: string;
  etiqueta: string;
} {
  const { character, scene, request, adultMode, adultPreset } = params;
  const name = (character.name || 'Personaje').trim() || 'Personaje';
  const desc =
    (typeof character.description === 'string' ? character.description : '')
      .replace(/\{\{char\}\}/gi, name)
      .replace(/\{\{user\}\}/gi, '')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/[.;]+$/, '')
      .slice(0, 300) || `${name}, persona adulta de apariencia natural`;
  const lugar = request.lugar || scene.lugarActual || 'interior cotidiano';
  const ropa = request.ropa || scene.ropaActual || 'ropa casual';
  const luz =
    scene.iluminacion ||
    (/noche|velador|cama/i.test(lugar) ? 'luz cálida suave de lámpara' : 'luz natural suave');

  // promptBase queda fijo por personaje para conservar cara/cuerpo entre fotos.
  const promptBase = `Fotografía vertical realista a color de ${name}. Apariencia estable: ${desc}. La misma persona en todas las fotos, rostro y rasgos consistentes, tonos de piel naturales.`;
  const prompt = [
    promptBase,
    adultMode ? ADULT_MODE_MEDIA_PROMPT + '.' : '',
    adultPreset?.promptFragment ? adultPreset.promptFragment + '.' : '',
    `Encuadre: ${request.shot}.`,
    `Lugar: ${lugar}.`,
    `Vestimenta: ${ropa}.`,
    `Iluminación: ${luz}.`,
    `Estilo: foto de celular, cámara frontal, grano natural, textura de piel real, sin pose de estudio.`,
    `Restricción estricta: sin texto, sin letras, sin marcas de agua, sin interfaz, sin manos deformes.`,
  ]
    .filter(Boolean)
    .join(' ');

  const negativePrompt = [
    adultPreset?.negativeFragment,
    DEFAULT_ADULT_NEGATIVE_PROMPT,
  ]
    .filter((v): v is string => Boolean(v && v.trim()))
    .join(', ');

  return {
    prompt,
    promptBase,
    negativePrompt,
    etiqueta: request.etiqueta || 'selfie',
  };
}

interface GalleryJob {
  id: string;
  status: 'queued' | 'generating' | 'done' | 'error';
  personajeId: string;
  personajeNombre: string;
  mensajeId?: string;
  createdAt: number;
  startedAt?: number;
  finishedAt?: number;
  error?: string;
  item?: GaleriaItem;
  character: CharacterCard;
  scene: SceneState;
  request: ReturnType<typeof parsePhotoRequest>;
  image?: string;
  strength?: number;
  adultMode?: boolean;
  adultPreset?: AdultPreset | null;
  imageConfig?: Partial<ImageGenConfig>;
}

const galleryJobs = new Map<string, GalleryJob>();
const galleryQueue: string[] = [];
let galleryWorkerRunning = false;

type ImageMotor = 'colab' | 'sd-turbo';

interface GeneratedImage {
  buffer: Buffer;
  mime: string;
  width: number;
  height: number;
  motor: ImageMotor;
  latencyMs: number;
  fallbackReason?: string;
}

function extFromMediaMime(mime: string): string {
  const m = (mime || '').toLowerCase();
  if (m.includes('jpeg') || m.includes('jpg')) return '.jpg';
  if (m.includes('webp')) return '.webp';
  return '.png';
}

/**
 * Cadena de imagen: GPU del Colab (primaria) → sd-turbo local (fallback).
 * Con forceLocal se saltea el Colab por completo y va directo al adaptador local.
 * Nunca lanza por el Colab: si /health dice image:false, está caído o el POST
 * tarda/falla, sigue con el motor local para no romper el chat.
 */
async function generateImageWithFallback(params: {
  prompt: string;
  negativePrompt: string;
  width: number;
  height: number;
  steps: number;
  seed?: number;
  /** CFG / guidance scale opcional (se envía al motor si lo soporta). */
  cfg?: number;
  /** Sampler opcional (ej. DPM++ 2M Karras). */
  sampler?: string;
  /** Id de modelo opcional (HuggingFace o alias). */
  model?: string;
  /** Imagen de perfil/referencia para img2img (data URL base64 o URL). */
  image?: string;
  /** Fuerza de img2img (0.35-0.55 recomendado). */
  strength?: number;
  /**
   * Va directo a sd-turbo local: no consulta el /health del Colab ni registra
   * fallbackReason. Lo usa el camino mediaProvider:"local" del panel, donde
   * elegir el motor local es una decisión explícita y el probe sólo suma latencia.
   */
  forceLocal?: boolean;
}): Promise<GeneratedImage> {
  const cfg = getColabConfig();
  let fallbackReason = '';
  if (params.forceLocal) {
    // Sin cadena Colab: el pedido es explícitamente local. fallbackReason queda vacío.
  } else if (cfg.enabled && cfg.imageEngine !== 'local') {
    const health = await getColabHealth();
    if (health.reachable && health.image) {
      try {
        const result = await colabGenerateImage({
          prompt: params.prompt,
          negativePrompt: params.negativePrompt,
          width: params.width,
          height: params.height,
          steps: params.steps,
          seed: params.seed,
          cfg: params.cfg,
          sampler: params.sampler,
          model: params.model,
          image: params.image,
          strength: params.strength,
          timeoutMs: 180_000,
        });
        return {
          buffer: result.buffer,
          mime: result.mime,
          width: params.width,
          height: params.height,
          motor: 'colab',
          latencyMs: result.latencyMs,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        fallbackReason = msg;
        colabLogOnce('image-error', `Fallo /image del Colab (${msg}); sigo con sd-turbo local.`);
        invalidateColabHealth();
      }
    } else {
      fallbackReason = health.error || 'Colab sin pipeline de imagen cargado';
    }
  } else {
    fallbackReason = cfg.enabled ? 'COLAB_IMAGE_ENGINE=local' : 'COLAB_MEDIA_ENABLED=false';
  }

  const startedAt = Date.now();
  const localBaseBody: Record<string, unknown> = {
    prompt: params.prompt,
    negative_prompt: params.negativePrompt,
    width: params.width,
    height: params.height,
    steps: params.steps,
    seed: params.seed,
  };
  const localOptional: Record<string, unknown> = {};
  if (typeof params.cfg === 'number' && Number.isFinite(params.cfg)) {
    localOptional.cfg_scale = Math.min(20, Math.max(1, params.cfg));
  }
  if (typeof params.sampler === 'string' && params.sampler.trim()) {
    localOptional.sampler_name = params.sampler.trim();
  }
  if (typeof params.model === 'string' && params.model.trim()) {
    localOptional.model = params.model.trim();
  }
  const postLocal = async (body: Record<string, unknown>) =>
    fetch(`${LOCAL_MEDIA_BASE}/api/image/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(LOCAL_MEDIA_TIMEOUT_MS),
    });
  let localRes = await postLocal({ ...localBaseBody, ...localOptional });
  if (!localRes.ok && [400, 404, 422].includes(localRes.status) && Object.keys(localOptional).length > 0) {
    localRes = await postLocal(localBaseBody);
  }
  const localJson: any = await localRes.json().catch(() => null);
  if (!localRes.ok || !localJson?.ok || !localJson?.url) {
    throw new Error(
      (localJson && (localJson.error || localJson.detail)) ||
        `El motor local de imagen falló (HTTP ${localRes.status}).`
    );
  }
  const sourceFilename = String(localJson.filename || path.basename(String(localJson.url)));
  const sourcePath = path.resolve(PHOTOS_DIR, path.basename(sourceFilename));
  if (!sourcePath.startsWith(PHOTOS_DIR + path.sep) || !fs.existsSync(sourcePath)) {
    throw new Error('La imagen generada no se encontró en disco.');
  }
  return {
    buffer: fs.readFileSync(sourcePath),
    mime: sourceFilename.toLowerCase().endsWith('.webp') ? 'image/webp' : 'image/png',
    width: Number(localJson.width) || params.width,
    height: Number(localJson.height) || params.height,
    motor: 'sd-turbo',
    latencyMs: Date.now() - startedAt,
    fallbackReason,
  };
}

function resolveAvatarImageDataUrl(avatar?: string): string | undefined {
  const raw = (avatar || '').trim();
  if (!raw) return undefined;
  if (/^data:image\//i.test(raw)) return raw;
  if (/^https?:\/\//i.test(raw)) return raw;
  const mimeFor = (name: string): string => {
    const ext = path.extname(name).toLowerCase();
    if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
    if (ext === '.webp') return 'image/webp';
    if (ext === '.gif') return 'image/gif';
    return 'image/png';
  };
  try {
    if (raw.startsWith('/api/avatars/file/')) {
      const name = path.basename(decodeURIComponent(raw.slice('/api/avatars/file/'.length).split('?')[0]));
      const full = path.resolve(AVATARS_DIR, name);
      if (full.startsWith(AVATARS_DIR + path.sep) && fs.existsSync(full)) {
        return `data:${mimeFor(name)};base64,${fs.readFileSync(full).toString('base64')}`;
      }
    }
    if (raw.startsWith('/api/photos/file/')) {
      const name = path.basename(decodeURIComponent(raw.slice('/api/photos/file/'.length).split('?')[0]));
      const full = path.resolve(PHOTOS_DIR, name);
      if (full.startsWith(PHOTOS_DIR + path.sep) && fs.existsSync(full)) {
        return `data:${mimeFor(name)};base64,${fs.readFileSync(full).toString('base64')}`;
      }
    }
    if (raw.startsWith('/api/galeria/file/')) {
      const rest = raw.slice('/api/galeria/file/'.length).split('?')[0].split('/');
      if (rest.length >= 2) {
        const slug = safePersonajeSlug(decodeURIComponent(rest[0]));
        const name = path.basename(decodeURIComponent(rest[1]));
        const full = path.resolve(MEDIA_DIR, slug, name);
        if (full.startsWith(path.resolve(MEDIA_DIR, slug) + path.sep) && fs.existsSync(full)) {
          return `data:${mimeFor(name)};base64,${fs.readFileSync(full).toString('base64')}`;
        }
      }
    }
  } catch {
    // ignore and fall back to raw avatar URL
  }
  return raw;
}

function normalizeImageDataUrl(raw?: string): string | undefined {
  const val = (raw || '').trim();
  if (!val) return undefined;
  if (/^data:image\//i.test(val)) return val;
  if (/^https?:\/\//i.test(val)) return val;
  if (/^[A-Za-z0-9+/=\s]{200,}$/.test(val)) {
    const clean = val.replace(/\s+/g, '');
    return `data:image/png;base64,${clean}`;
  }
  return resolveAvatarImageDataUrl(val);
}

interface SdLlmChatOptions {
  customBaseUrl?: string;
  customModel?: string;
  openrouterPreset?: string;
}

function cleanLlmSdPrompt(raw: string): string {
  return raw
    .replace(/```[a-z]*\n?/gi, '')
    .replace(/```/g, '')
    .replace(/^[\s"']+|[\s"']+$/g, '')
    .replace(/\s*\n+\s*/g, ', ')
    .replace(/\s+/g, ' ')
    .replace(/^prompt\s*:\s*/i, '')
    .trim()
    .slice(0, 600);
}

/**
 * Convierte el contexto del chat en un prompt SD usando el LLM configurado
 * (Ollama local, endpoint custom u OpenRouter). Si falla o no hay config,
 * devuelve '' para que el llamador use el prompt built-in como fallback.
 */
async function generateSdPromptWithLlm(params: {
  template: string;
  context: string;
  chat?: SdLlmChatOptions;
}): Promise<string> {
  const template = (params.template || '').trim();
  const context = (params.context || '').trim();
  if (!template || !context) return '';
  try {
    const rawBaseInput =
      params.chat?.customBaseUrl?.trim() ||
      process.env.CUSTOM_CHAT_BASE_URL?.trim() ||
      'http://127.0.0.1:11434';
    const rawBase = normalizeChatBaseUrl(rawBaseInput);
    const validatedBase = await validateExternalUrl(
      rawBase,
      process.env.CUSTOM_CHAT_BASE_URL
    );
    const isOpenRouter = isOpenRouterUrl(validatedBase);
    const normalized = isOpenRouter
      ? OPENROUTER_API_BASE_URL
      : validatedBase.toString().replace(/\/+$/, '');
    const isOllamaHost =
      !isOpenRouter &&
      (validatedBase.port === '11434' ||
        normalized.endsWith('/api/chat') ||
        !normalized.endsWith('/v1'));
    const isExplicitOpenAi = isOpenRouter || normalized.endsWith('/chat/completions');
    const isNativeOllamaChat = !isExplicitOpenAi && isOllamaHost;
    const targetUrl = isOpenRouter
      ? `${OPENROUTER_API_BASE_URL}/chat/completions`
      : normalized.endsWith('/api/chat') || isExplicitOpenAi
        ? normalized
        : isNativeOllamaChat
          ? `${normalized.replace(/\/v1$/, '')}/api/chat`
          : `${normalized}/chat/completions`;
    const requestedModel =
      params.chat?.customModel?.trim() ||
      (isOpenRouter
        ? process.env.OPENROUTER_MODEL?.trim() || DEFAULT_OPENROUTER_MODEL
        : process.env.CUSTOM_CHAT_MODEL?.trim() || 'qwen-uncensored');
    const modelName = isOpenRouter
      ? parseOpenRouterModelInput(
          requestedModel === 'qwen-uncensored'
            ? process.env.OPENROUTER_MODEL?.trim() || DEFAULT_OPENROUTER_MODEL
            : requestedModel,
          params.chat?.openrouterPreset ?? process.env.OPENROUTER_PRESET
        ).model
      : requestedModel;
    const apiKey = isOpenRouter
      ? getOpenRouterApiKey() || process.env.CUSTOM_CHAT_API_KEY?.trim() || ''
      : process.env.CUSTOM_CHAT_API_KEY?.trim() || '';
    if (isOpenRouter && !apiKey) return '';
    const headers: Record<string, string> = buildTunnelHeaders({
      'Content-Type': 'application/json',
    });
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    if (isOpenRouter) {
      headers['HTTP-Referer'] = `http://127.0.0.1:${PORT}`;
      headers['X-Title'] = 'SillyTavern Studio';
    }
    const messages = [
      { role: 'system', content: template },
      { role: 'user', content: context },
    ];
    const payload = isNativeOllamaChat
      ? {
          model: modelName,
          stream: false,
          messages,
          options: { temperature: 0.3, num_predict: 180 },
        }
      : {
          model: modelName,
          stream: false,
          temperature: 0.3,
          max_tokens: 180,
          messages,
        };
    const res = await fetch(targetUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return '';
    const json: any = await res.json().catch(() => null);
    const raw =
      (typeof json?.choices?.[0]?.message?.content === 'string' &&
        json.choices[0].message.content) ||
      (typeof json?.message?.content === 'string' && json.message.content) ||
      (typeof json?.choices?.[0]?.text === 'string' && json.choices[0].text) ||
      '';
    return cleanLlmSdPrompt(raw);
  } catch {
    return '';
  }
}

function resolveSdConfigSafe(imageConfig?: Partial<ImageGenConfig> | null): SdResolvedConfig {
  return resolveSdGenerationConfig(imageConfig || {});
}

function characterSdFields(character?: Partial<CharacterCard> | null): {
  prefix: string;
  negative: string;
} {
  return {
    prefix:
      typeof character?.characterPromptPrefix === 'string'
        ? character.characterPromptPrefix.trim()
        : '',
    negative:
      typeof character?.negativePrompt === 'string'
        ? character.negativePrompt.trim()
        : '',
  };
}

async function runGalleryJob(job: GalleryJob): Promise<GaleriaItem> {
  const promptParts = buildGalleryPrompt({
    character: job.character,
    scene: job.scene,
    request: job.request,
    adultMode: job.adultMode,
    adultPreset: job.adultPreset,
  });
  const seed = gallerySeedFor(job.personajeId);
  const startedAt = Date.now();
  const sdCfg = resolveSdConfigSafe(job.imageConfig);
  const charSd = characterSdFields(job.character);
  const finalPrompt = buildSdFinalPrompt({
    characterPromptPrefix: charSd.prefix,
    commonPromptPrefix: sdCfg.commonPromptPrefix,
    scenePrompt: promptParts.prompt,
    stylePrompt: sdCfg.stylePrompt,
  });
  const finalNegative = combineNegativePrompts([
    sdCfg.negativePrompt,
    charSd.negative,
    promptParts.negativePrompt,
  ]);
  const generated = await generateImageWithFallback({
    prompt: finalPrompt,
    negativePrompt: finalNegative,
    width: 640,
    height: 832,
    steps: sdCfg.steps,
    cfg: sdCfg.cfgScale,
    sampler: sdCfg.sampler,
    model: sdCfg.model,
    seed,
    image: job.image,
    strength: job.strength,
  });

  const slug = safePersonajeSlug(job.personajeId);
  const dir = path.resolve(MEDIA_DIR, slug);
  fs.mkdirSync(dir, { recursive: true });
  const id = `img_${slug}_${Date.now().toString(36)}`;
  const filename = `${id}${extFromMediaMime(generated.mime)}`;
  const target = path.resolve(dir, filename);
  fs.writeFileSync(target, generated.buffer);

  const item: GaleriaItem = {
    id,
    personajeId: job.personajeId,
    mensajeId: job.mensajeId,
    prompt: finalPrompt,
    promptBase: promptParts.promptBase,
    negativePrompt: finalNegative,
    archivo: path.relative(DATA_DIR, target),
    url: `/api/galeria/file/${encodeURIComponent(slug)}/${encodeURIComponent(filename)}`,
    width: generated.width,
    height: generated.height,
    seed,
    modelo: generated.motor === 'colab' ? 'colab-gpu' : 'sd-turbo',
    motor: generated.motor,
    tipo: 'photo',
    trigger: 'explicit',
    etiqueta: promptParts.etiqueta,
    createdAt: new Date().toISOString(),
  };
  registerGaleriaItem(item);
  console.log(
    `[galeria] ${job.personajeId} -> ${filename} motor=${generated.motor}` +
      ` (${Date.now() - startedAt}ms, seed ${seed})` +
      (generated.fallbackReason ? ` fallback: ${generated.fallbackReason}` : '')
  );
  return item;
}

async function pumpGalleryQueue(): Promise<void> {
  if (galleryWorkerRunning) return;
  galleryWorkerRunning = true;
  try {
    while (galleryQueue.length > 0) {
      const id = galleryQueue.shift()!;
      const job = galleryJobs.get(id);
      if (!job || job.status !== 'queued') continue;
      job.status = 'generating';
      job.startedAt = Date.now();
      try {
        job.item = await runGalleryJob(job);
        job.status = 'done';
      } catch (err) {
        job.status = 'error';
        job.error = err instanceof Error ? err.message : String(err);
        console.error('[galeria] job failed:', job.error);
      } finally {
        job.finishedAt = Date.now();
        // Libera memoria: los jobs terminados se consultan por id pero no
        // necesitan conservar el personaje completo.
        setTimeout(() => galleryJobs.delete(id), 10 * 60 * 1000);
      }
    }
  } finally {
    galleryWorkerRunning = false;
  }
}

/* ---------------------------------------------------------------------------
   Video corto por GPU del Colab (49 frames / 16 fps ≈ 3 s, vertical 9:16).
   Cola de un solo worker: el Colab tiene una sola T4 y no conviene paralelizar.
--------------------------------------------------------------------------- */

const COLAB_VIDEO_FRAMES = 49;
const COLAB_VIDEO_FPS = 16;
const COLAB_VIDEO_MAX_QUEUE_PER_CHAR = 1;

export interface ColabVideoJob {
  id: string;
  status: 'queued' | 'generating' | 'done' | 'error';
  personajeId: string;
  personajeNombre: string;
  mensajeId?: string;
  prompt: string;
  createdAt: number;
  startedAt?: number;
  finishedAt?: number;
  error?: string;
  requestEtiqueta?: string;
  image?: string;
  strength?: number;
  adultMode?: boolean;
  adultPreset?: AdultPreset | null;
  negativePrompt?: string;
  item?: GaleriaItem;
}

const colabVideoJobs = new Map<string, ColabVideoJob>();
const colabVideoQueue: string[] = [];
let colabVideoWorkerRunning = false;

function buildVideoPrompt(params: {
  character: CharacterCard;
  scene: SceneState;
  request: ReturnType<typeof parseVideoRequest>;
  adultMode?: boolean;
  adultPreset?: AdultPreset | null;
}): string {
  const { character, scene, request, adultMode, adultPreset } = params;
  const name = (character.name || 'Personaje').trim() || 'Personaje';
  const desc =
    (typeof character.description === 'string' ? character.description : '')
      .replace(/\{\{char\}\}/gi, name)
      .replace(/\{\{user\}\}/gi, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 260) || `${name}, persona adulta de apariencia natural`;
  const lugar = request.lugar || scene.lugarActual || 'interior cotidiano';
  const ropa = request.ropa || scene.ropaActual || 'ropa casual';
  const accion = request.accion || 'mirando a cámara, respirando y moviéndose con naturalidad';
  return [
    `Video vertical de celular, realista, de ${name}. Apariencia estable: ${desc}. La misma persona de las fotos, rostro y rasgos consistentes, tonos de piel naturales.`,
    adultMode ? ADULT_MODE_MEDIA_PROMPT + '.' : '',
    adultPreset?.promptFragment ? adultPreset.promptFragment + '.' : '',
    adultPreset?.negativeFragment ? `Evitar: ${adultPreset.negativeFragment}.` : '',
    `Acción: ${accion}.`,
    `Encuadre: ${request.shot}.`,
    `Lugar: ${lugar}. Vestimenta: ${ropa}.`,
    `Iluminación natural suave, cámara en mano con micro movimiento, textura de piel real.`,
    `Sin texto, sin letras, sin marcas de agua, sin manos deformes.`,
  ]
    .filter(Boolean)
    .join(' ');
}

function makeVideoPoster(mp4Path: string, posterPath: string): boolean {
  try {
    const result = spawnSync(
      'ffmpeg',
      ['-y', '-ss', '0.2', '-i', mp4Path, '-frames:v', '1', '-q:v', '3', posterPath],
      { timeout: 25_000, stdio: 'ignore' }
    );
    return result.status === 0 && fs.existsSync(posterPath) && fs.statSync(posterPath).size > 0;
  } catch (err) {
    console.warn('[video] no se pudo generar la miniatura:', err instanceof Error ? err.message : String(err));
    return false;
  }
}

async function generateLocalSlideshowItem(params: {
  personajeId: string;
  personajeNombre?: string;
  prompt: string;
  imageBase64?: string;
  seconds?: number;
  etiqueta?: string;
  mensajeId?: string;
}): Promise<GaleriaItem> {
  const startedAt = Date.now();
  let imageBase64 =
    params.imageBase64 && /^data:image\//i.test(params.imageBase64)
      ? params.imageBase64
      : '';
  if (!imageBase64) {
    const localImg = await generateImageWithFallback({
      prompt: params.prompt,
      negativePrompt: DEFAULT_ADULT_NEGATIVE_PROMPT,
      width: 512,
      height: 640,
      steps: 4,
      seed: gallerySeedFor(params.personajeId),
      forceLocal: true,
    });
    imageBase64 = `data:${localImg.mime};base64,${localImg.buffer.toString('base64')}`;
  }
  const seconds = Math.max(3, Math.min(10, Number(params.seconds) || 5));
  const vidRes = await fetch(`${LOCAL_MEDIA_BASE}/api/video/slideshow`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      image_base64: imageBase64,
      seconds,
      zoom: 1.15,
      prompt: params.prompt,
      width: 480,
      height: 832,
    }),
    signal: AbortSignal.timeout(120_000),
  });
  const vidJson: any = await vidRes.json().catch(() => null);
  if (!vidRes.ok || !vidJson?.ok || !vidJson?.url) {
    throw new Error(
      (vidJson && (vidJson.error || vidJson.detail)) ||
        `El motor local de video falló (HTTP ${vidRes.status}).`
    );
  }
  const sourceName = path.basename(String(vidJson.filename || vidJson.url));
  const sourcePath = path.resolve(VIDEOS_DIR, sourceName);
  if (!sourcePath.startsWith(VIDEOS_DIR + path.sep) || !fs.existsSync(sourcePath)) {
    throw new Error('El video local generado no se encontró en disco.');
  }
  const buffer = fs.readFileSync(sourcePath);
  const slug = safePersonajeSlug(params.personajeId);
  const dir = path.resolve(MEDIA_DIR, slug);
  fs.mkdirSync(dir, { recursive: true });
  const id = `vid_${slug}_${Date.now().toString(36)}`;
  const filename = `${id}.mp4`;
  const target = path.resolve(dir, filename);
  fs.writeFileSync(target, buffer);
  let poster: string | undefined;
  let posterUrl: string | undefined;
  const posterName = `${id}.jpg`;
  const posterPath = path.resolve(dir, posterName);
  if (makeVideoPoster(target, posterPath)) {
    poster = path.relative(DATA_DIR, posterPath);
    posterUrl = `/api/galeria/file/${encodeURIComponent(slug)}/${encodeURIComponent(posterName)}`;
  }
  const item: GaleriaItem = {
    id,
    personajeId: params.personajeId,
    mensajeId: params.mensajeId,
    prompt: params.prompt,
    archivo: path.relative(DATA_DIR, target),
    url: `/api/galeria/file/${encodeURIComponent(slug)}/${encodeURIComponent(filename)}`,
    width: 480,
    height: 832,
    modelo: 'ffmpeg-zoompan',
    motor: 'local-slideshow',
    tipo: 'video',
    poster,
    posterUrl,
    durationSec: seconds,
    fps: 25,
    trigger: 'explicit',
    etiqueta: params.etiqueta || 'video',
    createdAt: new Date().toISOString(),
  };
  registerGaleriaItem(item);
  console.log(
    `[video] ${params.personajeId} -> ${filename} motor=local-slideshow (${Date.now() - startedAt}ms)`
  );
  return item;
}

async function runVideoJob(job: ColabVideoJob): Promise<GaleriaItem> {
  const startedAt = Date.now();
  let result: Awaited<ReturnType<typeof colabGenerateVideo>>;
  try {
    result = await colabGenerateVideo({
      prompt: job.prompt,
      negativePrompt: job.negativePrompt,
      frames: COLAB_VIDEO_FRAMES,
      fps: COLAB_VIDEO_FPS,
      width: 480,
      height: 832,
      image: job.image,
      strength: job.strength,
      timeoutMs: 300_000,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(`[video] Colab falló (${msg}); uso fallback local slideshow.`);
    invalidateColabHealth();
    return generateLocalSlideshowItem({
      personajeId: job.personajeId,
      personajeNombre: job.personajeNombre,
      prompt: job.prompt,
      imageBase64: job.image,
      seconds: COLAB_VIDEO_FRAMES / COLAB_VIDEO_FPS,
      etiqueta: job.requestEtiqueta,
      mensajeId: job.mensajeId,
    });
  }
  const slug = safePersonajeSlug(job.personajeId);
  const dir = path.resolve(MEDIA_DIR, slug);
  fs.mkdirSync(dir, { recursive: true });
  const id = `vid_${slug}_${Date.now().toString(36)}`;
  const ext = result.mime.includes('webm') ? '.webm' : result.mime.includes('quicktime') ? '.mov' : '.mp4';
  const filename = `${id}${ext}`;
  const target = path.resolve(dir, filename);
  fs.writeFileSync(target, result.buffer);

  let poster: string | undefined;
  let posterUrl: string | undefined;
  if (ext === '.mp4') {
    const posterName = `${id}.jpg`;
    const posterPath = path.resolve(dir, posterName);
    if (makeVideoPoster(target, posterPath)) {
      poster = path.relative(DATA_DIR, posterPath);
      posterUrl = `/api/galeria/file/${encodeURIComponent(slug)}/${encodeURIComponent(posterName)}`;
    }
  }

  const item: GaleriaItem = {
    id,
    personajeId: job.personajeId,
    mensajeId: job.mensajeId,
    prompt: job.prompt,
    archivo: path.relative(DATA_DIR, target),
    url: `/api/galeria/file/${encodeURIComponent(slug)}/${encodeURIComponent(filename)}`,
    width: 480,
    height: 832,
    modelo: 'colab-gpu',
    motor: 'colab',
    tipo: 'video',
    poster,
    posterUrl,
    durationSec: Number((COLAB_VIDEO_FRAMES / COLAB_VIDEO_FPS).toFixed(2)),
    fps: COLAB_VIDEO_FPS,
    frames: COLAB_VIDEO_FRAMES,
    trigger: 'explicit',
    etiqueta: job.requestEtiqueta || 'video',
    createdAt: new Date().toISOString(),
  } as GaleriaItem;
  registerGaleriaItem(item);
  console.log(
    `[video] ${job.personajeId} -> ${filename} motor=colab (${Date.now() - startedAt}ms, ` +
      `${(result.buffer.length / 1024).toFixed(0)} KB)`
  );
  return item;
}

async function pumpColabVideoQueue(): Promise<void> {
  if (colabVideoWorkerRunning) return;
  colabVideoWorkerRunning = true;
  try {
    while (colabVideoQueue.length > 0) {
      const id = colabVideoQueue.shift()!;
      const job = colabVideoJobs.get(id);
      if (!job || job.status !== 'queued') continue;
      job.status = 'generating';
      job.startedAt = Date.now();
      try {
        job.item = await runVideoJob(job);
        job.status = 'done';
      } catch (err) {
        job.status = 'error';
        job.error = err instanceof Error ? err.message : String(err);
        console.error('[video] job failed:', job.error);
        invalidateColabHealth();
      } finally {
        job.finishedAt = Date.now();
        setTimeout(() => colabVideoJobs.delete(id), 15 * 60 * 1000);
      }
    }
  } finally {
    colabVideoWorkerRunning = false;
  }
}

function publicVideoJob(job: ColabVideoJob): Record<string, unknown> {
  // Mismo vocabulario que MediaJobState para reutilizar el polling del cliente.
  const status =
    job.status === 'queued'
      ? 'pending'
      : job.status === 'generating'
        ? 'processing'
        : job.status;
  return {
    id: job.id,
    status,
    kind: 'video',
    personajeId: job.personajeId,
    url: job.item?.url || null,
    mediaId: job.item?.id || null,
    poster: job.item?.posterUrl || null,
    caption: job.item ? 'Video recién grabado para vos.' : null,
    durationSec: job.item?.durationSec || COLAB_VIDEO_FRAMES / COLAB_VIDEO_FPS,
    frames: COLAB_VIDEO_FRAMES,
    fps: COLAB_VIDEO_FPS,
    mime: 'video/mp4',
    motor: 'colab',
    item: job.item || null,
    error: job.error || null,
    elapsedMs: (job.finishedAt || Date.now()) - (job.startedAt || job.createdAt),
  };
}

/* ---------------------------------------------------------------------------
   Video en vivo por personaje (sesiones en memoria + segmentos MP4 cortos
   generados en cadena con la GPU del Colab y fallback a slideshow local).
--------------------------------------------------------------------------- */

export interface LiveVideoSegment {
  n: number;
  url: string;
  poster?: string | null;
  durationSec: number;
  frames: number;
  fps: number;
  motor: string;
  createdAt: number;
  /** Ruta absoluta en disco; nunca se expone en la API. */
  filePath: string;
}

export interface LiveVideoSession {
  id: string;
  personajeId: string;
  personajeNombre: string;
  status: 'starting' | 'live' | 'stopped' | 'error';
  createdAt: number;
  startedAt?: number;
  stoppedAt?: number;
  error?: string;
  lastError?: string;
  adultMode: boolean;
  adultPreset?: AdultPreset | null;
  character: CharacterCard;
  scene: SceneState;
  style: string;
  promptBase: string;
  negativePrompt?: string;
  image?: string;
  strength: number;
  segments: LiveVideoSegment[];
  nextN: number;
  ackIndex: number;
  consecutiveErrors: number;
}

const liveVideoSessions = new Map<string, LiveVideoSession>();

function publicLiveSegment(seg: LiveVideoSegment): Record<string, unknown> {
  return {
    n: seg.n,
    url: seg.url,
    poster: seg.poster || null,
    durationSec: seg.durationSec,
    frames: seg.frames,
    fps: seg.fps,
    motor: seg.motor,
  };
}

function publicLiveSession(session: LiveVideoSession): Record<string, unknown> {
  const maxIdx = Math.max(0, session.segments.length - 1);
  const ack = Math.min(Math.max(0, session.ackIndex), maxIdx);
  const current = session.segments[ack] || null;
  const next = session.segments[ack + 1] || null;
  const elapsedMs = session.startedAt
    ? (session.stoppedAt || Date.now()) - session.startedAt
    : 0;
  return {
    ok: session.status !== 'error' || session.segments.length > 0,
    id: session.id,
    status: session.status,
    personajeId: session.personajeId,
    personajeNombre: session.personajeNombre,
    adultMode: session.adultMode,
    createdAt: session.createdAt,
    startedAt: session.startedAt || null,
    elapsedSec: Math.max(0, Math.floor(elapsedMs / 1000)),
    segmentCount: session.segments.length,
    current: current ? publicLiveSegment(current) : null,
    next: next ? publicLiveSegment(next) : null,
    segments: session.segments.slice(-8).map(publicLiveSegment),
    error: session.error || session.lastError || null,
  };
}

/* ---------------------------------------------------------------------------
   Sugerencias rápidas (POST /api/suggest) — fallback estático por escena
--------------------------------------------------------------------------- */

const SUGGEST_FALLBACKS: Array<{
  id: string;
  test: RegExp;
  items: Array<{ text: string; kind: 'text' | 'photo' }>;
}> = [
  {
    id: 'tension',
    test: /enojad|celos|no me hables|dejame|furios|pelea|bronca|mala onda/i,
    items: [
      { text: 'No me hables así, por favor.', kind: 'text' },
      { text: '¿Qué te pasa conmigo ahora?', kind: 'text' },
      { text: 'Mandame una foto y te lo digo.', kind: 'photo' },
    ],
  },
  {
    id: 'romantica',
    test: /te quiero|beso|cama|cerca|abraz|desnud|intim|excitad|caliente/i,
    items: [
      { text: 'Ven acá, no te alejes.', kind: 'text' },
      { text: 'Me estás calentando.', kind: 'text' },
      { text: 'Mandame una foto tuya.', kind: 'photo' },
    ],
  },
  {
    id: 'juguetona',
    test: /broma|risa|provoc|eso es todo|juguet|picar|sonris|burla/i,
    items: [
      { text: '¿Eso es todo lo que tenés?', kind: 'text' },
      { text: 'Te estás poniendo colorado.', kind: 'text' },
      { text: 'Mostrame qué tenés puesto.', kind: 'photo' },
    ],
  },
  {
    id: 'triste',
    test: /lloro|miedo|sola|cansad|triste|mal dia|angust|preocup/i,
    items: [
      { text: 'Quedate conmigo un rato.', kind: 'text' },
      { text: 'Contame qué te pasa.', kind: 'text' },
      { text: 'Mandame una foto para saber que estás bien.', kind: 'photo' },
    ],
  },
  {
    id: 'cotidiana',
    test: /.*/i,
    items: [
      { text: '¿Qué hacés ahora?', kind: 'text' },
      { text: '¿Comiste algo hoy?', kind: 'text' },
      { text: 'Mandame una foto de dónde estás.', kind: 'photo' },
    ],
  },
];

function normalizeSuggestionText(raw: string): string {
  return raw
    .replace(/^\s*(?:\d+[\.\)\-:]\s*)/, '')
    .replace(/^[-*•]\s*/, '')
    .replace(/^["“”'«»]+|["“”'«»]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildFallbackSuggestions(lastMessage: string): Array<{
  text: string;
  kind: 'text' | 'photo';
}> {
  const found = SUGGEST_FALLBACKS.find((f) => f.test.test(lastMessage || ''));
  return (found || SUGGEST_FALLBACKS[SUGGEST_FALLBACKS.length - 1]).items.slice(0, 3);
}

function pickPhotoSuggestion(lastMessage: string): string {
  const norm = (lastMessage || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
  if (/cama|ducha|bano|habitacion|hotel/.test(norm)) return "Mandame una foto desde ahí.";
  if (/bar|calle|afuera|noche/.test(norm)) return "Mandame una foto de dónde estás.";
  const options = [
    "Mandame una foto, quiero verte.",
    "Mandame una selfie ahora.",
    "Quiero ver una foto tuya.",
    "Mostrame cómo estás vestida.",
  ];
  let hash = 0;
  for (let i = 0; i < norm.length; i += 1) hash = (hash + norm.charCodeAt(i)) % options.length;
  return options[hash];
}

function finalizeSuggestions(
  candidates: string[],
  count: number,
  lastMessage = ""
): Array<{ text: string; kind: 'text' | 'photo' }> {
  const clean: string[] = [];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    const text = normalizeSuggestionText(candidate);
    if (!text) continue;
    if (text.split(/\s+/).length < 2) continue;
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    clean.push(text.slice(0, 90));
    if (clean.length >= count) break;
  }
  const fallback = buildFallbackSuggestions('');
  const refill = [
    ...fallback.map((it) => it.text),
    'Contame algo más de vos.',
    '¿Querés que te cuente algo?',
    'Mandame una foto ahora.',
  ];
  for (const candidate of refill) {
    if (clean.length >= count) break;
    if (seen.has(candidate.toLowerCase())) continue;
    seen.add(candidate.toLowerCase());
    clean.push(candidate);
  }

  const textItems = clean
    .filter((text) => !parsePhotoRequest(text).isPhotoRequest)
    .slice(0, Math.max(1, count - 1))
    .map((text) => ({ text, kind: 'text' as const }));
  const photoItem = {
    text: pickPhotoSuggestion(lastMessage),
    kind: 'photo' as const,
  };
  const items = [...textItems, photoItem].slice(0, Math.max(2, count));
  return items.slice(0, count);
}


/* ---------------------------------------------------------------------------
   Registro de servicios Kaggle (puente SD / generador / completador).
   Los notebooks anuncian su tunel con POST /api/kaggle/register.
--------------------------------------------------------------------------- */

type KaggleServiceName = 'sd' | 'generator' | 'completer';

interface KaggleServiceRecord {
  service: KaggleServiceName;
  url: string;
  models: string[];
  updatedAt: string;
}

const KAGGLE_SERVICE_NAMES: KaggleServiceName[] = ['sd', 'generator', 'completer'];

function isKaggleServiceName(value: unknown): value is KaggleServiceName {
  return (
    typeof value === 'string' &&
    (KAGGLE_SERVICE_NAMES as string[]).includes(value)
  );
}

function readKaggleServices(): Record<string, KaggleServiceRecord> {
  try {
    if (!fs.existsSync(KAGGLE_SERVICES_FILE)) return {};
    const parsed = JSON.parse(fs.readFileSync(KAGGLE_SERVICES_FILE, 'utf-8')) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, KaggleServiceRecord> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!isKaggleServiceName(key)) continue;
      if (!value || typeof value !== 'object') continue;
      const rec = value as Partial<KaggleServiceRecord>;
      if (typeof rec.url !== 'string' || !rec.url.trim()) continue;
      out[key] = {
        service: key,
        url: rec.url.trim(),
        models: Array.isArray(rec.models)
          ? rec.models.filter((m): m is string => typeof m === 'string').slice(0, 50)
          : [],
        updatedAt:
          typeof rec.updatedAt === 'string' ? rec.updatedAt : new Date(0).toISOString(),
      };
    }
    return out;
  } catch {
    return {};
  }
}

function writeKaggleServices(data: Record<string, KaggleServiceRecord>): void {
  ensureDataDirs();
  const tmp = `${KAGGLE_SERVICES_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf-8');
  fs.renameSync(tmp, KAGGLE_SERVICES_FILE);
}

/** URL registrada para un servicio, o cadena vacia si no hay registro valido. */
function getRegisteredKaggleUrl(service: KaggleServiceName): string {
  const rec = readKaggleServices()[service];
  return rec && rec.url ? rec.url : '';
}

/**
 * Valida x-bridge-key contra BRIDGE_API_KEY.
 * Si BRIDGE_API_KEY no esta seteada, el endpoint queda abierto (documentado).
 */
function bridgeKeyAllowed(req: Request, res: Response): boolean {
  const expected = (process.env.BRIDGE_API_KEY || '').trim();
  if (!expected) return true;
  const provided = (req.header('x-bridge-key') || '').trim();
  if (provided === expected) return true;
  res.status(401).json({
    error:
      'Clave de puente invalida o ausente. Enviá la cabecera x-bridge-key con el valor de BRIDGE_API_KEY.',
  });
  return false;
}

function sanitizeAvatarFilename(raw: string): string {
  const extMatch = path.basename(raw.trim()).match(/\.(png|jpe?g|webp|gif)$/i);
  const ext = extMatch ? extMatch[0].toLowerCase().replace('jpeg', 'jpg') : '.png';
  const base = path.basename(raw.trim()).replace(/\.(png|jpe?g|webp|gif)$/i, '');
  const clean = base.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  return `${clean || 'avatar'}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}${ext}`;
}

function sanitizeWavFilename(raw: string): string {
  const base = path.basename(raw.trim()).replace(/\.wav$/i, '');
  const clean = base.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  return `${clean || 'voz'}.wav`;
}

// Resuelve el archivo .wav en disco tolerando mayusculas y el nombre ya
// normalizado. Un .wav copiado por SCP como "Karo.wav" antes quedaba
// inaccesible porque la ruta lo pasaba a minusculas.
function resolveWavPath(rawName: string): string | null {
  const requested = path.basename((rawName || '').trim());
  if (!requested) return null;
  ensureDataDirs();

  const exact = path.join(VOICES_DIR, requested);
  if (fs.existsSync(exact)) return exact;

  const sanitized = path.join(VOICES_DIR, sanitizeWavFilename(requested));
  if (fs.existsSync(sanitized)) return sanitized;

  const wanted = requested.toLowerCase();
  const wantedNoExt = wanted.replace(/\.wav$/, '');
  for (const entry of fs.readdirSync(VOICES_DIR, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const name = entry.name.toLowerCase();
    if (name === wanted || name.replace(/\.wav$/, '') === wantedNoExt) {
      return path.join(VOICES_DIR, entry.name);
    }
  }
  return null;
}

function listWavVoices(): Array<{
  filename: string;
  sizeBytes: number;
  updatedAt: string;
  url: string;
}> {
  ensureDataDirs();
  const files = fs.readdirSync(VOICES_DIR, { withFileTypes: true });
  return files
    .filter((f) => f.isFile() && f.name.toLowerCase().endsWith('.wav'))
    .map((f) => {
      const full = path.join(VOICES_DIR, f.name);
      const stat = fs.statSync(full);
      return {
        filename: f.name,
        sizeBytes: stat.size,
        updatedAt: stat.mtime.toISOString(),
        url: `/api/wav-voices/file/${encodeURIComponent(f.name)}`,
      };
    })
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

function normalizeHttpUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const lower = trimmed.toLowerCase();
  if (
    lower === 'chatterbox' ||
    lower === 'elevenlabs' ||
    lower === 'piper' ||
    lower === 'xtts'
  ) {
    return trimmed;
  }
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^[a-z0-9.-]+(:\d+)?(\/.*)?$/i.test(trimmed)) {
    return `http://${trimmed}`;
  }
  return trimmed;
}

function isBrokenAiStudioPreviewUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (
      parsed.hostname.startsWith('ais-pre-') &&
      parsed.hostname.endsWith('.run.app')
    );
  } catch {
    return false;
  }
}

function getElevenLabsApiKey(): string {
  const cleaned = (process.env.ELEVENLABS_API_KEY || '')
    .trim()
    .replace(/^['"]|['"]$/g, '')
    .replace(/^Bearer\s+/i, '')
    .trim();
  if (!cleaned || cleaned === 'TU_CLAVE_SK_REAL' || cleaned === 'TU_ELEVENLABS_API_KEY') {
    return '';
  }
  return cleaned;
}

function getOpenRouterApiKey(): string {
  const raw =
    process.env.OPENROUTER_API_KEY ||
    process.env.OPENROUTER_KEY ||
    process.env.OPEN_ROUTER_API_KEY ||
    '';
  const cleaned = raw
    .trim()
    .replace(/^['"]|['"]$/g, '')
    .replace(/^Bearer\s+/i, '')
    .trim();
  if (
    !cleaned ||
    cleaned === 'MY_OPENROUTER_API_KEY' ||
    cleaned === 'TU_OPENROUTER_API_KEY'
  ) {
    return '';
  }
  return cleaned;
}

function isOpenRouterUrl(parsed: URL): boolean {
  const host = parsed.hostname.toLowerCase();
  return host === 'openrouter.ai' || host.endsWith('.openrouter.ai');
}

function safeIsOpenRouterUrl(rawUrl: string): boolean {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return false;
  if (trimmed.toLowerCase() === 'openrouter') return true;
  try {
    const parsed = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`);
    return isOpenRouterUrl(parsed);
  } catch {
    return trimmed.toLowerCase().includes('openrouter.ai');
  }
}

function isTunnelHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return (
    h.endsWith('.trycloudflare.com') ||
    h.endsWith('.ngrok-free.app') ||
    h.endsWith('.ngrok.io') ||
    h.endsWith('.ngrok.app') ||
    h.endsWith('.loca.lt') ||
    h.endsWith('.serveo.net') ||
    h.endsWith('.gradio.live')
  );
}

function buildTunnelHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    'ngrok-skip-browser-warning': 'true',
    'Bypass-Tunnel-Reminder': 'true',
    ...extra,
  };
}

const DEFAULT_RENDER_TTS_URL = 'https://tts-delivery.onrender.com/v1/audio/speech';

/**
 * Deriva la raíz del servicio de render/TTS a partir de una URL que puede venir
 * como base, /v1/audio/speech, /api/tts, /tts, /synthesize o /api/voices.
 * El servicio real expone /api/health, /api/voices y /v1/audio/speech sobre la raíz.
 */
function ttsServerRoot(rawUrl: string): string {
  return normalizeHttpUrl(rawUrl)
    .replace(/\/+$/, '')
    .replace(/\/(v1\/audio\/speech|api\/tts|api\/voices|tts|synthesize)$/i, '');
}

function getConfiguredChatterboxUrl(): string {
  const explicit = normalizeHttpUrl(process.env.CHATTERBOX_URL || '');
  if (explicit && !isBrokenAiStudioPreviewUrl(explicit)) return explicit;
  const rawLegacy = (process.env.TTS_ENDPOINT_URL || '').trim();
  const legacy = normalizeHttpUrl(rawLegacy);
  if (
    (legacy.startsWith('http://') || legacy.startsWith('https://')) &&
    !isBrokenAiStudioPreviewUrl(legacy)
  ) {
    return legacy;
  }
  const lowerLegacy = rawLegacy.toLowerCase();
  if (
    lowerLegacy === 'elevenlabs' ||
    lowerLegacy === 'local' ||
    lowerLegacy === 'piper' ||
    lowerLegacy === 'xtts'
  ) {
    return '';
  }
  return DEFAULT_RENDER_TTS_URL;
}

function getDefaultTtsEngine(): 'chatterbox' | 'elevenlabs' | 'custom' {
  const raw = (process.env.TTS_ENDPOINT_URL || '').trim().toLowerCase();
  if (raw === 'elevenlabs') return 'elevenlabs';
  if (
    process.env.CHATTERBOX_URL?.trim() ||
    raw.startsWith('http://') ||
    raw.startsWith('https://') ||
    raw === 'chatterbox' ||
    raw === 'piper' ||
    raw === 'xtts'
  ) {
    return 'chatterbox';
  }
  if (getElevenLabsApiKey()) return 'elevenlabs';
  return 'chatterbox'; // Piper / XTTS local o endpoint HTTP configurado
}

function resolveVoiceWavAsset(voiceWavFile?: string): {
  wavBuffer: Buffer | null;
  wavName: string;
  mtimeMs: number;
} {
  if (!voiceWavFile?.trim()) {
    return { wavBuffer: null, wavName: '', mtimeMs: 0 };
  }
  const resolved = resolveWavPath(voiceWavFile);
  if (resolved) {
    const stat = fs.statSync(resolved);
    return {
      wavBuffer: fs.readFileSync(resolved),
      wavName: path.basename(resolved),
      mtimeMs: Math.round(stat.mtimeMs),
    };
  }
  return { wavBuffer: null, wavName: '', mtimeMs: 0 };
}

interface ElevenLabsVoiceItem {
  voice_id: string;
  name: string;
  category: string;
  labels?: Record<string, string>;
}

let elevenLabsVoicesCache: {
  key: string;
  expiresAt: number;
  voices: ElevenLabsVoiceItem[];
} | null = null;

async function fetchElevenLabsVoices(
  apiKey: string,
  forceRefresh = false
): Promise<ElevenLabsVoiceItem[]> {
  if (
    !forceRefresh &&
    elevenLabsVoicesCache &&
    elevenLabsVoicesCache.key === apiKey &&
    elevenLabsVoicesCache.expiresAt > Date.now()
  ) {
    return elevenLabsVoicesCache.voices;
  }

  const res = await fetch('https://api.elevenlabs.io/v1/voices', {
    headers: {
      'xi-api-key': apiKey,
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(12000),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(
      `ElevenLabs devolvió HTTP ${res.status}${errText ? `: ${errText.slice(0, 240)}` : ''}`
    );
  }

  const data = (await res.json()) as { voices?: ElevenLabsVoiceItem[] };
  const priority = (cat: string): number => {
    const c = (cat || '').toLowerCase();
    if (c === 'cloned' || c === 'professional') return 0;
    if (c === 'generated') return 1;
    return 2;
  };
  const voices = (Array.isArray(data.voices) ? data.voices : [])
    .map((v) => ({
      voice_id: v.voice_id,
      name: v.name,
      category: v.category || 'premade',
      labels: v.labels,
    }))
    .sort((a, b) => priority(a.category) - priority(b.category));

  elevenLabsVoicesCache = {
    key: apiKey,
    expiresAt: Date.now() + 60_000,
    voices,
  };
  return voices;
}

const NON_ELEVENLABS_VOICE_IDS = new Set([
  'camila-ar',
  'valentina-ar',
  'lucia-ar',
  'sofia-ar',
  'julieta-misiones-ar',
  'kore',
  'zephyr',
  'puck',
  'charon',
  'fenrir',
]);

function isElevenLabsVoiceId(raw: string): boolean {
  const trimmed = raw.trim();
  if (/^(clone|sample|clip)-/i.test(trimmed)) return false;
  return (
    /^[A-Za-z0-9]{15,36}$/.test(trimmed) &&
    !NON_ELEVENLABS_VOICE_IDS.has(trimmed.toLowerCase())
  );
}

const CUSTOM_ELEVENLABS_VOICES: ElevenLabsVoiceItem[] = [
  {
    voice_id: 'IJwM6jaXXaJ834MtUle6',
    name: 'Cami',
    category: 'cloned',
  },
];

const CUSTOM_ELEVENLABS_ALIASES: Record<string, string> = {
  cami: 'IJwM6jaXXaJ834MtUle6',
};

const renderClonedVoiceCache = new Map<string, string>();

async function synthesizeElevenLabsSpeech(params: {
  text: string;
  voice: string;
  exaggeration?: number;
  cfgWeight?: number;
}): Promise<{ audioBuffer: Buffer; contentType: string; voiceUsed: string }> {
  const apiKey = getElevenLabsApiKey();
  if (!apiKey) {
    throw new Error(
      'Falta ELEVENLABS_API_KEY en el archivo .env del servidor.'
    );
  }

  const requested = params.voice.trim();
  const requestedLower = requested.toLowerCase();
  const aliasVoiceId = CUSTOM_ELEVENLABS_ALIASES[requestedLower] || '';
  const looksLikeVoiceId = isElevenLabsVoiceId(requested);

  let matched: ElevenLabsVoiceItem | undefined = CUSTOM_ELEVENLABS_VOICES.find(
    (v) => v.voice_id === (aliasVoiceId || requested)
  );
  let resolvedVoiceId =
    aliasVoiceId ||
    (looksLikeVoiceId ? requested : process.env.ELEVENLABS_VOICE_ID?.trim() || '');

  if (!resolvedVoiceId) {
    let voices: ElevenLabsVoiceItem[] = [];
    try {
      voices = await fetchElevenLabsVoices(apiKey);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('voices_read')) {
        throw new Error(
          'Tu clave de ElevenLabs no tiene permiso voices_read para listar voces. Pega el voice_id de tu voz clonada en Personajes y Voz (o en ELEVENLABS_VOICE_ID en .env).'
        );
      }
      throw err;
    }

    matched =
      voices.find(
        (v) =>
          v.voice_id === requested ||
          v.name.trim().toLowerCase() === requestedLower
      ) ||
      voices.find((v) =>
        ['cloned', 'professional', 'generated'].includes(
          v.category.toLowerCase()
        )
      ) ||
      voices[0];
    resolvedVoiceId = matched?.voice_id || '';
  }

  if (!resolvedVoiceId) {
    throw new Error(
      'Tu cuenta de ElevenLabs no devolvió ninguna voz disponible. Pega un voice_id en el personaje.'
    );
  }

  const stability =
    typeof params.cfgWeight === 'number'
      ? Math.min(0.9, Math.max(0.2, 1.0 - params.cfgWeight * 0.45))
      : 0.45;
  const similarityBoost =
    typeof params.cfgWeight === 'number'
      ? Math.min(0.95, Math.max(0.5, 0.5 + params.cfgWeight * 0.45))
      : 0.82;
  const style =
    typeof params.exaggeration === 'number'
      ? Math.min(1.0, Math.max(0.0, params.exaggeration * 0.7))
      : 0.3;

  const primaryModelId =
    process.env.ELEVENLABS_MODEL_ID?.trim() || 'eleven_multilingual_v2';
  const candidateModels =
    primaryModelId === 'eleven_multilingual_v2'
      ? ['eleven_multilingual_v2']
      : [primaryModelId, 'eleven_multilingual_v2'];

  let ttsRes: globalThis.Response | null = null;
  let lastErrText = '';
  for (const modelId of candidateModels) {
    const voiceSettings: Record<string, unknown> = {
      stability,
      similarity_boost: similarityBoost,
      style,
    };
    if (modelId !== 'eleven_v3') {
      voiceSettings.use_speaker_boost = true;
    }

    ttsRes = await fetch(
      `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(resolvedVoiceId)}?output_format=mp3_44100_128`,
      {
        method: 'POST',
        headers: {
          'xi-api-key': apiKey,
          'Content-Type': 'application/json',
          Accept: 'audio/mpeg',
        },
        body: JSON.stringify({
          text: params.text,
          model_id: modelId,
          voice_settings: voiceSettings,
        }),
        signal: AbortSignal.timeout(45000),
      }
    );

    if (ttsRes.ok) break;
    lastErrText = await ttsRes.text().catch(() => '');
    if (![400, 404, 422].includes(ttsRes.status)) {
      break;
    }
  }

  if (!ttsRes || !ttsRes.ok) {
    throw new Error(
      `ElevenLabs devolvió HTTP ${ttsRes?.status || 502}${lastErrText ? `: ${lastErrText.slice(0, 260)}` : ''}`
    );
  }

  const audioBuffer = Buffer.from(await ttsRes.arrayBuffer());
  const contentType = ttsRes.headers.get('content-type') || 'audio/mpeg';
  return {
    audioBuffer,
    contentType: contentType.includes('audio') ? contentType : 'audio/mpeg',
    voiceUsed: matched ? `${matched.name} (${resolvedVoiceId})` : resolvedVoiceId,
  };
}

async function synthesizeChatterboxSpeech(params: {
  endpointUrl: string;
  text: string;
  voice: string;
  voiceWavFile?: string;
  exaggeration?: number;
  cfgWeight?: number;
  speed?: number;
}): Promise<{ audioBuffer: Buffer; contentType: string; wavUsed: string }> {
  const trustedEnv = getConfiguredChatterboxUrl();
  const normalizedInput = normalizeHttpUrl(params.endpointUrl);
  if (isBrokenAiStudioPreviewUrl(normalizedInput)) {
    throw new Error(
      'La URL actual apunta a un preview privado de AI Studio (ais-pre-...). Cambia la URL por tu servidor Chatterbox real (ej. http://127.0.0.1:8004 o Render).'
    );
  }
  const validated = await validateExternalUrl(normalizedInput, trustedEnv);
  const baseStr = validated.toString().replace(/\/+$/, '');

  const { wavBuffer, wavName, mtimeMs } = resolveVoiceWavAsset(params.voiceWavFile);

  const ttsApiKey = process.env.TTS_API_KEY?.trim() || '';
  const authHeaders: Record<string, string> = {};
  if (ttsApiKey) {
    authHeaders.Authorization = `Bearer ${ttsApiKey}`;
    authHeaders['x-api-key'] = ttsApiKey;
  }

  const exaggeration =
    typeof params.exaggeration === 'number'
      ? Math.min(1.5, Math.max(0.1, params.exaggeration))
      : 0.5;
  const cfgWeight =
    typeof params.cfgWeight === 'number'
      ? Math.min(1.0, Math.max(0.1, params.cfgWeight))
      : 0.5;
  const speed =
    typeof params.speed === 'number'
      ? Math.min(1.5, Math.max(0.6, params.speed))
      : 1.0;

  const isOpenAiSpeechPath = baseStr.endsWith('/v1/audio/speech');
  const isExplicitTtsPath =
    baseStr.endsWith('/tts') ||
    baseStr.endsWith('/api/tts') ||
    baseStr.endsWith('/synthesize');
  const serverRoot = ttsServerRoot(baseStr);

  // Native support for Chatterbox TTS Server v2.x (devnen/Chatterbox-TTS-Server)
  let detectedChatterboxV2 = false;
  try {
    const refRes = await fetch(`${serverRoot}/get_reference_files`, {
      headers: authHeaders,
      signal: AbortSignal.timeout(7000),
    });
    const refCt = refRes.headers.get('content-type') || '';
    const parsedRefs =
      refRes.ok && refCt.includes('json')
        ? await refRes.json().catch(() => null)
        : null;
    if (Array.isArray(parsedRefs)) {
      detectedChatterboxV2 = true;
      const refList = parsedRefs as string[];
      let chosenRef = '';

      if (wavBuffer && wavName) {
        const existingMatch = refList.find(
          (f) => f.toLowerCase() === wavName.toLowerCase()
        );
        if (existingMatch) {
          chosenRef = existingMatch;
        } else {
          const uploadForm = new FormData();
          const arrayBuf = wavBuffer.buffer.slice(
            wavBuffer.byteOffset,
            wavBuffer.byteOffset + wavBuffer.byteLength
          ) as ArrayBuffer;
          uploadForm.append(
            'files',
            new Blob([arrayBuf], { type: 'audio/wav' }),
            wavName
          );
          const upRes = await fetch(`${serverRoot}/upload_reference`, {
            method: 'POST',
            headers: authHeaders,
            body: uploadForm,
            signal: AbortSignal.timeout(30000),
          });
          if (upRes.ok) {
            chosenRef = wavName;
          }
        }
      } else if (params.voice) {
        const directRef = refList.find(
          (f) =>
            f.toLowerCase() === params.voice.toLowerCase() ||
            f.toLowerCase() === `${params.voice.toLowerCase()}.wav`
        );
        if (directRef) chosenRef = directRef;
      }

      const ttsPayload: Record<string, unknown> = {
        text: params.text,
        output_format: 'wav',
        exaggeration,
        cfg_weight: cfgWeight,
        speed_factor: speed,
        language: 'es',
        split_text: true,
        chunk_size: 220,
      };

      if (chosenRef) {
        ttsPayload.voice_mode = 'clone';
        ttsPayload.reference_audio_filename = chosenRef;
      } else {
        const predRes = await fetch(`${serverRoot}/get_predefined_voices`, {
          headers: authHeaders,
          signal: AbortSignal.timeout(7000),
        }).catch(() => null);
        const predList = predRes?.ok
          ? ((await predRes.json().catch(() => [])) as Array<{
              display_name?: string;
              filename?: string;
            }>)
          : [];

        // Piper/adaptadores exponen alias de personaje (p.ej. "karo-ar") en
        // /api/voices. Los resolvemos al id fisico antes de matchear, si no
        // cualquier alias cae en la primera voz (daniela) en silencio.
        let effectiveVoice = params.voice;
        try {
          const aliasRes = await fetch(`${serverRoot}/api/voices`, {
            headers: authHeaders,
            signal: AbortSignal.timeout(4000),
          }).catch(() => null);
          if (aliasRes?.ok) {
            const aliasData = (await aliasRes.json().catch(() => null)) as {
              voices?: Array<{ id?: string; name?: string; aliases?: string[] }>;
            } | null;
            const target = params.voice.toLowerCase();
            const hit = aliasData?.voices?.find(
              (v) =>
                v.id?.toLowerCase() === target ||
                v.name?.toLowerCase() === target ||
                (Array.isArray(v.aliases) &&
                  v.aliases.some((a) => a.toLowerCase() === target))
            );
            if (hit?.id) effectiveVoice = hit.id;
          }
        } catch {
          // Si /api/voices no existe (backend Chatterbox puro), seguimos igual.
        }
        const effectiveLower = effectiveVoice.toLowerCase();

        const predMatch =
          predList.find(
            (v) =>
              v.filename?.toLowerCase() === effectiveLower ||
              v.display_name?.toLowerCase() === effectiveLower
          ) ||
          predList.find((v) =>
            /elena|olivia|abigail|gianna/i.test(v.filename || '')
          ) ||
          predList[0];

        if (predMatch?.filename) {
          ttsPayload.voice_mode = 'predefined';
          ttsPayload.predefined_voice_id = predMatch.filename;
        } else if (refList[0]) {
          ttsPayload.voice_mode = 'clone';
          ttsPayload.reference_audio_filename = refList[0];
        }
      }

      const upstream = await fetch(`${serverRoot}/tts`, {
        method: 'POST',
        headers: {
          ...authHeaders,
          'Content-Type': 'application/json',
          Accept: 'audio/wav, audio/mpeg, audio/*',
        },
        body: JSON.stringify(ttsPayload),
        signal: AbortSignal.timeout(120000),
      });

      if (!upstream.ok) {
        const errText = await upstream.text().catch(() => '');
        throw new Error(
          `Chatterbox devolvió HTTP ${upstream.status}${errText ? `: ${errText.slice(0, 300)}` : ''}`
        );
      }

      const contentType = upstream.headers.get('content-type') || 'audio/wav';
      if (contentType.includes('text/html')) {
        throw new Error(
          'La URL de Chatterbox devolvió HTML en lugar de audio.'
        );
      }

      const audioBuffer = Buffer.from(await upstream.arrayBuffer());
      return {
        audioBuffer,
        contentType: contentType.includes('audio') ? contentType : 'audio/wav',
        wavUsed:
          chosenRef ||
          (ttsPayload.predefined_voice_id as string) ||
          params.voice ||
          'chatterbox',
      };
    }
  } catch (err) {
    if (detectedChatterboxV2) {
      if (
        err instanceof Error &&
        (err.name === 'TimeoutError' || /aborted|timed out/i.test(err.message))
      ) {
        throw new Error(
          'Chatterbox tardó más de 120s en responder (procesando en CPU o frase muy larga).'
        );
      }
      throw err;
    }
  }

  // Native support for VozSur Studio / Render endpoints (e.g. https://tts-delivery.onrender.com)
  let detectedVozSur = false;
  try {
    const healthRes = await fetch(`${serverRoot}/api/health`, {
      headers: authHeaders,
      signal: AbortSignal.timeout(10000),
    });
    if (healthRes.ok) {
      const healthData = (await healthRes.json().catch(() => null)) as {
        modelTts?: string;
        elevenlabsConfigured?: boolean;
        chatterboxConfigured?: boolean;
        chatterboxBackend?: string;
      } | null;
      if (
        healthData &&
        (typeof healthData.chatterboxBackend === 'string' ||
          typeof healthData.modelTts === 'string' ||
          typeof healthData.elevenlabsConfigured === 'boolean')
      ) {
        detectedVozSur = true;
        const voicesRes = await fetch(`${serverRoot}/api/voices`, {
          headers: authHeaders,
          signal: AbortSignal.timeout(8000),
        }).catch(() => null);
        const voicesJson = voicesRes?.ok
          ? ((await voicesRes.json().catch(() => null)) as {
              voices?: Array<{
                id?: string;
                name?: string;
                sampleAudioUrl?: string;
              }>;
            } | null)
          : null;
        const voicesList = voicesJson?.voices || [];
        const targetLower = params.voice.toLowerCase();
        const matchedVoice =
          voicesList.find(
            (v) =>
              v.id?.toLowerCase() === targetLower ||
              v.name?.toLowerCase() === targetLower
          ) || voicesList[0];

        const parseVozSurClip = async (
          resp: globalThis.Response,
          voiceLabel?: string
        ): Promise<{ audioBuffer: Buffer; contentType: string; wavUsed: string }> => {
          const ct = resp.headers.get('content-type') || '';
          if (ct.includes('audio')) {
            return {
              audioBuffer: Buffer.from(await resp.arrayBuffer()),
              contentType: ct,
              wavUsed: voiceLabel || matchedVoice?.id || params.voice || 'render',
            };
          }
          const json = (await resp.json().catch(() => ({}))) as {
            error?: string;
            code?: string;
            clip?: { audioUrl?: string };
            audioUrl?: string;
            audioBase64?: string;
            audio?: string;
          };
          if (!resp.ok) {
            throw new Error(json.error || `HTTP ${resp.status}`);
          }
          const clipUrl = json.clip?.audioUrl || json.audioUrl;
          if (clipUrl) {
            const fullUrl = clipUrl.startsWith('http')
              ? clipUrl
              : `${serverRoot}${clipUrl.startsWith('/') ? '' : '/'}${clipUrl}`;
            const audioRes = await fetch(fullUrl, {
              headers: authHeaders,
              signal: AbortSignal.timeout(30000),
            });
            if (!audioRes.ok) {
              throw new Error(`No se pudo descargar audio de Render (HTTP ${audioRes.status}).`);
            }
            return {
              audioBuffer: Buffer.from(await audioRes.arrayBuffer()),
              contentType: audioRes.headers.get('content-type') || 'audio/wav',
              wavUsed: voiceLabel || matchedVoice?.id || params.voice || 'render',
            };
          }
          const b64 = json.audioBase64 || json.audio;
          if (b64) {
            return {
              audioBuffer: Buffer.from(b64, 'base64'),
              contentType: 'audio/wav',
              wavUsed: voiceLabel || matchedVoice?.id || params.voice || 'render',
            };
          }
          throw new Error(json.error || 'Render no devolvió audio.');
        };

        const isKnownRenderVoice = voicesList.some(
          (v) =>
            v.id?.toLowerCase() === targetLower ||
            v.name?.toLowerCase() === targetLower
        );
        const explicitElevenVoiceId =
          !isKnownRenderVoice && isElevenLabsVoiceId(params.voice)
            ? params.voice.trim()
            : !wavBuffer && !isKnownRenderVoice && !params.voice.toLowerCase().startsWith('clone-')
              ? process.env.ELEVENLABS_VOICE_ID?.trim() || ''
              : '';

        // 1. Render ElevenLabs route (when an ElevenLabs voice_id is assigned and Render has ElevenLabs active)
        if (healthData.elevenlabsConfigured && explicitElevenVoiceId) {
          const primaryModelId =
            process.env.ELEVENLABS_MODEL_ID?.trim() || 'eleven_multilingual_v2';
          const candidateModels =
            primaryModelId === 'eleven_multilingual_v2'
              ? ['eleven_multilingual_v2']
              : [primaryModelId, 'eleven_multilingual_v2'];
          let elRes: globalThis.Response | null = null;
          for (const modelId of candidateModels) {
            elRes = await fetch(`${serverRoot}/api/tts/elevenlabs`, {
              method: 'POST',
              headers: {
                ...authHeaders,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({
                voiceId: explicitElevenVoiceId,
                modelId,
                text: params.text,
                voiceSettings: {
                  stability: Math.min(0.9, Math.max(0.2, 1.0 - cfgWeight * 0.45)),
                  similarity_boost: Math.min(0.95, Math.max(0.5, 0.5 + cfgWeight * 0.45)),
                  style: Math.min(1.0, Math.max(0.0, exaggeration * 0.7)),
                },
              }),
              signal: AbortSignal.timeout(45000),
            });
            if (elRes.ok || ![400, 404, 422].includes(elRes.status)) {
              break;
            }
          }
          if (elRes && elRes.ok) {
            return await parseVozSurClip(elRes, `render-elevenlabs:${explicitElevenVoiceId}`);
          }
          // Fall through cleanly to Chatterbox or /api/tts/single if Render ElevenLabs failed
        }

        // 2. Render Chatterbox route (auto-uploads local .wav via /api/voices/clone once and caches voiceId)
        if (healthData.chatterboxConfigured) {
          let renderChatterboxVoiceId = '';
          if (wavBuffer && wavName) {
            const cacheKey = `${serverRoot}|${wavName}|${mtimeMs}`;
            const cachedId = renderClonedVoiceCache.get(cacheKey);
            const wavBase = wavName.replace(/\.wav$/i, '').toLowerCase();
            const existingRemote = cachedId
              ? voicesList.find((v) => v.id === cachedId && Boolean(v.sampleAudioUrl))
              : voicesList.find(
                  (v) =>
                    Boolean(v.sampleAudioUrl) &&
                    (v.id?.toLowerCase() === wavBase || v.name?.toLowerCase() === wavBase)
                );

            if (existingRemote?.id) {
              renderChatterboxVoiceId = existingRemote.id;
              renderClonedVoiceCache.set(cacheKey, existingRemote.id);
            } else {
              const cloneRes = await fetch(`${serverRoot}/api/voices/clone`, {
                method: 'POST',
                headers: {
                  ...authHeaders,
                  'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                  wavOnly: true,
                  cloningEngine: 'chatterbox',
                  name: wavName.replace(/\.wav$/i, ''),
                  chatterboxSettings: {
                    exaggeration,
                    cfgWeight,
                    temperature: 0.7,
                    language: 'es',
                  },
                  sampleFilename: wavName,
                  sampleBase64: wavBuffer.toString('base64'),
                  sampleMimeType: 'audio/wav',
                }),
                signal: AbortSignal.timeout(45000),
              });
              const cloneData = (await cloneRes.json().catch(() => ({}))) as {
                error?: string;
                voice?: { id?: string };
              };
              if (cloneRes.ok && cloneData.voice?.id) {
                renderChatterboxVoiceId = cloneData.voice.id;
                renderClonedVoiceCache.set(cacheKey, cloneData.voice.id);
              } else if (cloneData.error) {
                throw new Error(`Render no pudo registrar ${wavName}: ${cloneData.error}`);
              }
            }
          }

          if (!renderChatterboxVoiceId) {
            const clonedVoice =
              voicesList.find((v) => v.sampleAudioUrl && v.id === matchedVoice?.id) ||
              voicesList.find((v) => Boolean(v.sampleAudioUrl));
            renderChatterboxVoiceId = clonedVoice?.id || '';
          }

          if (renderChatterboxVoiceId) {
            const cbRes = await fetch(`${serverRoot}/api/tts/chatterbox`, {
              method: 'POST',
              headers: {
                ...authHeaders,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({
                voiceId: renderChatterboxVoiceId,
                text: params.text,
                chatterboxSettings: {
                  exaggeration,
                  cfgWeight,
                  temperature: 0.7,
                  language: 'es',
                },
              }),
              signal: AbortSignal.timeout(120000),
            });
            try {
              return await parseVozSurClip(
                cbRes,
                `render-chatterbox-${healthData.chatterboxBackend || 'replicate'}:${wavName || renderChatterboxVoiceId}`
              );
            } catch (cbErr) {
              const detail = cbErr instanceof Error ? cbErr.message : String(cbErr);
              if (
                healthData.chatterboxBackend === 'self_hosted' &&
                /fetch failed/i.test(detail)
              ) {
                throw new Error(
                  `Render está usando chatterboxBackend="self_hosted" con CHATTERBOX_API_URL inalcanzable ("${detail}"). Borra CHATTERBOX_API_URL en Render para que active el módulo de Replicate.`
                );
              }
              // Clon propio (.wav): no disimular el error, el usuario pidió ESA voz.
              if (wavBuffer && wavName) throw cbErr;
              // Voz base sin clon: Render tiene el modulo de Replicate caido
              // (p.ej. "The requested resource could not be found"). En vez de
              // devolver 502, seguimos al sintetizador /api/tts/single.
              console.warn(
                '[TTS][VozSur] Chatterbox no disponible, se usa /api/tts/single:',
                detail
              );
            }
          }
        }

        // 3. Fallback to Render /api/tts/single
        const singleRes = await fetch(`${serverRoot}/api/tts/single`, {
          method: 'POST',
          headers: {
            ...authHeaders,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            voiceId: matchedVoice?.id || 'camila-ar',
            text: params.text,
            includePauses: true,
          }),
          signal: AbortSignal.timeout(45000),
        });
        try {
          return await parseVozSurClip(singleRes, `render:${matchedVoice?.id || 'camila-ar'}`);
        } catch (singleErr) {
          const detail =
            singleErr instanceof Error ? singleErr.message : String(singleErr);
          const prefix = healthData.chatterboxConfigured
            ? 'Render falló al sintetizar'
            : 'Render tiene Chatterbox sin configurar (chatterboxConfigured: false) y su endpoint de voz devolvió';
          throw new Error(`${prefix}: ${detail}`);
        }
      }
    }
  } catch (err) {
    if (detectedVozSur) {
      throw err;
    }
  }

  const tryMultipartTts = async (target: string): Promise<globalThis.Response> => {
    const form = new FormData();
    form.set('text', params.text);
    form.set('text_input', params.text);
    form.set('exaggeration', String(exaggeration));
    form.set('cfg_weight', String(cfgWeight));
    form.set('speed_factor', String(speed));
    if (wavBuffer && wavName) {
      const arrayBuf = wavBuffer.buffer.slice(
        wavBuffer.byteOffset,
        wavBuffer.byteOffset + wavBuffer.byteLength
      ) as ArrayBuffer;
      const blob = new Blob([arrayBuf], { type: 'audio/wav' });
      form.set('audio_prompt', blob, wavName);
      form.set('voice_file', blob, wavName);
    } else if (params.voice) {
      form.set('voice', params.voice);
    }

    return fetch(target, {
      method: 'POST',
      headers: {
        ...authHeaders,
        Accept: 'audio/wav, audio/mpeg, audio/*',
      },
      body: form,
      signal: AbortSignal.timeout(120000),
    });
  };

  const tryJsonSpeech = async (target: string): Promise<globalThis.Response> => {
    const payload: Record<string, unknown> = {
      model: 'chatterbox',
      input: params.text,
      text: params.text,
      voice: wavName || params.voice || 'Elena.wav',
      exaggeration,
      cfg_weight: cfgWeight,
      speed,
      speed_factor: speed,
      language: 'es',
      output_format: 'wav',
      response_format: 'wav',
    };
    if (wavBuffer) {
      payload.audio_prompt_base64 = wavBuffer.toString('base64');
      payload.voice_wav_filename = wavName;
    }

    return fetch(target, {
      method: 'POST',
      headers: {
        ...authHeaders,
        'Content-Type': 'application/json',
        Accept: 'audio/wav, audio/mpeg, audio/*',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(120000),
    });
  };

  let upstream: globalThis.Response;
  if (isOpenAiSpeechPath) {
    upstream = await tryJsonSpeech(baseStr);
  } else if (isExplicitTtsPath) {
    upstream = await tryMultipartTts(baseStr);
    if ([400, 415, 422].includes(upstream.status)) {
      const retry = await tryJsonSpeech(baseStr);
      if (retry.ok) upstream = retry;
    }
  } else {
    upstream = await tryMultipartTts(`${baseStr}/tts`);
    if ([400, 415, 422].includes(upstream.status)) {
      const retryJsonTts = await tryJsonSpeech(`${baseStr}/tts`);
      if (retryJsonTts.ok) upstream = retryJsonTts;
    }
    if (!upstream.ok && [404, 405, 400, 415, 422].includes(upstream.status)) {
      const retryOpenAi = await tryJsonSpeech(`${baseStr}/v1/audio/speech`);
      if (retryOpenAi.ok) {
        upstream = retryOpenAi;
      } else if (retryOpenAi.status !== 404) {
        upstream = retryOpenAi;
      }
    }
    if (!upstream.ok && [404, 405].includes(upstream.status)) {
      const retryApiTts = await tryMultipartTts(`${baseStr}/api/tts`);
      if (retryApiTts.ok) upstream = retryApiTts;
    }
  }

  if (!upstream.ok) {
    const errText = await upstream.text().catch(() => '');
    const isCf530 =
      upstream.status === 530 ||
      /Cloudflare Tunnel error|errorCode:\s*1033/i.test(errText);
    if (isCf530) {
      throw new Error(
        'El túnel de Cloudflare para Chatterbox está caído o expiró (HTTP 530).'
      );
    }
    throw new Error(
      `Chatterbox devolvió HTTP ${upstream.status}${errText ? `: ${errText.slice(0, 300)}` : ''}`
    );
  }

  const contentType = upstream.headers.get('content-type') || 'audio/wav';
  if (contentType.includes('text/html')) {
    throw new Error(
      'La URL de Chatterbox devolvió HTML en lugar de audio. Verifica la URL del servicio.'
    );
  }

  const audioBuffer = Buffer.from(await upstream.arrayBuffer());
  return {
    audioBuffer,
    contentType: contentType.includes('audio') ? contentType : 'audio/wav',
    wavUsed: wavName || params.voice || 'default',
  };
}

function formatUpstreamChatError(status: number, rawText: string): string {
  if (status === 530 || /Cloudflare Tunnel error|errorCode:\s*1033/i.test(rawText)) {
    return 'El túnel de Cloudflare (trycloudflare.com) está desconectado o expiró (HTTP 530). Reiniciá cloudflared en tu VPS o usá OpenRouter / Ollama local.';
  }
  if (/<!doctype html|<html/i.test(rawText)) {
    return `El servidor devolvió una página HTML de error (HTTP ${status}) en vez de JSON.`;
  }
  try {
    const j = JSON.parse(rawText) as {
      error?: string | { message?: string };
      message?: string;
    };
    if (typeof j.error === 'string' && j.error.trim()) return j.error.trim().slice(0, 220);
    if (j.error && typeof j.error === 'object' && j.error.message) {
      return j.error.message.trim().slice(0, 220);
    }
    if (typeof j.message === 'string' && j.message.trim()) return j.message.trim().slice(0, 220);
  } catch {
    // plain text fallback
  }
  return rawText.trim().slice(0, 220) || `HTTP ${status}`;
}

function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    if (
      lower === '::1' ||
      lower === '::' ||
      lower.startsWith('fe80:') ||
      lower.startsWith('fc') ||
      lower.startsWith('fd') ||
      lower.startsWith('::ffff:127.') ||
      lower.startsWith('::ffff:10.') ||
      lower.startsWith('::ffff:192.168.') ||
      lower.startsWith('::ffff:169.254.')
    ) {
      return true;
    }
    return false;
  }
  return true;
}

function isBlockedMetadataIp(ip: string): boolean {
  const lower = ip.toLowerCase();
  return (
    lower.startsWith('169.254.') ||
    lower.startsWith('::ffff:169.254.') ||
    lower.startsWith('fe80:') ||
    lower === '0.0.0.0' ||
    lower === '::'
  );
}

async function validateExternalUrl(
  rawUrl: string,
  trustedEnvUrl?: string
): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Formato de URL inválido.');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('La URL debe empezar con http:// o https://');
  }

  if (trustedEnvUrl && rawUrl.trim() === trustedEnvUrl.trim()) {
    return parsed;
  }

  const hostname = parsed.hostname.toLowerCase();
  if (hostname === 'metadata.google.internal') {
    throw new Error('Host de metadata no permitido.');
  }
  if (net.isIP(hostname)) {
    if (isBlockedMetadataIp(hostname)) {
      throw new Error('IP de metadata no permitida.');
    }
    return parsed;
  }
  if (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname === 'host.docker.internal'
  ) {
    return parsed;
  }
  try {
    const records = await dns.lookup(hostname, { all: true });
    if (!records.length) {
      throw new Error('No se pudo resolver el dominio de la URL.');
    }
    for (const record of records) {
      if (isBlockedMetadataIp(record.address)) {
        throw new Error('La URL apunta a una IP no permitida.');
      }
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes('no permitida')) {
      throw err;
    }
    throw new Error('No se pudo resolver el servidor externo.');
  }
  return parsed;
}

function applyMacros(text: string, charName: string, userName: string): string {
  return text
    .replace(/\{\{char\}\}/gi, charName)
    .replace(/\{\{user\}\}/gi, userName);
}

interface IncomingMessage {
  role: 'user' | 'assistant';
  content: string;
}

interface IncomingCharacter {
  name?: string;
  description?: string;
  personality?: string;
  scenario?: string;
  exampleDialogue?: string;
  /** Bloque nuevo de diálogos de ejemplo. */
  exampleDialogs?: string;
  /** Nota del autor: instrucciones de sesión, va al final del system prompt. */
  authorNote?: string;
  systemPrompt?: string;
  adultPresetId?: string;
  nsfwPhiLevel?: number;
  postHistoryInstructions?: string;
  postHistoryInstructionsEnabled?: boolean;
  nsfwPhiControlNote?: boolean;
}

interface IncomingLoreEntry {
  name?: string;
  keys?: string[];
  triggers?: string[];
  depth?: number;
  content?: string;
  enabled?: boolean;
}

interface ChatRequestBody {
  provider?: 'custom';
  adultMode?: boolean;
  adultPresetId?: string;
  adultPreset?: unknown;
  nsfwPhiLevel?: number;
  nsfwPhiAutoSampler?: boolean;
  nsfwPhiCustomText?: string;
  nsfwPhiControlNote?: boolean;
  adultCreatorEnabled?: boolean;
  adultChatPresetId?: string;
  adultChatPreset?: unknown;
  frequency_penalty?: number;
  presence_penalty?: number;
  model?: string;
  customBaseUrl?: string;
  openrouterPreset?: string;
  temperature?: number;
  maxTokens?: number;
  top_p?: number;
  top_k?: number;
  min_p?: number;
  repeat_penalty?: number;
  repeat_last_n?: number;
  num_ctx?: number;
  seed?: number;
  stop?: string[];
  globalSystemPrompt?: string;
  postHistoryNote?: string;
  continueMode?: boolean;
  character?: IncomingCharacter;
  userPersona?: { name?: string; description?: string };
  userProfile?: Partial<UserProfile>;
  sceneState?: Partial<SceneState>;
  worldName?: string;
  worldDescription?: string;
  worldInfo?: IncomingLoreEntry[];
  messages?: IncomingMessage[];
  allowFallback?: boolean;
}

function resolveBodyUserProfile(body: ChatRequestBody): UserProfile {
  const migrated = migrateUserProfile(
    body.userProfile || createDefaultUserProfile(body.userPersona?.name || '')
  );
  if (!migrated.nombre && body.userPersona?.name?.trim()) {
    migrated.nombre = body.userPersona.name.trim();
  }
  return migrated;
}

interface ResolvedNsfwPhi {
  level: 0 | 1 | 2 | 3 | 4;
  source: 'character' | 'global' | 'none';
  text: string;
  autoSampler: boolean;
}

function resolveNsfwPhi(body: ChatRequestBody): ResolvedNsfwPhi {
  const globalLevel = normalizeNsfwPhiLevel(body.nsfwPhiLevel);
  const charLevel = normalizeNsfwPhiLevel(body.character?.nsfwPhiLevel);
  const useCharLevel = charLevel > 0;
  const effectiveLevel = useCharLevel ? charLevel : globalLevel;
  const autoSampler = body.nsfwPhiAutoSampler === true;
  const charName = (body.character?.name || 'Personaje').trim();
  const profile = resolveBodyUserProfile(body);
  const userName = getCharacterAddressName(profile, body.userPersona?.name);
  const charText = body.character?.postHistoryInstructions?.trim() || '';

  if (body.character?.postHistoryInstructionsEnabled === true && charText) {
    return {
      level: effectiveLevel,
      source: 'character',
      text: applyMacros(charText, charName, userName),
      autoSampler,
    };
  }
  if (effectiveLevel === 0) {
    return { level: 0, source: 'none', text: '', autoSampler };
  }
  const controlNote = body.character?.nsfwPhiControlNote ?? body.nsfwPhiControlNote ?? true;
  const customText = useCharLevel ? undefined : body.nsfwPhiCustomText;
  const text = buildNsfwPhiText(effectiveLevel, {
    customText,
    includeControlNote: controlNote,
  });
  return {
    level: effectiveLevel,
    source: useCharLevel ? 'character' : 'global',
    text: applyMacros(text, charName, userName),
    autoSampler,
  };
}

function buildPostHistoryNote(
  body: ChatRequestBody,
  compactForLocalLlm = false
): string {
  const charName = (body.character?.name || 'Personaje').trim();
  const profile = resolveBodyUserProfile(body);
  const userName = getCharacterAddressName(profile, body.userPersona?.name);
  const raw = body.postHistoryNote?.trim();
  if (compactForLocalLlm) {
    return applyMacros(
      `Responde siempre en español natural en personaje como ${charName}, en 1 o 2 párrafos cortos con *acciones* y "diálogo".`,
      charName,
      userName
    );
  }
  const sceneState = body.sceneState
    ? migrateSceneState(body.sceneState, { name: charName })
    : null;
  const pacingNote = buildTurnPacingConstraint(
    body.messages || [],
    sceneState?.emotional.intensidad ?? 3
  );
  const combined = [
    raw ? applyMacros(raw, charName, userName) : '',
    applyMacros(pacingNote, charName, userName),
  ]
    .filter(Boolean)
    .join('\n');
  return combined;
}

function buildSystemInstruction(
  body: ChatRequestBody,
  compactForLocalLlm = false,
  adultChatPreset: SillyTavernAdultPreset | null = null
): string {
  const charName = (body.character?.name || 'Personaje').trim();
  const profile = resolveBodyUserProfile(body);
  const userName = getCharacterAddressName(profile, body.userPersona?.name);
  const parts: string[] = [];
  const creatorMainPrompt = adultChatPreset?.data.prompts.find(
    (prompt) => prompt.identifier === 'main'
  );
  const creatorMainText = creatorMainPrompt?.content?.trim()
    ? applyMacros(creatorMainPrompt.content.trim(), charName, userName)
    : '';
  if (creatorMainText) {
    parts.push(creatorMainText);
  }
  const adultPreset = resolveAdultPresetFromBody({
    adultPresetId: body.adultPresetId,
    adultPreset: body.adultPreset,
    character: body.character,
  });
  const resolvedNsfwPhi = resolveNsfwPhi(body);
  const adultMode =
    body.adultMode === true || Boolean(adultPreset) || resolvedNsfwPhi.level >= 1;
  const adultPresetDirective = adultPreset?.chatDirective
    ? `[PRESET +18 ACTIVO — ${adultPreset.name}] ${adultPreset.chatDirective}`
    : '';

  if (compactForLocalLlm) {
    parts.push(
      `Eres ${charName}. Hablas con ${userName} en una conversación de ficción privada en español. Mantente siempre en personaje, responde en 1 o 2 párrafos cortos (40-90 palabras) usando *acciones* y "diálogo". Anti-repetición: no repitas palabras, frases ni estructuras del turno anterior; si no hay nada nuevo, responde más corto. Nunca escribas por ${userName}.`
    );
    if (body.globalSystemPrompt?.trim()) {
      parts.push(applyMacros(body.globalSystemPrompt.trim(), charName, userName));
    }
    if (body.character?.systemPrompt?.trim()) {
      parts.push(applyMacros(body.character.systemPrompt.trim(), charName, userName));
    }
    if (adultMode) {
      parts.push(applyMacros(buildAdultModeDirective(), charName, userName));
    }
    if (adultPresetDirective) {
      parts.push(applyMacros(adultPresetDirective, charName, userName));
    }
    if (body.character?.description?.trim()) {
      parts.push(
        `Personaje: ${applyMacros(body.character.description.trim(), charName, userName).slice(0, 400)}`
      );
    }
    if (body.character?.personality?.trim()) {
      parts.push(
        `Personalidad: ${applyMacros(body.character.personality.trim(), charName, userName).slice(0, 220)}`
      );
    }
    if (body.character?.scenario?.trim()) {
      parts.push(
        `Escena: ${applyMacros(body.character.scenario.trim(), charName, userName).slice(0, 240)}`
      );
    }
    const compactExamples = (
      body.character?.exampleDialogs ||
      body.character?.exampleDialogue ||
      ''
    ).trim();
    if (compactExamples) {
      parts.push(
        `Ejemplo de diálogo:\n${applyMacros(compactExamples, charName, userName).slice(0, 700)}`
      );
    }
    if (body.character?.authorNote?.trim()) {
      parts.push(
        `Nota del autor (prioridad): ${applyMacros(body.character.authorNote.trim(), charName, userName).slice(0, 400)}`
      );
    }
    return parts.join('\n\n');
  }

  if (adultMode) {
    parts.push(applyMacros(buildAdultModeDirective(), charName, userName));
  }
  if (adultPresetDirective) {
    parts.push(applyMacros(adultPresetDirective, charName, userName));
  }

  if (body.globalSystemPrompt?.trim()) {
    parts.push(applyMacros(body.globalSystemPrompt.trim(), charName, userName));
  }

  parts.push(applyMacros(NON_AGGRESSIVE_ROLEPLAY_RULES, charName, userName));
  parts.push(applyMacros(buildEmotionalSystemDirective(), charName, userName));

  if (body.character?.systemPrompt?.trim()) {
    parts.push(applyMacros(body.character.systemPrompt.trim(), charName, userName));
  }

  parts.push(`Nombre del personaje ({{char}}): ${charName}`);
  parts.push(`Cómo llamas a {{user}}: ${userName}`);

  if (body.character?.description?.trim()) {
    parts.push(
      `Descripción:\n${applyMacros(body.character.description.trim(), charName, userName)}`
    );
  }
  if (body.character?.personality?.trim()) {
    parts.push(
      `Personalidad:\n${applyMacros(body.character.personality.trim(), charName, userName)}`
    );
  }
  if (body.character?.scenario?.trim()) {
    parts.push(
      `Escenario actual:\n${applyMacros(body.character.scenario.trim(), charName, userName)}`
    );
  }

  const exampleDialogsBlock = (
    body.character?.exampleDialogs ||
    body.character?.exampleDialogue ||
    ''
  ).trim();
  if (exampleDialogsBlock) {
    parts.push(
      `Diálogos de ejemplo (imitá el registro y el ritmo, no los copies textualmente):\n${applyMacros(exampleDialogsBlock, charName, userName)}`
    );
  }

  const distilledSheet = applyMacros(
    buildDistilledUserSheet(profile),
    charName,
    userName
  );
  if (distilledSheet) {
    parts.push(distilledSheet);
  } else if (body.userPersona?.description?.trim()) {
    parts.push(
      `Sobre ${userName}:\n${applyMacros(body.userPersona.description.trim(), charName, userName)}`
    );
  }

  if (body.sceneState) {
    const migratedScene = migrateSceneState(body.sceneState, { name: charName });
    parts.push(
      applyMacros(buildActiveSceneInjection(migratedScene), charName, userName)
    );
  }

  if (body.worldName?.trim()) {
    const worldHeader = [`Mundo activo: ${body.worldName.trim()}`];
    if (body.worldDescription?.trim()) {
      worldHeader.push(
        applyMacros(body.worldDescription.trim(), charName, userName)
      );
    }
    parts.push(worldHeader.join('\n'));
  }

  const recentText = (body.messages || [])
    .slice(-8)
    .map((m) => m.content.toLowerCase())
    .join('\n');

  const enabledEntries = (body.worldInfo || []).filter(
    (entry) =>
      entry.enabled &&
      entry.content?.trim() &&
      !(
        Array.isArray(entry.triggers) &&
        entry.triggers.some((t) => typeof t === 'string' && t.trim().length > 0)
      )
  );

  // Match keyword-triggered entries AND always include up to 2 foundational world entries if none matched
  let activeLore = enabledEntries.filter((entry) => {
    const keys = (entry.keys || [])
      .map((k) => k.trim().toLowerCase())
      .filter(Boolean);
    return keys.some((key) => recentText.includes(key));
  });

  if (activeLore.length === 0 && enabledEntries.length > 0) {
    activeLore = enabledEntries.slice(0, 2);
  }

  if (activeLore.length > 0) {
    const loreText = activeLore
      .map(
        (e) =>
          `- ${e.name || 'Dato del mundo'}: ${applyMacros(e.content || '', charName, userName)}`
      )
      .join('\n');
    parts.push(`Datos del Mundo:\n${loreText}`);
  }

  if (body.character?.authorNote?.trim()) {
    parts.push(
      `### NOTA DEL AUTOR (instrucciones de esta sesión; tienen prioridad sobre el resto)\n${applyMacros(body.character.authorNote.trim(), charName, userName)}`
    );
  }

  return parts.join('\n\n');
}

function writeSseEvent(res: Response, payload: Record<string, unknown>): void {
  res.write(`data: ${JSON.stringify(payload)}\n\n`);
}

// Algunos modelos locales (plantillas de Ollama mal cerradas) devuelven el
// encabezado del turno como parte del texto: "assistant", "User:", "system:".
// Se recorta al inicio de la respuesta, incluso si llega partido entre chunks.
const LEADING_ROLE_PREFIX = /^\s*(?:assistant|system|usuario|user)\s*[:>]?\s*/i;

// Prefijos parciales posibles: mientras el texto acumulado coincida con uno de
// estos, hay que retenerlo (el prefijo puede venir partido entre chunks).
const ROLE_PREFIX_CANDIDATES = new Set<string>();
for (const word of ['assistant', 'system', 'usuario', 'user']) {
  for (let i = 1; i <= word.length; i += 1) ROLE_PREFIX_CANDIDATES.add(word.slice(0, i));
}

function makeRolePrefixStripper() {
  let decided = false;
  let pending = '';

  return {
    // Devuelve el texto listo para emitir ('' si todavía hay que esperar).
    push(chunk: string): string {
      if (decided) return chunk;
      pending += chunk;
      const trimmed = pending.trimStart();
      // Si el texto acumulado todavía podría ser el comienzo del prefijo, esperamos.
      // Si todavía podría ser el prefijo completo (incluso si ya coincidió
      // entero), esperamos un chunk más: recién con lo siguiente sabemos si
      // venía "assistant\n\n" o "assistant:".
      const maybePrefix = ROLE_PREFIX_CANDIDATES.has(trimmed.toLowerCase());
      if (maybePrefix) return '';
      // El prefijo completo llegó entero en este chunk: si lo que sigue empieza
      // una y otra vez por el encabezado, no decidimos todavía con este solo.
      if (/^(?:assistant|system|usuario|user)$/i.test(trimmed)) return '';
      if (trimmed.length < 3 && !/[\n"*¿¡]/.test(trimmed)) return '';
      decided = true;
      const out = pending.replace(LEADING_ROLE_PREFIX, '');
      pending = '';
      return out;
    },
    // Vuelca lo que quedó retenido al cerrar el stream.
    flush(): string {
      const out = decided ? pending : pending.replace(LEADING_ROLE_PREFIX, '');
      pending = '';
      decided = true;
      return out;
    },
  };
}

async function handleCustomChat(
  res: Response,
  body: ChatRequestBody,
  systemInstruction: string,
  messages: IncomingMessage[],
  continueMode: boolean,
  postHistoryNote = '',
  requestOrigin = '',
  adultChatPreset: SillyTavernAdultPreset | null = null,
  telegramUserId?: number
): Promise<void> {
  const rawBaseInput =
    body.customBaseUrl?.trim() ||
    process.env.CUSTOM_CHAT_BASE_URL?.trim() ||
    'http://127.0.0.1:11434';
  const rawBase = normalizeChatBaseUrl(rawBaseInput);

  let validatedBase: URL;
  try {
    validatedBase = await validateExternalUrl(
      rawBase,
      process.env.CUSTOM_CHAT_BASE_URL
    );
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'URL de chat inválida.',
    });
    return;
  }

  const isOpenRouter = isOpenRouterUrl(validatedBase);
  const normalized = isOpenRouter
    ? OPENROUTER_API_BASE_URL
    : validatedBase.toString().replace(/\/+$/, '');
  const isOllamaHost =
    !isOpenRouter &&
    (validatedBase.port === '11434' ||
      normalized.endsWith('/api/chat') ||
      !normalized.endsWith('/v1'));
  const isExplicitOpenAi = isOpenRouter || normalized.endsWith('/chat/completions');
  const isNativeOllamaChat = !isExplicitOpenAi && isOllamaHost;
  const targetUrl = isOpenRouter
    ? `${OPENROUTER_API_BASE_URL}/chat/completions`
    : normalized.endsWith('/api/chat') || isExplicitOpenAi
      ? normalized
      : isNativeOllamaChat
        ? `${normalized.replace(/\/v1$/, '')}/api/chat`
        : `${normalized}/chat/completions`;

  const requestedModel =
    body.model?.trim() ||
    (isOpenRouter
      ? process.env.OPENROUTER_MODEL?.trim() || DEFAULT_OPENROUTER_MODEL
      : process.env.CUSTOM_CHAT_MODEL?.trim() || 'qwen-uncensored');

  const openRouterTarget = isOpenRouter
    ? parseOpenRouterModelInput(
        requestedModel === 'qwen-uncensored'
          ? process.env.OPENROUTER_MODEL?.trim() || DEFAULT_OPENROUTER_MODEL
          : requestedModel,
        body.openrouterPreset ?? process.env.OPENROUTER_PRESET
      )
    : { model: requestedModel };
  let modelName = openRouterTarget.model;

  // Credential boundary: OPENROUTER_API_KEY is sent ONLY to verified openrouter.ai hosts.
  const apiKey = isOpenRouter
    ? getOpenRouterApiKey() || process.env.CUSTOM_CHAT_API_KEY?.trim() || ''
    : process.env.CUSTOM_CHAT_API_KEY?.trim() || '';

  if (isOpenRouter && !apiKey) {
    res.status(400).json({
      error:
        'Falta OPENROUTER_API_KEY en el servidor (.env o Secrets) para usar OpenRouter.',
    });
    return;
  }

  const openAiMessages: Array<{
    role: 'system' | 'user' | 'assistant';
    content: string;
  }> = [
    { role: 'system', content: systemInstruction },
    ...messages.map((m) => ({
      role: m.role,
      content: m.content,
    })),
  ];

  const loreCharName = (body.character?.name || 'Personaje').trim();
  const loreProfile = resolveBodyUserProfile(body);
  const loreUserName = getCharacterAddressName(loreProfile, body.userPersona?.name);
  const recentLoreText = messages
    .slice(-8)
    .map((m) => m.content.toLowerCase())
    .join('\n');
  const conditionalLore = (body.worldInfo || []).filter((entry) => {
    if (!entry.enabled || !entry.content?.trim()) return false;
    const triggers = (Array.isArray(entry.triggers) ? entry.triggers : [])
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean);
    if (triggers.length === 0) return false;
    return triggers.some((trigger) => recentLoreText.includes(trigger));
  });
  const depthZeroLoreBlocks: string[] = [];
  for (const entry of conditionalLore) {
    const content = applyMacros((entry.content || '').trim(), loreCharName, loreUserName);
    if (!content) continue;
    const block = `[Lorebook condicional — ${entry.name || 'Dato'}]
${content}`;
    const depth =
      typeof entry.depth === 'number' && Number.isFinite(entry.depth)
        ? Math.max(0, Math.round(entry.depth))
        : 0;
    if (depth <= 0) {
      depthZeroLoreBlocks.push(block);
    } else {
      const insertAt = Math.max(1, openAiMessages.length - depth);
      openAiMessages.splice(insertAt, 0, { role: 'system', content: block });
    }
  }

  if (postHistoryNote) {
    openAiMessages.push({
      role: 'system',
      content: postHistoryNote,
    });
  }

  if (continueMode) {
    openAiMessages.push({
      role: 'user',
      content: '(Continúa la escena de manera natural en personaje sin repetir líneas anteriores.)',
    });
  }

  const resolvedNsfwPhi = resolveNsfwPhi(body);
  if (depthZeroLoreBlocks.length > 0) {
    openAiMessages.push({
      role: 'system',
      content: depthZeroLoreBlocks.join('\n\n'),
    });
  }
  // Preset adulto activo (Creador de presets): main va en el system instruction;
  // nsfw/jailbreak se inyectan antes de la PHI y los módulos al final según layering.
  const creatorAppliedPromptIds: string[] = [];
  const creatorMainPrompt = adultChatPreset?.data.prompts.find(
    (prompt) => prompt.identifier === 'main'
  );
  if (adultChatPreset) {
    const creatorCharName = (body.character?.name || 'Personaje').trim();
    const creatorProfile = resolveBodyUserProfile(body);
    const creatorUserName = getCharacterAddressName(
      creatorProfile,
      body.userPersona?.name
    );
    const ordered = [...adultChatPreset.data.prompts].sort((a, b) => {
      if (a.injection_position !== b.injection_position) {
        return a.injection_position - b.injection_position;
      }
      return b.injection_depth - a.injection_depth;
    });
    const prePhi = ordered.filter(
      (p) =>
        p.identifier === 'jailbreak' ||
        p.identifier === 'nsfw' ||
        (p.identifier !== 'main' &&
          p.injection_position === 0 &&
          p.injection_depth <= 3)
    );
    const tailModules = ordered.filter(
      (p) =>
        p.identifier !== 'main' &&
        !prePhi.includes(p) &&
        (p.injection_position === 1 || p.injection_depth > 3)
    );
    const seenContents = new Set<string>();
    for (const prompt of prePhi) {
      const content = applyMacros(prompt.content.trim(), creatorCharName, creatorUserName);
      if (!content) continue;
      if (
        prompt.identifier === 'nsfw' &&
        resolvedNsfwPhi.text &&
        content.trim() === resolvedNsfwPhi.text.trim()
      ) {
        creatorAppliedPromptIds.push(prompt.identifier);
        continue;
      }
      if (seenContents.has(content)) continue;
      seenContents.add(content);
      openAiMessages.push({ role: prompt.role, content });
      creatorAppliedPromptIds.push(prompt.identifier);
    }
    if (resolvedNsfwPhi.text) {
      openAiMessages.push({
        role: 'system',
        content: resolvedNsfwPhi.text,
      });
      creatorAppliedPromptIds.push('phi-nsfw');
    }
    for (const prompt of tailModules) {
      const content = applyMacros(prompt.content.trim(), creatorCharName, creatorUserName);
      if (!content) continue;
      if (seenContents.has(content)) continue;
      seenContents.add(content);
      openAiMessages.push({ role: prompt.role, content });
      creatorAppliedPromptIds.push(prompt.identifier);
    }
    if (creatorMainPrompt?.content?.trim()) {
      creatorAppliedPromptIds.unshift('main');
    }
  } else if (resolvedNsfwPhi.text) {
    openAiMessages.push({
      role: 'system',
      content: resolvedNsfwPhi.text,
    });
  }

  if (process.env.DEBUG_NSFW_PHI === '1') {
    console.log(
      '[NSFW-PHI]',
      JSON.stringify({
        level: resolvedNsfwPhi.level,
        source: resolvedNsfwPhi.source,
        autoSampler: resolvedNsfwPhi.autoSampler,
        conditionalLore: conditionalLore.length,
        lastRole: openAiMessages[openAiMessages.length - 1]?.role,
        phiPreview: resolvedNsfwPhi.text.slice(0, 100),
      })
    );
  }

  const headers: Record<string, string> = buildTunnelHeaders({
    'Content-Type': 'application/json',
  });
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }
  if (isOpenRouter) {
    const referer = process.env.APP_URL?.trim() || requestOrigin.trim();
    headers['HTTP-Referer'] =
      referer && /^https?:\/\//i.test(referer)
        ? referer
        : `http://127.0.0.1:${PORT}`;
    headers['X-Title'] = 'SillyTavern Studio';
  }

  const clampNum = (val: unknown, min: number, max: number, fallback: number, isInt = false) => {
    if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
    const clamped = Math.min(max, Math.max(min, val));
    return isInt ? Math.round(clamped) : clamped;
  };

  let temperature = clampNum(body.temperature, 0, 2, 0.75);
  let maxTokens = clampNum(body.maxTokens, 32, 8192, 220, true);
  let topP = clampNum(body.top_p, 0, 1, 0.9);
  let topK = clampNum(body.top_k, 0, 500, 40, true);
  let minP = clampNum(body.min_p, 0, 1, 0.05);
  let repeatPenalty = clampNum(body.repeat_penalty, 0.8, 2.0, 1.15);
  let repeatLastN = clampNum(body.repeat_last_n, 0, 2048, 256, true);
  let frequencyPenalty = clampNum(body.frequency_penalty, 0, 2, 0);
  let presencePenalty = clampNum(body.presence_penalty, 0, 2, 0);
  const numCtx = clampNum(body.num_ctx, 512, 32768, 2048, true);
  const seed = clampNum(body.seed, -1, 2147483647, -1, true);
  const requestedStops = Array.isArray(body.stop)
    ? body.stop.filter((s): s is string => typeof s === 'string' && s.length > 0)
    : [];
  // Topes anti-bucle: si el cliente no manda stops, cortamos cuando el modelo
  // intenta escribir un turno del usuario o encadena lineas vacias.
  const stopList = requestedStops.length > 0 ? requestedStops : ['\nUsuario:', '\n{{user}}:'];

  const isSmallLocalModel =
    isNativeOllamaChat &&
    /1b|1\.5b|2b|3b|tiny|mini|llama3\.2/i.test(modelName);
  const effectiveNumCtx = isSmallLocalModel ? Math.min(numCtx, 2048) : numCtx;
  let effectiveMaxTokens = isSmallLocalModel
    ? Math.min(Math.max(maxTokens, 160), 320)
    : maxTokens;
  let effectiveRepeatPenalty = isSmallLocalModel
    ? Math.max(repeatPenalty, 1.15)
    : repeatPenalty;
  const nsfwSampler =
    resolvedNsfwPhi.autoSampler && resolvedNsfwPhi.level >= 1
      ? getNsfwPhiSamplerForLevel(resolvedNsfwPhi.level)
      : null;
  if (nsfwSampler) {
    temperature = nsfwSampler.temperature;
    topP = nsfwSampler.topP;
    maxTokens = nsfwSampler.maxTokens;
    effectiveMaxTokens = nsfwSampler.maxTokens;
    effectiveRepeatPenalty = nsfwSampler.repeatPenalty;
  } else if (adultChatPreset) {
    const d = adultChatPreset.data;
    temperature = clampNum(d.temperature, 0, 2, temperature);
    topP = clampNum(d.top_p, 0, 1, topP);
    topK = clampNum(d.top_k, 0, 500, topK, true);
    minP = clampNum(d.min_p, 0, 1, minP);
    maxTokens = clampNum(d.openai_max_tokens, 32, 8192, maxTokens, true);
    repeatPenalty = clampNum(d.repetition_penalty, 0.8, 2.0, repeatPenalty);
    repeatLastN = clampNum(d.repetition_penalty_range, 0, 2048, repeatLastN, true);
    frequencyPenalty = clampNum(d.frequency_penalty, 0, 2, 0);
    presencePenalty = clampNum(d.presence_penalty, 0, 2, 0);
    // El preset activo manda también sobre el cap anti-bucle de modelos chicos.
    effectiveMaxTokens = maxTokens;
    effectiveRepeatPenalty = repeatPenalty;
  }

  const buildRequestPayload = (includePreset: boolean) =>
    isNativeOllamaChat
      ? {
          model: modelName,
          messages: openAiMessages,
          stream: true,
          keep_alive: '5m',
          options: {
            temperature,
            top_p: topP,
            top_k: topK,
            min_p: minP,
            repeat_penalty: effectiveRepeatPenalty,
            repeat_last_n: repeatLastN,
            num_ctx: effectiveNumCtx,
            num_predict: effectiveMaxTokens,
            ...(seed >= 0 ? { seed } : {}),
            ...(stopList.length > 0 ? { stop: stopList } : {}),
          },
        }
      : {
          model: modelName,
          messages: openAiMessages,
          temperature,
          top_p: topP,
          max_tokens: maxTokens,
          ...(frequencyPenalty > 0 ? { frequency_penalty: frequencyPenalty } : {}),
          ...(presencePenalty > 0 ? { presence_penalty: presencePenalty } : {}),
          ...(stopList.length > 0 ? { stop: stopList } : {}),
          ...(isOpenRouter && includePreset && openRouterTarget.preset
            ? { preset: openRouterTarget.preset }
            : {}),
          stream: true,
        };

  const tryFallbackIfAllowed = async (primaryErrMsg: string): Promise<boolean> => {
    if (body.allowFallback === false) return false;
    if (!isOpenRouter && getOpenRouterApiKey()) {
      await handleCustomChat(
        res,
        {
          ...body,
          provider: 'custom',
          customBaseUrl: OPENROUTER_API_BASE_URL,
          model: process.env.OPENROUTER_MODEL?.trim() || DEFAULT_OPENROUTER_MODEL,
          allowFallback: false,
        },
        systemInstruction,
        messages,
        continueMode,
        postHistoryNote,
        requestOrigin,
        adultChatPreset,
        telegramUserId
      );
      return true;
    }
    void primaryErrMsg;
    return false;
  };

  res.setHeader('X-NSFW-PHI-Level', String(resolvedNsfwPhi.level));
  res.setHeader('X-NSFW-PHI-Source', resolvedNsfwPhi.source);
  res.setHeader(
    'X-NSFW-Sampler-Applied',
    nsfwSampler ? `${temperature}/${topP}/${effectiveMaxTokens}/${effectiveRepeatPenalty}` : 'off'
  );
  res.setHeader('X-Adult-Preset-Id', adultChatPreset ? adultChatPreset.name : 'none');
  res.setHeader(
    'X-Adult-Preset-Modules',
    adultChatPreset ? creatorAppliedPromptIds.join(',') || 'none' : 'none'
  );
  res.setHeader(
    'X-Adult-Preset-Sampler',
    adultChatPreset
      ? `${temperature}/${minP}/${topP}/${topK}/${effectiveMaxTokens}/${effectiveRepeatPenalty}`
      : 'off'
  );

  try {
    let upstream = await fetch(targetUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(buildRequestPayload(true)),
      signal: AbortSignal.timeout(90000),
    });

    const extractUpstreamErrMsg = (raw: string, status = 500): string =>
      formatUpstreamChatError(status, raw);

    const buildPayloadForModel = (overrideModel: string, includePreset: boolean) =>
      isNativeOllamaChat
        ? {
            model: overrideModel,
            messages: openAiMessages,
            stream: true,
            keep_alive: '5m',
            options: {
              temperature,
              top_p: topP,
              top_k: topK,
              min_p: minP,
              repeat_penalty: effectiveRepeatPenalty,
              repeat_last_n: repeatLastN,
              num_ctx: effectiveNumCtx,
              num_predict: effectiveMaxTokens,
              ...(seed >= 0 ? { seed } : {}),
              ...(stopList.length > 0 ? { stop: stopList } : {}),
            },
          }
        : {
            model: overrideModel,
            messages: openAiMessages,
            temperature,
            top_p: topP,
            max_tokens: maxTokens,
            ...(frequencyPenalty > 0 ? { frequency_penalty: frequencyPenalty } : {}),
            ...(presencePenalty > 0 ? { presence_penalty: presencePenalty } : {}),
            ...(stopList.length > 0 ? { stop: stopList } : {}),
            ...(isOpenRouter && includePreset && openRouterTarget.preset
              ? { preset: openRouterTarget.preset }
              : {}),
            stream: true,
          };

    if (!upstream.ok && isOpenRouter) {
      if (openRouterTarget.preset && [400, 404, 422].includes(upstream.status)) {
        await upstream.text().catch(() => '');
        upstream = await fetch(targetUrl, {
          method: 'POST',
          headers,
          body: JSON.stringify(buildPayloadForModel(modelName, false)),
          signal: AbortSignal.timeout(30000),
        });
      }
      if (
        !upstream.ok &&
        modelName !== 'openrouter/free' &&
        [400, 404, 422, 429, 502, 503].includes(upstream.status)
      ) {
        await upstream.text().catch(() => '');
        modelName = 'openrouter/free';
        upstream = await fetch(targetUrl, {
          method: 'POST',
          headers,
          body: JSON.stringify(buildPayloadForModel('openrouter/free', false)),
          signal: AbortSignal.timeout(30000),
        });
      }
    }

    // If Ollama / Kaggle / Colab returns 404/405/422 (e.g., wrong model or OpenAI /v1 endpoint), inspect /api/tags and /v1/models
    if (
      !upstream.ok &&
      !isOpenRouter &&
      [400, 404, 405, 422, 501].includes(upstream.status)
    ) {
      const errText404 = await upstream.text().catch(() => '');
      const originRoot = `${validatedBase.protocol}//${validatedBase.host}`;
      let handledViaTags = false;
      try {
        const tagsResp = await fetch(`${originRoot}/api/tags`, {
          headers: buildTunnelHeaders(),
          signal: AbortSignal.timeout(4500),
        });
        if (tagsResp.ok && (tagsResp.headers.get('content-type') || '').includes('json')) {
          handledViaTags = true;
          const tagsJson = (await tagsResp.json()) as {
            models?: Array<{ name?: string; model?: string }>;
          };
          const installed = (tagsJson.models || [])
            .map((m) => (m.name || m.model || '').trim())
            .filter(Boolean);
          const reqLower = modelName.toLowerCase();
          const exactMatch = installed.find((m) => m.toLowerCase() === reqLower);
          const prefixMatches = installed.filter(
            (m) => m.toLowerCase().split(':')[0] === reqLower.split(':')[0]
          );
          const autoMatch =
            exactMatch ||
            (prefixMatches.length === 1 ? prefixMatches[0] : undefined) ||
            (reqLower === 'qwen-uncensored' || reqLower === 'llama3.2:3b' || installed.length === 1
              ? installed[0]
              : undefined);

          if (autoMatch) {
            modelName = autoMatch;
            upstream = await fetch(targetUrl, {
              method: 'POST',
              headers,
              body: JSON.stringify(buildPayloadForModel(autoMatch, false)),
              signal: AbortSignal.timeout(90000),
            });
          } else if (installed.length > 0) {
            const msg = `⚠️ El modelo "${modelName}" no existe en /api/tags de Ollama (${originRoot}). Modelos disponibles: ${installed.join(', ')}.`;
            if (await tryFallbackIfAllowed(msg)) return;
            res.status(404).json({ error: msg, availableModels: installed });
            return;
          } else {
            const msg = `El modelo "${modelName}" devolvió ${upstream.status} y Ollama no tiene modelos descargados en ${originRoot}.`;
            if (await tryFallbackIfAllowed(msg)) return;
            res.status(404).json({ error: msg, availableModels: [] });
            return;
          }
        }
      } catch {
        // Ignore /api/tags network error and try OpenAI /v1 compatibility below
      }

      if (!handledViaTags && !isExplicitOpenAi) {
        const openAiBase = normalized.endsWith('/v1')
          ? normalized
          : `${originRoot}/v1`;
        const openAiModelsUrl = `${openAiBase}/models`;
        const openAiChatUrl = `${openAiBase}/chat/completions`;
        let openAiModelToSend = modelName;

        try {
          const v1ModelsRes = await fetch(openAiModelsUrl, {
            headers,
            signal: AbortSignal.timeout(4500),
          });
          if (v1ModelsRes.ok && (v1ModelsRes.headers.get('content-type') || '').includes('json')) {
            const v1Json = (await v1ModelsRes.json()) as {
              data?: Array<{ id?: string }>;
            };
            const v1Ids = (v1Json.data || [])
              .map((m) => (m.id || '').trim())
              .filter(Boolean);
            if (v1Ids.length > 0) {
              const reqLower = modelName.toLowerCase();
              const exactV1 = v1Ids.find((id) => id.toLowerCase() === reqLower);
              const partialV1 = v1Ids.find(
                (id) =>
                  id.toLowerCase().includes(reqLower.split(':')[0]) ||
                  reqLower.includes(id.toLowerCase())
              );
              openAiModelToSend = exactV1 || partialV1 || v1Ids[0];
            }
          }
        } catch {
          // Proceed with current modelName directly to /v1/chat/completions
        }

        try {
          const retryOpenAi = await fetch(openAiChatUrl, {
            method: 'POST',
            headers,
            body: JSON.stringify({
              model: openAiModelToSend,
              messages: openAiMessages,
              temperature,
              top_p: topP,
              max_tokens: maxTokens,
              ...(stopList.length > 0 ? { stop: stopList } : {}),
              stream: true,
            }),
            signal: AbortSignal.timeout(90000),
          });
          if (retryOpenAi.ok) {
            modelName = openAiModelToSend;
            upstream = retryOpenAi;
          } else if (retryOpenAi.status !== 404) {
            modelName = openAiModelToSend;
            upstream = retryOpenAi;
          }
        } catch {
          // Keep original upstream status
        }
      }

      if (!upstream.ok && upstream.status === 404) {
        const msg = `El servidor de chat (${modelName}) devolvió 404: ${extractUpstreamErrMsg(errText404, 404)}`;
        if (await tryFallbackIfAllowed(msg)) return;
        res.status(404).json({ error: msg });
        return;
      }
    }

    if (!upstream.ok) {
      const errText = await upstream.text().catch(() => '');
      const cleanErr = extractUpstreamErrMsg(errText, upstream.status);
      const extraHint =
        isOpenRouter && (upstream.status === 401 || upstream.status === 403)
          ? ' Verifica que OPENROUTER_API_KEY en el archivo .env de la VPS sea válida y tenga saldo/acceso.'
          : '';
      const fullErr = `El servidor de chat (${modelName}) devolvió ${upstream.status}: ${cleanErr}${extraHint}`;
      if (await tryFallbackIfAllowed(fullErr)) return;
      res.status(upstream.status).json({ error: fullErr });
      return;
    }

    const contentType = upstream.headers.get('content-type') || '';
    if (contentType.includes('text/html')) {
      const htmlSnippet = await upstream.text().catch(() => '');
      const msg = formatUpstreamChatError(upstream.status, htmlSnippet);
      if (await tryFallbackIfAllowed(msg)) return;
      res.status(502).json({ error: msg });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');

    const roleStripper = makeRolePrefixStripper();

    if (contentType.includes('application/json')) {
      const data = (await upstream.json()) as {
        choices?: Array<{ message?: { content?: string }; text?: string }>;
        message?: { content?: string };
        response?: string;
      };
      const text =
        data.choices?.[0]?.message?.content ||
        data.choices?.[0]?.text ||
        data.message?.content ||
        data.response ||
        '';
      const cleanText = text ? text.replace(LEADING_ROLE_PREFIX, '') : '';
      if (cleanText) {
        writeSseEvent(res, { token: cleanText });
      } else {
        writeSseEvent(res, {
          error: `El modelo "${modelName}" devolvió una respuesta vacía.`,
        });
      }
      writeSseEvent(res, { done: true, model: modelName });
      res.end();
      return;
    }

    if (!upstream.body) {
      writeSseEvent(res, { error: 'Stream vacío desde el servidor de chat.' });
      res.end();
      return;
    }

    const reader = upstream.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let receivedTokens = 0;

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) continue;
        const dataPart = line.startsWith('data:') ? line.slice(5).trim() : line;
        if (!dataPart || dataPart === '[DONE]') continue;
        try {
          const parsed = JSON.parse(dataPart) as {
            choices?: Array<{
              delta?: { content?: string };
              message?: { content?: string };
              text?: string;
            }>;
            message?: { content?: string };
            response?: string;
            error?: string | { message?: string; code?: number | string };
          };
          if (parsed.error) {
            const errMsg =
              typeof parsed.error === 'string'
                ? parsed.error
                : parsed.error.message || JSON.stringify(parsed.error);
            writeSseEvent(res, { error: errMsg });
            res.end();
            return;
          }
          const token =
            parsed.choices?.[0]?.delta?.content ??
            parsed.choices?.[0]?.message?.content ??
            parsed.choices?.[0]?.text ??
            parsed.message?.content ??
            parsed.response ??
            '';
          if (token) {
            const cleanToken = roleStripper.push(token);
            if (cleanToken) {
              receivedTokens += 1;
              writeSseEvent(res, { token: cleanToken });
            }
          }
        } catch {
          // Ignore keepalive chunks
        }
      }
    }

    if (buffer.trim()) {
      const tailPart = buffer.trim().startsWith('data:')
        ? buffer.trim().slice(5).trim()
        : buffer.trim();
      if (tailPart && tailPart !== '[DONE]') {
        try {
          const parsedTail = JSON.parse(tailPart) as {
            choices?: Array<{
              delta?: { content?: string };
              message?: { content?: string };
              text?: string;
            }>;
            message?: { content?: string };
            response?: string;
          };
          const tailToken =
            parsedTail.choices?.[0]?.delta?.content ??
            parsedTail.choices?.[0]?.message?.content ??
            parsedTail.choices?.[0]?.text ??
            parsedTail.message?.content ??
            parsedTail.response ??
            '';
          if (tailToken) {
            const cleanTail = roleStripper.push(tailToken);
            if (cleanTail) {
              receivedTokens += 1;
              writeSseEvent(res, { token: cleanTail });
            }
          }
        } catch {
          // ignore trailing partial chunk
        }
      }
    }

    const leftover = roleStripper.flush();
    if (leftover) {
      receivedTokens += 1;
      writeSseEvent(res, { token: leftover });
    }

    if (receivedTokens === 0) {
      writeSseEvent(res, {
        error: `El modelo "${modelName}" terminó sin emitir texto.`,
      });
    } else {
      writeSseEvent(res, { done: true, model: modelName });
    }
    res.end();
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'No se pudo conectar al modelo de chat.';
    if (!res.headersSent) {
      if (await tryFallbackIfAllowed(message)) return;
      res.status(502).json({ error: message });
    } else {
      writeSseEvent(res, { error: message });
      res.end();
    }
  }
}

async function startServer(): Promise<void> {
  ensureDataDirs();
  migrateLegacyPhotos();
  const app = express();
  app.set('trust proxy', 1);
    // La configuracion ya se normaliza y deduplica; 2 MB alcanza de sobra para
  // settings, workspace y mensajes, y evita picos de memoria en una VPS de 2 GB.
  app.use(express.json({ limit: '2mb' }));

  const configuredOrigins = new Set(
    (process.env.ALLOWED_ORIGINS || '*')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  );

  const isAllowedBridgeCorsOrigin = (origin: string | undefined): boolean => {
    if (!origin) return false;
    if (
      configuredOrigins.has('*') ||
      origin === `http://127.0.0.1:${PORT}` ||
      origin === `http://localhost:${PORT}` ||
      origin === 'http://127.0.0.1:8010' ||
      origin === 'http://localhost:8010' ||
      origin === 'http://127.0.0.1:8000' ||
      origin === 'http://localhost:8000' ||
      configuredOrigins.has(origin)
    ) {
      return true;
    }
    try {
      const u = new URL(origin);
      return (
        u.protocol === 'http:' &&
        (u.port === String(PORT) || u.port === '8010' || u.port === '8000') &&
        net.isIPv4(u.hostname) &&
        isPrivateIp(u.hostname)
      );
    } catch {
      return false;
    }
  };

  const applyBridgeCors = (req: Request, res: Response): void => {
    const origin = req.headers.origin;
    if (configuredOrigins.has('*')) {
      res.setHeader('Access-Control-Allow-Origin', origin || '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type, Authorization, x-api-key, X-Telegram-Init-Data'
      );
      res.setHeader('Access-Control-Expose-Headers', '*');
      res.setHeader('Vary', 'Origin');
      return;
    }
    if (isAllowedBridgeCorsOrigin(origin) && origin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type, Authorization, x-api-key, X-Telegram-Init-Data'
      );
      res.setHeader('Access-Control-Expose-Headers', '*');
      res.setHeader('Vary', 'Origin');
    }
  };

  interface VerifiedTelegramUser {
    id: number;
    first_name?: string;
    username?: string;
  }

  const getAllowedTelegramUserIds = (): string[] =>
    (process.env.TELEGRAM_ALLOWED_USER_IDS || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

  const verifyTelegramInitData = (
    rawInitData: string
  ): { ok: true; user: VerifiedTelegramUser } | { ok: false; status: number; error: string } => {
    const botToken = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
    if (!botToken) {
      return { ok: false, status: 400, error: 'TELEGRAM_BOT_TOKEN no configurado.' };
    }
    const params = new URLSearchParams(rawInitData);
    const hash = params.get('hash') || '';
    if (!hash) {
      return { ok: false, status: 401, error: 'Falta hash de Telegram initData.' };
    }

    const pairs: string[] = [];
    params.forEach((value, key) => {
      if (key !== 'hash') {
        pairs.push(`${key}=${value}`);
      }
    });
    pairs.sort();
    const dataCheckString = pairs.join('\n');

    const secretKey = crypto
      .createHmac('sha256', 'WebAppData')
      .update(botToken)
      .digest();
    const computedHash = crypto
      .createHmac('sha256', secretKey)
      .update(dataCheckString)
      .digest('hex');

    const a = Buffer.from(computedHash, 'hex');
    const b = Buffer.from(hash, 'hex');
    if (a.length !== b.length || a.length === 0 || !crypto.timingSafeEqual(a, b)) {
      return { ok: false, status: 401, error: 'Firma de Telegram Mini App inválida.' };
    }

    const rawUser = params.get('user');
    if (!rawUser) {
      return { ok: false, status: 401, error: 'Falta el usuario en Telegram initData.' };
    }
    try {
      const user = JSON.parse(rawUser) as VerifiedTelegramUser;
      if (!user?.id) {
        return { ok: false, status: 401, error: 'Usuario de Telegram inválido.' };
      }
      const allowed = getAllowedTelegramUserIds();
      if (allowed.length > 0 && !allowed.includes(String(user.id))) {
        return { ok: false, status: 403, error: 'Tu usuario de Telegram no está autorizado en esta Mini App.' };
      }
      return { ok: true, user };
    } catch {
      return { ok: false, status: 401, error: 'Datos de usuario de Telegram inválidos.' };
    }
  };

  const resolveTelegramContext = (
    req: Request,
    res: Response
  ): { allowed: true; telegramUserId?: number } | { allowed: false } => {
    const botToken = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
    const allowedIds = getAllowedTelegramUserIds();
    const rawInitData =
      typeof req.headers['x-telegram-init-data'] === 'string'
        ? req.headers['x-telegram-init-data'].trim()
        : '';

    if (!botToken) {
      return { allowed: true };
    }

    if (!rawInitData) {
      if (allowedIds.length > 0) {
        res.status(403).json({
          error: 'Acceso restringido: abre la app desde tu bot autorizado de Telegram.',
        });
        return { allowed: false };
      }
      return { allowed: true };
    }

    const verified = verifyTelegramInitData(rawInitData);
    if (!verified.ok) {
      res.status(verified.status).json({ error: verified.error });
      return { allowed: false };
    }
    return { allowed: true, telegramUserId: verified.user.id };
  };

  const getScopedFiles = (telegramUserId?: number) => {
    if (!telegramUserId) {
      return {
        workspaceFile: WORKSPACE_FILE,
        settingsFile: SETTINGS_FILE,
        ollamaConfigFile: OLLAMA_CONFIG_FILE,
        userProfileFile: USER_PROFILE_FILE,
        sceneStateFile: SCENE_STATE_FILE,
        adultPresetsFile: ADULT_CHAT_PRESETS_FILE,
      };
    }
    const workspaceFile = path.join(TELEGRAM_DATA_DIR, `workspace-${telegramUserId}.json`);
    const settingsFile = path.join(TELEGRAM_DATA_DIR, `settings-${telegramUserId}.json`);
    const ollamaConfigFile = path.join(TELEGRAM_DATA_DIR, `ollama-config-${telegramUserId}.json`);
    const userProfileFile = path.join(TELEGRAM_DATA_DIR, `user-profile-${telegramUserId}.json`);
    const sceneStateFile = path.join(TELEGRAM_DATA_DIR, `scene-state-${telegramUserId}.json`);
    const adultPresetsFile = path.join(TELEGRAM_DATA_DIR, `adult-chat-presets-${telegramUserId}.json`);
    const allowedIds = getAllowedTelegramUserIds();
    const copyIfSingleUser = (target: string, source: string) => {
      if (
        allowedIds.length === 1 &&
        allowedIds[0] === String(telegramUserId) &&
        !fs.existsSync(target) &&
        fs.existsSync(source)
      ) {
        fs.copyFileSync(source, target);
      }
    };
    copyIfSingleUser(workspaceFile, WORKSPACE_FILE);
    copyIfSingleUser(settingsFile, SETTINGS_FILE);
    copyIfSingleUser(ollamaConfigFile, OLLAMA_CONFIG_FILE);
    copyIfSingleUser(userProfileFile, USER_PROFILE_FILE);
    copyIfSingleUser(sceneStateFile, SCENE_STATE_FILE);
    copyIfSingleUser(adultPresetsFile, ADULT_CHAT_PRESETS_FILE);
    return {
      workspaceFile,
      settingsFile,
      ollamaConfigFile,
      userProfileFile,
      sceneStateFile,
      adultPresetsFile,
    };
  };

  app.use('/api', (req: Request, res: Response, next) => {
    if (req.path === '/health' || req.method === 'OPTIONS') {
      next();
      return;
    }
    if (
      req.path.startsWith('/wav-voices/file/') ||
      req.path.startsWith('/avatars/file/') ||
      req.path.startsWith('/photos/file/')
    ) {
      next();
      return;
    }
    const ctx = resolveTelegramContext(req, res);
    if (!ctx.allowed) return;
    res.locals.telegramUserId = ctx.telegramUserId;
    next();
  });

  const sendHealth = (req: Request, res: Response): void => {
    applyBridgeCors(req, res);
    const chatterboxUrl = getConfiguredChatterboxUrl();
    res.json({
      ok: true,
      service: 'sillytavern-voice',
      node: process.version,
      hasElevenLabsKey: Boolean(getElevenLabsApiKey()),
      hasChatterboxUrl: Boolean(chatterboxUrl),
      chatterboxUrlConfigured: chatterboxUrl,
      hasCustomChatKey: Boolean(process.env.CUSTOM_CHAT_API_KEY?.trim()),
      hasTtsApiKey: Boolean(process.env.TTS_API_KEY?.trim()),
      defaultTtsEngine: getDefaultTtsEngine(),
      defaultVoice: process.env.DEFAULT_VOICE?.trim() || 'camila-ar',
      wavCount: listWavVoices().length,
    });
  };

  app.get('/health', sendHealth);
  app.get('/api/health', sendHealth);

  // Unified Workspace JSON persistence (1 single file on server, scoped per Telegram user when verified)
  app.get('/api/workspace', (_req: Request, res: Response) => {
    try {
      const { workspaceFile } = getScopedFiles(
        res.locals.telegramUserId as number | undefined
      );
      if (!fs.existsSync(workspaceFile)) {
        res.json({ workspace: null });
        return;
      }
      const raw = fs.readFileSync(workspaceFile, 'utf-8');
      res.json({ workspace: JSON.parse(raw) });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'No se pudo leer workspace.json',
      });
    }
  });

  app.put('/api/workspace', (req: Request, res: Response) => {
    try {
      ensureDataDirs();
      const { workspaceFile } = getScopedFiles(
        res.locals.telegramUserId as number | undefined
      );
      const body = req.body;
      if (!body || typeof body !== 'object') {
        res.status(400).json({ error: 'El cuerpo del workspace JSON es inválido.' });
        return;
      }
      // GET /api/workspace devuelve { workspace: {...} }: si alguien reenvía ese
      // sobre tal cual, se desanida para no duplicar el nivel en el archivo.
      const onlyKey = Object.keys(body as Record<string, unknown>);
      const payload =
        onlyKey.length === 1 &&
        onlyKey[0] === 'workspace' &&
        (body as Record<string, unknown>).workspace &&
        typeof (body as Record<string, unknown>).workspace === 'object'
          ? ((body as Record<string, unknown>).workspace as Record<string, unknown>)
          : body;
      fs.writeFileSync(workspaceFile, JSON.stringify(payload, null, 2), 'utf-8');
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'No se pudo guardar workspace.json',
      });
    }
  });

  app.delete('/api/workspace', (_req: Request, res: Response) => {
    try {
      const { workspaceFile } = getScopedFiles(
        res.locals.telegramUserId as number | undefined
      );
      if (fs.existsSync(workspaceFile)) {
        fs.unlinkSync(workspaceFile);
      }
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'No se pudo borrar workspace.json',
      });
    }
  });

  // Normaliza el payload de settings: evita listas de presets duplicadas o
  // gigantes (bug de crecimiento exponencial) y descarta entradas inválidas.
  const normalizeSettingsPayload = (input: unknown): Record<string, unknown> | null => {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
    const source: Record<string, unknown> = { ...(input as Record<string, unknown>) };
    const presets = source.motorPresets;
    if (presets && typeof presets === 'object' && !Array.isArray(presets)) {
      const raw = presets as Record<string, unknown>;
      const cleanList = (value: unknown): unknown[] => {
        if (!Array.isArray(value)) return [];
        const seen = new Set<string>();
        const out: unknown[] = [];
        for (const item of value) {
          if (!item || typeof item !== 'object') continue;
          const id = (item as { id?: unknown }).id;
          if (typeof id !== 'string' || !id || seen.has(id)) continue;
          seen.add(id);
          out.push(item);
          if (out.length >= 500) break;
        }
        return out;
      };
      source.motorPresets = {
        chatPresets: cleanList(raw.chatPresets),
        imagePresets: cleanList(raw.imagePresets),
        ttsPresets: cleanList(raw.ttsPresets),
      };
    }
    return source;
  };

  app.get('/api/settings', (_req: Request, res: Response) => {
    try {
      const { settingsFile } = getScopedFiles(
        res.locals.telegramUserId as number | undefined
      );
      if (!fs.existsSync(settingsFile)) {
        res.json({ settings: null });
        return;
      }
      const raw = fs.readFileSync(settingsFile, 'utf-8');
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const nested =
        parsed && typeof parsed === 'object' && parsed.settings && typeof parsed.settings === 'object'
          ? (parsed.settings as Record<string, unknown>)
          : parsed;
      res.json({ settings: normalizeSettingsPayload(nested) });
    } catch {
      res.json({ settings: null });
    }
  });

  app.put('/api/settings', (req: Request, res: Response) => {
    try {
      ensureDataDirs();
      const { settingsFile } = getScopedFiles(
        res.locals.telegramUserId as number | undefined
      );
      const body = req.body;
      const normalized = normalizeSettingsPayload(
        body && typeof body === 'object' && body.settings ? body.settings : body
      );
      if (!normalized) {
        res.status(400).json({ error: 'Configuración inválida.' });
        return;
      }
      fs.writeFileSync(settingsFile, JSON.stringify(normalized, null, 2), 'utf-8');
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'No se pudo guardar settings.json',
      });
    }
  });

  // Block 2: User profile persistence (/api/profile)
  app.get('/api/profile', (_req: Request, res: Response) => {
    try {
      const { userProfileFile } = getScopedFiles(
        res.locals.telegramUserId as number | undefined
      );
      if (!fs.existsSync(userProfileFile)) {
        res.json({ profile: createDefaultUserProfile() });
        return;
      }
      const raw = JSON.parse(fs.readFileSync(userProfileFile, 'utf-8'));
      res.json({ profile: migrateUserProfile(raw) });
    } catch {
      res.json({ profile: createDefaultUserProfile() });
    }
  });

  app.put('/api/profile', (req: Request, res: Response) => {
    try {
      const body = req.body;
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        res.status(400).json({ error: 'Perfil de usuario inválido.' });
        return;
      }
      ensureDataDirs();
      const { userProfileFile } = getScopedFiles(
        res.locals.telegramUserId as number | undefined
      );
      const migrated = migrateUserProfile(body);
      fs.writeFileSync(userProfileFile, JSON.stringify(migrated, null, 2), 'utf-8');
      res.json({ ok: true, profile: migrated });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'No se pudo guardar user-profile.json',
      });
    }
  });

  // Block 3 & 5: Scene state persistence per character (/api/scene-state)
  const readSceneStatesMap = (sceneStateFile: string): Record<string, SceneState> => {
    if (!fs.existsSync(sceneStateFile)) return {};
    try {
      const raw = JSON.parse(fs.readFileSync(sceneStateFile, 'utf-8')) as Record<string, unknown>;
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
      const out: Record<string, SceneState> = {};
      for (const [charId, val] of Object.entries(raw)) {
        if (!charId.trim()) continue;
        out[charId] = migrateSceneState(val, { id: charId });
      }
      return out;
    } catch {
      return {};
    }
  };

  app.get('/api/scene-state', (_req: Request, res: Response) => {
    const { sceneStateFile } = getScopedFiles(
      res.locals.telegramUserId as number | undefined
    );
    res.json({ scenes: readSceneStatesMap(sceneStateFile) });
  });

  app.put('/api/scene-state', (req: Request, res: Response) => {
    try {
      const body = (req.body || {}) as {
        characterId?: string;
        scene?: unknown;
        scenes?: Record<string, unknown>;
      };
      ensureDataDirs();
      const { sceneStateFile } = getScopedFiles(
        res.locals.telegramUserId as number | undefined
      );
      const current = readSceneStatesMap(sceneStateFile);

      if (body.characterId && body.scene && typeof body.scene === 'object') {
        const cleanId = body.characterId.trim();
        current[cleanId] = migrateSceneState(body.scene, { id: cleanId });
      } else if (body.scenes && typeof body.scenes === 'object') {
        for (const [charId, rawScene] of Object.entries(body.scenes)) {
          if (!charId.trim()) continue;
          current[charId.trim()] = migrateSceneState(rawScene, { id: charId.trim() });
        }
      } else {
        res.status(400).json({ error: 'Formato inválido para guardar scene-state.' });
        return;
      }

      fs.writeFileSync(sceneStateFile, JSON.stringify(current, null, 2), 'utf-8');
      res.json({ ok: true, scenes: current });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'No se pudo guardar scene-state.json',
      });
    }
  });

  // Registro de servicios Kaggle: los notebooks anuncian su tunel al abrirse.
  app.post('/api/kaggle/register', (req: Request, res: Response) => {
    if (!bridgeKeyAllowed(req, res)) return;
    try {
      const body = (req.body || {}) as {
        service?: unknown;
        url?: unknown;
        models?: unknown;
      };
      if (!isKaggleServiceName(body.service)) {
        res.status(400).json({
          error: 'Servicio invalido. Usá "sd", "generator" o "completer".',
        });
        return;
      }
      const rawUrl = typeof body.url === 'string' ? body.url.trim() : '';
      if (!rawUrl) {
        res.status(400).json({ error: 'Falta la URL del servicio Kaggle.' });
        return;
      }
      const normalized = normalizeHttpUrl(rawUrl);
      let parsed: URL;
      try {
        parsed = new URL(normalized);
      } catch {
        res.status(400).json({ error: 'La URL del servicio Kaggle no es valida.' });
        return;
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        res.status(400).json({ error: 'La URL debe ser http:// o https://.' });
        return;
      }
      if (normalized.length > 500) {
        res.status(400).json({ error: 'La URL del servicio es demasiado larga.' });
        return;
      }
      const models = Array.isArray(body.models)
        ? body.models
            .filter((m): m is string => typeof m === 'string')
            .map((m) => m.trim())
            .filter(Boolean)
            .slice(0, 50)
        : [];
      const services = readKaggleServices();
      const record: KaggleServiceRecord = {
        service: body.service,
        url: normalized.replace(/\/+$/, ''),
        models,
        updatedAt: new Date().toISOString(),
      };
      services[body.service] = record;
      writeKaggleServices(services);
      res.json({ ok: true, service: record });
    } catch (err) {
      res.status(500).json({
        error:
          err instanceof Error
            ? err.message
            : 'No se pudo registrar el servicio Kaggle.',
      });
    }
  });

  app.get('/api/kaggle/services', (_req: Request, res: Response) => {
    try {
      const services = Object.values(readKaggleServices()).sort((a, b) =>
        a.service.localeCompare(b.service)
      );
      res.json({ services });
    } catch (err) {
      res.status(500).json({
        error:
          err instanceof Error
            ? err.message
            : 'No se pudieron listar los servicios Kaggle.',
      });
    }
  });

  app.delete('/api/kaggle/services/:service', (req: Request, res: Response) => {
    if (!bridgeKeyAllowed(req, res)) return;
    try {
      const service = req.params.service;
      if (!isKaggleServiceName(service)) {
        res.status(400).json({
          error: 'Servicio invalido. Usá "sd", "generator" o "completer".',
        });
        return;
      }
      const services = readKaggleServices();
      if (!services[service]) {
        res.status(404).json({ error: 'Ese servicio no estaba registrado.' });
        return;
      }
      delete services[service];
      writeKaggleServices(services);
      res.json({ ok: true, removed: service });
    } catch (err) {
      res.status(500).json({
        error:
          err instanceof Error
            ? err.message
            : 'No se pudo borrar el servicio Kaggle.',
      });
    }
  });

  // Block 5: Character photo serving & generation (aspect 3:4, low-res, 8-turn cooldown)
  app.get('/api/photos/file/:filename', (req: Request, res: Response) => {
    const rawName = path.basename((req.params.filename || '').trim());
    if (!/^[a-z0-9_-]+\.(png|jpe?g|webp)$/i.test(rawName)) {
      res.status(400).json({ error: 'Nombre de foto inválido.' });
      return;
    }
    const fullPath = path.resolve(PHOTOS_DIR, rawName);
    if (!fullPath.startsWith(PHOTOS_DIR + path.sep)) {
      res.status(403).json({ error: 'Ruta de foto prohibida.' });
      return;
    }
    if (!fs.existsSync(fullPath)) {
      res.status(404).json({ error: 'Foto no encontrada.' });
      return;
    }
    const lower = rawName.toLowerCase();
    const mime = lower.endsWith('.jpg') || lower.endsWith('.jpeg')
      ? 'image/jpeg'
      : lower.endsWith('.webp')
        ? 'image/webp'
        : 'image/png';
    res.setHeader('Content-Type', mime);
    res.sendFile(fullPath);
  });

  /* ----------------------------- Galería ----------------------------- */

  app.get('/api/galeria', (req: Request, res: Response) => {
    try {
      const personajeId =
        typeof req.query.personajeId === 'string' ? req.query.personajeId.trim() : '';
      const store = readGaleriaStore();
      const items = store.items
        .filter((it) => (personajeId ? it.personajeId === personajeId : true))
        .slice()
        .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
      res.json({ ok: true, personajeId: personajeId || null, count: items.length, items });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'No se pudo leer la galería.',
      });
    }
  });

  app.get('/api/galeria/file/:personajeId/:filename', (req: Request, res: Response) => {
    const slug = safePersonajeSlug(String(req.params.personajeId || ''));
    const filename = path.basename(String(req.params.filename || '').trim());
    if (!/^[a-zA-Z0-9_-]+\.(png|jpe?g|webp|mp4|webm|mov)$/i.test(filename)) {
      res.status(400).json({ ok: false, error: 'Nombre de archivo inválido.' });
      return;
    }
    const dir = path.resolve(MEDIA_DIR, slug);
    const fullPath = path.resolve(dir, filename);
    if (!fullPath.startsWith(dir + path.sep) || !fs.existsSync(fullPath)) {
      res.status(404).json({ ok: false, error: 'Foto no encontrada.' });
      return;
    }
    const lower = filename.toLowerCase();
    const mime = lower.endsWith('.mp4')
      ? 'video/mp4'
      : lower.endsWith('.webm')
        ? 'video/webm'
        : lower.endsWith('.mov')
          ? 'video/quicktime'
          : lower.endsWith('.jpg') || lower.endsWith('.jpeg')
            ? 'image/jpeg'
            : lower.endsWith('.webp')
              ? 'image/webp'
              : 'image/png';
    res.setHeader('Content-Type', mime);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.sendFile(fullPath);
  });

  app.delete('/api/galeria/:id', (req: Request, res: Response) => {
    try {
      const id = String(req.params.id || '').trim();
      const store = readGaleriaStore();
      const item = store.items.find((it) => it.id === id);
      if (!item) {
        res.status(404).json({ ok: false, error: 'No existe esa foto en la galería.' });
        return;
      }
      store.items = store.items.filter((it) => it.id !== id);
      writeGaleriaStore(store);
      if (req.query.borrarArchivo === '1' && item.archivo) {
        const full = path.resolve(DATA_DIR, item.archivo);
        if (full.startsWith(MEDIA_DIR + path.sep) && fs.existsSync(full)) {
          fs.unlinkSync(full);
        }
      }
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'No se pudo borrar la foto.',
      });
    }
  });

  // Importa manualmente las fotos planas de data/photos a la galería de un
  // personaje concreto (las viejas no tienen personajeId asociado).
  app.post('/api/galeria/import-legacy', (req: Request, res: Response) => {
    try {
      const body = (req.body || {}) as { personajeId?: string; etiqueta?: string };
      const charId = String(body.personajeId || '').trim();
      if (!charId) {
        res.status(400).json({ ok: false, error: 'Falta personajeId.' });
        return;
      }
      const etiqueta = String(body.etiqueta || 'historial').trim() || 'historial';
      const slug = safePersonajeSlug(charId);
      const dir = path.resolve(MEDIA_DIR, slug);
      fs.mkdirSync(dir, { recursive: true });
      const store = readGaleriaStore();
      const known = new Set(store.items.map((it) => it.archivo));
      let added = 0;
      for (const name of fs.readdirSync(PHOTOS_DIR)) {
        if (!/^[a-z0-9_-]+\.(png|jpe?g|webp)$/i.test(name)) continue;
        const src = path.resolve(PHOTOS_DIR, name);
        const target = path.resolve(dir, name);
        const rel = path.relative(DATA_DIR, target);
        if (known.has(rel)) continue;
        fs.copyFileSync(src, target);
        const id = `img_${slug}_${name.replace(/\.[a-z0-9]+$/i, '')}`;
        if (store.items.some((it) => it.id === id)) continue;
        store.items.push({
          id,
          personajeId: charId,
          prompt: '',
          promptBase: 'Foto previa importada desde data/photos',
          archivo: rel,
          url: `/api/galeria/file/${encodeURIComponent(slug)}/${encodeURIComponent(name)}`,
          modelo: 'sd-turbo',
          trigger: 'legacy',
          etiqueta,
          createdAt: new Date().toISOString(),
        });
        known.add(rel);
        added += 1;
      }
      if (added > 0) writeGaleriaStore(store);
      res.json({ ok: true, importadas: added, personajeId: charId });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'No se pudieron importar las fotos.',
      });
    }
  });

  // Encola una foto pedida desde el chat. Responde al instante con jobId para
  // que el chat siga usable mientras sd-turbo (CPU) trabaja.
  app.post('/api/galeria/generate', (req: Request, res: Response) => {
    try {
      const body = (req.body || {}) as {
        personajeId?: string;
        personaje?: Partial<CharacterCard>;
        sceneState?: Partial<SceneState>;
        mensajeUsuario?: string;
        mensajeId?: string;
        etiqueta?: string;
        image?: string;
        initImageBase64?: string;
        strength?: number;
        adultMode?: boolean;
        adultPresetId?: string;
        adultPreset?: unknown;
        imageConfig?: Partial<ImageGenConfig>;
      };

      let character: CharacterCard | null = null;
      if (body.personaje && body.personaje.id) {
        character = body.personaje as CharacterCard;
      } else {
        const personajeId = String(body.personajeId || '').trim();
        if (personajeId) {
          try {
            const ws = JSON.parse(fs.readFileSync(WORKSPACE_FILE, 'utf-8')) as {
              personajes?: CharacterCard[];
            };
            character =
              ws.personajes?.find((p) => p.id === personajeId || p.name === personajeId) ||
              null;
          } catch {
            character = null;
          }
        }
      }
      if (!character?.id) {
        res.status(400).json({ ok: false, error: 'Falta personajeId válido.' });
        return;
      }

      const request = parsePhotoRequest(String(body.mensajeUsuario || ''));
      const photoRequest = {
        ...request,
        isPhotoRequest: true,
        etiqueta:
          (typeof body.etiqueta === 'string' && body.etiqueta.trim()) ||
          request.etiqueta ||
          'selfie',
      };
      const scene = migrateSceneState(
        (body.sceneState || {}) as SceneState,
        character
      );
      const adultPreset = resolveAdultPresetFromBody({
        adultPresetId: body.adultPresetId,
        adultPreset: body.adultPreset,
        character,
      });
      const adultMode = body.adultMode === true || Boolean(adultPreset);
      const jobId = `gjob_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
      const job: GalleryJob = {
        id: jobId,
        status: 'queued',
        personajeId: character.id,
        personajeNombre: character.name || character.id,
        mensajeId: body.mensajeId,
        createdAt: Date.now(),
        character,
        scene,
        request: photoRequest,
        image:
          normalizeImageDataUrl(body.image || body.initImageBase64) ||
          resolveAvatarImageDataUrl(character.avatar),
        strength: typeof body.strength === 'number' ? body.strength : 0.45,
        adultMode,
        adultPreset,
        imageConfig: body.imageConfig,
      };
      galleryJobs.set(jobId, job);
      galleryQueue.push(jobId);
      void pumpGalleryQueue();
      res.status(202).json({
        ok: true,
        jobId,
        status: 'queued',
        personajeId: character.id,
        detalle: buildGalleryPrompt({
          character,
          scene,
          request: photoRequest,
          adultMode,
          adultPreset,
        }).prompt,
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'No se pudo encolar la foto.',
      });
    }
  });

  app.get('/api/galeria/job/:jobId', (req: Request, res: Response) => {
    const job = galleryJobs.get(String(req.params.jobId || ''));
    if (!job) {
      res.status(404).json({ ok: false, status: 'not_found', error: 'Job inexistente o expirado.' });
      return;
    }
    res.json({
      ok: job.status !== 'error',
      jobId: job.id,
      status: job.status,
      personajeId: job.personajeId,
      item: job.item || null,
      error: job.error || null,
      elapsedMs: (job.finishedAt || Date.now()) - (job.startedAt || job.createdAt),
    });
  });

  /* --------------------------- Sugerencias --------------------------- */

  const suggestCache = new Map<
    string,
    { at: number; items: Array<{ text: string; kind: 'text' | 'photo' }> }
  >();
  const SUGGEST_CACHE_TTL_MS = 10 * 60 * 1000;

  app.post('/api/suggest', async (req: Request, res: Response) => {
    const startedAt = Date.now();
    try {
      const body = (req.body || {}) as {
        personajeId?: string;
        characterId?: string;
        chatId?: string;
        personajeNombre?: string;
        characterName?: string;
        userName?: string;
        ultimosMensajes?: Array<{ role?: string; content?: string }>;
        recentMessages?: Array<{ role?: string; content?: string }>;
        lastAssistantMessage?: string;
        count?: number;
      };
      const personajeId = String(body.personajeId || body.characterId || '').trim();
      const chatId = String(body.chatId || personajeId || '').trim();
      const count = Math.min(4, Math.max(1, Number(body.count) || 3));
      const messages = Array.isArray(body.ultimosMensajes)
        ? body.ultimosMensajes
        : Array.isArray(body.recentMessages)
          ? body.recentMessages
          : [];
      const normalizedMessages = messages
        .filter((m) => m && typeof m.content === 'string')
        .slice(-4)
        .map((m) => ({
          role: m.role === 'assistant' ? 'assistant' : 'user',
          content: String(m.content).slice(0, 600),
        }));
      const lastFromBody = String(body.lastAssistantMessage || '').trim();
      const lastAssistant =
        lastFromBody ||
        [...normalizedMessages].reverse().find((m) => m.role === 'assistant')?.content ||
        '';
      const lastAny =
        normalizedMessages[normalizedMessages.length - 1]?.content || lastAssistant;

      const cacheKey = `${chatId}:${crypto
        .createHash('sha1')
        .update(lastAny || lastAssistant || 'vacio')
        .digest('hex')}`;
      const cached = suggestCache.get(cacheKey);
      if (cached && Date.now() - cached.at < SUGGEST_CACHE_TTL_MS) {
        const out = cached.items.slice(0, count);
        res.json({
          ok: true,
          sugerencias: out.map((it) => it.text),
          suggestions: out.map((it, idx) => ({ id: `s${idx + 1}`, ...it })),
          cached: true,
          model: null,
          latencyMs: Date.now() - startedAt,
        });
        return;
      }

      let chatConfig: any = {};
      try {
        const settings = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf-8'));
        chatConfig = settings?.chatConfig || {};
      } catch {
        chatConfig = {};
      }
      const baseUrl = normalizeChatBaseUrl(String(chatConfig.customBaseUrl || ''));
      const model = String(chatConfig.customModel || '').trim();
      const canUseLlm =
        baseUrl && model && !isOpenRouterEndpoint(baseUrl);

      let items: Array<{ text: string; kind: 'text' | 'photo' }> | null = null;
      let modelUsed: string | null = null;

      if (canUseLlm) {
        const characterName = String(
          body.personajeNombre || body.characterName || 'el personaje'
        ).trim();
        const userName = String(body.userName || 'el usuario').trim();
        const recentText = normalizedMessages
          .map(
            (m) => `${m.role === 'assistant' ? characterName : userName}: ${m.content}`
          )
          .join('\n');
        const systemPrompt = `Sos ${userName} en un chat de rol privado con ${characterName}. Escribís lo que ${userName} le contestaría.
Devolvé SOLO 3 frases separadas por | en una sola línea. Cada frase: 4 a 8 palabras, primera persona, voseo rioplatense, concreta y distinta de las otras. Reaccioná a lo último que dijo ${characterName}. Sin comillas, sin asteriscos, sin numeración.
Ejemplos:
${characterName}: El bar ya cierra, ¿te quedás? -> Me quedo hasta que cierres. | ¿Me hacés un café antes? | Quiero verte de cerca.
${characterName}: Estoy cansada de limpiar vasos. -> Dejá eso y vení acá. | Te preparo algo para comer. | Contame qué te tiene así.`;
        const userPrompt = `${characterName}: ${lastAssistant.slice(0, 400) || "Hola"}`;

        // Por defecto usa el mismo modelo del chat (ya cargado en Ollama): no
        // fuerza un swap de modelos en una VPS de 16 GB y responde en ~2 s.
        const suggestModel = String(process.env.SUGGEST_MODEL || model || "").trim();

        try {
          const upstream = await fetch(`${baseUrl}/api/chat`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              model: suggestModel || model,
              stream: false,
              keep_alive: '30m',
              messages: [
                { role: 'system', content: systemPrompt },
                { role: 'user', content: userPrompt },
              ],
              options: {
                temperature: 0.85,
                top_p: 0.92,
                num_predict: 48,
                num_ctx: 8192,
              },
            }),
            signal: AbortSignal.timeout(12000),
          });
          if (upstream.ok) {
            const data: any = await upstream.json().catch(() => null);
            const content = String(data?.message?.content || data?.response || '').trim();
            const lines = content
              .split(/[|\n]+/)
              .map((line) => line.replace(/^\s*\d+[\.\)\-:]\s*/, "").trim())
              .filter(Boolean);
            if (lines.length >= 1) {
              items = finalizeSuggestions(lines, count, lastAssistant);
              modelUsed = suggestModel || model;
            }
          }
        } catch (err) {
          console.warn(
            '[suggest] LLM no disponible, uso fallback:',
            err instanceof Error ? err.message : String(err)
          );
        }
      }

      if (!items || items.length === 0) {
        items = finalizeSuggestions(
          buildFallbackSuggestions(lastAny)
            .filter((it) => it.kind !== "photo")
            .map((it) => it.text),
          count,
          lastAny
        );
        modelUsed = null;
      }

      suggestCache.set(cacheKey, { at: Date.now(), items });
      res.json({
        ok: true,
        sugerencias: items.map((it) => it.text),
        suggestions: items.map((it, idx) => ({ id: `s${idx + 1}`, ...it })),
        cached: false,
        model: modelUsed,
        latencyMs: Date.now() - startedAt,
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        sugerencias: [],
        suggestions: [],
        error: err instanceof Error ? err.message : 'No se pudieron generar sugerencias.',
      });
    }
  });

  app.post('/api/photos/test', async (req: Request, res: Response) => {
    try {
      const body = (req.body || {}) as { endpointUrl?: string };
      const rawEndpoint = (
        body.endpointUrl?.trim() ||
        process.env.IMAGE_ENDPOINT_URL?.trim() ||
        getRegisteredKaggleUrl('sd') ||
        ''
      ).trim();

      if (!rawEndpoint) {
        res.status(400).json({
          ok: false,
          error:
            'Falta la URL de Automatic1111 (pegá la URL de Colab https://....trycloudflare.com).',
        });
        return;
      }

      const validated = await validateExternalUrl(
        normalizeHttpUrl(rawEndpoint),
        process.env.IMAGE_ENDPOINT_URL?.trim()
      );
      const root = validated
        .toString()
        .replace(/\/+$/, '')
        .replace(/\/sdapi\/v1\/(txt2img|sd-models)$/i, '');
      const modelsUrl = `${root}/sdapi/v1/sd-models`;
      const isTunnel = isTunnelHost(validated.hostname);

      const sdRes = await fetch(modelsUrl, {
        method: 'GET',
        headers: buildTunnelHeaders({ Accept: 'application/json' }),
        signal: AbortSignal.timeout(10000),
      });

      if (sdRes.status === 502 && isTunnel) {
        res.status(502).json({
          ok: false,
          status: 502,
          isTunnel: true,
          error:
            'El túnel Cloudflare respondió 502: el túnel está activo, pero Automatic1111 en Colab todavía está arrancando o no está escuchando con --api en el puerto del túnel.',
        });
        return;
      }

      if (sdRes.status === 530 && isTunnel) {
        res.status(502).json({
          ok: false,
          status: 530,
          isTunnel: true,
          error:
            'El túnel de Google Colab / Cloudflare expiró (HTTP 530). Generá una nueva URL en Colab y pegala acá.',
        });
        return;
      }

      if (!sdRes.ok) {
        res.status(sdRes.status).json({
          ok: false,
          status: sdRes.status,
          isTunnel,
          error: `Automatic1111 respondió HTTP ${sdRes.status} al consultar /sdapi/v1/sd-models.`,
        });
        return;
      }

      const text = await sdRes.text();
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        res.status(502).json({
          ok: false,
          status: 502,
          isTunnel,
          error:
            'El endpoint no devolvió JSON en /sdapi/v1/sd-models (verificá que Automatic1111 esté lanzado con --api y sin pantalla HTML de bloqueo).',
        });
        return;
      }

      const models = Array.isArray(parsed)
        ? parsed
            .map((m) =>
              m && typeof m === 'object'
                ? String(
                    (m as { title?: string; model_name?: string }).title ||
                      (m as { model_name?: string }).model_name ||
                      ''
                  ).trim()
                : ''
            )
            .filter(Boolean)
        : [];

      res.json({
        ok: true,
        status: 200,
        endpointUrl: root,
        modelsCount: models.length,
        models: models.slice(0, 12),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isDnsOrTunnel = /ENOTFOUND|EAI_AGAIN|fetch failed|No se pudo resolver/i.test(msg);
      res.status(502).json({
        ok: false,
        error: isDnsOrTunnel
          ? 'No se pudo conectar al endpoint de Automatic1111 (verificá que el túnel de Colab siga encendido o pegá la nueva URL).'
          : msg,
      });
    }
  });

  app.post('/api/photos/generate', async (req: Request, res: Response) => {
    try {
      const body = (req.body || {}) as {
        character?: Partial<CharacterCard>;
        sceneState?: Partial<SceneState>;
        trigger?: PhotoTriggerKind;
        bypassCooldown?: boolean;
        mode?: 'scene' | 'portrait';
        imageConfig?: Partial<ImageGenConfig>;
        image?: string;
        initImageBase64?: string;
        strength?: number;
        adultMode?: boolean;
        adultPresetId?: string;
        adultPreset?: unknown;
      };
      const char = (body.character || {}) as CharacterCard;
      if (!char.name || !char.name.trim()) {
        res.status(400).json({ error: 'Falta el personaje para generar la foto.' });
        return;
      }

      const mode = body.mode === 'portrait' ? 'portrait' : 'scene';
      const bypassCooldown = body.bypassCooldown === true || mode === 'portrait';
      const adultPreset = resolveAdultPresetFromBody({
        adultPresetId: body.adultPresetId,
        adultPreset: body.adultPreset,
        character: char,
      });
      const adultMode = body.adultMode === true || Boolean(adultPreset);

      const scene = migrateSceneState(body.sceneState, char);
      if (
        !bypassCooldown &&
        scene.hasSentPhotoBefore &&
        scene.turnsSinceLastPhoto < PHOTO_COOLDOWN_TURNS
      ) {
        const remaining = PHOTO_COOLDOWN_TURNS - scene.turnsSinceLastPhoto;
        res.status(200).json({
          ok: false,
          skipped: true,
          reason: 'cooldown',
          cooldownRemaining: remaining,
          error: `Enfriamiento activo (${remaining} turnos restantes antes de la próxima foto automática).`,
        });
        return;
      }

      const allowedTriggers = new Set<PhotoTriggerKind>([
        'explicit',
        'new_place',
        'milestone',
        'random',
      ]);
      const trigger: PhotoTriggerKind =
        body.trigger && allowedTriggers.has(body.trigger) ? body.trigger : 'explicit';

      const built = buildCharacterPhotoPrompt({
        character: char,
        sceneState: scene,
        trigger,
        adultMode,
        adultPreset,
      });

      const reqImgCfg = body.imageConfig || {};
      const sdCfg = resolveSdConfigSafe(reqImgCfg);
      const charSd = characterSdFields(char);
      const styleSuffix = sdCfg.stylePrompt.trim();
      const negativePrompt = combineNegativePrompts([
        sdCfg.negativePrompt,
        charSd.negative,
        adultPreset?.negativeFragment,
        DEFAULT_ADULT_NEGATIVE_PROMPT,
      ]);
      const sceneSubject =
        mode === 'portrait'
          ? [
              `close-up portrait of ${char.name}, ${
                (typeof char.description === 'string' ? char.description : '')
                  .replace(/\{\{char\}\}/gi, char.name)
                  .replace(/\{\{user\}\}/gi, '')
                  .trim()
                  .slice(0, 220) || 'natural expressive face'
              }`,
              'head and shoulders, looking at camera, natural expression',
            ]
              .filter(Boolean)
              .join(', ')
          : built.prompt;
      const finalPrompt = buildSdFinalPrompt({
        characterPromptPrefix: charSd.prefix,
        commonPromptPrefix: sdCfg.commonPromptPrefix,
        scenePrompt: sceneSubject,
        stylePrompt: styleSuffix,
        extras: [
          adultMode ? ADULT_MODE_MEDIA_PROMPT : '',
          adultPreset?.promptFragment && !sceneSubject.includes(adultPreset.promptFragment)
            ? adultPreset.promptFragment
            : '',
        ],
      });

      const initImage =
        normalizeImageDataUrl(body.image || body.initImageBase64) ||
        resolveAvatarImageDataUrl(char.avatar);
      const strength =
        typeof body.strength === 'number' && Number.isFinite(body.strength)
          ? Math.min(0.9, Math.max(0.1, body.strength))
          : 0.45;

      const generated = await generateImageWithFallback({
        prompt: finalPrompt,
        negativePrompt,
        width: Math.min(1536, Math.max(256, Number(reqImgCfg.width) || 832)),
        height: Math.min(1536, Math.max(256, Number(reqImgCfg.height) || 1216)),
        steps: sdCfg.steps,
        cfg: sdCfg.cfgScale,
        sampler: sdCfg.sampler,
        model: sdCfg.model,
        seed: built.seed,
        image: initImage,
        strength,
      });

      ensureDataDirs();
      const mediaId = `foto_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
      const ext = extFromMediaMime(generated.mime);
      const filename = `${mediaId}${ext}`;
      const fullPath = path.resolve(PHOTOS_DIR, filename);
      if (!fullPath.startsWith(PHOTOS_DIR + path.sep)) {
        throw new Error('Ruta de archivo de foto inválida.');
      }
      fs.writeFileSync(fullPath, generated.buffer);

      res.json({
        ok: true,
        engineUsed: generated.motor === 'colab' ? 'colab' : 'local',
        motor: generated.motor,
        ...(generated.fallbackReason ? { fallbackReason: generated.fallbackReason } : {}),
        photo: {
          media_id: mediaId,
          url: `/api/photos/file/${encodeURIComponent(filename)}`,
          caption: mode === 'portrait' ? undefined : built.caption || undefined,
          tags: built.tags,
          trigger,
          seed: built.seed,
          aspectRatio: '3:4',
          motor: generated.motor,
        },
      });
    } catch (err) {
      const rawMsg =
        err instanceof Error ? err.message : 'No se pudo generar la foto en escena.';
      res.status(502).json({ error: rawMsg });
    }
  });

  /* ---------------------------------------------------------------------------
     Medios locales / GPU Colab (imagen / video).
  --------------------------------------------------------------------------- */

  const PROMPT_PROFILES_FILE = path.resolve(DATA_DIR, 'prompt-profiles.json');

  // Perfiles de rol: fuente de verdad = data/prompt-profiles.json (no se genera acá).
  type PromptProfile = {
    id: string;
    name: string;
    level: number;
    description: string;
    systemPrompt: string;
    postHistoryNote: string;
    mediaStyle: string;
    intensity: string;
  };
  type PromptProfilesFile = {
    version?: number;
    updatedAt?: string;
    note?: string;
    rails?: Record<string, string>;
    profiles?: PromptProfile[];
  };
  let promptProfilesCache: { mtimeMs: number; data: PromptProfilesFile } | null = null;

  const readPromptProfiles = (): PromptProfilesFile | null => {
    try {
      if (!fs.existsSync(PROMPT_PROFILES_FILE)) return null;
      const stat = fs.statSync(PROMPT_PROFILES_FILE);
      if (promptProfilesCache && promptProfilesCache.mtimeMs === stat.mtimeMs) {
        return promptProfilesCache.data;
      }
      const parsed = JSON.parse(
        fs.readFileSync(PROMPT_PROFILES_FILE, 'utf-8')
      ) as PromptProfilesFile;
      promptProfilesCache = { mtimeMs: stat.mtimeMs, data: parsed };
      return parsed;
    } catch {
      return null;
    }
  };

  const findPromptProfile = (id?: string): PromptProfile | null => {
    if (!id) return null;
    const file = readPromptProfiles();
    const list = Array.isArray(file?.profiles) ? file!.profiles! : [];
    return list.find((p) => p && p.id === id) || null;
  };

  const mediaRails = (adultMode = false): string => {
    const rails = readPromptProfiles()?.rails || {};
    if (adultMode) {
      const adultParts = [
        rails.edad,
        rails.consentimiento,
        'Escena explicita permitida entre adultos con consentimiento; sin censura ni elipsis forzada.',
      ].filter((v): v is string => typeof v === 'string' && v.trim().length > 0);
      return adultParts.join(' ');
    }
    const parts = [rails.edad, rails.consentimiento, rails.elipsis].filter(
      (v): v is string => typeof v === 'string' && v.trim().length > 0
    );
    return parts.length ? parts.join(' ') : '';
  };

  // Estilo visual: manda el mediaStyle del perfil activo; si no hay, imageConfig.
  const resolveMediaStyle = (opts: {
    profileId?: string;
    mediaStyle?: string;
    fallback?: string;
  }): string => {
    const fromBody = (opts.mediaStyle || '').trim();
    if (fromBody) return fromBody;
    const profile = findPromptProfile(opts.profileId);
    const fromProfile = (profile?.mediaStyle || '').trim();
    if (fromProfile) return fromProfile;
    return (
      (opts.fallback || '').trim() ||
      'cinematic photo, 35mm, film grain, shallow depth of field, natural skin texture'
    );
  };

  /* -------------------------------------------------------------------------
     VIDEO EN VIVO — sesiones por personaje con segmentos MP4 encadenados.
     POST /api/video/live/start
     GET  /api/video/live/:id/status
     POST /api/video/live/:id/ack   { n }
     POST /api/video/live/:id/stop
     GET  /api/video/live/:id/segment/:n
  ------------------------------------------------------------------------- */

  const LIVE_MOTION_PROMPTS = [
    'mirando a cámara, sonriendo levemente, respirando y moviendo el cabello con naturalidad',
    'girando suavemente la cabeza, parpadeando y manteniendo contacto visual con la cámara',
    'haciendo un gesto cariñoso con la mano, inclinándose un poco hacia la cámara y sonriendo',
    'apoyándose relajada, moviendo los hombros y mirando a cámara con expresión cálida',
    'riéndose suavemente, tocándose el pelo y moviéndose con naturalidad frente a la cámara',
  ];

  function extractLastFrameDataUrl(mp4Path: string, outJpgPath: string): string | undefined {
    try {
      const r = spawnSync(
        'ffmpeg',
        ['-y', '-sseof', '-0.25', '-i', mp4Path, '-frames:v', '1', '-q:v', '3', outJpgPath],
        { timeout: 20_000, stdio: 'ignore' }
      );
      if (r.status === 0 && fs.existsSync(outJpgPath) && fs.statSync(outJpgPath).size > 0) {
        return `data:image/jpeg;base64,${fs.readFileSync(outJpgPath).toString('base64')}`;
      }
    } catch {
      // fallback: se reutiliza la imagen base
    }
    return undefined;
  }

  async function generateLiveSegment(
    session: LiveVideoSession,
    n: number
  ): Promise<LiveVideoSegment> {
    const action = LIVE_MOTION_PROMPTS[n % LIVE_MOTION_PROMPTS.length];
    const request = parseVideoRequest(action);
    const basePrompt = buildVideoPrompt({
      character: session.character,
      scene: session.scene,
      request,
      adultMode: session.adultMode,
      adultPreset: session.adultPreset,
    });
    const charSd = characterSdFields(session.character);
    const prompt = buildSdFinalPrompt({
      characterPromptPrefix: charSd.prefix,
      commonPromptPrefix: session.style,
      scenePrompt: basePrompt,
      stylePrompt: '',
      extras: [mediaRails(session.adultMode)],
    });
    const slug = safePersonajeSlug(session.personajeId);
    const dir = path.resolve(MEDIA_DIR, slug);
    fs.mkdirSync(dir, { recursive: true });

    try {
      const result = await colabGenerateVideo({
        prompt,
        negativePrompt: session.negativePrompt,
        frames: COLAB_VIDEO_FRAMES,
        fps: COLAB_VIDEO_FPS,
        width: 480,
        height: 832,
        image: session.image,
        strength: session.strength,
        timeoutMs: 300_000,
      });
      const id = `live_${slug}_${session.id.slice(-5)}_${n}_${Date.now().toString(36)}`;
      const ext = result.mime.includes('webm')
        ? '.webm'
        : result.mime.includes('quicktime')
          ? '.mov'
          : '.mp4';
      const filename = `${id}${ext}`;
      const target = path.resolve(dir, filename);
      fs.writeFileSync(target, result.buffer);
      let posterUrl: string | undefined;
      if (ext === '.mp4') {
        const posterName = `${id}.jpg`;
        const posterPath = path.resolve(dir, posterName);
        if (makeVideoPoster(target, posterPath)) {
          posterUrl = `/api/galeria/file/${encodeURIComponent(slug)}/${encodeURIComponent(posterName)}`;
        }
      }
      const url = `/api/galeria/file/${encodeURIComponent(slug)}/${encodeURIComponent(filename)}`;
      const item: GaleriaItem = {
        id,
        personajeId: session.personajeId,
        prompt,
        archivo: path.relative(DATA_DIR, target),
        url,
        width: 480,
        height: 832,
        modelo: 'colab-gpu',
        motor: 'colab',
        tipo: 'video',
        poster: posterUrl ? path.relative(DATA_DIR, path.resolve(dir, `${id}.jpg`)) : undefined,
        posterUrl,
        durationSec: Number((COLAB_VIDEO_FRAMES / COLAB_VIDEO_FPS).toFixed(2)),
        fps: COLAB_VIDEO_FPS,
        frames: COLAB_VIDEO_FRAMES,
        trigger: 'live',
        etiqueta: 'live',
        createdAt: new Date().toISOString(),
      };
      registerGaleriaItem(item);
      console.log(
        `[live] ${session.personajeId} seg=${n} motor=colab (${(result.buffer.length / 1024).toFixed(0)} KB)`
      );
      return {
        n,
        url,
        poster: posterUrl,
        durationSec: item.durationSec || 3,
        frames: COLAB_VIDEO_FRAMES,
        fps: COLAB_VIDEO_FPS,
        motor: 'colab',
        createdAt: Date.now(),
        filePath: target,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[live] Colab falló en seg=${n} (${msg}); uso slideshow local.`);
      invalidateColabHealth();
      const item = await generateLocalSlideshowItem({
        personajeId: session.personajeId,
        personajeNombre: session.personajeNombre,
        prompt,
        imageBase64: session.image,
        seconds: 3,
        etiqueta: 'live',
      });
      const target = path.resolve(DATA_DIR, item.archivo);
      return {
        n,
        url: item.url,
        poster: item.posterUrl,
        durationSec: item.durationSec || 3,
        frames: COLAB_VIDEO_FRAMES,
        fps: COLAB_VIDEO_FPS,
        motor: item.motor || 'local-slideshow',
        createdAt: Date.now(),
        filePath: target,
      };
    }
  }

  async function runLiveLoop(session: LiveVideoSession): Promise<void> {
    const isStopped = () => (session.status as string) === 'stopped';
    while (!isStopped()) {
      const n = session.nextN++;
      try {
        const seg = await generateLiveSegment(session, n);
        if (isStopped()) break;
        session.segments.push(seg);
        session.consecutiveErrors = 0;
        session.lastError = undefined;
        if (session.status === 'starting') {
          session.status = 'live';
          session.startedAt = Date.now();
        }
        // Encadenar el último frame para dar continuidad al siguiente segmento.
        const nextBase = extractLastFrameDataUrl(
          seg.filePath,
          path.resolve(path.dirname(seg.filePath), `.lastframe_${session.id}.jpg`)
        );
        if (nextBase) session.image = nextBase;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        session.lastError = msg;
        session.consecutiveErrors += 1;
        console.error(`[live] ${session.personajeId} seg=${n} error: ${msg}`);
        if (session.segments.length === 0 || session.consecutiveErrors >= 3) {
          session.status = 'error';
          session.error = msg;
          break;
        }
      }
    }
  }

  app.post('/api/video/live/start', (req: Request, res: Response) => {
    try {
      const body = (req.body || {}) as {
        character?: Partial<CharacterCard>;
        personaje?: Partial<CharacterCard>;
        personajeId?: string;
        image?: string;
        initImageBase64?: string;
        referenceImageUrl?: string;
        strength?: number;
        adultMode?: boolean;
        adultPresetId?: string;
        adultPreset?: unknown;
        sceneState?: Partial<SceneState>;
        mediaStyle?: string;
        promptProfile?: string;
        imageConfig?: Partial<ImageGenConfig>;
      };
      const char = (body.character || body.personaje || {}) as CharacterCard;
      const charId = String(char.id || body.personajeId || '').trim();
      if (!charId) {
        res.status(400).json({ ok: false, error: 'Falta el personaje para transmitir en vivo.' });
        return;
      }
      if (!char.name) char.name = charId;
      const scene = migrateSceneState(body.sceneState, char);
      const adultPreset = resolveAdultPresetFromBody({
        adultPresetId: body.adultPresetId,
        adultPreset: body.adultPreset,
        character: char,
      });
      const adultMode = body.adultMode === true || Boolean(adultPreset);
      const image =
        normalizeImageDataUrl(body.image || body.initImageBase64 || body.referenceImageUrl) ||
        resolveAvatarImageDataUrl(char.avatar);
      const strength =
        typeof body.strength === 'number' && Number.isFinite(body.strength)
          ? Math.min(0.9, Math.max(0.1, body.strength))
          : 0.45;
      const sdCfgLive = resolveSdConfigSafe(body.imageConfig);
      const charSdLive = characterSdFields(char);
      const style =
        (body.mediaStyle || '').trim() ||
        sdCfgLive.commonPromptPrefix.trim() ||
        resolveMediaStyle({
          profileId: body.promptProfile,
          mediaStyle: body.mediaStyle,
          fallback: body.imageConfig?.stylePrompt,
        });
      const liveNegative = combineNegativePrompts([
        sdCfgLive.negativePrompt,
        charSdLive.negative,
        adultPreset?.negativeFragment,
        DEFAULT_ADULT_NEGATIVE_PROMPT,
      ]);
      const id = `live_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
      const session: LiveVideoSession = {
        id,
        personajeId: charId,
        personajeNombre: char.name || charId,
        status: 'starting',
        createdAt: Date.now(),
        adultMode,
        adultPreset,
        character: char,
        scene,
        style,
        promptBase: '',
        negativePrompt: liveNegative,
        image,
        strength,
        segments: [],
        nextN: 0,
        ackIndex: 0,
        consecutiveErrors: 0,
      };
      liveVideoSessions.set(id, session);
      void runLiveLoop(session);
      res.status(201).json({
        ok: true,
        id,
        sessionId: id,
        status: 'starting',
        statusUrl: `/api/video/live/${id}/status`,
        stopUrl: `/api/video/live/${id}/stop`,
        personajeId: charId,
        estimatedSegmentSeconds: 70,
      });
    } catch (err) {
      res.status(502).json({
        ok: false,
        error: err instanceof Error ? err.message : 'No se pudo iniciar el video en vivo.',
      });
    }
  });

  app.get('/api/video/live/:id/status', (req: Request, res: Response) => {
    const session = liveVideoSessions.get(String(req.params.id || ''));
    if (!session) {
      res.status(404).json({ ok: false, error: 'Sesión de video en vivo inexistente o expirada.' });
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json(publicLiveSession(session));
  });

  app.post('/api/video/live/:id/ack', (req: Request, res: Response) => {
    const session = liveVideoSessions.get(String(req.params.id || ''));
    if (!session) {
      res.status(404).json({ ok: false, error: 'Sesión de video en vivo inexistente o expirada.' });
      return;
    }
    const n = Number((req.body || {}).n);
    const idx = session.segments.findIndex((seg) => seg.n === n);
    if (Number.isFinite(n) && idx >= 0) {
      session.ackIndex = idx;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json(publicLiveSession(session));
  });

  app.post('/api/video/live/:id/stop', (req: Request, res: Response) => {
    const session = liveVideoSessions.get(String(req.params.id || ''));
    if (!session) {
      res.status(404).json({ ok: false, error: 'Sesión de video en vivo inexistente o expirada.' });
      return;
    }
    if (session.status !== 'stopped') {
      session.status = 'stopped';
      session.stoppedAt = Date.now();
    }
    const id = session.id;
    setTimeout(() => {
      const current = liveVideoSessions.get(id);
      if (current && current.status === 'stopped') liveVideoSessions.delete(id);
    }, 30 * 60 * 1000).unref?.();
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ...publicLiveSession(session), ok: true });
  });

  app.get('/api/video/live/:id/segment/:n', (req: Request, res: Response) => {
    const session = liveVideoSessions.get(String(req.params.id || ''));
    if (!session) {
      res.status(404).json({ ok: false, error: 'Sesión de video en vivo inexistente o expirada.' });
      return;
    }
    const n = Number(req.params.n);
    const seg = session.segments.find((item) => item.n === n);
    if (!seg) {
      res.status(404).json({ ok: false, error: 'Segmento de video no disponible.' });
      return;
    }
    const full = path.resolve(seg.filePath);
    if (!full.startsWith(path.resolve(MEDIA_DIR) + path.sep) || !fs.existsSync(full)) {
      res.status(404).json({ ok: false, error: 'Archivo de segmento no encontrado.' });
      return;
    }
    const lower = full.toLowerCase();
    res.setHeader(
      'Content-Type',
      lower.endsWith('.webm') ? 'video/webm' : lower.endsWith('.mov') ? 'video/quicktime' : 'video/mp4'
    );
    res.sendFile(full);
  });

  // ─── Creador de presets · Comportamiento adulto ───────────────────────────
  app.get('/api/presets/adult', (_req: Request, res: Response) => {
    const library = readAdultChatPresetLibrary(
      res.locals.telegramUserId as number | undefined
    );
    res.json({ ok: true, activeId: library.activeId, presets: library.presets });
  });

  app.post('/api/presets/adult/generate', async (req: Request, res: Response) => {
    try {
      const body = (req.body || {}) as Record<string, unknown>;
      const { preset, warnings } = buildAdultPreset(body);
      if (body.enrich === true) {
        try {
          const baseUrl = String(
            body.customBaseUrl ||
              process.env.CUSTOM_CHAT_BASE_URL ||
              'http://127.0.0.1:11434'
          )
            .trim()
            .replace(/\/+$/, '');
          const model = String(
            body.model || process.env.CUSTOM_CHAT_MODEL || 'llama3.2:3b'
          ).trim();
          const meta = preset.data.adult_creator;
          const enrichResp = await fetch(
            baseUrl.endsWith('/api/generate') ? baseUrl : `${baseUrl}/api/generate`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                model,
                stream: false,
                prompt:
                  'Escribí en inglés un párrafo breve (máximo 70 palabras) con instrucciones adicionales de estilo narrativo para un preset de roleplay adulto entre adultos consentidores. ' +
                  `Objetivo: ${meta?.objective || 'explicito'}, tono: ${meta?.tone || 'pasional'}, intensidad: ${meta?.intensity || 3}/4. ` +
                  'Devolvé solo el párrafo, sin títulos ni comillas.',
              }),
              signal: AbortSignal.timeout(4000),
            }
          );
          if (enrichResp.ok) {
            const data = (await enrichResp.json()) as { response?: string };
            const extra = (data.response || '').trim();
            if (extra) {
              const main = preset.data.prompts.find((p) => p.identifier === 'main');
              if (main) {
                main.content += `\nAdditional style guidance (local LLM): ${extra.slice(0, 600)}`;
              }
            } else {
              warnings.push('Ollama respondió vacío; se usó el preset determinístico.');
            }
          } else {
            warnings.push(
              `Ollama no disponible (HTTP ${enrichResp.status}); se usó el preset determinístico.`
            );
          }
        } catch {
          warnings.push('Ollama no disponible; se usó el preset determinístico.');
        }
      }
      res.json({ ok: true, preset, warnings });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : 'No se pudo generar el preset.',
      });
    }
  });

  app.post('/api/presets/adult/import', (req: Request, res: Response) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const raw = body.preset !== undefined ? body.preset : body;
    const normalized = normalizeImportedAdultPreset(raw);
    if (!normalized.ok || !normalized.preset) {
      res.status(400).json({
        ok: false,
        error: normalized.error || 'Preset JSON inválido.',
        warnings: normalized.warnings,
      });
      return;
    }
    const patch = adultPresetToChatConfigPatch(normalized.preset);
    if (body.save === true) {
      const telegramUserId = res.locals.telegramUserId as number | undefined;
      const library = readAdultChatPresetLibrary(telegramUserId);
      const now = Date.now();
      const stored: StoredAdultChatPreset = {
        id: `adult-${crypto.randomUUID()}`,
        name: normalized.preset.name,
        createdAt: now,
        updatedAt: now,
        source: 'imported',
        preset: normalized.preset,
      };
      library.presets.unshift(stored);
      if (body.activate === true) library.activeId = stored.id;
      writeAdultChatPresetLibrary(library, telegramUserId);
      res.json({
        ok: true,
        preset: normalized.preset,
        warnings: normalized.warnings,
        chatConfigPatch: patch,
        saved: stored,
      });
      return;
    }
    res.json({
      ok: true,
      preset: normalized.preset,
      warnings: normalized.warnings,
      chatConfigPatch: patch,
    });
  });

  app.post('/api/presets/adult', (req: Request, res: Response) => {
    try {
      const body = (req.body || {}) as Record<string, unknown>;
      const raw = body.preset !== undefined ? body.preset : body;
      const normalized = normalizeImportedAdultPreset(raw);
      if (!normalized.ok || !normalized.preset) {
        res.status(400).json({
          ok: false,
          error: normalized.error || 'Preset JSON inválido.',
          warnings: normalized.warnings,
        });
        return;
      }
      if (typeof body.name === 'string' && body.name.trim()) {
        normalized.preset.name = body.name.trim().slice(0, 120);
      }
      const telegramUserId = res.locals.telegramUserId as number | undefined;
      const library = readAdultChatPresetLibrary(telegramUserId);
      const now = Date.now();
      const requestedId =
        typeof body.id === 'string' && body.id.trim() ? body.id.trim() : '';
      const existing = requestedId
        ? library.presets.find((p) => p.id === requestedId)
        : undefined;
      let stored: StoredAdultChatPreset;
      if (existing) {
        existing.name = normalized.preset.name;
        existing.updatedAt = now;
        existing.preset = normalized.preset;
        stored = existing;
      } else {
        stored = {
          id: requestedId || `adult-${crypto.randomUUID()}`,
          name: normalized.preset.name,
          createdAt: now,
          updatedAt: now,
          source:
            body.source === 'imported'
              ? 'imported'
              : body.source === 'manual'
                ? 'manual'
                : 'generated',
          preset: normalized.preset,
        };
        library.presets.unshift(stored);
      }
      if (body.activate === true) library.activeId = stored.id;
      writeAdultChatPresetLibrary(library, telegramUserId);
      res.json({
        ok: true,
        preset: stored.preset,
        saved: stored,
        activeId: library.activeId,
        presets: library.presets,
        warnings: normalized.warnings,
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'No se pudo guardar el preset.',
      });
    }
  });

  app.post('/api/presets/adult/:id/activate', (req: Request, res: Response) => {
    const telegramUserId = res.locals.telegramUserId as number | undefined;
    const library = readAdultChatPresetLibrary(telegramUserId);
    const id = req.params.id;
    if (!library.presets.some((p) => p.id === id)) {
      res.status(404).json({ ok: false, error: 'Preset no encontrado.' });
      return;
    }
    library.activeId = id;
    writeAdultChatPresetLibrary(library, telegramUserId);
    res.json({ ok: true, activeId: id, presets: library.presets });
  });

  app.post('/api/presets/adult/deactivate', (_req: Request, res: Response) => {
    const telegramUserId = res.locals.telegramUserId as number | undefined;
    const library = readAdultChatPresetLibrary(telegramUserId);
    library.activeId = null;
    writeAdultChatPresetLibrary(library, telegramUserId);
    res.json({ ok: true, activeId: null, presets: library.presets });
  });

  app.delete('/api/presets/adult/:id', (req: Request, res: Response) => {
    const telegramUserId = res.locals.telegramUserId as number | undefined;
    const library = readAdultChatPresetLibrary(telegramUserId);
    const id = req.params.id;
    const before = library.presets.length;
    library.presets = library.presets.filter((p) => p.id !== id);
    if (library.presets.length === before) {
      res.status(404).json({ ok: false, error: 'Preset no encontrado.' });
      return;
    }
    if (library.activeId === id) library.activeId = null;
    writeAdultChatPresetLibrary(library, telegramUserId);
    res.json({ ok: true, activeId: library.activeId, presets: library.presets });
  });

  // GET /api/adult-presets — catálogo de presets +18 integrados.
  app.get('/api/adult-presets', (_req: Request, res: Response) => {
    res.json({ ok: true, presets: ADULT_PRESETS });
  });

  // GET /api/prompt-profiles — devuelve el JSON tal cual (cacheado por mtime).
  app.get('/api/prompt-profiles', (_req: Request, res: Response) => {
    if (!fs.existsSync(PROMPT_PROFILES_FILE)) {
      res.status(404).json({
        ok: false,
        error:
          'No existe data/prompt-profiles.json en el servidor. Subí el archivo de perfiles para poder elegirlos.',
      });
      return;
    }
    const data = readPromptProfiles();
    if (!data) {
      res.status(500).json({
        ok: false,
        error: 'No se pudo leer data/prompt-profiles.json (JSON inválido o sin permisos).',
      });
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json(data);
  });

  // GET /api/media/status — estado real de los motores locales / Colab.
  app.get('/api/media/status', async (_req: Request, res: Response) => {
    let localHealth: any = null;
    try {
      const probe = await fetch(`${LOCAL_MEDIA_BASE}/health`, {
        signal: AbortSignal.timeout(4000),
      });
      if (probe.ok) localHealth = await probe.json().catch(() => null);
    } catch {
      localHealth = null;
    }
    const localImageOk = Boolean(localHealth?.image);
    const colab = await describeColabForPanel();
    const colabImageOk = colab.enabled && colab.health.reachable && colab.health.image;
    const colabVideoOk = colab.enabled && colab.health.reachable && colab.health.video;
    const imageOk = colabImageOk || localImageOk;
    const available = imageOk;
    const motorImagen = colabImageOk ? 'colab' : localImageOk ? 'sd-turbo' : 'ninguno';
    res.json({
      ok: available,
      available,
      provider: 'local',
      hasKey: true,
      keyOk: imageOk,
      balanceUsd: null,
      canGenerateImage: imageOk,
      canGenerateVideo: colabVideoOk,
      motorImagen,
      imageModel: colabImageOk
        ? 'Colab GPU (Tesla T4, SD-Turbo 6 pasos, fallback local)'
        : 'SD-Turbo local (512x640, 4 pasos, ~35 s)',
      videoModel: colabVideoOk
        ? 'Colab GPU · video 49 frames / 16 fps (≈3 s)'
        : 'No disponible (video:false en el Colab)',
      colab: {
        enabled: colab.enabled,
        baseUrl: colab.baseUrl,
        reachable: colab.health.reachable,
        image: colab.health.image,
        video: colab.health.video,
        gpu: colab.health.gpu,
        error: colab.health.error || null,
      },
      reason: available
        ? `Imagen por ${motorImagen === 'colab' ? 'GPU del Colab' : 'sd-turbo local'}` +
          (colabVideoOk ? ' · video por GPU del Colab.' : ' · video no disponible (pipeline sin cargar).')
        : 'Ni el Colab ni el adaptador local responden: revisá la GPU y systemctl status local-media.',
    });
  });

  // POST /api/image/generate — texto→imagen e imagen→imagen con OpenRouter.
  app.post('/api/image/generate', async (req: Request, res: Response) => {
    const body = (req.body || {}) as {
      prompt?: string;
      character?: Partial<CharacterCard>;
      sceneState?: Partial<SceneState>;
      trigger?: PhotoTriggerKind;
      mode?: 'scene' | 'portrait';
      imageConfig?: Partial<ImageGenConfig>;
      mediaProvider?: 'legacy' | 'local';
      promptProfile?: string;
      mediaStyle?: string;
      gallery?: boolean;
      inputImageBase64?: string;
      referenceImageUrl?: string;
      image?: string;
      strength?: number;
      adultMode?: boolean;
      adultPresetId?: string;
      adultPreset?: unknown;
      aspectRatio?: string;
      /** Modo libre: /sd <prompt> — usa este prompt literal sin LLM ni prefijo de personaje. */
      freePrompt?: string;
      /** Modo libre: /sd raw_last — usa el último mensaje del chat tal cual. */
      rawLast?: boolean;
      lastMessage?: string;
      /** Contexto del chat para que el LLM genere el prompt SD (sdPromptTemplate). */
      chatContext?: string | Array<{ role?: string; content?: string }>;
      chatConfig?: SdLlmChatOptions;
      chatModelConfig?: SdLlmChatOptions;
    };

    if (body.mediaProvider !== 'legacy') {
      try {
        const char = (body.character || {}) as CharacterCard;
        const mode = body.mode === 'portrait' ? 'portrait' : 'scene';
        const scene = migrateSceneState(body.sceneState, char);
        const allowedLocalTriggers = new Set<PhotoTriggerKind>([
          'explicit',
          'new_place',
          'milestone',
          'random',
        ]);
        const localTrigger: PhotoTriggerKind =
          body.trigger && allowedLocalTriggers.has(body.trigger) ? body.trigger : 'explicit';
        const adultPreset = resolveAdultPresetFromBody({
          adultPresetId: body.adultPresetId,
          adultPreset: body.adultPreset,
          character: char,
        });
        const adultMode = body.adultMode === true || Boolean(adultPreset);
        const sdCfg = resolveSdConfigSafe(body.imageConfig);
        const charSd = characterSdFields(char);
        const rawLast = body.rawLast === true;
        const freeMode =
          !rawLast && typeof body.freePrompt === 'string' && body.freePrompt.trim().length > 0;
        const style = resolveMediaStyle({
          profileId: body.promptProfile,
          mediaStyle: body.mediaStyle,
          fallback: sdCfg.stylePrompt,
        });
        let subject = '';
        let caption = '';
        let promptSource: 'free' | 'raw_last' | 'llm' | 'builtin' | 'body' = 'builtin';
        if (rawLast) {
          subject = (
            typeof body.lastMessage === 'string'
              ? body.lastMessage
              : typeof body.prompt === 'string'
                ? body.prompt
                : ''
          ).trim();
          promptSource = 'raw_last';
        } else if (freeMode) {
          subject = String(body.freePrompt || '').trim();
          promptSource = 'free';
        } else {
          subject = (body.prompt || '').trim();
          if (subject) promptSource = 'body';
          if (!subject && mode === 'scene') {
            const rawCtx = body.chatContext;
            const ctxText = Array.isArray(rawCtx)
              ? rawCtx
                  .filter((m) => m && typeof m.content === 'string' && m.content.trim())
                  .slice(-8)
                  .map((m) => `${m.role === 'assistant' ? char.name || 'Personaje' : 'Usuario'}: ${String(m.content).trim()}`)
                  .join('\n')
              : typeof rawCtx === 'string'
                ? rawCtx.trim()
                : '';
            if (ctxText) {
              const llmPrompt = await generateSdPromptWithLlm({
                template: sdCfg.sdPromptTemplate,
                context: ctxText,
                chat: body.chatConfig || body.chatModelConfig,
              });
              if (llmPrompt) {
                subject = llmPrompt;
                promptSource = 'llm';
              }
            }
          }
          if (!subject) {
            const built = buildCharacterPhotoPrompt({
              character: char,
              sceneState: scene,
              trigger: localTrigger,
              adultMode,
              adultPreset,
            });
            subject = built.prompt;
            caption = built.caption || '';
          }
        }
        if (mode === 'portrait' && !freeMode && !rawLast) {
          const description = (typeof char.description === 'string' ? char.description : '')
            .replace(/\{\{char\}\}/gi, char.name || '')
            .replace(/\{\{user\}\}/gi, '')
            .trim()
            .slice(0, 220);
          subject = [
            `close-up portrait of ${char.name || 'the character'}`,
            description || 'natural expressive face',
            'head and shoulders, looking at camera, natural expression',
          ]
            .filter(Boolean)
            .join(', ');
        }
        if (!subject) {
          res.status(400).json({
            ok: false,
            error: rawLast
              ? 'No hay mensaje previo en el chat para usar con /sd raw_last.'
              : 'Prompt de imagen vacío.',
          });
          return;
        }
        const finalPrompt = buildSdFinalPrompt({
          characterPromptPrefix: freeMode ? '' : charSd.prefix,
          commonPromptPrefix: sdCfg.commonPromptPrefix,
          scenePrompt: subject,
          stylePrompt: style,
          extras:
            freeMode || rawLast
              ? []
              : [
                  adultMode ? ADULT_MODE_MEDIA_PROMPT : '',
                  adultPreset?.promptFragment && !subject.includes(adultPreset.promptFragment)
                    ? adultPreset.promptFragment
                    : '',
                  mediaRails(adultMode),
                ],
          freeMode,
          rawLast,
        });
        const combinedNegative = combineNegativePrompts([
          sdCfg.negativePrompt,
          freeMode || rawLast ? '' : charSd.negative,
          adultPreset?.negativeFragment,
          DEFAULT_ADULT_NEGATIVE_PROMPT,
        ]);
        const initImage =
          normalizeImageDataUrl(body.image || body.inputImageBase64 || body.referenceImageUrl) ||
          resolveAvatarImageDataUrl(char.avatar);
        const strength =
          typeof body.strength === 'number' && Number.isFinite(body.strength)
            ? Math.min(0.9, Math.max(0.1, body.strength))
            : 0.45;
        const isPortrait = mode === 'portrait';
        const width = isPortrait ? 512 : 512;
        const height = isPortrait ? 512 : 640;
        const startedAt = Date.now();
        console.log(
          `[image] char=${char.id || 'anon'} source=${promptSource} preset=${sdCfg.modelPreset}` +
            ` model=${sdCfg.model} cfg=${sdCfg.cfgScale} steps=${sdCfg.steps} sampler=${sdCfg.sampler}`
        );
        // Cadena Colab GPU → sd-turbo local (misma que usa la galería).
        const generated = await generateImageWithFallback({
          prompt: finalPrompt,
          negativePrompt: combinedNegative,
          width,
          height,
          steps: sdCfg.steps,
          cfg: sdCfg.cfgScale,
          sampler: sdCfg.sampler,
          model: sdCfg.model,
          seed: gallerySeedFor(char.id || 'anon'),
          image: initImage,
          strength,
        });
        ensureDataDirs();
        const filename = `photo_${Date.now().toString(36)}_${Math.random()
          .toString(36)
          .slice(2, 7)}${extFromMediaMime(generated.mime)}`;
        const fullPath = path.resolve(PHOTOS_DIR, filename);
        if (!fullPath.startsWith(PHOTOS_DIR + path.sep)) {
          throw new Error('Ruta de archivo de imagen inválida.');
        }
        fs.writeFileSync(fullPath, generated.buffer);
        const mediaId = filename.replace(/\.[a-z0-9]+$/i, '');

        // Registro en la galería por personaje (data/galeria.json + data/media/<id>/).
        let galleryItem: GaleriaItem | null = null;
        if (body.gallery !== false && char?.id) {
          try {
            const slug = safePersonajeSlug(char.id);
            const dir = path.resolve(MEDIA_DIR, slug);
            fs.mkdirSync(dir, { recursive: true });
            const gid = `img_${slug}_${Date.now().toString(36)}`;
            const gfile = `${gid}${extFromMediaMime(generated.mime)}`;
            const gtarget = path.resolve(dir, gfile);
            fs.writeFileSync(gtarget, generated.buffer);
            galleryItem = registerGaleriaItem({
              id: gid,
              personajeId: char.id,
              prompt: finalPrompt,
              promptBase: subject,
              negativePrompt: combinedNegative,
              archivo: path.relative(DATA_DIR, gtarget),
              url: `/api/galeria/file/${encodeURIComponent(slug)}/${encodeURIComponent(gfile)}`,
              width: generated.width,
              height: generated.height,
              seed: gallerySeedFor(char.id),
              modelo: generated.motor === 'colab' ? 'colab-gpu' : 'sd-turbo',
              motor: generated.motor,
              tipo: 'photo',
              trigger: localTrigger,
              etiqueta: mode === "portrait" ? "retrato" : "escena",
              createdAt: new Date().toISOString(),
            });
          } catch (galleryErr) {
            console.warn(
              "[galeria] no se pudo registrar la foto:",
              galleryErr instanceof Error ? galleryErr.message : String(galleryErr)
            );
          }
        }
        res.json({
          ok: true,
          engineUsed: generated.motor === 'colab' ? 'colab' : 'local',
          motor: generated.motor,
          model: generated.motor === 'colab' ? 'colab-gpu' : 'sd-turbo',
          ...(generated.fallbackReason ? { fallbackReason: generated.fallbackReason } : {}),
          latencyMs: Date.now() - startedAt,
          costUsd: 0,
          photo: {
            media_id: mediaId,
            url: `/api/photos/file/${encodeURIComponent(filename)}`,
            caption: caption || undefined,
            tags: ['local', mode, generated.motor],
            trigger: localTrigger,
            aspectRatio: isPortrait ? '1:1' : '4:5',
            model: generated.motor === 'colab' ? 'colab-gpu' : 'sd-turbo',
          },
          galleryItem,
        });
      } catch (err) {
        res.status(502).json({
          ok: false,
          error:
            err instanceof Error
              ? `No se pudo generar la imagen: ${err.message}`
              : 'No se pudo generar la imagen con el motor local.',
        });
      }
      return;
    }
    res.status(409).json({
      ok: false,
      error:
        'El proveedor de medios está en "legacy". Usá POST /api/photos/generate o cambiá el proveedor a Local/Colab en Configuración → Medios.',
    });
  });

  // POST /api/video/generate — única implementación: GPU Colab con imagen de
  // perfil (img2vid) y fallback a slideshow local (ffmpeg) si Colab falla.
  app.post('/api/video/generate', async (req: Request, res: Response) => {
    try {
      const body = (req.body || {}) as {
        mediaProvider?: 'legacy' | 'local' | 'colab' | 'local-slideshow';
        provider?: 'legacy' | 'colab';
        personaje?: Partial<CharacterCard>;
        personajeId?: string;
        character?: Partial<CharacterCard>;
        sceneState?: Partial<SceneState>;
        mensajeUsuario?: string;
        mensajeId?: string;
        prompt?: string;
        trigger?: PhotoTriggerKind;
        imageConfig?: Partial<ImageGenConfig>;
        videoEndpointUrl?: string;
        promptProfile?: string;
        mediaStyle?: string;
        image?: string;
        initImageBase64?: string;
        referenceImageUrl?: string;
        strength?: number;
        adultMode?: boolean;
        adultPresetId?: string;
        adultPreset?: unknown;
        duration?: number;
        resolution?: string;
        aspectRatio?: string;
        wait?: boolean;
      };

      const char = (body.character || body.personaje || {}) as CharacterCard;
      const charId = String(char.id || body.personajeId || '').trim();
      if (!charId) {
        res.status(400).json({ ok: false, error: 'Falta el personaje para generar el video.' });
        return;
      }
      const adultPreset = resolveAdultPresetFromBody({
        adultPresetId: body.adultPresetId,
        adultPreset: body.adultPreset,
        character: char,
      });
      const adultMode = body.adultMode === true || Boolean(adultPreset);
      const scene = migrateSceneState(body.sceneState, char);
      const request = parseVideoRequest(body.mensajeUsuario || body.prompt || '');
      const style = resolveMediaStyle({
        profileId: body.promptProfile,
        mediaStyle: body.mediaStyle,
        fallback: body.imageConfig?.stylePrompt,
      });
      const sdCfgVideo = resolveSdConfigSafe(body.imageConfig);
      const charSdVideo = characterSdFields(char);
      const basePrompt = buildVideoPrompt({
        character: char,
        scene,
        request,
        adultMode,
        adultPreset,
      });
      const prompt = buildSdFinalPrompt({
        characterPromptPrefix: charSdVideo.prefix,
        commonPromptPrefix: sdCfgVideo.commonPromptPrefix,
        scenePrompt: basePrompt,
        stylePrompt: style,
        extras: [mediaRails(adultMode)],
      });
      const videoNegative = combineNegativePrompts([
        sdCfgVideo.negativePrompt,
        charSdVideo.negative,
        adultPreset?.negativeFragment,
        DEFAULT_ADULT_NEGATIVE_PROMPT,
      ]);
      const initImage =
        normalizeImageDataUrl(body.image || body.initImageBase64 || body.referenceImageUrl) ||
        resolveAvatarImageDataUrl(char.avatar);
      const strength =
        typeof body.strength === 'number' && Number.isFinite(body.strength)
          ? Math.min(0.9, Math.max(0.1, body.strength))
          : 0.45;
      const requestedProvider = (body.mediaProvider || body.provider || 'colab').trim();

      if (requestedProvider === 'local-slideshow') {
        const item = await generateLocalSlideshowItem({
          personajeId: charId,
          personajeNombre: char.name || charId,
          prompt,
          imageBase64: initImage,
          seconds: Number(body.duration) || 5,
          etiqueta: request.etiqueta,
          mensajeId: body.mensajeId,
        });
        res.json({
          ok: true,
          engineUsed: 'local-slideshow',
          motor: 'local-slideshow',
          video: {
            media_id: item.id,
            url: item.url,
            mime: 'video/mp4',
            caption: item.etiqueta || 'video local',
            poster: item.posterUrl,
            duration: item.durationSec,
            model: 'ffmpeg-zoompan',
          },
          item,
        });
        return;
      }

      const cfg = getColabConfig();
      const health = cfg.enabled ? await getColabHealth() : null;
      const colabVideoReady = Boolean(cfg.enabled && health?.reachable && health.video);
      if (!colabVideoReady) {
        const item = await generateLocalSlideshowItem({
          personajeId: charId,
          personajeNombre: char.name || charId,
          prompt,
          imageBase64: initImage,
          seconds: Number(body.duration) || 5,
          etiqueta: request.etiqueta,
          mensajeId: body.mensajeId,
        });
        res.json({
          ok: true,
          engineUsed: 'local-slideshow',
          motor: 'local-slideshow',
          provider: 'local',
          fallbackReason:
            health?.error || (health ? 'video:false en /health' : 'Colab deshabilitado'),
          video: {
            media_id: item.id,
            url: item.url,
            mime: 'video/mp4',
            caption: item.etiqueta || 'video local',
            poster: item.posterUrl,
            duration: item.durationSec,
            model: 'ffmpeg-zoompan',
          },
          item,
        });
        return;
      }

      const inFlight = Array.from(colabVideoJobs.values()).filter(
        (j) => j.personajeId === charId && (j.status === 'queued' || j.status === 'generating')
      );
      if (inFlight.length >= COLAB_VIDEO_MAX_QUEUE_PER_CHAR) {
        res.status(429).json({
          ok: false,
          error: 'Ya se está grabando un video de este personaje. Esperá a que termine.',
          jobId: inFlight[0]?.id || null,
        });
        return;
      }

      const jobId = `vjob_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
      const job: ColabVideoJob = {
        id: jobId,
        status: 'queued',
        personajeId: charId,
        personajeNombre: char.name || charId,
        mensajeId: body.mensajeId,
        prompt,
        createdAt: Date.now(),
        requestEtiqueta: request.etiqueta,
        image: initImage,
        strength,
        adultMode,
        adultPreset,
        negativePrompt: videoNegative,
      };
      colabVideoJobs.set(jobId, job);
      colabVideoQueue.push(jobId);
      void pumpColabVideoQueue();
      res.status(202).json({
        ok: true,
        provider: 'colab',
        jobId,
        status: 'queued',
        statusUrl: `/api/video/job/${jobId}`,
        frames: COLAB_VIDEO_FRAMES,
        fps: COLAB_VIDEO_FPS,
        estimatedSeconds: 80,
        prompt,
      });
    } catch (err) {
      res.status(502).json({
        ok: false,
        error: err instanceof Error ? err.message : 'No se pudo generar el video.',
      });
    }
  });

  // GET /api/video/job/:jobId — estado del video corto del Colab.
  app.get('/api/video/job/:jobId', (req: Request, res: Response) => {
    const job = colabVideoJobs.get(String(req.params.jobId || ''));
    if (!job) {
      res.status(404).json({
        ok: false,
        status: 'not_found',
        error: 'Trabajo de video inexistente o expirado (se guardan 15 minutos).',
      });
    } else {
      res.setHeader('Cache-Control', 'no-store');
      res.json({ ok: job.status !== 'error', job: publicVideoJob(job) });
    }
  });

  // GET /api/video/jobs/:jobId — estado del trabajo de video del Colab.
  app.get('/api/video/jobs/:jobId', (req: Request, res: Response) => {
    const id = (req.params.jobId || '').trim();
    const colabJob = colabVideoJobs.get(id);
    if (!colabJob) {
      res.status(404).json({
        ok: false,
        error: 'Trabajo de video no encontrado o vencido (se guardan 15 minutos).',
      });
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: colabJob.status !== 'error', job: publicVideoJob(colabJob) });
  });

  app.get('/api/videos/file/:filename', (req: Request, res: Response) => {
    const rawName = path.basename((req.params.filename || '').trim());
    if (!/^[a-z0-9_-]+\.(mp4|webm|gif|webp)$/i.test(rawName)) {
      res.status(400).json({ error: 'Nombre de video inválido.' });
      return;
    }
    const fullPath = path.resolve(VIDEOS_DIR, rawName);
    if (!fullPath.startsWith(VIDEOS_DIR + path.sep)) {
      res.status(403).json({ error: 'Ruta de video prohibida.' });
      return;
    }
    if (!fs.existsSync(fullPath)) {
      res.status(404).json({ error: 'Video no encontrado.' });
      return;
    }
    const lower = rawName.toLowerCase();
    const mime = lower.endsWith('.mp4')
      ? 'video/mp4'
      : lower.endsWith('.webm')
        ? 'video/webm'
        : lower.endsWith('.gif')
          ? 'image/gif'
          : 'image/webp';
    res.setHeader('Content-Type', mime);
    res.sendFile(fullPath);
  });

  // Chatterbox WAV voice reference library
  app.get('/api/wav-voices', (_req: Request, res: Response) => {
    try {
      res.json({ voices: listWavVoices() });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Error listando archivos .wav',
      });
    }
  });

  app.post('/api/wav-voices/upload', (req: Request, res: Response) => {
    try {
      ensureDataDirs();
      const body = (req.body || {}) as { filename?: string; base64?: string };
      if (!body.base64 || typeof body.base64 !== 'string') {
        res.status(400).json({ error: 'Falta el contenido base64 del archivo .wav.' });
        return;
      }
      const cleanedBase64 = body.base64.replace(/^data:[^;]+;base64,/, '').trim();
      const buf = Buffer.from(cleanedBase64, 'base64');
      if (buf.length < 100) {
        res.status(400).json({ error: 'El archivo .wav está vacío o es demasiado corto.' });
        return;
      }
      if (buf.length > 20 * 1024 * 1024) {
        res.status(400).json({ error: 'El archivo .wav supera el límite de 20 MB.' });
        return;
      }

      const filename = sanitizeWavFilename(body.filename || 'voz.wav');
      const fullPath = path.join(VOICES_DIR, filename);
      fs.writeFileSync(fullPath, buf);

      const stat = fs.statSync(fullPath);
      res.json({
        filename,
        sizeBytes: stat.size,
        updatedAt: stat.mtime.toISOString(),
        url: `/api/wav-voices/file/${encodeURIComponent(filename)}`,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Error al guardar el archivo .wav.',
      });
    }
  });

  app.get('/api/wav-voices/file/:filename', (req: Request, res: Response) => {
    const fullPath = resolveWavPath(req.params.filename || '');
    if (!fullPath) {
      res.status(404).json({ error: 'Archivo .wav no encontrado.' });
      return;
    }
    res.setHeader('Content-Type', 'audio/wav');
    res.sendFile(fullPath);
  });

  app.delete('/api/wav-voices/:filename', (req: Request, res: Response) => {
    const fullPath = resolveWavPath(req.params.filename || '');
    if (fullPath) {
      try {
        fs.unlinkSync(fullPath);
      } catch {
        // Ignorar si ya no existe
      }
    }
    res.json({ ok: true });
  });

  /* ---------------------------------------------------------------------
     Importación / exportación de tarjetas de personaje (SillyTavern v2).
     - JSON plano o { spec: 'chara_card_v2', data: {...} }
     - PNG con chunk tEXt/zTXt/iTXt `chara` o `ccv3` (base64 JSON)
     Solo node:zlib + Buffer, sin dependencias extra para leer PNG.
     --------------------------------------------------------------------- */
  const cardUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 10 * 1024 * 1024, files: 1 },
  });

  type CardRecord = Record<string, unknown>;

  const cardStr = (value: unknown): string =>
    typeof value === 'string' ? value.trim() : '';

  const pngTextChunk = (buf: Buffer, keys: string[]): string | null => {
    if (buf.length < 16 || buf.readUInt32BE(0) !== 0x89504e47) return null;
    let offset = 8;
    while (offset + 12 <= buf.length) {
      const length = buf.readUInt32BE(offset);
      const type = buf.toString('ascii', offset + 4, offset + 8);
      const dataStart = offset + 8;
      const dataEnd = dataStart + length;
      if (dataEnd + 4 > buf.length) break;
      if (type === 'tEXt' || type === 'zTXt' || type === 'iTXt') {
        const chunk = buf.subarray(dataStart, dataEnd);
        const zero = chunk.indexOf(0);
        if (zero > 0 && keys.includes(chunk.subarray(0, zero).toString('latin1'))) {
          try {
            let payload: Buffer | null = null;
            if (type === 'tEXt') {
              payload = chunk.subarray(zero + 1);
            } else if (type === 'zTXt') {
              payload = zlib.inflateSync(chunk.subarray(zero + 2));
            } else {
              const compressed = chunk[zero + 1] === 1;
              let cursor = zero + 3;
              cursor = chunk.indexOf(0, cursor) + 1; // idioma
              cursor = chunk.indexOf(0, cursor) + 1; // texto traducido
              const body = chunk.subarray(cursor);
              payload = compressed ? zlib.inflateSync(body) : body;
            }
            const text = payload ? payload.toString('utf-8').trim() : '';
            if (text) return text;
          } catch {
            // chunk corrupto: seguir buscando
          }
        }
      }
      if (type === 'IEND') break;
      offset = dataEnd + 4;
    }
    return null;
  };

  const parseCardPayload = (raw: string): CardRecord | null => {
    const attempts = [raw.trim()];
    const b64 = raw.replace(/\s+/g, '');
    if (/^[A-Za-z0-9+/=]+$/.test(b64)) {
      try {
        attempts.push(Buffer.from(b64, 'base64').toString('utf-8'));
      } catch {
        // ignorar
      }
    }
    for (const candidate of attempts) {
      try {
        const parsed = JSON.parse(candidate);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          const obj = parsed as CardRecord;
          const data =
            obj.data && typeof obj.data === 'object'
              ? (obj.data as CardRecord)
              : obj;
          return data;
        }
      } catch {
        // probar el siguiente formato
      }
    }
    return null;
  };

  const readWorkspaceDoc = (file: string): { root: CardRecord; body: CardRecord } => {
    if (!fs.existsSync(file)) return { root: {}, body: {} };
    const parsed = JSON.parse(fs.readFileSync(file, 'utf-8')) as CardRecord;
    const wrapped =
      parsed && typeof parsed === 'object' && parsed.workspace &&
      typeof parsed.workspace === 'object'
        ? (parsed.workspace as CardRecord)
        : parsed;
    return { root: parsed, body: wrapped };
  };

  const saveWorkspaceDoc = (
    file: string,
    root: CardRecord,
    body: CardRecord
  ): void => {
    const wrapped =
      root && typeof root === 'object' && root.workspace && typeof root.workspace === 'object';
    const out = wrapped ? { ...root, workspace: body } : body;
    const tmp = `${file}.tmp-${Date.now()}`;
    fs.writeFileSync(tmp, JSON.stringify(out, null, 2), 'utf-8');
    fs.renameSync(tmp, file);
  };

  // DELETE /api/characters/:id — borra un personaje y su chat persistido.
  app.delete('/api/characters/:id', (req: Request, res: Response) => {
    try {
      const id = String(req.params.id || '').trim();
      if (!id) {
        res.status(400).json({ ok: false, error: 'Falta el id del personaje.' });
        return;
      }
      const { workspaceFile } = getScopedFiles(
        res.locals.telegramUserId as number | undefined
      );
      if (!fs.existsSync(workspaceFile)) {
        res.status(404).json({ ok: false, error: 'No hay workspace guardado.' });
        return;
      }
      const { root, body } = readWorkspaceDoc(workspaceFile);
      const personajes = Array.isArray(body.personajes) ? (body.personajes as CardRecord[]) : [];
      const before = personajes.length;
      const nextPersonajes = personajes.filter((p) => String(p?.id || '') !== id);
      if (nextPersonajes.length === before) {
        res.status(404).json({ ok: false, error: 'Personaje no encontrado.' });
        return;
      }
      body.personajes = nextPersonajes;
      const chats =
        body.chats && typeof body.chats === 'object' && !Array.isArray(body.chats)
          ? { ...(body.chats as CardRecord) }
          : {};
      delete chats[id];
      body.chats = chats;
      if (String(body.personajeActivoId || '') === id) {
        body.personajeActivoId = String(nextPersonajes[0]?.id || '');
      }
      saveWorkspaceDoc(workspaceFile, root, body);
      res.json({ ok: true, deletedId: id, deletedChat: true });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'No se pudo borrar el personaje.',
      });
    }
  });

  // DELETE /api/chats/:characterId — borra la conversación de un personaje.
  app.delete('/api/chats/:characterId', (req: Request, res: Response) => {
    try {
      const id = String(req.params.characterId || '').trim();
      if (!id) {
        res.status(400).json({ ok: false, error: 'Falta el id del personaje.' });
        return;
      }
      const { workspaceFile } = getScopedFiles(
        res.locals.telegramUserId as number | undefined
      );
      if (!fs.existsSync(workspaceFile)) {
        res.json({ ok: true, deleted: false });
        return;
      }
      const { root, body } = readWorkspaceDoc(workspaceFile);
      const chats =
        body.chats && typeof body.chats === 'object' && !Array.isArray(body.chats)
          ? { ...(body.chats as CardRecord) }
          : {};
      const existed = Object.prototype.hasOwnProperty.call(chats, id);
      delete chats[id];
      body.chats = chats;
      saveWorkspaceDoc(workspaceFile, root, body);
      res.json({ ok: true, deleted: existed, characterId: id });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'No se pudo borrar la conversación.',
      });
    }
  });

  const cardToCharacter = (
    data: CardRecord,
    avatarUrl: string,
    worldId: string,
    fixedId?: string
  ): CharacterCard => {
    const name = cardStr(data.name) || cardStr(data.char_name);
    if (!name) {
      throw new Error('La tarjeta no tiene nombre de personaje.');
    }
    const mesExample =
      cardStr(data.mes_example) ||
      cardStr(data.example_dialogue) ||
      cardStr(data.exampleDialogs);
    const creatorNotes = cardStr(data.creator_notes);
    const postHistory = cardStr(data.post_history_instructions);
    const rawTags = Array.isArray(data.tags)
      ? data.tags
      : typeof data.tags === 'string'
        ? data.tags.split(',')
        : [];
    const tags = rawTags
      .map((tag) => cardStr(tag))
      .filter(Boolean)
      .slice(0, 32);
    const fallbackAvatar =
      cardStr(data.avatar_url) ||
      cardStr(data.avatarUrl) ||
      cardStr(data.avatar);
    const usableFallbackAvatar =
      /^(https?:\/\/|\/api\/avatars\/file\/)/i.test(fallbackAvatar)
        ? fallbackAvatar
        : '';
    return {
      id:
        fixedId ||
        `char-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      name,
      tagline:
        (cardStr(data.tagline) || creatorNotes).slice(0, 72) || 'Personaje importado',
      avatar: avatarUrl || usableFallbackAvatar,
      description:
        cardStr(data.description) || cardStr(data.descripcion) || '',
      personality:
        cardStr(data.personality) || cardStr(data.personalidad) || '',
      scenario: cardStr(data.scenario) || cardStr(data.escenario) || '',
      firstMessage:
        cardStr(data.first_mes) || cardStr(data.greeting) || cardStr(data.saludo),
      exampleDialogue: mesExample,
      exampleDialogs: mesExample,
      authorNote: postHistory || creatorNotes,
      systemPrompt: cardStr(data.system_prompt) || cardStr(data.systemPrompt),
      postHistoryInstructions: postHistory || undefined,
      postHistoryInstructionsEnabled: false,
      nsfwPhiLevel: 0,
      tags,
      worldId,
      voiceWavFile: '',
      voiceId: process.env.DEFAULT_VOICE?.trim() || 'camila-ar',
      voiceSpeed: 1,
      voiceExaggeration: 0.5,
      voiceCfgWeight: 0.5,
    };
  };

  const saveImportedAvatar = (blob: Buffer, baseName: string): string => {
    const filename = sanitizeAvatarFilename(`${baseName || 'tarjeta'}.png`);
    fs.writeFileSync(path.join(AVATARS_DIR, filename), blob);
    return `/api/avatars/file/${encodeURIComponent(filename)}`;
  };

  app.post(
    '/api/characters/import',
    (req: Request, res: Response, next: NextFunction) => {
      cardUpload.single('file')(req, res, (err: unknown) => {
        if (err) {
          const message =
            err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE'
              ? 'La tarjeta supera el límite de 10 MB.'
              : 'No se pudo leer el archivo subido.';
          res.status(400).json({ ok: false, error: message });
          return;
        }
        next();
      });
    },
    (req: Request, res: Response) => {
      try {
        ensureDataDirs();
        const file = (req as Request & { file?: Express.Multer.File }).file;
        if (!file || !file.buffer || file.buffer.length < 8) {
          res.status(400).json({
            ok: false,
            error: 'Falta el archivo de la tarjeta (campo "file").',
          });
          return;
        }
        const isPng = file.buffer.readUInt32BE(0) === 0x89504e47;
        const warnings: string[] = [];
        let data: CardRecord | null = null;
        let avatarUrl = '';

        if (isPng) {
          const rawChunk =
            pngTextChunk(file.buffer, ['ccv3']) ||
            pngTextChunk(file.buffer, ['chara']);
          if (!rawChunk) {
            res.status(400).json({
              ok: false,
              error:
                'El PNG no contiene una tarjeta de personaje SillyTavern (chunk chara/ccv3).',
            });
            return;
          }
          data = parseCardPayload(rawChunk);
          if (!data) {
            res.status(400).json({
              ok: false,
              error: 'El PNG contiene una tarjeta SillyTavern dañada (JSON inválido).',
            });
            return;
          }
          const baseName =
            cardStr(data.name) || cardStr(data.char_name) || 'tarjeta';
          avatarUrl = saveImportedAvatar(file.buffer, baseName);
        } else {
          const text = file.buffer.toString('utf-8');
          data = parseCardPayload(text);
          if (!data) {
            res.status(400).json({
              ok: false,
              error:
                'El archivo no es un JSON de personaje válido (ni .png con metadatos).',
            });
            return;
          }
          const avatarField =
            cardStr(data.avatar_url) ||
            cardStr(data.avatarUrl) ||
            cardStr(data.avatar);
          if (avatarField.startsWith('data:image/')) {
            const b64 = avatarField.split(',', 2)[1] || '';
            const blob = Buffer.from(b64, 'base64');
            if (blob.length > 50) {
              const baseName =
                cardStr(data.name) || cardStr(data.char_name) || 'tarjeta';
              avatarUrl = saveImportedAvatar(blob, baseName);
            }
          } else if (/^(https?:\/\/|\/api\/avatars\/file\/)/i.test(avatarField)) {
            avatarUrl = avatarField;
          }
        }

        if (!cardStr(data.name) && !cardStr(data.char_name)) {
          res.status(400).json({
            ok: false,
            error: 'La tarjeta no tiene nombre de personaje.',
          });
          return;
        }
        if (data.character_book) {
          warnings.push(
            'La tarjeta incluye un lorebook (character_book); no se importó automáticamente.'
          );
        }
        if (Array.isArray(data.tags) && data.tags.length > 32) {
          warnings.push('La tarjeta tenía más de 32 tags; se conservaron los primeros 32.');
        }

        const { workspaceFile } = getScopedFiles(
          res.locals.telegramUserId as number | undefined
        );
        const { root, body } = readWorkspaceDoc(workspaceFile);
        const mundos = Array.isArray(body.mundos) ? (body.mundos as CardRecord[]) : [];
        const firstWorldId = cardStr(mundos[0]?.id);
        const personajes = Array.isArray(body.personajes)
          ? ([...(body.personajes as CardRecord[])] as CardRecord[])
          : [];
        const nameKey = (
          cardStr(data.name) || cardStr(data.char_name)
        ).toLowerCase();
        const cardId = cardStr(data.id);
        const existingIdx = personajes.findIndex((p) => {
          const existingName = cardStr(p?.name).toLowerCase();
          const existingId = cardStr(p?.id);
          return existingName === nameKey || (cardId && existingId === cardId);
        });

        let character: CharacterCard;
        let created = true;
        if (existingIdx >= 0) {
          const existing = personajes[existingIdx] as unknown as CharacterCard;
          const fresh = cardToCharacter(
            data,
            avatarUrl || existing.avatar || '',
            existing.worldId || firstWorldId,
            existing.id
          );
          character = {
            ...existing,
            ...fresh,
            id: existing.id,
            avatar: avatarUrl || existing.avatar || fresh.avatar,
            worldId: existing.worldId || fresh.worldId,
            voiceWavFile: existing.voiceWavFile ?? fresh.voiceWavFile,
            voiceId: existing.voiceId || fresh.voiceId,
            voiceSpeed:
              typeof existing.voiceSpeed === 'number'
                ? existing.voiceSpeed
                : fresh.voiceSpeed,
            voiceExaggeration:
              typeof existing.voiceExaggeration === 'number'
                ? existing.voiceExaggeration
                : fresh.voiceExaggeration,
            voiceCfgWeight:
              typeof existing.voiceCfgWeight === 'number'
                ? existing.voiceCfgWeight
                : fresh.voiceCfgWeight,
            nsfwPhiLevel:
              typeof existing.nsfwPhiLevel === 'number'
                ? existing.nsfwPhiLevel
                : fresh.nsfwPhiLevel,
            adultPresetId: existing.adultPresetId,
            characterPromptPrefix: existing.characterPromptPrefix,
            negativePrompt: existing.negativePrompt,
          };
          personajes[existingIdx] = character as unknown as CardRecord;
          created = false;
          warnings.push(
            `Ya existía un personaje llamado «${character.name}»: se actualizó su ficha existente.`
          );
        } else {
          character = cardToCharacter(data, avatarUrl, firstWorldId);
          personajes.push(character as unknown as CardRecord);
        }

        const nextBody: CardRecord = {
          ...body,
          version: typeof body.version === 'number' ? body.version : 1,
          usuario: body.usuario,
          mundos,
          personajes,
          chats:
            body.chats && typeof body.chats === 'object' ? body.chats : {},
          personajeActivoId: character.id,
        };
        saveWorkspaceDoc(workspaceFile, root, nextBody);

        res.json({
          ok: true,
          character,
          created,
          warnings,
          total: personajes.length,
          source: isPng ? 'png' : 'json',
        });
      } catch (err) {
        res.status(500).json({
          ok: false,
          error:
            err instanceof Error
              ? `No se pudo importar la tarjeta: ${err.message}`
              : 'No se pudo importar la tarjeta.',
        });
      }
    }
  );

  app.get('/api/characters/:id/export', (req: Request, res: Response) => {
    try {
      const { workspaceFile } = getScopedFiles(
        res.locals.telegramUserId as number | undefined
      );
      const { body } = readWorkspaceDoc(workspaceFile);
      const personajes = Array.isArray(body.personajes)
        ? (body.personajes as CardRecord[])
        : [];
      const found = personajes.find((c) => cardStr(c.id) === req.params.id);
      if (!found) {
        res.status(404).json({ error: 'Personaje no encontrado.' });
        return;
      }
      const char = found as unknown as CharacterCard;
      const mundos = Array.isArray(body.mundos) ? (body.mundos as CardRecord[]) : [];
      const world = mundos.find((w) => cardStr(w.id) === char.worldId);
      const card = {
        spec: 'chara_card_v2',
        spec_version: '2.0',
        data: {
          name: char.name,
          description: char.description || '',
          personality: char.personality || '',
          scenario: char.scenario || '',
          first_mes: char.firstMessage || '',
          mes_example: char.exampleDialogs ?? char.exampleDialogue ?? '',
          creator_notes: char.tagline || '',
          post_history_instructions:
            char.postHistoryInstructionsEnabled && char.postHistoryInstructions
              ? char.postHistoryInstructions
              : char.authorNote || '',
          system_prompt: char.systemPrompt || '',
          avatar: 'none',
          tags: Array.isArray(char.tags) ? char.tags : [],
          extensions: {
            world: world ? cardStr(world.name) : '',
            chatterbox_voice: {
              voiceWavFile: char.voiceWavFile,
              voiceId: char.voiceId,
              voiceSpeed: char.voiceSpeed,
              voiceExaggeration: char.voiceExaggeration,
              voiceCfgWeight: char.voiceCfgWeight,
            },
          },
        },
      };
      const safeName = char.name.replace(/[^a-z0-9_-]+/gi, '-').toLowerCase() || 'personaje';
      res.setHeader('Content-Disposition', `attachment; filename="${safeName}-v2.json"`);
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.send(JSON.stringify(card, null, 2));
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'No se pudo exportar la tarjeta.',
      });
    }
  });

  // Persistent avatar image uploads
  app.post('/api/avatars/upload', (req: Request, res: Response) => {
    try {
      ensureDataDirs();
      const body = (req.body || {}) as { filename?: string; base64?: string };
      if (!body.base64 || typeof body.base64 !== 'string') {
        res.status(400).json({ error: 'Falta el contenido de la imagen.' });
        return;
      }
      const cleanedBase64 = body.base64.replace(/^data:[^;]+;base64,/, '').trim();
      const buf = Buffer.from(cleanedBase64, 'base64');
      if (buf.length < 50) {
        res.status(400).json({ error: 'La imagen está vacía o dañada.' });
        return;
      }
      if (buf.length > 10 * 1024 * 1024) {
        res.status(400).json({ error: 'La imagen supera el límite de 10 MB.' });
        return;
      }

      const filename = sanitizeAvatarFilename(body.filename || 'avatar.png');
      const fullPath = path.join(AVATARS_DIR, filename);
      fs.writeFileSync(fullPath, buf);

      res.json({
        filename,
        url: `/api/avatars/file/${encodeURIComponent(filename)}`,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Error al guardar la imagen.',
      });
    }
  });

  app.get('/api/avatars/file/:filename', (req: Request, res: Response) => {
    const rawName = path.basename((req.params.filename || '').trim());
    if (!/^[a-z0-9_-]+\.(png|jpe?g|webp|gif)$/i.test(rawName)) {
      res.status(400).json({ error: 'Nombre de imagen inválido.' });
      return;
    }
    const fullPath = path.join(AVATARS_DIR, rawName);
    if (!fs.existsSync(fullPath)) {
      res.status(404).json({ error: 'Imagen no encontrada.' });
      return;
    }
    const lower = rawName.toLowerCase();
    const mime = lower.endsWith('.jpg') || lower.endsWith('.jpeg')
      ? 'image/jpeg'
      : lower.endsWith('.webp')
        ? 'image/webp'
        : lower.endsWith('.gif')
          ? 'image/gif'
          : 'image/png';
    res.setHeader('Content-Type', mime);
    res.sendFile(fullPath);
  });

  app.get('/api/voices', (req: Request, res: Response) => {
    applyBridgeCors(req, res);
    res.json({
      voices: listWavVoices(),
      prebuiltVoices: [],
    });
  });

  const getLanUrls = (): string[] => {
    const nets = os.networkInterfaces();
    const urls: string[] = [];
    for (const entries of Object.values(nets)) {
      if (!entries) continue;
      for (const addr of entries) {
        if (addr.family === 'IPv4' && !addr.internal) {
          urls.push(`http://${addr.address}:${PORT}`);
        }
      }
    }
    return urls;
  };

  const verifyBridgeAuth = (req: Request, res: Response): boolean => {
    const expected =
      process.env.BRIDGE_API_KEY?.trim() || process.env.API_TOKEN?.trim();
    if (!expected) return true;
    const authHeader = req.headers.authorization || '';
    const bearer = authHeader.startsWith('Bearer ')
      ? authHeader.slice(7).trim()
      : '';
    const apiKeyHeader =
      typeof req.headers['x-api-key'] === 'string'
        ? req.headers['x-api-key'].trim()
        : '';
    const provided = bearer || apiKeyHeader;
    if (!provided) {
      res.status(401).json({ error: 'Unauthorized: Missing API key.' });
      return false;
    }
    const a = Buffer.from(provided);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      res.status(401).json({ error: 'Unauthorized: Invalid API key.' });
      return false;
    }
    return true;
  };

  app.get('/api/tts/detect', async (_req: Request, res: Response) => {
    const configured = getConfiguredChatterboxUrl();
    const candidates = [
      configured,
      'http://127.0.0.1:8004',
      'http://127.0.0.1:8005',
      'http://127.0.0.1:8001',
      'http://127.0.0.1:5000',
      'http://127.0.0.1:7860',
      'http://127.0.0.1:8880',
    ].filter((u, idx, arr) => Boolean(u) && arr.indexOf(u) === idx);

    const found: Array<{ url: string; status: number }> = [];
    await Promise.all(
      candidates.map(async (rawUrl) => {
        const clean = rawUrl.replace(/\/+$/, '');
        const root = ttsServerRoot(clean);
        for (const probePath of ['/health', '/docs', '/v1/models', '/']) {
          try {
            const resp = await fetch(`${root}${probePath}`, {
              signal: AbortSignal.timeout(1500),
            });
            if (resp.status < 500) {
              found.push({ url: clean, status: resp.status });
              return;
            }
          } catch {
            // Try next probe
          }
        }
      })
    );

    res.json({
      configured,
      found,
    });
  });

  app.get('/api/elevenlabs/voices', async (req: Request, res: Response) => {
    const apiKey = getElevenLabsApiKey();
    if (!apiKey) {
      res.json({ configured: false, voices: CUSTOM_ELEVENLABS_VOICES });
      return;
    }
    const mergeCustomVoices = (remote: ElevenLabsVoiceItem[]) => {
      const seen = new Set(remote.map((v) => v.voice_id));
      const extras = CUSTOM_ELEVENLABS_VOICES.filter((v) => !seen.has(v.voice_id));
      return [...extras, ...remote];
    };
    try {
      const force = req.query.refresh === '1';
      const voices = await fetchElevenLabsVoices(apiKey, force);
      res.json({ configured: true, voices: mergeCustomVoices(voices) });
    } catch (err) {
      res.status(502).json({
        configured: true,
        voices: CUSTOM_ELEVENLABS_VOICES,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  app.get('/api/render/voices', async (req: Request, res: Response) => {
    const rawTarget =
      (typeof req.query.endpointUrl === 'string' && req.query.endpointUrl.trim()) ||
      getConfiguredChatterboxUrl();
    if (!rawTarget) {
      res.json({ configured: false, voices: [], chatterboxBackend: 'unconfigured' });
      return;
    }
    try {
      const validated = await validateExternalUrl(
        normalizeHttpUrl(rawTarget),
        getConfiguredChatterboxUrl()
      );
      const serverRoot = ttsServerRoot(validated.toString());
      const [healthRes, voicesRes] = await Promise.all([
        fetch(`${serverRoot}/api/health`, { signal: AbortSignal.timeout(8000) }).catch(() => null),
        fetch(`${serverRoot}/api/voices`, { signal: AbortSignal.timeout(8000) }).catch(() => null),
      ]);
      const health = healthRes?.ok
        ? ((await healthRes.json().catch(() => null)) as {
            chatterboxConfigured?: boolean;
            chatterboxBackend?: string;
            elevenlabsConfigured?: boolean;
          } | null)
        : null;
      const voicesData = voicesRes?.ok
        ? ((await voicesRes.json().catch(() => null)) as {
            voices?: Array<{
              id?: string;
              name?: string;
              aliases?: string[];
              category?: string;
              cloningEngine?: string;
              sampleAudioUrl?: string;
            }>;
          } | null)
        : null;
      const allVoices = Array.isArray(voicesData?.voices) ? voicesData.voices : [];
      res.json({
        configured: Boolean(health?.chatterboxConfigured),
        chatterboxBackend: health?.chatterboxBackend || 'unknown',
        elevenlabsConfigured: Boolean(health?.elevenlabsConfigured),
        voices: allVoices.map((v) => ({
          id: v.id || '',
          name: v.name || v.id || '',
          aliases: Array.isArray(v.aliases) ? v.aliases : [],
          category: v.category || 'base',
          cloningEngine:
            v.cloningEngine ||
            (Boolean(v.sampleAudioUrl) ? 'chatterbox' : 'base'),
        })),
      });
    } catch (err) {
      res.json({
        configured: false,
        voices: [],
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  app.post('/api/elevenlabs/clone', async (req: Request, res: Response) => {
    const apiKey = getElevenLabsApiKey();
    if (!apiKey) {
      res.status(400).json({
        error: 'Falta ELEVENLABS_API_KEY en el archivo .env del servidor.',
      });
      return;
    }
    const body = (req.body || {}) as {
      name?: string;
      voiceWavFile?: string;
      description?: string;
    };
    const { wavBuffer, wavName } = resolveVoiceWavAsset(body.voiceWavFile);
    if (!wavBuffer || !wavName) {
      res.status(400).json({
        error: 'Selecciona un archivo .wav guardado en el servidor para clonarlo en ElevenLabs.',
      });
      return;
    }

    try {
      const form = new FormData();
      form.append('name', (body.name || wavName.replace(/\.wav$/i, '')).trim());
      if (body.description?.trim()) {
        form.append('description', body.description.trim());
      }
      const arrayBuf = wavBuffer.buffer.slice(
        wavBuffer.byteOffset,
        wavBuffer.byteOffset + wavBuffer.byteLength
      ) as ArrayBuffer;
      form.append(
        'files',
        new Blob([arrayBuf], { type: 'audio/wav' }),
        wavName
      );

      const upRes = await fetch('https://api.elevenlabs.io/v1/voices/add', {
        method: 'POST',
        headers: {
          'xi-api-key': apiKey,
        },
        body: form,
        signal: AbortSignal.timeout(45000),
      });
      const data = (await upRes.json().catch(() => ({}))) as {
        voice_id?: string;
        detail?: { message?: string } | string;
      };
      if (!upRes.ok || !data.voice_id) {
        const detail =
          typeof data.detail === 'string'
            ? data.detail
            : data.detail?.message || `HTTP ${upRes.status}`;
        throw new Error(`ElevenLabs no pudo clonar el audio: ${detail}`);
      }
      elevenLabsVoicesCache = null;
      res.json({ ok: true, voice_id: data.voice_id, name: body.name || wavName });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  const SERVER_PARAM_RULES: Record<
    string,
    { min: number; max: number; defaultVal: number; isInt: boolean }
  > = {
    temperature: { min: 0, max: 2, defaultVal: 0.75, isInt: false },
    top_p: { min: 0, max: 1, defaultVal: 0.9, isInt: false },
    top_k: { min: 0, max: 200, defaultVal: 40, isInt: true },
    min_p: { min: 0, max: 1, defaultVal: 0.05, isInt: false },
    repeat_penalty: { min: 0.8, max: 2.0, defaultVal: 1.12, isInt: false },
    repeat_last_n: { min: 0, max: 2048, defaultVal: 256, isInt: true },
    max_tokens: { min: 32, max: 4096, defaultVal: 220, isInt: true },
    num_ctx: { min: 512, max: 32768, defaultVal: 3072, isInt: true },
    seed: { min: -1, max: 2147483647, defaultVal: -1, isInt: true },
  };

  const buildDefaultServerOllamaConfig = () => {
    const defaultModel = process.env.CUSTOM_CHAT_MODEL?.trim() || 'qwen-uncensored';
    return {
      version: 1,
      active_model: defaultModel,
      ram_budget_gb: 2,
      models: {
        [defaultModel]: {
          temperature: 0.75,
          top_p: 0.9,
          top_k: 40,
          min_p: 0.05,
          repeat_penalty: 1.12,
          repeat_last_n: 256,
          max_tokens: 220,
          num_ctx: 3072,
          seed: -1,
          stop_sequences: ['\\n{{user}}:', '\\nUsuario:'],
        },
      },
      prompts: {},
      presets: [],
      prompt_presets: [],
    };
  };

  const readAndMigrateOllamaConfig = (ollamaConfigFile: string) => {
    const fallback = buildDefaultServerOllamaConfig();
    if (!fs.existsSync(ollamaConfigFile)) {
      return fallback;
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(ollamaConfigFile, 'utf-8')) as Record<
        string,
        unknown
      >;
      const activeModel =
        typeof parsed.active_model === 'string' && parsed.active_model.trim()
          ? parsed.active_model.trim()
          : fallback.active_model;
      const ramBudget =
        typeof parsed.ram_budget_gb === 'number' && Number.isFinite(parsed.ram_budget_gb)
          ? Math.min(256, Math.max(1, parsed.ram_budget_gb))
          : 2;

      const models: Record<string, Record<string, unknown>> = {};
      if (parsed.models && typeof parsed.models === 'object') {
        for (const [mName, mVal] of Object.entries(parsed.models as Record<string, unknown>)) {
          if (!mName.trim() || !mVal || typeof mVal !== 'object') continue;
          const mObj = mVal as Record<string, unknown>;
          const normalizedBlock: Record<string, unknown> = {};
          for (const [key, rule] of Object.entries(SERVER_PARAM_RULES)) {
            const rawVal = mObj[key];
            if (typeof rawVal === 'number' && Number.isFinite(rawVal)) {
              const clamped = Math.min(rule.max, Math.max(rule.min, rawVal));
              normalizedBlock[key] = rule.isInt ? Math.round(clamped) : clamped;
            } else {
              normalizedBlock[key] = rule.defaultVal;
            }
          }
          normalizedBlock.stop_sequences = Array.isArray(mObj.stop_sequences)
            ? mObj.stop_sequences.filter((s): s is string => typeof s === 'string' && s.length > 0)
            : ['\\n{{user}}:', '\\nUsuario:'];
          models[mName.trim()] = normalizedBlock;
        }
      }
      if (Object.keys(models).length === 0) {
        models[activeModel] = { ...fallback.models[fallback.active_model] };
      }

      const prompts: Record<string, { system_prompt: string; post_history_instructions: string }> = {};
      if (parsed.prompts && typeof parsed.prompts === 'object') {
        for (const [charId, pVal] of Object.entries(parsed.prompts as Record<string, unknown>)) {
          if (!charId.trim() || !pVal || typeof pVal !== 'object') continue;
          const pObj = pVal as Record<string, unknown>;
          prompts[charId.trim()] = {
            system_prompt: typeof pObj.system_prompt === 'string' ? pObj.system_prompt : '',
            post_history_instructions:
              typeof pObj.post_history_instructions === 'string'
                ? pObj.post_history_instructions
                : '',
          };
        }
      }

      const migrated = {
        version: 1,
        active_model: activeModel,
        ram_budget_gb: ramBudget,
        models,
        prompts,
        presets: Array.isArray(parsed.presets) ? parsed.presets : [],
        prompt_presets: Array.isArray(parsed.prompt_presets) ? parsed.prompt_presets : [],
      };
      if (parsed.version !== 1) {
        ensureDataDirs();
        fs.writeFileSync(ollamaConfigFile, JSON.stringify(migrated, null, 2), 'utf-8');
      }
      return migrated;
    } catch {
      return fallback;
    }
  };

  const validateIncomingOllamaConfig = (
    payload: unknown
  ): { ok: true; config: Record<string, unknown> } | { ok: false; error: string; fieldErrors: Record<string, string> } => {
    const fieldErrors: Record<string, string> = {};
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return {
        ok: false,
        error: 'El cuerpo de configuración debe ser un objeto JSON.',
        fieldErrors: { root: 'Objeto JSON inválido.' },
      };
    }
    const obj = payload as Record<string, unknown>;
    if (typeof obj.active_model !== 'string' || !obj.active_model.trim()) {
      fieldErrors.active_model = 'active_model debe ser un texto no vacío.';
    }
    if (
      typeof obj.ram_budget_gb !== 'number' ||
      !Number.isFinite(obj.ram_budget_gb) ||
      obj.ram_budget_gb < 1 ||
      obj.ram_budget_gb > 256
    ) {
      fieldErrors.ram_budget_gb = 'ram_budget_gb debe estar entre 1 y 256.';
    }

    if (!obj.models || typeof obj.models !== 'object' || Array.isArray(obj.models)) {
      fieldErrors.models = 'models debe ser un objeto con configuraciones por modelo.';
    } else {
      for (const [modelName, mVal] of Object.entries(obj.models as Record<string, unknown>)) {
        if (!mVal || typeof mVal !== 'object' || Array.isArray(mVal)) {
          fieldErrors[`models.${modelName}`] = 'Bloque de modelo inválido.';
          continue;
        }
        const mObj = mVal as Record<string, unknown>;
        for (const [key, rule] of Object.entries(SERVER_PARAM_RULES)) {
          const val = mObj[key];
          if (typeof val !== 'number' || !Number.isFinite(val)) {
            fieldErrors[`models.${modelName}.${key}`] = `${key} debe ser numérico.`;
          } else if (rule.isInt && !Number.isInteger(val)) {
            fieldErrors[`models.${modelName}.${key}`] = `${key} debe ser entero.`;
          } else if (val < rule.min || val > rule.max) {
            fieldErrors[`models.${modelName}.${key}`] = `${key} fuera de rango (${rule.min}..${rule.max}).`;
          }
        }
        if (!Array.isArray(mObj.stop_sequences)) {
          fieldErrors[`models.${modelName}.stop_sequences`] = 'stop_sequences debe ser un arreglo.';
        } else if (mObj.stop_sequences.some((s) => typeof s !== 'string')) {
          fieldErrors[`models.${modelName}.stop_sequences`] = 'Todas las stop_sequences deben ser texto.';
        }
      }
    }

    if (!obj.prompts || typeof obj.prompts !== 'object' || Array.isArray(obj.prompts)) {
      fieldErrors.prompts = 'prompts debe ser un objeto por personaje.';
    } else {
      for (const [charId, pVal] of Object.entries(obj.prompts as Record<string, unknown>)) {
        if (!pVal || typeof pVal !== 'object' || Array.isArray(pVal)) {
          fieldErrors[`prompts.${charId}`] = 'Bloque de prompt inválido.';
          continue;
        }
        const pObj = pVal as Record<string, unknown>;
        if (typeof pObj.system_prompt !== 'string') {
          fieldErrors[`prompts.${charId}.system_prompt`] = 'system_prompt debe ser texto.';
        }
        if (typeof pObj.post_history_instructions !== 'string') {
          fieldErrors[`prompts.${charId}.post_history_instructions`] =
            'post_history_instructions debe ser texto.';
        }
      }
    }

    const keys = Object.keys(fieldErrors);
    if (keys.length > 0) {
      return {
        ok: false,
        error: fieldErrors[keys[0]],
        fieldErrors,
      };
    }

    return {
      ok: true,
      config: {
        version: 1,
        active_model: (obj.active_model as string).trim(),
        ram_budget_gb: obj.ram_budget_gb as number,
        models: obj.models,
        prompts: obj.prompts,
        presets: Array.isArray(obj.presets) ? obj.presets : [],
        prompt_presets: Array.isArray(obj.prompt_presets) ? obj.prompt_presets : [],
      },
    };
  };

  async function validateOllamaModelAvailability(params?: {
    baseUrl?: string;
    model?: string;
    timeoutMs?: number;
  }) {
    const envConfiguredModel = process.env.CUSTOM_CHAT_MODEL?.trim() || '';
    const configuredModel = (params?.model ?? envConfiguredModel).trim();
    const rawBaseInput =
      params?.baseUrl?.trim() ||
      process.env.CUSTOM_CHAT_BASE_URL?.trim() ||
      'http://127.0.0.1:11434';
    const rawBase = normalizeChatBaseUrl(rawBaseInput);
    const timeoutMs = params?.timeoutMs ?? 4500;

    let validatedBase: URL;
    try {
      validatedBase = await validateExternalUrl(
        rawBase,
        process.env.CUSTOM_CHAT_BASE_URL
      );
    } catch (err) {
      let tunnelDetected = false;
      let rawHost = rawBase;
      try {
        const parsedRaw = new URL(rawBase);
        rawHost = parsedRaw.hostname;
        tunnelDetected = isTunnelHost(parsedRaw.hostname);
      } catch {
        // ignore
      }
      return {
        ok: false,
        reachable: false,
        isTunnel: tunnelDetected,
        baseUrl: rawBase,
        configuredModel,
        envConfiguredModel,
        modelExists: false,
        matchedModel: null,
        availableModels: [] as string[],
        alertSeverity: 'error' as const,
        alertMessage: tunnelDetected
          ? `El túnel de Google Colab / Cloudflare (${rawHost}) ya expiró o está apagado (no resuelve DNS). Generá una nueva URL en Colab o usá el motor local.`
          : err instanceof Error
            ? err.message
            : 'URL de Ollama/Colab inválida.',
      };
    }

    const isTunnel = isTunnelHost(validatedBase.hostname);
    const originRoot = `${validatedBase.protocol}//${validatedBase.host}`;

    if (isOpenRouterUrl(validatedBase)) {
      return {
        ok: true,
        reachable: true,
        isTunnel: false,
        baseUrl: OPENROUTER_API_BASE_URL,
        configuredModel: configuredModel || DEFAULT_OPENROUTER_MODEL,
        envConfiguredModel,
        modelExists: true,
        matchedModel: configuredModel || DEFAULT_OPENROUTER_MODEL,
        availableModels: [DEFAULT_OPENROUTER_MODEL],
        alertSeverity: 'ok' as const,
        alertMessage: 'OpenRouter activo (no usa /api/tags de Ollama).',
      };
    }

    let availableModels: string[] = [];
    let reachable = false;
    let upstreamStatus = 0;

    try {
      const tagsRes = await fetch(`${originRoot}/api/tags`, {
        headers: buildTunnelHeaders(),
        signal: AbortSignal.timeout(timeoutMs),
      });
      upstreamStatus = tagsRes.status;

      if (tagsRes.status === 530) {
        return {
          ok: false,
          reachable: false,
          isTunnel,
          baseUrl: originRoot,
          configuredModel,
          envConfiguredModel,
          modelExists: false,
          matchedModel: null,
          availableModels: [],
          alertSeverity: 'error' as const,
          alertMessage:
            'El túnel de Google Colab / Cloudflare está desconectado o expiró (HTTP 530 / error 1033). Generá una nueva URL en Colab/VPS o usá el motor local.',
        };
      }

      const contentType = tagsRes.headers.get('content-type') || '';
      if (tagsRes.ok && contentType.includes('json')) {
        reachable = true;
        const data = (await tagsRes.json()) as {
          models?: Array<{ name?: string; model?: string }>;
        };
        availableModels = (data.models || [])
          .map((m) => (m.name || m.model || '').trim())
          .filter(Boolean);
      } else {
        const v1Url = rawBase.endsWith('/v1')
          ? `${rawBase.replace(/\/+$/, '')}/models`
          : `${originRoot}/v1/models`;
        const v1Res = await fetch(v1Url, {
          headers: buildTunnelHeaders(),
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (v1Res.status === 530) {
          return {
            ok: false,
            reachable: false,
            isTunnel,
            baseUrl: originRoot,
            configuredModel,
            envConfiguredModel,
            modelExists: false,
            matchedModel: null,
            availableModels: [],
            alertSeverity: 'error' as const,
            alertMessage:
              'El túnel de Kaggle / Colab / Cloudflare está desconectado o expiró (HTTP 530 / error 1033). Generá una nueva URL.',
          };
        }
        if (v1Res.ok && (v1Res.headers.get('content-type') || '').includes('json')) {
          reachable = true;
          const v1Data = (await v1Res.json()) as { data?: Array<{ id?: string }> };
          availableModels = (v1Data.data || [])
            .map((m) => (m.id || '').trim())
            .filter(Boolean);
        } else if (contentType.includes('text/html')) {
          const htmlTxt = await tagsRes.text().catch(() => '');
          return {
            ok: false,
            reachable: false,
            isTunnel,
            baseUrl: originRoot,
            configuredModel,
            envConfiguredModel,
            modelExists: false,
            matchedModel: null,
            availableModels: [],
            alertSeverity: 'error' as const,
            alertMessage: formatUpstreamChatError(tagsRes.status, htmlTxt),
          };
        }
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'Error de red';
      return {
        ok: false,
        reachable: false,
        isTunnel,
        baseUrl: originRoot,
        configuredModel,
        envConfiguredModel,
        modelExists: false,
        matchedModel: null,
        availableModels: [],
        alertSeverity: 'error' as const,
        alertMessage: isTunnel
          ? `No se pudo conectar al túnel de Kaggle / Colab (${originRoot}): ${errMsg}. Verificá que el notebook y el túnel sigan activos.`
          : `No se pudo conectar a /api/tags de Ollama en ${originRoot} (${errMsg}).`,
      };
    }

    if (!reachable) {
      return {
        ok: false,
        reachable: false,
        isTunnel,
        baseUrl: originRoot,
        configuredModel,
        envConfiguredModel,
        modelExists: false,
        matchedModel: null,
        availableModels: [],
        alertSeverity: 'error' as const,
        alertMessage: `Ollama/Colab en ${originRoot} respondió HTTP ${upstreamStatus || 502} en /api/tags.`,
      };
    }

    if (availableModels.length === 0) {
      return {
        ok: false,
        reachable: true,
        isTunnel,
        baseUrl: originRoot,
        configuredModel,
        envConfiguredModel,
        modelExists: false,
        matchedModel: null,
        availableModels: [],
        alertSeverity: 'warning' as const,
        alertMessage: `Ollama respondió en ${originRoot}, pero /api/tags devolvió 0 modelos descargados. Ejecutá "ollama pull <modelo>" primero.`,
      };
    }

    if (!configuredModel) {
      return {
        ok: false,
        reachable: true,
        isTunnel,
        baseUrl: originRoot,
        configuredModel: '',
        envConfiguredModel,
        modelExists: false,
        matchedModel: null,
        availableModels,
        alertSeverity: 'warning' as const,
        alertMessage: `No hay modelo configurado (CUSTOM_CHAT_MODEL vacío). Disponibles en /api/tags: ${availableModels.join(', ')}.`,
      };
    }

    const reqLower = configuredModel.toLowerCase();
    const exactMatch = availableModels.find((m) => m.toLowerCase() === reqLower);
    const baseTagMatches = availableModels.filter(
      (m) => m.toLowerCase().split(':')[0] === reqLower.split(':')[0]
    );
    const matchedModel =
      exactMatch ||
      (!configuredModel.includes(':') && baseTagMatches.length === 1
        ? baseTagMatches[0]
        : null);

    if (!matchedModel) {
      return {
        ok: false,
        reachable: true,
        isTunnel,
        baseUrl: originRoot,
        configuredModel,
        envConfiguredModel,
        modelExists: false,
        matchedModel: null,
        availableModels,
        alertSeverity: 'error' as const,
        alertMessage: `⚠️ Alerta: El modelo "${configuredModel}" no existe en /api/tags de Ollama (${originRoot}). Modelos disponibles: ${availableModels.join(', ')}.`,
      };
    }

    return {
      ok: true,
      reachable: true,
      isTunnel,
      baseUrl: originRoot,
      configuredModel,
      envConfiguredModel,
      modelExists: true,
      matchedModel,
      availableModels,
      alertSeverity: 'ok' as const,
      alertMessage: `✓ Modelo "${matchedModel}" verificado en /api/tags (${availableModels.length} disponible(s)).`,
    };
  }

  app.get('/api/chat/validate-model', async (req: Request, res: Response) => {
    const baseUrl =
      typeof req.query.baseUrl === 'string' ? req.query.baseUrl : undefined;
    const model =
      typeof req.query.model === 'string' ? req.query.model : undefined;
    const result = await validateOllamaModelAvailability({ baseUrl, model });
    res.json(result);
  });

  app.post('/api/chat/validate-model', async (req: Request, res: Response) => {
    const body = (req.body || {}) as { baseUrl?: string; model?: string };
    const result = await validateOllamaModelAvailability({
      baseUrl: body.baseUrl,
      model: body.model,
    });
    res.json(result);
  });

  app.get('/api/config', async (_req: Request, res: Response) => {
    const chatterboxUrl = getConfiguredChatterboxUrl();
    const rawChatUrl = process.env.CUSTOM_CHAT_BASE_URL?.trim() || 'http://127.0.0.1:11434';
    const customChatUrl = normalizeChatBaseUrl(rawChatUrl);
    const { ollamaConfigFile } = getScopedFiles(
      res.locals.telegramUserId as number | undefined
    );
    const studioConfig = readAndMigrateOllamaConfig(ollamaConfigFile);
    const hasOpenRouterKey = Boolean(getOpenRouterApiKey());
    const envCustomChatModel = process.env.CUSTOM_CHAT_MODEL?.trim() || '';

    let ollamaReachable = false;
    let installedOllamaModels: string[] = [];
    let customChatModelValid: boolean | null = null;
    let customChatModelAlert: string | null = null;

    if (!safeIsOpenRouterUrl(customChatUrl)) {
      const validation = await validateOllamaModelAvailability({
        baseUrl: customChatUrl,
        model: envCustomChatModel || studioConfig.active_model || undefined,
        timeoutMs: 800,
      });
      ollamaReachable = validation.reachable;
      installedOllamaModels = validation.availableModels;
      if (validation.reachable) {
        customChatModelValid = validation.modelExists;
        if (!validation.modelExists) {
          customChatModelAlert = validation.alertMessage;
        }
      } else if (envCustomChatModel && validation.isTunnel) {
        customChatModelValid = false;
        customChatModelAlert = validation.alertMessage;
      }
    }

    const recommendedChatProvider: 'custom' = 'custom';

    const recommendedChatModel =
      installedOllamaModels[0] ||
      (hasOpenRouterKey ? DEFAULT_OPENROUTER_MODEL : studioConfig.active_model || 'qwen-uncensored');

    res.json({
      hasElevenLabsKey: Boolean(getElevenLabsApiKey()),
      hasChatterboxUrl: Boolean(chatterboxUrl),
      chatterboxUrlConfigured: chatterboxUrl,
      hasCustomChatKey: Boolean(process.env.CUSTOM_CHAT_API_KEY?.trim()),
      hasOpenRouterKey,
      openrouterEndpoint: OPENROUTER_API_BASE_URL,
      hasTtsApiKey: Boolean(process.env.TTS_API_KEY?.trim()),
      defaultTtsEngine: getDefaultTtsEngine(),
      defaultTtsEndpoint: chatterboxUrl,
      defaultImageEndpointUrl: (process.env.IMAGE_ENDPOINT_URL || '').trim(),
      defaultChatProvider: recommendedChatProvider,
      defaultCustomBaseUrl: customChatUrl,
      defaultCustomModel:
        (ollamaReachable && installedOllamaModels.length > 0 && !installedOllamaModels.includes(studioConfig.active_model))
          ? installedOllamaModels[0]
          : studioConfig.active_model || envCustomChatModel || 'qwen-uncensored',
      ollamaReachable,
      installedOllamaModels,
      recommendedChatProvider,
      recommendedChatModel,
      envCustomChatModel,
      customChatModelValid,
      customChatModelAlert,
      activePort: PORT,
      buildMode: IS_PROD ? 'production' : 'development',
      buildTag: 'broadcast-v2',
      lanUrls: getLanUrls(),
      adultPresets: ADULT_PRESETS,
      ...studioConfig,
      studioConfig,
    });
  });

  const saveOllamaConfigHandler = (req: Request, res: Response) => {
    try {
      const validation = validateIncomingOllamaConfig(req.body);
      if (!validation.ok) {
        res.status(400).json({
          error: validation.error,
          fieldErrors: validation.fieldErrors,
        });
        return;
      }
      ensureDataDirs();
      const { ollamaConfigFile } = getScopedFiles(
        res.locals.telegramUserId as number | undefined
      );
      fs.writeFileSync(
        ollamaConfigFile,
        JSON.stringify(validation.config, null, 2),
        'utf-8'
      );
      res.json({ ok: true, config: validation.config });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'No se pudo guardar ollama-config.json',
      });
    }
  };

  app.put('/api/config', saveOllamaConfigHandler);
  app.post('/api/config', saveOllamaConfigHandler);

  const resolveOllamaOrigin = async (rawInput?: string): Promise<string> => {
    const rawBase =
      rawInput?.trim() ||
      process.env.CUSTOM_CHAT_BASE_URL?.trim() ||
      'http://127.0.0.1:11434';
    const validated = await validateExternalUrl(
      rawBase,
      process.env.CUSTOM_CHAT_BASE_URL
    );
    return `${validated.protocol}//${validated.host}`;
  };

  app.get('/api/models', async (req: Request, res: Response) => {
    const rawBaseInput =
      (typeof req.query.baseUrl === 'string' && req.query.baseUrl.trim()) ||
      process.env.CUSTOM_CHAT_BASE_URL?.trim() ||
      'http://127.0.0.1:11434';
    const rawBase = normalizeChatBaseUrl(rawBaseInput);

    let validatedBase: URL;
    try {
      validatedBase = await validateExternalUrl(
        rawBase,
        process.env.CUSTOM_CHAT_BASE_URL
      );
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'URL inválida.',
        models: [],
      });
      return;
    }

    if (isOpenRouterUrl(validatedBase)) {
      const openRouterKey =
        getOpenRouterApiKey() || process.env.CUSTOM_CHAT_API_KEY?.trim() || '';
      const headers: Record<string, string> = {};
      if (openRouterKey) {
        headers.Authorization = `Bearer ${openRouterKey}`;
      }
      const list: Array<{
        name: string;
        model: string;
        sizeBytes: number;
        sizeGb: number;
        quantization: string;
        parameterSize: string;
        family: string;
        modifiedAt: string;
      }> = [
        {
          name: DEFAULT_OPENROUTER_MODEL,
          model: DEFAULT_OPENROUTER_MODEL,
          sizeBytes: 0,
          sizeGb: 0,
          quantization: 'cloud',
          parameterSize: '31B',
          family: 'openrouter',
          modifiedAt: '',
        },
      ];
      try {
        const orRes = await fetch(`${OPENROUTER_API_BASE_URL}/models`, {
          headers,
          signal: AbortSignal.timeout(8000),
        });
        if (orRes.ok) {
          const data = (await orRes.json()) as {
            data?: Array<{ id?: string }>;
          };
          const seen = new Set<string>([DEFAULT_OPENROUTER_MODEL]);
          for (const item of data.data || []) {
            const id = (item.id || '').trim();
            if (!id || seen.has(id)) continue;
            if (id.endsWith(':free') || id.startsWith('google/gemma')) {
              seen.add(id);
              list.push({
                name: id,
                model: id,
                sizeBytes: 0,
                sizeGb: 0,
                quantization: 'cloud',
                parameterSize: id.endsWith(':free') ? 'free' : 'cloud',
                family: 'openrouter',
                modifiedAt: '',
              });
            }
            if (list.length >= 25) break;
          }
        }
      } catch {
        // Keep DEFAULT_OPENROUTER_MODEL fallback
      }
      res.json({ baseUrl: OPENROUTER_API_BASE_URL, models: list });
      return;
    }

    const originRoot = `${validatedBase.protocol}//${validatedBase.host}`;

    try {
      const tagsRes = await fetch(`${originRoot}/api/tags`, {
        headers: buildTunnelHeaders(),
        signal: AbortSignal.timeout(6000),
      });
      const tagsCt = tagsRes.headers.get('content-type') || '';
      if (tagsRes.ok && tagsCt.includes('json')) {
        const data = (await tagsRes.json()) as {
          models?: Array<{
            name?: string;
            model?: string;
            size?: number;
            modified_at?: string;
            details?: {
              family?: string;
              parameter_size?: string;
              quantization_level?: string;
            };
          }>;
        };
        const models = (data.models || []).map((m) => {
          const sizeBytes = typeof m.size === 'number' && Number.isFinite(m.size) ? m.size : 0;
          const sizeGb = Number((sizeBytes / 1024 ** 3).toFixed(2));
          return {
            name: m.name || m.model || 'modelo',
            model: m.model || m.name || 'modelo',
            sizeBytes,
            sizeGb,
            quantization: m.details?.quantization_level || 'Sin dato',
            parameterSize: m.details?.parameter_size || 'Sin dato',
            family: m.details?.family || '',
            modifiedAt: m.modified_at || '',
          };
        });
        res.json({ baseUrl: originRoot, models });
        return;
      }

      if (tagsRes.status !== 530) {
        const baseClean = validatedBase.toString().replace(/\/+$/, '');
        const v1Url = baseClean.endsWith('/v1')
          ? `${baseClean}/models`
          : `${originRoot}/v1/models`;
        const v1Res = await fetch(v1Url, {
          headers: buildTunnelHeaders(),
          signal: AbortSignal.timeout(6000),
        });
        if (v1Res.ok && (v1Res.headers.get('content-type') || '').includes('json')) {
          const v1Data = (await v1Res.json()) as { data?: Array<{ id?: string }> };
          const models = (v1Data.data || [])
            .map((m) => (m.id || '').trim())
            .filter(Boolean)
            .map((id) => ({
              name: id,
              model: id,
              sizeBytes: 0,
              sizeGb: 0,
              quantization: 'OpenAI /v1',
              parameterSize: 'Kaggle / Remote',
              family: 'v1',
              modifiedAt: '',
            }));
          res.json({ baseUrl: originRoot, models });
          return;
        }
      }

      const errText = await tagsRes.text().catch(() => '');
      res.status(tagsRes.status).json({
        baseUrl: originRoot,
        models: [],
        error: `El servidor devolvió HTTP ${tagsRes.status}: ${formatUpstreamChatError(tagsRes.status, errText)}`,
      });
    } catch (err) {
      res.status(502).json({
        baseUrl: originRoot,
        models: [],
        error:
          err instanceof Error
            ? `No se pudo conectar a Ollama/Kaggle (${originRoot}): ${err.message}`
            : `No se pudo conectar a Ollama/Kaggle (${originRoot}).`,
      });
    }
  });

  app.post('/api/models/pull', async (req: Request, res: Response) => {
    const body = (req.body || {}) as { name?: unknown; baseUrl?: unknown };
    const modelName = typeof body.name === 'string' ? body.name.trim() : '';
    if (!modelName || !/^[a-zA-Z0-9._:/-]+$/.test(modelName)) {
      res.status(400).json({
        error: 'Nombre de modelo inválido para descargar (ej. qwen2.5:14b o llama3.2:3b).',
      });
      return;
    }

    let originRoot = 'http://127.0.0.1:11434';
    try {
      originRoot = await resolveOllamaOrigin(
        typeof body.baseUrl === 'string' ? body.baseUrl : undefined
      );
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'URL de Ollama inválida.',
      });
      return;
    }

    const abortController = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) {
        abortController.abort();
      }
    });

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');

    try {
      const upstream = await fetch(`${originRoot}/api/pull`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: modelName, stream: true }),
        signal: abortController.signal,
      });

      if (!upstream.ok) {
        const errText = await upstream.text().catch(() => '');
        writeSseEvent(res, {
          error: `Ollama rechazó la descarga (${upstream.status}): ${errText.slice(0, 240)}`,
        });
        res.end();
        return;
      }

      if (!upstream.body) {
        writeSseEvent(res, { error: 'Stream vacío al descargar desde Ollama.' });
        res.end();
        return;
      }

      const reader = upstream.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';

        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line) continue;
          try {
            const parsed = JSON.parse(line) as {
              status?: string;
              digest?: string;
              total?: number;
              completed?: number;
              error?: string;
            };
            if (parsed.error) {
              writeSseEvent(res, { error: parsed.error });
              res.end();
              return;
            }
            const total = typeof parsed.total === 'number' ? parsed.total : 0;
            const completed = typeof parsed.completed === 'number' ? parsed.completed : 0;
            const percent =
              total > 0 ? Math.min(100, Math.round((completed / total) * 100)) : null;
            writeSseEvent(res, {
              status: parsed.status || 'Descargando...',
              digest: parsed.digest || '',
              total,
              completed,
              percent,
            });
          } catch {
            // ignore partial line
          }
        }
      }

      writeSseEvent(res, { done: true, model: modelName, status: 'Completado', percent: 100 });
      res.end();
    } catch (err) {
      if (abortController.signal.aborted) {
        if (!res.writableEnded) {
          writeSseEvent(res, { cancelled: true, error: 'Descarga cancelada.' });
          res.end();
        }
        return;
      }
      writeSseEvent(res, {
        error:
          err instanceof Error
            ? `Error en descarga de Ollama: ${err.message}`
            : 'Error en descarga de Ollama.',
      });
      res.end();
    }
  });

  const handleDeleteModel = async (req: Request, res: Response) => {
    const body = (req.body || {}) as { name?: unknown; baseUrl?: unknown };
    const modelName =
      (typeof body.name === 'string' && body.name.trim()) ||
      (typeof req.query.name === 'string' && req.query.name.trim()) ||
      '';
    if (!modelName) {
      res.status(400).json({ error: 'Falta el nombre del modelo a borrar.' });
      return;
    }

    let originRoot = 'http://127.0.0.1:11434';
    try {
      originRoot = await resolveOllamaOrigin(
        typeof body.baseUrl === 'string' ? body.baseUrl : undefined
      );
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'URL de Ollama inválida.',
      });
      return;
    }

    try {
      const delRes = await fetch(`${originRoot}/api/delete`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: modelName }),
        signal: AbortSignal.timeout(10000),
      });
      if (!delRes.ok) {
        const errText = await delRes.text().catch(() => '');
        res.status(delRes.status).json({
          error: `No se pudo borrar "${modelName}" (${delRes.status}): ${errText.slice(0, 200)}`,
        });
        return;
      }
      res.json({ ok: true, deleted: modelName });
    } catch (err) {
      res.status(502).json({
        error:
          err instanceof Error
            ? `Error al conectar con Ollama (${originRoot}): ${err.message}`
            : 'Error al borrar modelo en Ollama.',
      });
    }
  };

  app.post('/api/models/delete', handleDeleteModel);
  app.delete('/api/models/delete', handleDeleteModel);

  app.get('/api/chat/models', async (req: Request, res: Response) => {
    const rawBaseInput =
      (typeof req.query.baseUrl === 'string' && req.query.baseUrl.trim()) ||
      process.env.CUSTOM_CHAT_BASE_URL?.trim() ||
      'http://127.0.0.1:11434';
    const rawBase = normalizeChatBaseUrl(rawBaseInput);

    let validatedBase: URL;
    try {
      validatedBase = await validateExternalUrl(
        rawBase,
        process.env.CUSTOM_CHAT_BASE_URL
      );
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'URL inválida.',
        models: [],
      });
      return;
    }

    const isOpenRouter = isOpenRouterUrl(validatedBase);
    const originRoot = `${validatedBase.protocol}//${validatedBase.host}`;
    const baseClean = isOpenRouter
      ? OPENROUTER_API_BASE_URL
      : validatedBase.toString().replace(/\/+$/, '');
    const apiKey = isOpenRouter
      ? getOpenRouterApiKey() || process.env.CUSTOM_CHAT_API_KEY?.trim() || ''
      : process.env.CUSTOM_CHAT_API_KEY?.trim() || '';
    const headers: Record<string, string> = buildTunnelHeaders();
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

    const discovered = new Set<string>();
    if (isOpenRouter) {
      discovered.add(DEFAULT_OPENROUTER_MODEL);
    }

    // Try Ollama native /api/tags first (skip for OpenRouter)
    if (!isOpenRouter) {
      try {
        const tagsRes = await fetch(`${originRoot}/api/tags`, {
          headers,
          signal: AbortSignal.timeout(4000),
        });
        if (tagsRes.ok) {
          const data = (await tagsRes.json()) as {
            models?: Array<{ name?: string; model?: string }>;
          };
          for (const m of data.models || []) {
            const name = m.name || m.model;
            if (name) discovered.add(name);
          }
        }
      } catch {
        // Ignore if not Ollama
      }
    }

    // Try OpenAI /v1/models (and OpenRouter /api/v1/models)
    if (isOpenRouter || discovered.size === 0) {
      const modelsUrl = isOpenRouter
        ? `${OPENROUTER_API_BASE_URL}/models`
        : baseClean.endsWith('/v1')
          ? `${baseClean}/models`
          : `${originRoot}/v1/models`;
      try {
        const v1Res = await fetch(modelsUrl, {
          headers,
          signal: AbortSignal.timeout(6000),
        });
        if (v1Res.ok) {
          const data = (await v1Res.json()) as {
            data?: Array<{ id?: string }>;
          };
          const ids = (data.data || [])
            .map((m) => m.id || '')
            .filter(Boolean);
          const filteredIds = isOpenRouter
            ? ids
                .filter(
                  (id) =>
                    id === DEFAULT_OPENROUTER_MODEL ||
                    id.endsWith(':free') ||
                    id.startsWith('google/gemma')
                )
                .slice(0, 24)
            : ids;
          for (const id of filteredIds) {
            discovered.add(id);
          }
        }
      } catch {
        // Ignore
      }
    }

    res.json({
      baseUrl: baseClean,
      models: Array.from(discovered),
    });
  });

  const resolveReqOrigin = (req: Request): string => {
    const headerOrigin =
      typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
    if (/^https?:\/\//i.test(headerOrigin)) return headerOrigin;
    const host = req.get('host');
    if (host) {
      const proto = req.protocol || 'http';
      return `${proto}://${host}`;
    }
    return `http://127.0.0.1:${PORT}`;
  };

  app.post('/api/chat/autodetect', async (req: Request, res: Response) => {
    const body = (req.body || {}) as {
      baseUrl?: string;
      customModel?: string;
      openrouterPreset?: string;
    };

    const rawBaseInput =
      body.baseUrl?.trim() ||
      process.env.CUSTOM_CHAT_BASE_URL?.trim() ||
      'http://127.0.0.1:11434';
    const rawBase = normalizeChatBaseUrl(rawBaseInput);

    let primaryUrl: URL | null = null;
    try {
      primaryUrl = await validateExternalUrl(
        rawBase,
        process.env.CUSTOM_CHAT_BASE_URL
      );
    } catch {
      primaryUrl = null;
    }

    interface ProbeResult {
      provider: 'custom';
      baseUrl: string;
      providerLabel: 'Ollama' | 'OpenRouter' | 'Custom';
      model: string;
      ok: boolean;
      status: number;
      latencyMs: number;
      error?: string;
      sample?: string;
    }

    const working: ProbeResult[] = [];
    const failed: ProbeResult[] = [];

    const probeOpenRouter = async (): Promise<void> => {
      const apiKey =
        getOpenRouterApiKey() || process.env.CUSTOM_CHAT_API_KEY?.trim() || '';
      if (!apiKey) {
        failed.push({
          provider: 'custom',
          baseUrl: OPENROUTER_API_BASE_URL,
          providerLabel: 'OpenRouter',
          model: DEFAULT_OPENROUTER_MODEL,
          ok: false,
          status: 400,
          latencyMs: 0,
          error: 'Falta OPENROUTER_API_KEY en el archivo .env del servidor.',
        });
        return;
      }

      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
        'HTTP-Referer': process.env.APP_URL?.trim() || resolveReqOrigin(req),
        'X-Title': 'SillyTavern Studio',
      };

      const priorityModels = [
        DEFAULT_OPENROUTER_MODEL,
        'openrouter/free',
        'google/gemma-3-27b-it:free',
        'google/gemma-3-12b-it:free',
        'google/gemma-3-4b-it:free',
        'meta-llama/llama-3.3-70b-instruct:free',
        'mistralai/mistral-small-3.1-24b-instruct:free',
        'qwen/qwen3-4b:free',
      ];

      const liveFreeIds: string[] = [];
      try {
        const listRes = await fetch(`${OPENROUTER_API_BASE_URL}/models`, {
          headers: { Authorization: `Bearer ${apiKey}` },
          signal: AbortSignal.timeout(6000),
        });
        if (listRes.ok) {
          const listData = (await listRes.json()) as {
            data?: Array<{ id?: string }>;
          };
          for (const item of listData.data || []) {
            const id = (item.id || '').trim();
            if (
              id &&
              id.endsWith(':free') &&
              !/embed|whisper|tts|moderation|guard|vision-only/i.test(id)
            ) {
              liveFreeIds.push(id);
            }
          }
        }
      } catch {
        // Keep curated list fallback
      }

      const candidateSet = new Set<string>();
      const reqModelClean = (body.customModel || '').trim();
      if (reqModelClean && reqModelClean !== 'qwen-uncensored' && reqModelClean.includes('/')) {
        candidateSet.add(parseOpenRouterModelInput(reqModelClean).model);
      }
      for (const m of priorityModels) {
        if (
          liveFreeIds.length === 0 ||
          liveFreeIds.includes(m) ||
          m === DEFAULT_OPENROUTER_MODEL ||
          m === 'openrouter/free'
        ) {
          candidateSet.add(m);
        }
      }
      for (const m of liveFreeIds) {
        candidateSet.add(m);
        if (candidateSet.size >= 12) break;
      }

      const candidates = Array.from(candidateSet).slice(0, 12);
      const testOneOpenRouter = async (modelId: string): Promise<ProbeResult> => {
        const started = Date.now();
        try {
          const resp = await fetch(`${OPENROUTER_API_BASE_URL}/chat/completions`, {
            method: 'POST',
            headers,
            body: JSON.stringify({
              model: modelId,
              messages: [{ role: 'user', content: 'Responde solo: OK' }],
              max_tokens: 12,
              temperature: 0.2,
              stream: false,
            }),
            signal: AbortSignal.timeout(9000),
          });
          const latencyMs = Date.now() - started;
          if (!resp.ok) {
            const errTxt = await resp.text().catch(() => '');
            return {
              provider: 'custom',
              baseUrl: OPENROUTER_API_BASE_URL,
              providerLabel: 'OpenRouter',
              model: modelId,
              ok: false,
              status: resp.status,
              latencyMs,
              error: `HTTP ${resp.status}: ${formatUpstreamChatError(resp.status, errTxt)}`,
            };
          }
          const json = (await resp.json().catch(() => ({}))) as {
            choices?: Array<{ message?: { content?: string } }>;
            error?: { message?: string } | string;
          };
          if (json.error) {
            const msg = typeof json.error === 'string' ? json.error : json.error.message || 'Error';
            return {
              provider: 'custom',
              baseUrl: OPENROUTER_API_BASE_URL,
              providerLabel: 'OpenRouter',
              model: modelId,
              ok: false,
              status: 502,
              latencyMs,
              error: msg.slice(0, 160),
            };
          }
          const sample = (json.choices?.[0]?.message?.content || '').trim();
          if (!sample) {
            return {
              provider: 'custom',
              baseUrl: OPENROUTER_API_BASE_URL,
              providerLabel: 'OpenRouter',
              model: modelId,
              ok: false,
              status: 200,
              latencyMs,
              error: 'Devolvió respuesta vacía.',
            };
          }
          return {
            provider: 'custom',
            baseUrl: OPENROUTER_API_BASE_URL,
            providerLabel: 'OpenRouter',
            model: modelId,
            ok: true,
            status: 200,
            latencyMs,
            sample: sample.slice(0, 80),
          };
        } catch (err) {
          return {
            provider: 'custom',
            baseUrl: OPENROUTER_API_BASE_URL,
            providerLabel: 'OpenRouter',
            model: modelId,
            ok: false,
            status: 0,
            latencyMs: Date.now() - started,
            error: err instanceof Error ? err.message.slice(0, 140) : 'Timeout o error de red',
          };
        }
      };

      for (let i = 0; i < candidates.length; i += 3) {
        const batch = candidates.slice(i, i + 3);
        const batchResults = await Promise.all(batch.map(testOneOpenRouter));
        for (const r of batchResults) {
          if (r.ok) {
            working.push(r);
          } else {
            failed.push(r);
          }
        }
        if (working.filter((w) => w.providerLabel === 'OpenRouter').length >= 3) {
          break;
        }
      }
    };

    const probeOllamaOrCustom = async (targetUrlObj: URL): Promise<void> => {
      const originRoot = `${targetUrlObj.protocol}//${targetUrlObj.host}`;
      const baseClean = targetUrlObj.toString().replace(/\/+$/, '');
      const apiKey = process.env.CUSTOM_CHAT_API_KEY?.trim() || '';
      const headers: Record<string, string> = buildTunnelHeaders({
        'Content-Type': 'application/json',
      });
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

      let ollamaModels: Array<{ name: string; size: number }> = [];
      let isOllama = targetUrlObj.port === '11434';
      let cloudflare530 = false;

      try {
        const tagsRes = await fetch(`${originRoot}/api/tags`, {
          headers,
          signal: AbortSignal.timeout(4000),
        });
        if (tagsRes.status === 530) {
          cloudflare530 = true;
        } else if (tagsRes.ok && (tagsRes.headers.get('content-type') || '').includes('json')) {
          isOllama = true;
          const data = (await tagsRes.json()) as {
            models?: Array<{ name?: string; model?: string; size?: number }>;
          };
          ollamaModels = (data.models || [])
            .map((m) => ({
              name: (m.name || m.model || '').trim(),
              size: typeof m.size === 'number' && Number.isFinite(m.size) ? m.size : 0,
            }))
            .filter((m) => Boolean(m.name))
            .sort((a, b) => a.size - b.size);
        }
      } catch {
        // May be non-Ollama OpenAI /v1 server or offline
      }

      if (cloudflare530) {
        failed.push({
          provider: 'custom',
          baseUrl: originRoot,
          providerLabel: 'Custom',
          model: body.customModel?.trim() || 'tunnel-530',
          ok: false,
          status: 530,
          latencyMs: 0,
          error: 'El túnel de Cloudflare está caído o expiró (HTTP 530 / error 1033).',
        });
        return;
      }

      if (isOllama && ollamaModels.length > 0) {
        for (const m of ollamaModels.slice(0, 6)) {
          const started = Date.now();
          try {
            const chatRes = await fetch(`${originRoot}/api/chat`, {
              method: 'POST',
              headers,
              body: JSON.stringify({
                model: m.name,
                messages: [{ role: 'user', content: 'Responde solo: OK' }],
                stream: false,
                keep_alive: '2m',
                options: {
                  num_predict: 10,
                  num_ctx: 512,
                  temperature: 0.2,
                },
              }),
              signal: AbortSignal.timeout(18000),
            });
            const latencyMs = Date.now() - started;
            if (!chatRes.ok) {
              const errTxt = await chatRes.text().catch(() => '');
              failed.push({
                provider: 'custom',
                baseUrl: originRoot,
                providerLabel: 'Ollama',
                model: m.name,
                ok: false,
                status: chatRes.status,
                latencyMs,
                error: `HTTP ${chatRes.status}: ${formatUpstreamChatError(chatRes.status, errTxt)}`,
              });
              continue;
            }
            const json = (await chatRes.json().catch(() => ({}))) as {
              message?: { content?: string };
              response?: string;
            };
            const sample = (json.message?.content || json.response || '').trim();
            if (!sample) {
              failed.push({
                provider: 'custom',
                baseUrl: originRoot,
                providerLabel: 'Ollama',
                model: m.name,
                ok: false,
                status: 200,
                latencyMs,
                error: 'Devolvió texto vacío.',
              });
              continue;
            }
            working.push({
              provider: 'custom',
              baseUrl: originRoot,
              providerLabel: 'Ollama',
              model: m.name,
              ok: true,
              status: 200,
              latencyMs,
              sample: sample.slice(0, 80),
            });
            if (working.filter((w) => w.providerLabel === 'Ollama').length >= 3) {
              break;
            }
          } catch (err) {
            failed.push({
              provider: 'custom',
              baseUrl: originRoot,
              providerLabel: 'Ollama',
              model: m.name,
              ok: false,
              status: 0,
              latencyMs: Date.now() - started,
              error: err instanceof Error ? err.message.slice(0, 140) : 'Error conectando a Ollama',
            });
          }
        }
        return;
      }

      if (isOllama) {
        failed.push({
          provider: 'custom',
          baseUrl: originRoot,
          providerLabel: 'Ollama',
          model: 'ollama-local',
          ok: false,
          status: 503,
          latencyMs: 0,
          error: `Ollama en ${originRoot} no respondió o no tiene modelos instalados.`,
        });
        return;
      }

      // OpenAI-compatible /v1/models fallback probe (e.g. llama.cpp / vLLM / tunnel)
      const modelsUrl = baseClean.endsWith('/v1')
        ? `${baseClean}/models`
        : `${originRoot}/v1/models`;
      const chatUrl = baseClean.endsWith('/chat/completions')
        ? baseClean
        : baseClean.endsWith('/v1')
          ? `${baseClean}/chat/completions`
          : `${originRoot}/v1/chat/completions`;
      let customCandidates: string[] = [];
      try {
        const listRes = await fetch(modelsUrl, {
          headers,
          signal: AbortSignal.timeout(5000),
        });
        if (listRes.status === 530) {
          failed.push({
            provider: 'custom',
            baseUrl: baseClean,
            providerLabel: 'Custom',
            model: 'tunnel-530',
            ok: false,
            status: 530,
            latencyMs: 0,
            error: 'El túnel de Cloudflare está caído o expiró (HTTP 530 / error 1033).',
          });
          return;
        }
        if (listRes.ok && (listRes.headers.get('content-type') || '').includes('json')) {
          const listJson = (await listRes.json()) as { data?: Array<{ id?: string }> };
          customCandidates = (listJson.data || [])
            .map((m) => (m.id || '').trim())
            .filter(Boolean)
            .slice(0, 6);
        }
      } catch {
        // Ignore
      }
      if (
        customCandidates.length === 0 &&
        body.customModel?.trim() &&
        !body.customModel.includes('/')
      ) {
        customCandidates = [body.customModel.trim()];
      }
      if (customCandidates.length === 0) {
        failed.push({
          provider: 'custom',
          baseUrl: originRoot,
          providerLabel: 'Custom',
          model: body.customModel?.trim() || 'sin-modelo',
          ok: false,
          status: 404,
          latencyMs: 0,
          error: `No se encontraron modelos en ${baseClean}.`,
        });
        return;
      }

      for (const mName of customCandidates) {
        const started = Date.now();
        try {
          const resp = await fetch(chatUrl, {
            method: 'POST',
            headers,
            body: JSON.stringify({
              model: mName,
              messages: [{ role: 'user', content: 'Responde solo: OK' }],
              max_tokens: 10,
              stream: false,
            }),
            signal: AbortSignal.timeout(10000),
          });
          const latencyMs = Date.now() - started;
          if (!resp.ok) {
            const errTxt = await resp.text().catch(() => '');
            failed.push({
              provider: 'custom',
              baseUrl: baseClean,
              providerLabel: 'Custom',
              model: mName,
              ok: false,
              status: resp.status,
              latencyMs,
              error: `HTTP ${resp.status}: ${formatUpstreamChatError(resp.status, errTxt)}`,
            });
            continue;
          }
          const json = (await resp.json().catch(() => ({}))) as {
            choices?: Array<{ message?: { content?: string } }>;
          };
          const sample = (json.choices?.[0]?.message?.content || '').trim();
          if (sample) {
            working.push({
              provider: 'custom',
              baseUrl: baseClean,
              providerLabel: 'Custom',
              model: mName,
              ok: true,
              status: 200,
              latencyMs,
              sample: sample.slice(0, 80),
            });
            break;
          }
        } catch (err) {
          failed.push({
            provider: 'custom',
            baseUrl: baseClean,
            providerLabel: 'Custom',
            model: mName,
            ok: false,
            status: 0,
            latencyMs: Date.now() - started,
            error: err instanceof Error ? err.message.slice(0, 140) : 'Error de red',
          });
        }
      }
    };

    const primaryIsOpenRouter = Boolean(primaryUrl && isOpenRouterUrl(primaryUrl));
    if (primaryIsOpenRouter) {
      await probeOpenRouter();
      if (working.length === 0) {
        try {
          await probeOllamaOrCustom(new URL('http://127.0.0.1:11434'));
        } catch {
          // ignore
        }
      }
    } else {
      if (primaryUrl) {
        await probeOllamaOrCustom(primaryUrl);
      }
      if (working.length === 0 && (getOpenRouterApiKey() || process.env.CUSTOM_CHAT_API_KEY?.trim())) {
        await probeOpenRouter();
      }
    }

    const recommended = working[0] || null;
    const summary = recommended
      ? `Listo: ${recommended.providerLabel} (${recommended.model}) respondió 200 OK en ${recommended.latencyMs} ms.`
      : `Ningún completador respondió con éxito (${failed.length} probado(s)). ${failed[0]?.error || ''}`.trim();

    res.json({
      ok: Boolean(recommended),
      recommended,
      working,
      failed,
      summary,
    });
  });

  app.post('/api/chat', async (req: Request, res: Response) => {
    const body = (req.body || {}) as ChatRequestBody;
    const messages = Array.isArray(body.messages)
      ? body.messages.filter(
          (m) =>
            m &&
            (m.role === 'user' || m.role === 'assistant') &&
            typeof m.content === 'string' &&
            m.content.trim().length > 0
        )
      : [];

    const baseStr = (body.customBaseUrl || '').trim();
    const isSmallLocalLlm =
      !safeIsOpenRouterUrl(baseStr) &&
      /1b|1\.5b|2b|3b|tiny|mini|llama3\.2/i.test(body.model || '');

    const adultChatPreset = resolveChatAdultPresetFromBody(
      body,
      res.locals.telegramUserId as number | undefined
    );
    const systemInstruction = buildSystemInstruction(body, isSmallLocalLlm, adultChatPreset);
    const postHistoryNote = buildPostHistoryNote(body, isSmallLocalLlm);
    const continueMode = Boolean(body.continueMode);

    await handleCustomChat(
      res,
      body,
      systemInstruction,
      messages,
      continueMode,
      postHistoryNote,
      resolveReqOrigin(req),
      adultChatPreset,
      res.locals.telegramUserId as number | undefined
    );
  });

  // Dedicated OpenRouter endpoint (defaulting to google/gemma-4-31b-it:free)
  app.post('/api/openrouter/chat', async (req: Request, res: Response) => {
    const rawBody = (req.body || {}) as ChatRequestBody;
    const body: ChatRequestBody = {
      ...rawBody,
      provider: 'custom',
      customBaseUrl: OPENROUTER_API_BASE_URL,
      model:
        rawBody.model?.trim() ||
        process.env.OPENROUTER_MODEL?.trim() ||
        DEFAULT_OPENROUTER_MODEL,
    };
    const messages = Array.isArray(body.messages)
      ? body.messages.filter(
          (m) =>
            m &&
            (m.role === 'user' || m.role === 'assistant') &&
            typeof m.content === 'string' &&
            m.content.trim().length > 0
        )
      : [];

    const adultChatPreset = resolveChatAdultPresetFromBody(
      body,
      res.locals.telegramUserId as number | undefined
    );
    const systemInstruction = buildSystemInstruction(body, false, adultChatPreset);
    const postHistoryNote = buildPostHistoryNote(body, false);
    const continueMode = Boolean(body.continueMode);

    await handleCustomChat(
      res,
      body,
      systemInstruction,
      messages,
      continueMode,
      postHistoryNote,
      resolveReqOrigin(req),
      adultChatPreset,
      res.locals.telegramUserId as number | undefined
    );
  });

  const handleTtsProxy = async (req: Request, res: Response): Promise<void> => {
    applyBridgeCors(req, res);
    if (req.path.startsWith('/v1/') && !verifyBridgeAuth(req, res)) {
      return;
    }

    const body = (req.body || {}) as {
      engineMode?: 'chatterbox' | 'elevenlabs' | 'custom';
      endpointUrl?: string;
      text?: string;
      input?: string;
      voice?: string;
      voiceWavFile?: string;
      model?: string;
      speed?: number;
      exaggeration?: number;
      cfgWeight?: number;
      responseFormat?: string;
    };

    const rawText = typeof body.text === 'string' ? body.text : body.input;
    const text = typeof rawText === 'string' ? stripEstadoForDisplay(rawText).trim() : '';
    if (!text) {
      res.status(400).json({ error: 'Se requiere texto para generar la voz.' });
      return;
    }
    if (text.length > 5000) {
      res.status(400).json({ error: 'El texto supera el límite de 5000 caracteres.' });
      return;
    }

    const voice = (
      body.voice ||
      process.env.DEFAULT_VOICE?.trim() ||
      'camila-ar'
    ).trim();
    const configuredChatterbox = getConfiguredChatterboxUrl();
    const rawEndpoint = body.endpointUrl?.trim() || configuredChatterbox;

    let engineMode = body.engineMode || getDefaultTtsEngine();
    if (!body.engineMode) {
      const lowerEndpoint = rawEndpoint.toLowerCase();
      if (lowerEndpoint === 'elevenlabs') {
        engineMode = 'elevenlabs';
      } else if (
        lowerEndpoint.startsWith('http://') ||
        lowerEndpoint.startsWith('https://')
      ) {
        engineMode = 'chatterbox';
      }
    }

    const startMs = Date.now();

    if (engineMode === 'elevenlabs') {
      try {
        const result = await synthesizeElevenLabsSpeech({
          text,
          voice,
          exaggeration: body.exaggeration,
          cfgWeight: body.cfgWeight,
        });
        res.setHeader('Content-Type', result.contentType);
        res.setHeader('X-TTS-Engine', `elevenlabs:${result.voiceUsed}`);
        res.setHeader('X-TTS-Latency-Ms', String(Date.now() - startMs));
        res.send(result.audioBuffer);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.warn('[TTS][ElevenLabs]', msg);

        res.status(502).json({ error: msg });
      }
      return;
    }

    // Chatterbox / Custom HTTP TTS with optional .wav cloning
    if (!rawEndpoint) {
      res.status(400).json({
        error:
          'Falta configurar la URL de Chatterbox (CHATTERBOX_URL en el servidor o en Archivo Único y TTS).',
      });
      return;
    }

    try {
      const result = await synthesizeChatterboxSpeech({
        endpointUrl: rawEndpoint,
        text,
        voice,
        voiceWavFile: body.voiceWavFile,
        exaggeration: body.exaggeration,
        cfgWeight: body.cfgWeight,
        speed: body.speed,
      });
      res.setHeader('Content-Type', result.contentType);
      res.setHeader('X-TTS-Engine', `chatterbox:${result.wavUsed}`);
      res.setHeader('X-TTS-Latency-Ms', String(Date.now() - startMs));
      res.send(result.audioBuffer);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn('[TTS][Chatterbox]', msg);

      if (ttsServerRoot(rawEndpoint) !== ttsServerRoot(DEFAULT_RENDER_TTS_URL)) {
        try {
          const renderFallback = await synthesizeChatterboxSpeech({
            endpointUrl: DEFAULT_RENDER_TTS_URL,
            text,
            voice,
            voiceWavFile: body.voiceWavFile,
            exaggeration: body.exaggeration,
            cfgWeight: body.cfgWeight,
            speed: body.speed,
          });
          res.setHeader('Content-Type', renderFallback.contentType);
          res.setHeader('X-TTS-Engine', `render-fallback:${renderFallback.wavUsed}`);
          res.setHeader('X-TTS-Fallback', 'chatterbox->render');
          res.setHeader('X-TTS-Latency-Ms', String(Date.now() - startMs));
          res.send(renderFallback.audioBuffer);
          return;
        } catch (renderErr) {
          console.error('[TTS Error][Chatterbox->Render Fallback]', renderErr);
        }
      }

      res.status(502).json({ error: msg });
    }
  };

  app.post('/api/tts', handleTtsProxy);
  app.post('/v1/audio/speech', handleTtsProxy);

  app.options('/api/tts', (req: Request, res: Response) => {
    applyBridgeCors(req, res);
    res.sendStatus(204);
  });

  app.options('/v1/audio/speech', (req: Request, res: Response) => {
    applyBridgeCors(req, res);
    res.sendStatus(204);
  });

  app.options('/v1/chat/completions', (req: Request, res: Response) => {
    applyBridgeCors(req, res);
    res.sendStatus(204);
  });

  app.options('/v1/models', (req: Request, res: Response) => {
    applyBridgeCors(req, res);
    res.sendStatus(204);
  });

  app.get('/v1/models', (req: Request, res: Response) => {
    applyBridgeCors(req, res);
    if (!verifyBridgeAuth(req, res)) return;
    const customModel =
      process.env.CUSTOM_CHAT_MODEL?.trim() || DEFAULT_OPENROUTER_MODEL;
    res.json({
      object: 'list',
      data: [{ id: customModel, object: 'model', owned_by: 'custom' }],
    });
  });

  app.post('/v1/chat/completions', async (req: Request, res: Response) => {
    applyBridgeCors(req, res);
    if (!verifyBridgeAuth(req, res)) return;

    const body = (req.body || {}) as {
      model?: string;
      stream?: boolean;
      temperature?: number;
      max_tokens?: number;
      messages?: Array<{ role?: string; content?: string }>;
    };

    const rawMessages = Array.isArray(body.messages) ? body.messages : [];
    const messages = rawMessages
      .filter(
        (m) =>
          m &&
          typeof m.content === 'string' &&
          m.content.trim().length > 0 &&
          (m.role === 'system' || m.role === 'user' || m.role === 'assistant')
      )
      .map((m) => ({ role: m.role as 'system' | 'user' | 'assistant', content: String(m.content) }));

    const base = normalizeChatBaseUrl(
      process.env.CUSTOM_CHAT_BASE_URL?.trim() || 'http://127.0.0.1:11434'
    );
    const isOR = isOpenRouterEndpoint(base);
    const model = (
      body.model?.trim() ||
      process.env.CUSTOM_CHAT_MODEL?.trim() ||
      (isOR ? DEFAULT_OPENROUTER_MODEL : 'llama3.2:3b')
    ).trim();
    const isOllama = !isOR && (base.includes(':11434') || !base.endsWith('/v1'));
    const targetUrl = isOR
      ? `${OPENROUTER_API_BASE_URL}/chat/completions`
      : isOllama
        ? `${base.replace(/\/v1$/, '')}/api/chat`
        : `${base}/chat/completions`;
    const apiKey = isOR
      ? getOpenRouterApiKey() || process.env.CUSTOM_CHAT_API_KEY?.trim() || ''
      : process.env.CUSTOM_CHAT_API_KEY?.trim() || '';
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

    const payload = isOllama
      ? {
          model,
          messages,
          stream: Boolean(body.stream),
          options: {
            temperature: typeof body.temperature === 'number' ? body.temperature : 0.75,
            num_predict: typeof body.max_tokens === 'number' ? body.max_tokens : 260,
          },
        }
      : {
          model,
          messages,
          stream: Boolean(body.stream),
          ...(typeof body.temperature === 'number' ? { temperature: body.temperature } : {}),
          ...(typeof body.max_tokens === 'number' ? { max_tokens: body.max_tokens } : {}),
        };

    const id = `chatcmpl-${Date.now().toString(36)}`;
    const created = Math.floor(Date.now() / 1000);
    try {
      const upstream = await fetch(targetUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(90000),
      });
      if (!upstream.ok) {
        const detail = await upstream.text().catch(() => '');
        res.status(502).json({
          error: { message: `Upstream HTTP ${upstream.status}${detail ? `: ${detail.slice(0, 200)}` : ''}` },
        });
        return;
      }

      if (!body.stream) {
        if (isOllama) {
          const data: any = await upstream.json().catch(() => null);
          const content = String(data?.message?.content || data?.response || '');
          res.json({
            id,
            object: 'chat.completion',
            created,
            model,
            choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
          });
        } else {
          const data: any = await upstream.json().catch(() => null);
          res.json(
            data && typeof data === 'object'
              ? data
              : { id, object: 'chat.completion', created, model, choices: [] }
          );
        }
        return;
      }

      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      const reader = upstream.body?.getReader();
      if (!reader) {
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }
      const decoder = new TextDecoder();
      let buffer = '';
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        if (isOllama) {
          const lines = buffer.split('\n');
          buffer = lines.pop() ?? '';
          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed) continue;
            try {
              const obj = JSON.parse(trimmed);
              const token = String(obj?.message?.content || obj?.response || '');
              if (token) {
                res.write(
                  `data: ${JSON.stringify({
                    id,
                    object: 'chat.completion.chunk',
                    created,
                    model,
                    choices: [{ index: 0, delta: { content: token }, finish_reason: null }],
                  })}\n\n`
                );
              }
              if (obj?.done) {
                res.write(
                  `data: ${JSON.stringify({
                    id,
                    object: 'chat.completion.chunk',
                    created,
                    model,
                    choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
                  })}\n\n`
                );
              }
            } catch {
              // ignore partial json
            }
          }
        } else {
          res.write(buffer);
          buffer = '';
        }
      }
      if (isOllama) {
        if (buffer.trim()) {
          try {
            const obj = JSON.parse(buffer.trim());
            const token = String(obj?.message?.content || obj?.response || '');
            if (token) {
              res.write(
                `data: ${JSON.stringify({
                  id,
                  object: 'chat.completion.chunk',
                  created,
                  model,
                  choices: [{ index: 0, delta: { content: token }, finish_reason: null }],
                })}\n\n`
              );
            }
          } catch {
            // ignore
          }
        }
        res.write('data: [DONE]\n\n');
      }
      res.end();
    } catch (err) {
      if (!res.headersSent) {
        res.status(502).json({
          error: { message: err instanceof Error ? err.message : 'Chat completion failed.' },
        });
      } else {
        res.write('data: [DONE]\n\n');
        res.end();
      }
    }
  });

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    const indexHtml = path.resolve(distDir, 'index.html');
    const noStoreHtml = (res: Response) => {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
      res.setHeader('CDN-Cache-Control', 'no-store');
      res.setHeader('Cloudflare-CDN-Cache-Control', 'no-store');
    };
    app.use(
      express.static(distDir, {
        setHeaders: (res, filePath) => {
          if (filePath.toLowerCase().endsWith('.html') || filePath.toLowerCase().endsWith('.webmanifest')) {
            noStoreHtml(res);
          }
        },
      })
    );
    app.get('*', (_req: Request, res: Response) => {
      if (fs.existsSync(indexHtml)) {
        noStoreHtml(res);
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Build output not found. Run npm run build.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    const localUrl = `http://127.0.0.1:${PORT}`;
    console.log(`SillyTavern Voice listening on ${localUrl}`);

    const shouldOpen =
      process.argv.includes('--open') || process.env.OPEN_BROWSER === 'true';
    if (shouldOpen) {
      try {
        if (process.platform === 'win32') {
          spawn('cmd', ['/c', 'start', '', localUrl], {
            detached: true,
            stdio: 'ignore',
            shell: false,
          }).unref();
        } else if (process.platform === 'darwin') {
          spawn('open', [localUrl], {
            detached: true,
            stdio: 'ignore',
            shell: false,
          }).unref();
        } else {
          spawn('xdg-open', [localUrl], {
            detached: true,
            stdio: 'ignore',
            shell: false,
          }).unref();
        }
      } catch {
        // Ignore headless launch errors
      }
    }
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
