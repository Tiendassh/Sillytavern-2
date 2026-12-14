import dotenv from 'dotenv';
dotenv.config({ override: true });
import { spawn } from 'node:child_process';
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
import { GoogleGenAI } from '@google/genai';
import type {
  CharacterCard,
  ImageGenConfig,
  PhotoTriggerKind,
  SceneState,
  UserProfile,
} from './src/types/tavern.ts';
import {
  buildActiveSceneInjection,
  buildCharacterPhotoPrompt,
  buildDistilledUserSheet,
  buildEmotionalSystemDirective,
  buildTurnPacingConstraint,
  createDefaultUserProfile,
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
  PHOTO_COOLDOWN_TURNS,
  stripEstadoForDisplay,
} from './src/utils/roleplayCore.ts';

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
}): {
  prompt: string;
  promptBase: string;
  negativePrompt: string;
  etiqueta: string;
} {
  const { character, scene, request } = params;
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
    `Encuadre: ${request.shot}.`,
    `Lugar: ${lugar}.`,
    `Vestimenta: ${ropa}.`,
    `Iluminación: ${luz}.`,
    `Estilo: foto de celular, cámara frontal, grano natural, textura de piel real, sin pose de estudio.`,
    `Restricción estricta: sin texto, sin letras, sin marcas de agua, sin interfaz, sin manos deformes.`,
  ].join(' ');

  return {
    prompt,
    promptBase,
    negativePrompt:
      'texto, letras, marca de agua, interfaz, manos deformes, dedos extra, cartoon, 3d render, piel plástica, borroso',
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
}

const galleryJobs = new Map<string, GalleryJob>();
const galleryQueue: string[] = [];
let galleryWorkerRunning = false;

async function runGalleryJob(job: GalleryJob): Promise<GaleriaItem> {
  const promptParts = buildGalleryPrompt({
    character: job.character,
    scene: job.scene,
    request: job.request,
  });
  const seed = gallerySeedFor(job.personajeId);
  const startedAt = Date.now();
  const localRes = await fetch(`${LOCAL_MEDIA_BASE}/api/image/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      prompt: promptParts.prompt,
      negative_prompt: promptParts.negativePrompt,
      width: 512,
      height: 640,
      steps: 4,
      seed,
    }),
    signal: AbortSignal.timeout(LOCAL_MEDIA_TIMEOUT_MS),
  });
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

  const slug = safePersonajeSlug(job.personajeId);
  const dir = path.resolve(MEDIA_DIR, slug);
  fs.mkdirSync(dir, { recursive: true });
  const id = `img_${slug}_${Date.now().toString(36)}`;
  const filename = `${id}.png`;
  const target = path.resolve(dir, filename);
  fs.copyFileSync(sourcePath, target);

  const item: GaleriaItem = {
    id,
    personajeId: job.personajeId,
    mensajeId: job.mensajeId,
    prompt: promptParts.prompt,
    promptBase: promptParts.promptBase,
    negativePrompt: promptParts.negativePrompt,
    archivo: path.relative(DATA_DIR, target),
    url: `/api/galeria/file/${encodeURIComponent(slug)}/${encodeURIComponent(filename)}`,
    width: Number(localJson.width) || 512,
    height: Number(localJson.height) || 640,
    seed,
    modelo: 'sd-turbo',
    trigger: 'explicit',
    etiqueta: promptParts.etiqueta,
    createdAt: new Date().toISOString(),
  };
  registerGaleriaItem(item);
  console.log(
    `[galeria] ${job.personajeId} -> ${filename} (${Date.now() - startedAt}ms, seed ${seed})`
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
  return `${clean || 'avatar'}-${Date.now().toString(36)}${ext}`;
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
    lower === 'gemini' ||
    lower === 'native'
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
    lowerLegacy === 'gemini' ||
    lowerLegacy === 'native' ||
    lowerLegacy === 'local'
  ) {
    return '';
  }
  return DEFAULT_RENDER_TTS_URL;
}

function getDefaultTtsEngine(): 'chatterbox' | 'elevenlabs' | 'gemini' | 'custom' {
  const raw = (process.env.TTS_ENDPOINT_URL || '').trim().toLowerCase();
  if (raw === 'elevenlabs') return 'elevenlabs';
  if (raw === 'gemini' || raw === 'native') return 'gemini';
  if (
    process.env.CHATTERBOX_URL?.trim() ||
    raw.startsWith('http://') ||
    raw.startsWith('https://') ||
    raw === 'chatterbox'
  ) {
    return 'chatterbox';
  }
  if (getElevenLabsApiKey()) return 'elevenlabs';
  return 'chatterbox'; // Gemini desactivado: siempre endpoint HTTP
}

interface GeminiVoiceProfile {
  id: string;
  name: string;
  region: string;
  baseVoice: 'Kore' | 'Zephyr' | 'Puck' | 'Charon' | 'Fenrir';
  style: string;
}

const GEMINI_TTS_VOICES: GeminiVoiceProfile[] = [
  {
    id: 'camila-ar',
    name: 'Camila Pereyra',
    region: 'Buenos Aires / Litoral (Argentina)',
    baseVoice: 'Zephyr',
    style:
      'Cálida, natural y expresiva mujer argentina. Habla con voseo rioplatense fluido, ritmo cercano y natural.',
  },
  {
    id: 'valentina-ar',
    name: 'Valentina Gómez',
    region: 'Buenos Aires (Argentina)',
    baseVoice: 'Kore',
    style:
      'Voz femenina argentina cálida y empática, articulación clara y entonación cercana.',
  },
  {
    id: 'lucia-ar',
    name: 'Lucía Ferreyra',
    region: 'Córdoba (Argentina)',
    baseVoice: 'Zephyr',
    style:
      'Voz femenina argentina luminosa y conversacional con leve tonada cordobesa.',
  },
  {
    id: 'sofia-ar',
    name: 'Sofía Benítez',
    region: 'Rosario (Argentina)',
    baseVoice: 'Kore',
    style: 'Voz femenina serena y clara con cadencia pausada.',
  },
  {
    id: 'julieta-misiones-ar',
    name: 'Julieta Acosta',
    region: 'Posadas (Misiones)',
    baseVoice: 'Kore',
    style:
      'Voz femenina cálida y cercana de Posadas, Misiones, entonación suave del litoral.',
  },
];

const GEMINI_PREBUILT_ALIASES: Record<string, GeminiVoiceProfile['baseVoice']> = {
  kore: 'Kore',
  zephyr: 'Zephyr',
  puck: 'Puck',
  charon: 'Charon',
  fenrir: 'Fenrir',
};

function resolveGeminiVoice(rawVoice: string): {
  voiceName: GeminiVoiceProfile['baseVoice'];
  style: string;
} {
  const normalized = rawVoice.trim().toLowerCase();
  const profile = GEMINI_TTS_VOICES.find(
    (v) => v.id.toLowerCase() === normalized || v.name.toLowerCase() === normalized
  );
  if (profile) {
    return { voiceName: profile.baseVoice, style: profile.style };
  }
  const alias = GEMINI_PREBUILT_ALIASES[normalized];
  if (alias) {
    return {
      voiceName: alias,
      style: 'Voz natural y expresiva acorde al idioma del texto.',
    };
  }
  return {
    voiceName: 'Zephyr',
    style: 'Voz femenina argentina natural, cálida y expresiva.',
  };
}

function ensureWavBuffer(buf: Buffer, mimeType?: string): Buffer {
  if (buf.length >= 4 && buf.subarray(0, 4).toString('ascii') === 'RIFF') {
    return buf;
  }
  const rateMatch = (mimeType || '').match(/rate=(\d+)/i);
  const sampleRate = rateMatch ? Number(rateMatch[1]) || 24000 : 24000;
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + buf.length, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(buf.length, 40);
  return Buffer.concat([header, buf]);
}

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      timeout: 15000,
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function getGeminiTtsClient(): GoogleGenAI | null {
  const apiKey =
    process.env.GEMINI_TTS_API_KEY?.trim() ||
    process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    apiVersion: 'v1beta',
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

async function runGeminiTtsModel(params: {
  ai: GoogleGenAI;
  modelId: string;
  text: string;
  voiceName: GeminiVoiceProfile['baseVoice'];
  style: string;
}): Promise<{ audioBuffer: Buffer; modelUsed: string }> {
  const supportsSpeechMetadata = params.modelId.startsWith('gemini-3.8-');
  const response = await params.ai.models.generateContent({
    model: params.modelId,
    contents: [
      {
        role: 'user',
        parts: [
          supportsSpeechMetadata
            ? {
                text: params.text,
                speechMetadata: { style: params.style },
              }
            : { text: params.text },
        ],
      },
    ],
    config: {
      responseModalities: ['AUDIO'],
      speechConfig: {
        voiceConfig: {
          prebuiltVoiceConfig: { voiceName: params.voiceName },
        },
      },
    },
  });

  const inlinePart =
    response.candidates?.[0]?.content?.parts?.[0]?.inlineData;
  if (!inlinePart?.data) {
    throw new Error('Gemini TTS no devolvió datos de audio.');
  }
  const rawBuffer = Buffer.from(inlinePart.data, 'base64');
  return {
    audioBuffer: ensureWavBuffer(rawBuffer, inlinePart.mimeType),
    modelUsed: params.modelId,
  };
}

async function synthesizeGeminiSpeech(params: {
  text: string;
  voice: string;
  model?: string;
}): Promise<{ audioBuffer: Buffer; modelUsed: string }> {
  const ai = getGeminiTtsClient();
  if (!ai) {
    throw new Error(
      'GEMINI_API_KEY no está configurada en el servidor para la voz integrada.'
    );
  }
  const requested = (params.model || '').trim();
  const explicitPreviewModels = new Set([
    'gemini-2.5-flash-preview-tts',
    'gemini-2.5-pro-preview-tts',
    'gemini-3.1-flash-tts-preview',
    'gemini-3.8-flash-tts',
    'gemini-3.8-flash-lite-tts',
  ]);
  const modelUsed = explicitPreviewModels.has(requested)
    ? requested
    : 'gemini-3.8-flash-lite-tts';
  const { voiceName, style } = resolveGeminiVoice(params.voice);

  try {
    return await runGeminiTtsModel({
      ai,
      modelId: modelUsed,
      text: params.text,
      voiceName,
      style,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const shouldRetryPreview =
      modelUsed.startsWith('gemini-3.8-') &&
      (msg.includes('speechMetadata') ||
        msg.includes('speechConfig') ||
        msg.includes('INVALID_ARGUMENT') ||
        msg.includes('NOT_FOUND') ||
        msg.includes('PERMISSION_DENIED') ||
        msg.includes('RESOURCE_EXHAUSTED') ||
        msg.includes('UNAVAILABLE') ||
        msg.includes('404') ||
        msg.includes('429') ||
        msg.includes('503'));
    if (!shouldRetryPreview) {
      throw err;
    }
    return runGeminiTtsModel({
      ai,
      modelId: 'gemini-2.5-flash-preview-tts',
      text: params.text,
      voiceName,
      style,
    });
  }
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

const GEMINI_PRESET_IDS = new Set([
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
    !GEMINI_PRESET_IDS.has(trimmed.toLowerCase())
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
    return 'El túnel de Cloudflare (trycloudflare.com) está desconectado o expiró (HTTP 530). Reiniciá cloudflared en tu VPS o usá Gemini / OpenRouter / Ollama local.';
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
}

interface IncomingLoreEntry {
  name?: string;
  keys?: string[];
  content?: string;
  enabled?: boolean;
}

interface ChatRequestBody {
  provider?: 'gemini' | 'custom';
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
  compactForLocalLlm = false
): string {
  const charName = (body.character?.name || 'Personaje').trim();
  const profile = resolveBodyUserProfile(body);
  const userName = getCharacterAddressName(profile, body.userPersona?.name);
  const parts: string[] = [];

  if (compactForLocalLlm) {
    parts.push(
      `Eres ${charName}. Hablas con ${userName} en una conversación de ficción privada en español. Mantente siempre en personaje, responde en 1 o 2 párrafos cortos (40-90 palabras) usando *acciones* y "diálogo". Anti-repetición: no repitas palabras, frases ni estructuras del turno anterior; si no hay nada nuevo, responde más corto. Nunca escribas por ${userName}.`
    );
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
    (entry) => entry.enabled && entry.content?.trim()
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

async function handleGeminiChat(
  res: Response,
  model: string,
  systemInstruction: string,
  messages: IncomingMessage[],
  continueMode: boolean,
  postHistoryNote = '',
  temperature = 0.85
): Promise<void> {
  const ai = getGeminiClient();
  if (!ai) {
    res.status(503).json({
      error:
        'GEMINI_API_KEY no está configurada en el servidor. Agrégala en Secrets o en las variables de Render.',
    });
    return;
  }

  const allowedModels = new Set([
    'gemini-4-hydrogen',
    'gemini-3.1-flash-lite',
    'gemini-3.5-flash-lite',
  ]);
  const primaryModel = allowedModels.has(model) ? model : 'gemini-4-hydrogen';
  const fallbackChain = [
    primaryModel,
    'gemini-3.1-flash-lite',
    'gemini-3.5-flash-lite',
  ].filter((m, idx, arr) => arr.indexOf(m) === idx);

  const contents = messages.map((m) => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: m.content }],
  }));

  if (continueMode || contents.length === 0) {
    const continueCue =
      '(Continúa la escena de manera natural en personaje sin repetir líneas anteriores.)';
    const noteText = postHistoryNote ? `${postHistoryNote}\n\n${continueCue}` : continueCue;
    if (contents.length > 0 && contents[contents.length - 1].role === 'user') {
      contents[contents.length - 1].parts.push({ text: `\n\n${noteText}` });
    } else {
      contents.push({
        role: 'user',
        parts: [{ text: noteText }],
      });
    }
  } else if (postHistoryNote) {
    if (contents[contents.length - 1].role === 'user') {
      contents[contents.length - 1].parts.push({ text: `\n\n${postHistoryNote}` });
    } else {
      contents.push({
        role: 'user',
        parts: [{ text: postHistoryNote }],
      });
    }
  }

  let sseStarted = false;
  const ensureSseHeaders = () => {
    if (sseStarted) return;
    sseStarted = true;
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
  };

  let lastErrorMessage = 'Error al generar respuesta.';
  for (const candidateModel of fallbackChain) {
    let emittedToken = false;
    try {
      const stream = await ai.models.generateContentStream({
        model: candidateModel,
        contents,
        config: {
          systemInstruction,
          temperature: Math.min(2, Math.max(0, temperature)),
          abortSignal: AbortSignal.timeout(15000),
        },
      });

      for await (const chunk of stream) {
        if (chunk.text) {
          ensureSseHeaders();
          emittedToken = true;
          writeSseEvent(res, { token: chunk.text });
        }
      }
      if (!emittedToken) {
        lastErrorMessage = `El modelo ${candidateModel} no devolvió texto.`;
        continue;
      }
      writeSseEvent(res, { done: true, model: candidateModel });
      res.end();
      return;
    } catch (err) {
      lastErrorMessage = err instanceof Error ? err.message : 'Error al generar respuesta.';
      const isRetryable =
        !emittedToken &&
        (lastErrorMessage.includes('503') ||
          lastErrorMessage.includes('UNAVAILABLE') ||
          lastErrorMessage.includes('429') ||
          lastErrorMessage.includes('404') ||
          lastErrorMessage.includes('NOT_FOUND') ||
          lastErrorMessage.includes('high demand') ||
          lastErrorMessage.includes('aborted') ||
          lastErrorMessage.includes('timeout') ||
          lastErrorMessage.includes('TimeoutError'));
      if (!isRetryable) {
        break;
      }
    }
  }

  if (!res.headersSent) {
    res.status(502).json({ error: formatUpstreamChatError(502, lastErrorMessage) });
  } else {
    writeSseEvent(res, { error: formatUpstreamChatError(502, lastErrorMessage) });
    res.end();
  }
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
  requestOrigin = ''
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

  const temperature = clampNum(body.temperature, 0, 2, 0.75);
  const maxTokens = clampNum(body.maxTokens, 32, 4096, 220, true);
  const topP = clampNum(body.top_p, 0, 1, 0.9);
  const topK = clampNum(body.top_k, 0, 200, 40, true);
  const minP = clampNum(body.min_p, 0, 1, 0.05);
  const repeatPenalty = clampNum(body.repeat_penalty, 0.8, 2.0, 1.15);
  const repeatLastN = clampNum(body.repeat_last_n, 0, 2048, 256, true);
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
  const effectiveMaxTokens = isSmallLocalModel
    ? Math.min(Math.max(maxTokens, 160), 320)
    : maxTokens;
  const effectiveRepeatPenalty = isSmallLocalModel
    ? Math.max(repeatPenalty, 1.15)
    : repeatPenalty;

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
          ...(stopList.length > 0 ? { stop: stopList } : {}),
          ...(isOpenRouter && includePreset && openRouterTarget.preset
            ? { preset: openRouterTarget.preset }
            : {}),
          stream: true,
        };

  const tryFallbackIfAllowed = async (primaryErrMsg: string): Promise<boolean> => {
    if (body.allowFallback === false) return false;
    if (getGeminiClient()) {
      await handleGeminiChat(
        res,
        'gemini-4-hydrogen',
        systemInstruction,
        messages,
        continueMode,
        postHistoryNote,
        temperature
      );
      return true;
    }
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
        requestOrigin
      );
      return true;
    }
    void primaryErrMsg;
    return false;
  };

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
      };
    }
    const workspaceFile = path.join(TELEGRAM_DATA_DIR, `workspace-${telegramUserId}.json`);
    const settingsFile = path.join(TELEGRAM_DATA_DIR, `settings-${telegramUserId}.json`);
    const ollamaConfigFile = path.join(TELEGRAM_DATA_DIR, `ollama-config-${telegramUserId}.json`);
    const userProfileFile = path.join(TELEGRAM_DATA_DIR, `user-profile-${telegramUserId}.json`);
    const sceneStateFile = path.join(TELEGRAM_DATA_DIR, `scene-state-${telegramUserId}.json`);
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
    return {
      workspaceFile,
      settingsFile,
      ollamaConfigFile,
      userProfileFile,
      sceneStateFile,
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
      hasGeminiKey: Boolean(getGeminiClient()),
      hasGeminiTtsKey: Boolean(getGeminiTtsClient()),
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
    if (!/^[a-zA-Z0-9_-]+\.(png|jpe?g|webp)$/i.test(filename)) {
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
    const mime = lower.endsWith('.jpg') || lower.endsWith('.jpeg')
      ? 'image/jpeg'
      : lower.endsWith('.webp')
        ? 'image/webp'
        : 'image/png';
    res.setHeader('Content-Type', mime);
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
      };
      galleryJobs.set(jobId, job);
      galleryQueue.push(jobId);
      void pumpGalleryQueue();
      res.status(202).json({
        ok: true,
        jobId,
        status: 'queued',
        personajeId: character.id,
        detalle: buildGalleryPrompt({ character, scene, request: photoRequest }).prompt,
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
      const model = String(chatConfig.customModel || chatConfig.geminiModel || '').trim();
      const canUseLlm =
        baseUrl && model && !isOpenRouterEndpoint(baseUrl) && !/gemini/i.test(baseUrl);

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
      };
      const char = (body.character || {}) as CharacterCard;
      if (!char.name || !char.name.trim()) {
        res.status(400).json({ error: 'Falta el personaje para generar la foto.' });
        return;
      }

      const mode = body.mode === 'portrait' ? 'portrait' : 'scene';
      const bypassCooldown = body.bypassCooldown === true || mode === 'portrait';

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
      });

      const reqImgCfg = body.imageConfig || {};
      const requestedSource =
        reqImgCfg.source === 'automatic1111' || reqImgCfg.source === 'gemini'
          ? reqImgCfg.source
          : 'auto';
      const configuredImageUrl = (
        reqImgCfg.endpointUrl?.trim() ||
        process.env.IMAGE_ENDPOINT_URL?.trim() ||
        getRegisteredKaggleUrl('sd') ||
        ''
      ).trim();

      const useAutomatic1111 =
        requestedSource === 'automatic1111' ||
        (requestedSource === 'auto' && Boolean(configuredImageUrl));

      if (requestedSource === 'automatic1111' && !configuredImageUrl) {
        res.status(400).json({
          error:
            'Elegiste Automatic1111 pero falta la URL del notebook de Colab (pegala en Configuración -> Generación de Imágenes).',
        });
        return;
      }

      const styleSuffix = (
        reqImgCfg.stylePrompt ??
        'cinematic photo, 35mm, film grain, shallow depth of field, natural skin texture'
      ).trim();
      const negativePrompt = (
        reqImgCfg.negativePrompt ??
        'cartoon, 3d render, plastic skin, extra fingers, deformed hands, blurry, watermark'
      ).trim();

      const finalPrompt =
        mode === 'portrait'
          ? [
              styleSuffix,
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
          : [styleSuffix, built.prompt].filter(Boolean).join(', ');

      ensureDataDirs();
      let imageBuffer: Buffer | null = null;
      let ext = '.png';

      // Option 1: Automatic1111 / Colab / Local SD (/sdapi/v1/txt2img)
      if (useAutomatic1111 && configuredImageUrl) {
        const validated = await validateExternalUrl(
          normalizeHttpUrl(configuredImageUrl),
          process.env.IMAGE_ENDPOINT_URL?.trim()
        );
        const isTunnel = isTunnelHost(validated.hostname);
        const root = validated
          .toString()
          .replace(/\/+$/, '')
          .replace(/\/sdapi\/v1\/txt2img$/i, '');
        const txt2imgUrl = `${root}/sdapi/v1/txt2img`;

        const safeWidth = Math.min(1536, Math.max(256, Number(reqImgCfg.width) || 832));
        const safeHeight = Math.min(1536, Math.max(256, Number(reqImgCfg.height) || 1216));
        const safeSteps = Math.min(80, Math.max(4, Number(reqImgCfg.steps) || 28));
        const safeCfg = Math.min(20, Math.max(1, Number(reqImgCfg.cfgScale) || 6));
        const safeSampler = (reqImgCfg.samplerName || 'DPM++ 2M Karras').trim();

        let sdRes: globalThis.Response;
        try {
          sdRes = await fetch(txt2imgUrl, {
            method: 'POST',
            headers: buildTunnelHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify({
              prompt: finalPrompt,
              negative_prompt: negativePrompt,
              width: safeWidth,
              height: safeHeight,
              steps: safeSteps,
              cfg_scale: safeCfg,
              sampler_name: safeSampler,
              seed: built.seed,
            }),
            signal: AbortSignal.timeout(210000),
          });
        } catch (fetchErr) {
          const msg = fetchErr instanceof Error ? fetchErr.message : String(fetchErr);
          if (/TimeoutError|AbortError|timed out/i.test(msg)) {
            throw new Error(
              'Automatic1111 tardó más de 3 minutos y medio en generar (si es la primera imagen cargando el checkpoint en Colab, volvé a intentar en unos segundos).'
            );
          }
          if (isTunnel && /ENOTFOUND|EAI_AGAIN|fetch failed/i.test(msg)) {
            throw new Error(
              `El túnel de Colab (${validated.hostname}) expiró o se cerró. Copiá la nueva URL del notebook y pegala en Configuración.`
            );
          }
          throw fetchErr;
        }

        if (sdRes.status === 502 && isTunnel) {
          throw new Error(
            'El túnel Cloudflare devolvió 502: Automatic1111 en Colab todavía está iniciando o no está escuchando con --api en el puerto del túnel.'
          );
        }
        if (sdRes.status === 530 && isTunnel) {
          throw new Error(
            'El túnel de Google Colab / Cloudflare expiró (HTTP 530). Generá una URL nueva en Colab.'
          );
        }
        if (!sdRes.ok) {
          const detail = await sdRes.text().catch(() => '');
          throw new Error(
            `Automatic1111 devolvió HTTP ${sdRes.status}${detail ? `: ${detail.slice(0, 140)}` : '.'}`
          );
        }

        const sdData = (await sdRes.json()) as { images?: string[] };
        const b64 = sdData.images?.[0];
        if (!b64) {
          throw new Error('Automatic1111 no devolvió ninguna imagen en la respuesta.');
        }
        imageBuffer = Buffer.from(b64.replace(/^data:[^;]+;base64,/, ''), 'base64');
        ext = '.png';
      } else {
        // Option 2: Server-side Gemini image generation (gemini-3.1-flash-lite-image, 3:4)
        const ai = getGeminiClient();
        if (!ai) {
          res.status(503).json({
            error:
              'Falta GEMINI_API_KEY o URL de Automatic1111 para generar imágenes.',
          });
          return;
        }
        const runGeminiImg = async (withSeed: boolean) =>
          ai.models.generateContent({
            model: 'gemini-3.1-flash-lite-image',
            contents: { parts: [{ text: finalPrompt }] },
            config: {
              imageConfig: {
                aspectRatio: '3:4',
              },
              ...(withSeed ? { seed: built.seed } : {}),
            },
          });

        let response;
        try {
          response = await runGeminiImg(true);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (/seed|INVALID_ARGUMENT/i.test(msg)) {
            response = await runGeminiImg(false);
          } else {
            throw err;
          }
        }

        for (const part of response.candidates?.[0]?.content?.parts ?? []) {
          if (part.inlineData?.data) {
            imageBuffer = Buffer.from(part.inlineData.data, 'base64');
            const mime = (part.inlineData.mimeType || '').toLowerCase();
            ext = mime.includes('jpeg') || mime.includes('jpg')
              ? '.jpg'
              : mime.includes('webp')
                ? '.webp'
                : '.png';
            break;
          }
        }
      }

      if (!imageBuffer || imageBuffer.length < 100) {
        throw new Error('El generador de imágenes no devolvió una imagen válida.');
      }

      const mediaId = `foto_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
      const filename = `${mediaId}${ext}`;
      const fullPath = path.resolve(PHOTOS_DIR, filename);
      if (!fullPath.startsWith(PHOTOS_DIR + path.sep)) {
        throw new Error('Ruta de archivo de foto inválida.');
      }
      fs.writeFileSync(fullPath, imageBuffer);

      res.json({
        ok: true,
        engineUsed: useAutomatic1111 ? 'automatic1111' : 'gemini',
        photo: {
          media_id: mediaId,
          url: `/api/photos/file/${encodeURIComponent(filename)}`,
          caption: mode === 'portrait' ? undefined : built.caption || undefined,
          tags: built.tags,
          trigger,
          seed: built.seed,
          aspectRatio: '3:4',
        },
      });
    } catch (err) {
      const rawMsg =
        err instanceof Error ? err.message : 'No se pudo generar la foto en escena.';
      const isQuota429 = /429|RESOURCE_EXHAUSTED|exceeded your current quota/i.test(rawMsg);
      res.status(isQuota429 ? 429 : 502).json({
        error: isQuota429
          ? 'La cuota de Gemini Imagen está agotada temporalmente (429). Pegá tu URL de Automatic1111 (Colab) en Configuración → Generación de Imágenes o reintentá más tarde.'
          : rawMsg,
      });
    }
  });

  /* ---------------------------------------------------------------------------
     Medios por OpenRouter (imagen / video / avatar animado).
     Ver docs/openrouter-medios.md para la forma real de la API (probada contra
     la cuenta real el 2026-12-13). El proveedor legacy (Automatic1111 /
     AnimateDiff) sigue disponible como alternativa.
  --------------------------------------------------------------------------- */

  const OPENROUTER_MEDIA_IMAGE_MODEL_DEFAULT = 'google/gemini-3.1-flash-image';
  const OPENROUTER_MEDIA_VIDEO_MODEL_DEFAULT = 'google/gemini-omni-1.2-flash';
  const OPENROUTER_VIDEO_MAX_BYTES = 48_000_000;
  const PROMPT_PROFILES_FILE = path.resolve(DATA_DIR, 'prompt-profiles.json');

  const getOpenRouterKey = (): string =>
    (process.env.OPENROUTER_API_KEY || '').trim();

  const openRouterHeaders = (): Record<string, string> => ({
    Authorization: `Bearer ${getOpenRouterKey()}`,
    'Content-Type': 'application/json',
    'HTTP-Referer': process.env.APP_URL?.trim() || 'https://st.laclaveargentina.shop',
    'X-Title': 'SillyTavern 2',
  });

  // Traduce un error HTTP de OpenRouter a un mensaje legible en español.
  const describeOpenRouterError = (status: number, rawBody: string): string => {
    let detail = '';
    try {
      const parsed = JSON.parse(rawBody) as {
        error?: { message?: string; code?: number | string };
      };
      detail = parsed?.error?.message || '';
    } catch {
      detail = rawBody.slice(0, 240);
    }
    const low = detail.toLowerCase();
    if (status === 402 || /insufficient credits|requires at least \$1\.00/i.test(detail)) {
      return 'OpenRouter no tiene saldo para imagen/video: la cuenta está en plan gratis ($0) y el modelo exige al menos US$ 1 de crédito cargado. Cargá créditos en https://openrouter.ai/settings/credits y reintentá.';
    }
    if (status === 401 || status === 403) {
      return `OpenRouter rechazó la clave (HTTP ${status}). Revisá OPENROUTER_API_KEY en el .env del panel.${detail ? ` Detalle: ${detail.slice(0, 160)}` : ''}`;
    }
    if (status === 429) {
      return 'OpenRouter devolvió 429: límite de pedidos alcanzado. Esperá unos segundos y reintentá.';
    }
    if (status === 404 && /model/i.test(detail)) {
      return `OpenRouter no reconoce el modelo pedido.${detail ? ` ${detail.slice(0, 200)}` : ''}`;
    }
    return `OpenRouter devolvió HTTP ${status}${detail ? `: ${detail.slice(0, 240)}` : '.'}`;
  };

  type OrCallResult = { ok: boolean; status: number; body: string; ms: number };

  const openRouterCall = async (
    endpoint: string,
    payload: unknown,
    timeoutMs = 180_000
  ): Promise<OrCallResult> => {
    const started = Date.now();
    const response = await fetch(`${OPENROUTER_API_BASE_URL}${endpoint}`, {
      method: 'POST',
      headers: openRouterHeaders(),
      body: JSON.stringify(payload ?? {}),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const body = await response.text();
    return { ok: response.ok, status: response.status, body, ms: Date.now() - started };
  };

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

  const mediaRails = (): string => {
    const rails = readPromptProfiles()?.rails || {};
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

  const openRouterModelFor = (
    kind: 'image' | 'video',
    explicit?: string
  ): string => {
    const fromBody = (explicit || '').trim();
    if (fromBody) return fromBody;
    const envName =
      kind === 'image' ? 'OPENROUTER_IMAGE_MODEL' : 'OPENROUTER_VIDEO_MODEL';
    const fromEnv = (process.env[envName] || '').trim();
    if (fromEnv) return fromEnv;
    return kind === 'image'
      ? OPENROUTER_MEDIA_IMAGE_MODEL_DEFAULT
      : OPENROUTER_MEDIA_VIDEO_MODEL_DEFAULT;
  };

  const isOpenRouterMediaAvailable = (): boolean => getOpenRouterKey().length > 0;

  const parseDataUrl = (
    input: string
  ): { buffer: Buffer; mime: string } | null => {
    const match = (input || '').match(/^data:([^;]+);base64,(.*)$/s);
    if (!match) return null;
    const buffer = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
    if (!buffer.length) return null;
    return { buffer, mime: match[1].toLowerCase() };
  };

  // Resuelve una URL interna del panel (/api/avatars/file/x.png, /api/photos/...)
  // o un data URL a bytes, para poder mandarla a OpenRouter como frame/reference.
  const resolveLocalImageBytes = (
    raw?: string,
    fallbackBase64?: string
  ): { buffer: Buffer; mime: string } | null => {
    if (fallbackBase64 && fallbackBase64.trim()) {
      const direct = parseDataUrl(fallbackBase64.trim());
      if (direct) return direct;
      const bare = fallbackBase64.replace(/^data:[^;]+;base64,/, '').replace(/\s+/g, '');
      const buf = Buffer.from(bare, 'base64');
      if (buf.length >= 64) return { buffer: buf, mime: 'image/png' };
    }
    const src = (raw || '').trim();
    if (!src) return null;
    const asData = parseDataUrl(src);
    if (asData) return asData;
    let pathname = src;
    try {
      if (/^https?:\/\//i.test(src)) pathname = new URL(src).pathname;
    } catch {
      pathname = src;
    }
    const clean = path.basename(decodeURIComponent(pathname.split('?')[0] || ''));
    if (!clean) return null;
    const candidates: Array<{ dir: string; mime: string }> = [];
    if (/\.(png|jpe?g|webp)$/i.test(clean)) {
      candidates.push(
        { dir: AVATARS_DIR, mime: '' },
        { dir: PHOTOS_DIR, mime: '' },
        { dir: path.resolve(process.cwd(), 'public'), mime: '' },
        // Avatares de personajes preset: viven en el fuente y, si el build los
        // copia, tambien bajo dist/assets/images.
        { dir: path.resolve(process.cwd(), 'src/assets/images'), mime: '' },
        { dir: path.resolve(process.cwd(), 'dist/assets/images'), mime: '' }
      );
    }
    for (const candidate of candidates) {
      const full = path.join(candidate.dir, clean);
      if (fs.existsSync(full)) {
        const lower = clean.toLowerCase();
        const mime = lower.endsWith('.png')
          ? 'image/png'
          : lower.endsWith('.webp')
            ? 'image/webp'
            : 'image/jpeg';
        return { buffer: fs.readFileSync(full), mime };
      }
    }
    return null;
  };

  const extFromMime = (mime: string): string => {
    const m = (mime || '').toLowerCase();
    if (m.includes('jpeg') || m.includes('jpg')) return '.jpg';
    if (m.includes('webp')) return '.webp';
    if (m.includes('gif')) return '.gif';
    if (m.includes('mp4')) return '.mp4';
    if (m.includes('webm')) return '.webm';
    return '.png';
  };

  // Extrae la imagen del payload de /api/v1/images o de un chat/completions.
  const extractOpenRouterImage = (
    raw: string
  ): { b64: string; mime: string } | null => {
    let parsed: any = null;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return null;
    }
    const fromItem = (item: any): { b64: string; mime: string } | null => {
      if (!item || typeof item !== 'object') return null;
      const b64 = typeof item.b64_json === 'string' ? item.b64_json : '';
      if (b64) return { b64, mime: typeof item.media_type === 'string' ? item.media_type : 'image/png' };
      const url = item?.image_url?.url || item?.url || '';
      if (typeof url === 'string' && url) {
        const dataUrl = parseDataUrl(url);
        if (dataUrl) return { b64: dataUrl.buffer.toString('base64'), mime: dataUrl.mime };
      }
      return null;
    };
    if (Array.isArray(parsed?.data)) {
      for (const item of parsed.data) {
        const hit = fromItem(item);
        if (hit) return hit;
      }
    }
    const message = parsed?.choices?.[0]?.message;
    if (message) {
      if (Array.isArray(message.images)) {
        for (const item of message.images) {
          const hit = fromItem(item);
          if (hit) return hit;
        }
      }
      if (Array.isArray(message.content)) {
        for (const part of message.content) {
          if (part?.type === 'image_url' || part?.image_url) {
            const hit = fromItem(part);
            if (hit) return hit;
          }
        }
      }
    }
    return null;
  };

  /* ------------------------ trabajos de video (async) ------------------------ */

  type MediaJobStatus = 'pending' | 'processing' | 'done' | 'error';
  type MediaJob = {
    id: string;
    kind: 'video' | 'avatar-video';
    status: MediaJobStatus;
    createdAt: number;
    updatedAt: number;
    url?: string;
    mediaId?: string;
    caption?: string;
    engine?: string;
    error?: string;
    costUsd?: number | null;
    remoteId?: string;
    attempt?: number;
  };

  const mediaJobs = new Map<string, MediaJob>();

  const pruneMediaJobs = (): void => {
    const cutoff = Date.now() - 60 * 60 * 1000;
    for (const [id, job] of mediaJobs) {
      if (job.updatedAt < cutoff) mediaJobs.delete(id);
    }
  };

  const publicJob = (job: MediaJob) => ({
    id: job.id,
    kind: job.kind,
    status: job.status,
    url: job.url,
    mediaId: job.mediaId,
    caption: job.caption,
    engine: job.engine,
    error: job.error,
    costUsd: job.costUsd ?? null,
    elapsedMs: Date.now() - job.createdAt,
  });

  const saveVideoBuffer = (
    buffer: Buffer,
    mime: string
  ): { mediaId: string; url: string } => {
    const ext = extFromMime(mime || 'video/mp4').startsWith('.mp4') ||
      extFromMime(mime).startsWith('.webm')
      ? extFromMime(mime)
      : '.mp4';
    ensureDataDirs();
    const mediaId = `video_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    const filename = `${mediaId}${ext}`;
    const fullPath = path.resolve(VIDEOS_DIR, filename);
    if (!fullPath.startsWith(VIDEOS_DIR + path.sep)) {
      throw new Error('Ruta de archivo de video inválida.');
    }
    fs.writeFileSync(fullPath, buffer);
    return { mediaId, url: `/api/videos/file/${encodeURIComponent(filename)}` };
  };

  const downloadOpenRouterVideo = async (
    remoteId: string,
    unsignedUrls: unknown
  ): Promise<{ buffer: Buffer; mime: string }> => {
    const candidates: string[] = [];
    if (Array.isArray(unsignedUrls)) {
      for (const entry of unsignedUrls) {
        if (typeof entry === 'string' && entry) candidates.push(entry);
      }
    }
    candidates.push(
      `${OPENROUTER_API_BASE_URL}/videos/${encodeURIComponent(remoteId)}/content?index=0`
    );
    let lastError = '';
    for (const url of candidates) {
      try {
        const response = await fetch(url, {
          headers: { Authorization: `Bearer ${getOpenRouterKey()}` },
          signal: AbortSignal.timeout(240_000),
        });
        if (!response.ok) {
          lastError = `HTTP ${response.status}`;
          continue;
        }
        const declared = Number(response.headers.get('content-length') || 0);
        if (declared > OPENROUTER_VIDEO_MAX_BYTES) {
          throw new Error('El video generado supera el límite de 48 MB del panel.');
        }
        const arrayBuffer = await response.arrayBuffer();
        const buffer = Buffer.from(arrayBuffer);
        if (!buffer.length) {
          lastError = 'respuesta vacía';
          continue;
        }
        if (buffer.length > OPENROUTER_VIDEO_MAX_BYTES) {
          throw new Error('El video generado supera el límite de 48 MB del panel.');
        }
        const mime =
          (response.headers.get('content-type') || '').split(';')[0].trim() ||
          (buffer.subarray(4, 8).toString('ascii') === 'ftyp' ? 'video/mp4' : 'video/mp4');
        return { buffer, mime };
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
      }
    }
    throw new Error(`No se pudo descargar el video desde OpenRouter (${lastError || 'sin detalle'}).`);
  };

  const runVideoJob = async (
    job: MediaJob,
    request: {
      model: string;
      prompt: string;
      duration: number;
      resolution: string;
      aspectRatio: string;
      firstFrame?: { buffer: Buffer; mime: string } | null;
    }
  ): Promise<void> => {
    try {
      const payload: Record<string, unknown> = {
        model: request.model,
        prompt: request.prompt,
        duration: request.duration,
        resolution: request.resolution,
        aspect_ratio: request.aspectRatio,
      };
      if (request.firstFrame) {
        payload.frame_images = [
          {
            type: 'image_url',
            image_url: {
              url: `data:${request.firstFrame.mime.startsWith('image/') ? request.firstFrame.mime : 'image/png'};base64,${request.firstFrame.buffer.toString('base64')}`,
            },
            frame_type: 'first_frame',
          },
        ];
      }

      const submit = await openRouterCall('/videos', payload, 180_000);
      if (!submit.ok) {
        job.status = 'error';
        job.error = describeOpenRouterError(submit.status, submit.body);
        job.updatedAt = Date.now();
        return;
      }
      let submitJson: any = {};
      try {
        submitJson = JSON.parse(submit.body);
      } catch {
        submitJson = {};
      }
      const remoteId: string =
        submitJson?.id || submitJson?.generation_id || submitJson?.data?.id || '';
      if (!remoteId) {
        job.status = 'error';
        job.error = 'OpenRouter aceptó el pedido pero no devolvió un id de trabajo.';
        job.updatedAt = Date.now();
        return;
      }
      job.remoteId = remoteId;
      job.status = 'processing';
      job.updatedAt = Date.now();

      const deadline = Date.now() + 9 * 60 * 1000;
      let pollCount = 0;
      while (Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 5000));
        pollCount += 1;
        job.attempt = pollCount;
        let pollJson: any = null;
        try {
          const pollRes = await fetch(
            `${OPENROUTER_API_BASE_URL}/videos/${encodeURIComponent(remoteId)}`,
            {
              headers: { Authorization: `Bearer ${getOpenRouterKey()}` },
              signal: AbortSignal.timeout(60_000),
            }
          );
          const pollBody = await pollRes.text();
          if (!pollRes.ok) {
            if (pollRes.status === 404) continue;
            job.status = 'error';
            job.error = describeOpenRouterError(pollRes.status, pollBody);
            job.updatedAt = Date.now();
            return;
          }
          pollJson = JSON.parse(pollBody);
        } catch {
          continue;
        }
        const status = String(pollJson?.status || '').toLowerCase();
        job.updatedAt = Date.now();
        if (status === 'completed' || status === 'succeeded' || status === 'success') {
          const cost = Number(pollJson?.usage?.cost);
          job.costUsd = Number.isFinite(cost) ? cost : null;
          const media = await downloadOpenRouterVideo(
            remoteId,
            pollJson?.unsigned_urls || pollJson?.output?.unsigned_urls
          );
          const saved = saveVideoBuffer(media.buffer, media.mime);
          job.status = 'done';
          job.url = saved.url;
          job.mediaId = saved.mediaId;
          job.updatedAt = Date.now();
          return;
        }
        if (status === 'failed' || status === 'cancelled' || status === 'expired' || status === 'error') {
          job.status = 'error';
          job.error =
            (typeof pollJson?.error === 'string' && pollJson.error) ||
            (typeof pollJson?.error?.message === 'string' && pollJson.error.message) ||
            `OpenRouter informó el trabajo como "${status}".`;
          job.updatedAt = Date.now();
          return;
        }
        job.status = 'processing';
      }
      job.status = 'error';
      job.error =
        'El video tardó más de 9 minutos y se cortó la espera. Reintentá con un clip más corto (4-5 s) o resolución 360p/720p.';
      job.updatedAt = Date.now();
    } catch (err) {
      job.status = 'error';
      job.error =
        err instanceof Error ? err.message : 'Falló la generación de video en OpenRouter.';
      job.updatedAt = Date.now();
    }
  };

  const createVideoJob = (opts: {
    kind: 'video' | 'avatar-video';
    caption?: string;
    engine?: string;
    model: string;
    prompt: string;
    duration: number;
    resolution: string;
    aspectRatio: string;
    firstFrame?: { buffer: Buffer; mime: string } | null;
  }): MediaJob => {
    pruneMediaJobs();
    const job: MediaJob = {
      id: `vjob_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
      kind: opts.kind,
      status: 'pending',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      caption: opts.caption,
      engine: opts.engine,
      error: undefined,
    };
    mediaJobs.set(job.id, job);
    void runVideoJob(job, {
      model: opts.model,
      prompt: opts.prompt,
      duration: opts.duration,
      resolution: opts.resolution,
      aspectRatio: opts.aspectRatio,
      firstFrame: opts.firstFrame || null,
    });
    return job;
  };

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

  // GET /api/media/status — diagnóstico del proveedor de medios.
  app.get('/api/media/status', async (_req: Request, res: Response) => {
    // Proveedor 'local': solo se consulta el adaptador de la VPS (sin OpenRouter
    // ni saldo). Si el adaptador responde, imagen y video quedan disponibles.
    let configuredProvider = 'openrouter';
    try {
      const { settingsFile } = getScopedFiles(
        res.locals.telegramUserId as number | undefined
      );
      if (fs.existsSync(settingsFile)) {
        const parsed = JSON.parse(fs.readFileSync(settingsFile, 'utf-8'));
        const nested =
          parsed && typeof parsed === 'object' && parsed.settings && typeof parsed.settings === 'object'
            ? parsed.settings
            : parsed;
        const value = nested?.chatConfig?.mediaProvider;
        if (typeof value === 'string' && value.trim()) configuredProvider = value.trim();
      }
    } catch {
      configuredProvider = 'openrouter';
    }
    if (configuredProvider === 'local') {
      let localHealth: any = null;
      try {
        const probe = await fetch(`${LOCAL_MEDIA_BASE}/health`, {
          signal: AbortSignal.timeout(4000),
        });
        if (probe.ok) localHealth = await probe.json().catch(() => null);
      } catch {
        localHealth = null;
      }
      const imageOk = Boolean(localHealth?.image);
      const videoOk = Boolean(localHealth?.video);
      const available = imageOk;
      res.json({
        ok: available,
        available,
        provider: 'local',
        hasKey: true,
        keyOk: imageOk,
        balanceUsd: null,
        canGenerateImage: imageOk,
        canGenerateVideo: imageOk && videoOk,
        imageModel: 'SD-Turbo local (512x512, 4 pasos, ~35 s)',
        videoModel: 'Slideshow ffmpeg local (5 s, <1 s de render)',
        reason: available
          ? 'Motor local listo: SD-Turbo para imagen y ffmpeg para video.'
          : 'El adaptador local no responde en 127.0.0.1:8022 (systemctl status local-media).',
      });
      return;
    }
    const hasKey = isOpenRouterMediaAvailable();
    let balanceUsd: number | null = null;
    let keyOk = false;
    let reason = '';
    if (hasKey) {
      try {
        const response = await fetch(`${OPENROUTER_API_BASE_URL}/credits`, {
          headers: { Authorization: `Bearer ${getOpenRouterKey()}` },
          signal: AbortSignal.timeout(15_000),
        });
        if (response.ok) {
          const json: any = await response.json();
          const total = Number(json?.data?.total_credits);
          const used = Number(json?.data?.total_usage);
          if (Number.isFinite(total) && Number.isFinite(used)) {
            balanceUsd = Number((total - used).toFixed(4));
          }
          keyOk = true;
        } else {
          reason = describeOpenRouterError(response.status, await response.text());
        }
      } catch (err) {
        reason =
          err instanceof Error
            ? `No se pudo consultar el saldo de OpenRouter: ${err.message}`
            : 'No se pudo consultar el saldo de OpenRouter.';
      }
    } else {
      reason = 'Falta OPENROUTER_API_KEY en el .env del panel.';
    }
    if (!reason && balanceUsd !== null && balanceUsd < 1) {
      reason =
        'El saldo de OpenRouter es menor a US$ 1: los modelos de imagen y video responden 402 hasta que cargues créditos.';
    }
    // Un solo flag para el front: si es false, la UI esconde foto, video y avatar.
    const available = hasKey && keyOk && (balanceUsd === null || balanceUsd >= 1);
    const availableReason = available
      ? ''
      : hasKey && keyOk && balanceUsd !== null && balanceUsd < 1
        ? `Medios no disponibles: sin saldo en OpenRouter (US$ ${balanceUsd.toFixed(2)}).`
        : `Medios no disponibles: ${reason || 'el proveedor no responde.'}`;
    res.json({
      ok: available,
      available,
      provider: 'openrouter',
      hasKey,
      keyOk,
      balanceUsd,
      canGenerateImage: available,
      canGenerateVideo: available,
      imageModel: openRouterModelFor('image'),
      videoModel: openRouterModelFor('video'),
      reason: available ? 'OpenRouter listo para generar imagen y video.' : availableReason,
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
      mediaProvider?: 'openrouter' | 'legacy' | 'local';
      openrouterImageModel?: string;
      promptProfile?: string;
      mediaStyle?: string;
      gallery?: boolean;
      inputImageBase64?: string;
      referenceImageUrl?: string;
      aspectRatio?: string;
    };

    if (body.mediaProvider === 'local') {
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
        const style = resolveMediaStyle({
          profileId: body.promptProfile,
          mediaStyle: body.mediaStyle,
          fallback: body.imageConfig?.stylePrompt,
        });
        let subject = (body.prompt || '').trim();
        let caption = '';
        if (!subject) {
          const built = buildCharacterPhotoPrompt({
            character: char,
            sceneState: scene,
            trigger: localTrigger,
          });
          subject = built.prompt;
          caption = built.caption || '';
        }
        if (mode === 'portrait') {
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
        const finalPrompt = [style, subject, mediaRails()].filter(Boolean).join(', ');
        const isPortrait = mode === 'portrait';
        const width = isPortrait ? 512 : 512;
        const height = isPortrait ? 512 : 640;
        const startedAt = Date.now();
        const localRes = await fetch(`${LOCAL_MEDIA_BASE}/api/image/generate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            prompt: finalPrompt,
            negative_prompt: body.imageConfig?.negativePrompt || '',
            width,
            height,
            steps: 4,
          }),
          signal: AbortSignal.timeout(LOCAL_MEDIA_TIMEOUT_MS),
        });
        const localJson: any = await localRes.json().catch(() => null);
        if (!localRes.ok || !localJson?.ok || !localJson?.url) {
          res.status(502).json({
            ok: false,
            error:
              (localJson && (localJson.error || localJson.detail)) ||
              `El motor local de imagen falló (HTTP ${localRes.status}).`,
          });
          return;
        }
        const filename = String(localJson.filename || path.basename(String(localJson.url)));
        const mediaId = filename.replace(/\.[a-z0-9]+$/i, "");

        // Registro en la galería por personaje (data/galeria.json + data/media/<id>/).
        let galleryItem: GaleriaItem | null = null;
        if (body.gallery !== false && char?.id) {
          try {
            const slug = safePersonajeSlug(char.id);
            const dir = path.resolve(MEDIA_DIR, slug);
            fs.mkdirSync(dir, { recursive: true });
            const gid = `img_${slug}_${Date.now().toString(36)}`;
            const gfile = `${gid}.png`;
            const gtarget = path.resolve(dir, gfile);
            const gsource = path.resolve(PHOTOS_DIR, path.basename(filename));
            if (gsource.startsWith(PHOTOS_DIR + path.sep) && fs.existsSync(gsource)) {
              fs.copyFileSync(gsource, gtarget);
              galleryItem = registerGaleriaItem({
                id: gid,
                personajeId: char.id,
                prompt: finalPrompt,
                promptBase: subject,
                negativePrompt: body.imageConfig?.negativePrompt || "",
                archivo: path.relative(DATA_DIR, gtarget),
                url: `/api/galeria/file/${encodeURIComponent(slug)}/${encodeURIComponent(gfile)}`,
                width,
                height,
                seed: gallerySeedFor(char.id),
                modelo: "sd-turbo",
                trigger: localTrigger,
                etiqueta: mode === "portrait" ? "retrato" : "escena",
                createdAt: new Date().toISOString(),
              });
            }
          } catch (galleryErr) {
            console.warn(
              "[galeria] no se pudo registrar la foto:",
              galleryErr instanceof Error ? galleryErr.message : String(galleryErr)
            );
          }
        }
        res.json({
          ok: true,
          engineUsed: 'local',
          model: 'sd-turbo',
          latencyMs: Date.now() - startedAt,
          costUsd: 0,
          photo: {
            media_id: mediaId,
            url: `/api/photos/file/${encodeURIComponent(filename)}`,
            caption: caption || undefined,
            tags: ['local', mode],
            trigger: localTrigger,
            aspectRatio: isPortrait ? '1:1' : '4:5',
            model: 'sd-turbo',
          },
          galleryItem,
        });
      } catch (err) {
        res.status(502).json({
          ok: false,
          error:
            err instanceof Error
              ? `No se pudo generar la imagen local: ${err.message}`
              : 'No se pudo generar la imagen con el motor local.',
        });
      }
      return;
    }
    if ((body.mediaProvider || 'openrouter') === 'legacy') {
      res.status(409).json({
        ok: false,
        error:
          'El proveedor de medios está en "legacy". Usá POST /api/photos/generate o cambiá el proveedor a OpenRouter en Configuración → Medios.',
      });
      return;
    }
    if (!isOpenRouterMediaAvailable()) {
      res.status(503).json({
        ok: false,
        error:
          'Falta OPENROUTER_API_KEY en el .env del panel: no se puede generar imagen por OpenRouter.',
      });
      return;
    }

    try {
      const char = (body.character || {}) as CharacterCard;
      const mode = body.mode === 'portrait' ? 'portrait' : 'scene';
      const scene = migrateSceneState(body.sceneState, char);
      const allowedTriggers = new Set<PhotoTriggerKind>([
        'explicit',
        'new_place',
        'milestone',
        'random',
      ]);
      const trigger: PhotoTriggerKind =
        body.trigger && allowedTriggers.has(body.trigger) ? body.trigger : 'explicit';

      const style = resolveMediaStyle({
        profileId: body.promptProfile,
        mediaStyle: body.mediaStyle,
        fallback: body.imageConfig?.stylePrompt,
      });

      let subject = (body.prompt || '').trim();
      let caption = '';
      if (!subject) {
        const built = buildCharacterPhotoPrompt({ character: char, sceneState: scene, trigger });
        subject = built.prompt;
        caption = built.caption || '';
      }
      if (mode === 'portrait') {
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
      const rails = mediaRails();
      const finalPrompt = [style, subject, rails].filter(Boolean).join(', ');

      const aspectRatio = (body.aspectRatio || '3:4').trim();
      const payload: Record<string, unknown> = {
        model: openRouterModelFor('image', body.openrouterImageModel),
        prompt: finalPrompt,
        aspect_ratio: aspectRatio,
        n: 1,
      };
      const reference = resolveLocalImageBytes(
        body.referenceImageUrl || char.avatar || '',
        body.inputImageBase64
      );
      if (reference) {
        payload.input_references = [
          {
            type: 'image_url',
            image_url: {
              url: `data:${reference.mime};base64,${reference.buffer.toString('base64')}`,
            },
          },
        ];
      }

      const attempt = await openRouterCall('/images', payload, 240_000);
      if (!attempt.ok) {
        res.status(attempt.status === 402 ? 402 : attempt.status >= 500 ? 502 : attempt.status).json({
          ok: false,
          code: attempt.status === 402 ? 'SIN_SALDO' : 'OPENROUTER_ERROR',
          error: describeOpenRouterError(attempt.status, attempt.body),
        });
        return;
      }
      const image = extractOpenRouterImage(attempt.body);
      if (!image) {
        res.status(502).json({
          ok: false,
          error: 'OpenRouter respondió 200 pero sin imagen en el cuerpo. Probá otro modelo de imagen.',
        });
        return;
      }
      const buffer = Buffer.from(image.b64, 'base64');
      if (buffer.length < 1024) {
        res.status(502).json({
          ok: false,
          error: 'La imagen devuelta por OpenRouter está vacía o dañada.',
        });
        return;
      }
      ensureDataDirs();
      const mediaId = `photo_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
      const filename = `${mediaId}${extFromMime(image.mime)}`;
      const fullPath = path.resolve(PHOTOS_DIR, filename);
      if (!fullPath.startsWith(PHOTOS_DIR + path.sep)) {
        throw new Error('Ruta de archivo de imagen inválida.');
      }
      fs.writeFileSync(fullPath, buffer);

      let costUsd: number | null = null;
      try {
        const parsed = JSON.parse(attempt.body) as { usage?: { cost?: number } };
        if (typeof parsed?.usage?.cost === 'number') costUsd = parsed.usage.cost;
      } catch {
        costUsd = null;
      }

      res.json({
        ok: true,
        engineUsed: 'openrouter',
        model: payload.model,
        latencyMs: attempt.ms,
        costUsd,
        photo: {
          media_id: mediaId,
          url: `/api/photos/file/${encodeURIComponent(filename)}`,
          caption: caption || undefined,
          tags: ['openrouter', mode],
          trigger,
          aspectRatio,
          model: payload.model,
        },
      });
    } catch (err) {
      res.status(502).json({
        ok: false,
        error:
          err instanceof Error
            ? `No se pudo generar la imagen: ${err.message}`
            : 'No se pudo generar la imagen con OpenRouter.',
      });
    }
  });

  // POST /api/video/generate — rama OpenRouter. Si el proveedor es legacy,
  // deja pasar el pedido al handler Automatic1111/AnimateDiff de más abajo.
  app.post('/api/video/generate', async (req: Request, res: Response, next: NextFunction) => {
    const body = (req.body || {}) as {
      mediaProvider?: 'openrouter' | 'legacy' | 'local';
      provider?: 'openrouter' | 'legacy';
      prompt?: string;
      character?: Partial<CharacterCard>;
      sceneState?: Partial<SceneState>;
      trigger?: PhotoTriggerKind;
      imageConfig?: Partial<ImageGenConfig>;
      videoEndpointUrl?: string;
      openrouterVideoModel?: string;
      promptProfile?: string;
      mediaStyle?: string;
      initImageBase64?: string;
      referenceImageUrl?: string;
      duration?: number;
      resolution?: string;
      aspectRatio?: string;
      wait?: boolean;
    };

    const requestedProvider = (body.mediaProvider || body.provider || '').trim();
    if (requestedProvider === 'local') {
      try {
        const char = (body.character || {}) as CharacterCard;
        const scene = migrateSceneState(body.sceneState, char);
        const style = resolveMediaStyle({
          profileId: body.promptProfile,
          mediaStyle: body.mediaStyle,
          fallback: body.imageConfig?.stylePrompt,
        });
        let subject = (body.prompt || '').trim();
        if (!subject) {
          const built = buildCharacterPhotoPrompt({
            character: char,
            sceneState: scene,
            trigger: 'explicit',
          });
          subject = built.prompt;
        }
        const finalPrompt = [style, subject, mediaRails()].filter(Boolean).join(', ');
        const startedAt = Date.now();
        const imgRes = await fetch(`${LOCAL_MEDIA_BASE}/api/image/generate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ prompt: finalPrompt, width: 512, height: 640, steps: 4 }),
          signal: AbortSignal.timeout(LOCAL_MEDIA_TIMEOUT_MS),
        });
        const imgJson: any = await imgRes.json().catch(() => null);
        if (!imgRes.ok || !imgJson?.ok || !imgJson?.url) {
          res.status(502).json({
            ok: false,
            error:
              (imgJson && (imgJson.error || imgJson.detail)) ||
              `El motor local de imagen falló (HTTP ${imgRes.status}).`,
          });
          return;
        }
        const seconds = Math.max(3, Math.min(10, Number(body.duration) || 5));
        const vidRes = await fetch(`${LOCAL_MEDIA_BASE}/api/video/slideshow`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            image_url: String(imgJson.url),
            seconds,
            zoom: 1.15,
            prompt: finalPrompt,
          }),
          signal: AbortSignal.timeout(120_000),
        });
        const vidJson: any = await vidRes.json().catch(() => null);
        if (!vidRes.ok || !vidJson?.ok || !vidJson?.url) {
          res.status(502).json({
            ok: false,
            error:
              (vidJson && (vidJson.error || vidJson.detail)) ||
              `El motor local de video falló (HTTP ${vidRes.status}).`,
          });
          return;
        }
        const filename = String(vidJson.filename || path.basename(String(vidJson.url)));
        res.json({
          ok: true,
          engineUsed: 'local-slideshow',
          latencyMs: Date.now() - startedAt,
          costUsd: 0,
          video: {
            media_id: filename.replace(/\.[a-z0-9]+$/i, ''),
            url: `/api/videos/file/${encodeURIComponent(filename)}`,
            mime: 'video/mp4',
            caption: 'video local (Ken Burns)',
            duration: seconds,
            model: 'ffmpeg-zoompan',
          },
        });
      } catch (err) {
        res.status(502).json({
          ok: false,
          error:
            err instanceof Error
              ? `No se pudo generar el video local: ${err.message}`
              : 'No se pudo generar el video local.',
        });
      }
      return;
    }
    // Con clave de OpenRouter presente, el default es OpenRouter. Solo se cae al
    // camino Automatic1111/AnimateDiff si el cliente pide 'legacy' explícito.
    const legacyRequested =
      requestedProvider === 'legacy' ||
      (requestedProvider === '' && !isOpenRouterMediaAvailable());
    if (legacyRequested) {
      next();
      return;
    }

    try {
      const char = (body.character || {}) as CharacterCard;
      const scene = migrateSceneState(body.sceneState, char);
      const allowedTriggers = new Set<PhotoTriggerKind>([
        'explicit',
        'new_place',
        'milestone',
        'random',
      ]);
      const trigger: PhotoTriggerKind =
        body.trigger && allowedTriggers.has(body.trigger) ? body.trigger : 'explicit';

      const style = resolveMediaStyle({
        profileId: body.promptProfile,
        mediaStyle: body.mediaStyle,
        fallback: body.imageConfig?.stylePrompt,
      });
      const built = buildCharacterPhotoPrompt({ character: char, sceneState: scene, trigger });
      const rails = mediaRails();
      const prompt = [
        style,
        (body.prompt || '').trim() || built.prompt,
        'movimiento de camara suave, respiracion natural, parpadeo, luz coherente, sin cortes',
        rails,
      ]
        .filter(Boolean)
        .join('. ');

      const firstFrame = resolveLocalImageBytes(
        body.referenceImageUrl || char.avatar || '',
        body.initImageBase64
      );

      const job = createVideoJob({
        kind: 'video',
        caption: built.caption || '',
        engine: 'openrouter',
        model: openRouterModelFor('video', body.openrouterVideoModel),
        prompt,
        duration: Math.min(15, Math.max(3, Number(body.duration) || 5)),
        resolution: (body.resolution || '720p').trim(),
        aspectRatio: (body.aspectRatio || '9:16').trim(),
        firstFrame,
      });

      res.status(202).json({
        ok: true,
        provider: 'openrouter',
        jobId: job.id,
        status: job.status,
        statusUrl: `/api/video/jobs/${job.id}`,
        model: openRouterModelFor('video', body.openrouterVideoModel),
        estimatedSeconds: 45,
      });
    } catch (err) {
      res.status(502).json({
        ok: false,
        error:
          err instanceof Error
            ? `No se pudo encolar el video: ${err.message}`
            : 'No se pudo encolar el video en OpenRouter.',
      });
    }
  });

  // GET /api/video/jobs/:jobId — estado del trabajo de video.
  app.get('/api/video/jobs/:jobId', (req: Request, res: Response) => {
    const id = (req.params.jobId || '').trim();
    const job = mediaJobs.get(id);
    if (!job) {
      res.status(404).json({
        ok: false,
        error: 'Trabajo de video no encontrado o vencido (se guardan 60 minutos).',
      });
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: job.status !== 'error', job: publicJob(job) });
  });

  // POST /api/avatar/video — anima el avatar o la foto del personaje (foto→video).
  app.post('/api/avatar/video', async (req: Request, res: Response) => {
    const body = (req.body || {}) as {
      character?: Partial<CharacterCard>;
      avatarBase64?: string;
      avatarUrl?: string;
      prompt?: string;
      duration?: number;
      resolution?: string;
      aspectRatio?: string;
      mediaStyle?: string;
      promptProfile?: string;
      openrouterVideoModel?: string;
    };
    if (!isOpenRouterMediaAvailable()) {
      res.status(503).json({
        ok: false,
        error: 'Falta OPENROUTER_API_KEY en el .env del panel: no se puede animar el avatar.',
      });
      return;
    }
    try {
      const char = (body.character || {}) as CharacterCard;
      const image = resolveLocalImageBytes(
        body.avatarUrl || char.avatar || '',
        body.avatarBase64
      );
      if (!image) {
        res.status(400).json({
          ok: false,
          error:
            'No encontré la imagen del avatar. Subí una foto del personaje o generá un retrato primero.',
        });
        return;
      }
      const style = resolveMediaStyle({
        profileId: body.promptProfile,
        mediaStyle: body.mediaStyle,
        fallback: 'cinematic portrait, natural light',
      });
      const rails = mediaRails();
      const name = char.name || 'el personaje';
      const prompt = [
        style,
        (body.prompt || '').trim() ||
          `Anima este retrato de ${name}: respira, parpadea, gira apenas la cabeza hacia la camara y sonrie de forma natural. Movimiento sutil, sin transformar el rostro ni la ropa.`,
        rails,
      ]
        .filter(Boolean)
        .join('. ');

      const job = createVideoJob({
        kind: 'avatar-video',
        caption: `Avatar animado de ${name}`,
        engine: 'openrouter-avatar',
        model: openRouterModelFor('video', body.openrouterVideoModel),
        prompt,
        duration: Math.min(10, Math.max(3, Number(body.duration) || 4)),
        resolution: (body.resolution || '720p').trim(),
        aspectRatio: (body.aspectRatio || '1:1').trim(),
        firstFrame: image,
      });

      res.status(202).json({
        ok: true,
        provider: 'openrouter',
        jobId: job.id,
        status: job.status,
        statusUrl: `/api/video/jobs/${job.id}`,
        model: openRouterModelFor('video', body.openrouterVideoModel),
        estimatedSeconds: 40,
      });
    } catch (err) {
      res.status(502).json({
        ok: false,
        error:
          err instanceof Error
            ? `No se pudo animar el avatar: ${err.message}`
            : 'No se pudo animar el avatar en OpenRouter.',
      });
    }
  });

  // Video generation (Automatic1111 + AnimateDiff). Proxy acotado para 2 GB.
  app.post('/api/video/generate', async (req: Request, res: Response) => {
    try {
      const body = (req.body || {}) as {
        character?: Partial<CharacterCard>;
        sceneState?: Partial<SceneState>;
        trigger?: PhotoTriggerKind;
        prompt?: string;
        videoEndpointUrl?: string;
        imageConfig?: Partial<ImageGenConfig>;
        initImageBase64?: string;
        video?: {
          width?: number;
          height?: number;
          frames?: number;
          fps?: number;
          steps?: number;
          cfgScale?: number;
          negativePrompt?: string;
          seed?: number;
          scriptArgs?: unknown;
        };
      };

      const rawEndpoint = (
        body.videoEndpointUrl?.trim() ||
        process.env.VIDEO_ENDPOINT_URL?.trim() ||
        body.imageConfig?.endpointUrl?.trim() ||
        getRegisteredKaggleUrl('sd') ||
        ''
      ).trim();

      if (!rawEndpoint) {
        res.status(400).json({
          ok: false,
          error:
            'No hay endpoint de video configurado. Cargá la URL de Automatic1111 + AnimateDiff en Configuración → Medios, o registrá el servicio Kaggle "sd" con POST /api/kaggle/register.',
        });
        return;
      }

      const char = (body.character || {}) as CharacterCard;
      const scene = migrateSceneState(body.sceneState, char);
      const allowedTriggers = new Set<PhotoTriggerKind>([
        'explicit',
        'new_place',
        'milestone',
        'random',
      ]);
      const trigger: PhotoTriggerKind =
        body.trigger && allowedTriggers.has(body.trigger) ? body.trigger : 'explicit';

      const built = buildCharacterPhotoPrompt({
        character: {
          ...char,
          name: char.name?.trim() || 'Personaje',
        } as CharacterCard,
        sceneState: scene,
        trigger,
      });

      const basePrompt = (body.prompt || built.prompt || '').trim();
      if (!basePrompt) {
        res.status(400).json({
          ok: false,
          error: 'Falta el prompt o el personaje para generar el video.',
        });
        return;
      }
      const prompt = `${basePrompt}, subtle natural motion, cinematic, loop`;
      const negativePrompt = (
        body.video?.negativePrompt ||
        body.imageConfig?.negativePrompt ||
        'static frame, jitter, flicker, extra fingers, deformed hands, watermark, text'
      ).trim();

      const safeWidth = Math.min(1024, Math.max(256, Number(body.video?.width) || 576));
      const safeHeight = Math.min(1536, Math.max(256, Number(body.video?.height) || 1024));
      const safeFrames = Math.min(64, Math.max(8, Number(body.video?.frames) || 16));
      const safeFps = Math.min(24, Math.max(4, Number(body.video?.fps) || 8));
      const safeSteps = Math.min(50, Math.max(4, Number(body.video?.steps) || 20));
      const safeCfg = Math.min(20, Math.max(1, Number(body.video?.cfgScale) || 6));
      const safeSeed = Number.isFinite(Number(body.video?.seed))
        ? Number(body.video?.seed)
        : built.seed;
      const scriptArgs = Array.isArray(body.video?.scriptArgs)
        ? body.video!.scriptArgs.slice(0, 24)
        : [true, '', safeFrames, safeFps];

      const validated = await validateExternalUrl(
        normalizeHttpUrl(rawEndpoint),
        process.env.VIDEO_ENDPOINT_URL?.trim()
      );
      const isTunnel = isTunnelHost(validated.hostname);
      const root = validated
        .toString()
        .replace(/\/+$/, '')
        .replace(/\/sdapi\/v1\/(txt2img|img2img)$/i, '');

      const initImage =
        typeof body.initImageBase64 === 'string'
          ? body.initImageBase64.replace(/^data:[^;]+;base64,/, '')
          : '';
      const useImg2Img = initImage.length > 100;
      if (initImage.length > 2_500_000) {
        res.status(413).json({
          ok: false,
          error: 'La imagen inicial supera el límite de 2 MB permitido para img2img.',
        });
        return;
      }
      const targetUrl = `${root}/sdapi/v1/${useImg2Img ? 'img2img' : 'txt2img'}`;

      const payload: Record<string, unknown> = {
        prompt,
        negative_prompt: negativePrompt,
        width: safeWidth,
        height: safeHeight,
        steps: safeSteps,
        cfg_scale: safeCfg,
        sampler_name: (body.imageConfig?.samplerName || 'DPM++ 2M Karras').trim(),
        seed: safeSeed,
        script_name: 'animatediff',
        script_args: scriptArgs,
        ...(useImg2Img
          ? {
              init_images: [initImage],
              denoising_strength: 0.55,
            }
          : {}),
      };

      let sdRes: globalThis.Response;
      try {
        sdRes = await fetch(targetUrl, {
          method: 'POST',
          headers: buildTunnelHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(180000),
        });
      } catch (fetchErr) {
        const msg = fetchErr instanceof Error ? fetchErr.message : String(fetchErr);
        if (/TimeoutError|AbortError|timed out/i.test(msg)) {
          res.status(504).json({
            ok: false,
            error:
              'La generación de video superó los 180 segundos. Bajá frames/steps o reintentá cuando el modelo esté cargado.',
          });
          return;
        }
        if (isTunnel && /ENOTFOUND|EAI_AGAIN|fetch failed/i.test(msg)) {
          res.status(502).json({
            ok: false,
            error: `El túnel de video (${validated.hostname}) expiró o se cerró. Actualizá la URL o volvé a registrar el servicio Kaggle.`,
          });
          return;
        }
        throw fetchErr;
      }

      if (sdRes.status === 502 && isTunnel) {
        res.status(502).json({
          ok: false,
          error:
            'El túnel Cloudflare devolvió 502: Automatic1111 con AnimateDiff todavía está iniciando o no escucha con --api.',
        });
        return;
      }
      if (sdRes.status === 530 && isTunnel) {
        res.status(502).json({
          ok: false,
          error:
            'El túnel de Google Colab / Cloudflare expiró (HTTP 530). Generá una URL nueva y registrala.',
        });
        return;
      }
      if (!sdRes.ok) {
        const detail = await sdRes.text().catch(() => '');
        res.status(502).json({
          ok: false,
          error: `Automatic1111 devolvió HTTP ${sdRes.status}${detail ? `: ${detail.slice(0, 180)}` : '.'}`,
        });
        return;
      }

      const declaredLength = Number(sdRes.headers.get('content-length') || 0);
      if (declaredLength > 48_000_000) {
        res.status(502).json({
          ok: false,
          error: 'La respuesta de video supera el límite de 48 MB del panel.',
        });
        return;
      }

      const sdData = (await sdRes.json()) as {
        images?: string[];
        video?: string;
        gif?: string;
        info?: string;
      };
      const rawMedia = sdData.video || sdData.gif || sdData.images?.[0] || '';
      if (!rawMedia) {
        res.status(502).json({
          ok: false,
          error: 'AnimateDiff no devolvió ningún archivo de video.',
        });
        return;
      }

      const dataUrlMatch = rawMedia.match(/^data:([^;]+);base64,(.*)$/s);
      const mime = (dataUrlMatch?.[1] || '').toLowerCase();
      const base64 = (dataUrlMatch?.[2] || rawMedia).replace(/\s+/g, '');
      const videoBuffer = Buffer.from(base64, 'base64');
      if (!videoBuffer.length || videoBuffer.length > 48_000_000) {
        res.status(502).json({
          ok: false,
          error: 'El video recibido está vacío o supera el límite de 48 MB.',
        });
        return;
      }

      let ext = '.mp4';
      if (mime.includes('gif')) ext = '.gif';
      else if (mime.includes('webm')) ext = '.webm';
      else if (mime.includes('webp')) ext = '.webp';
      else if (mime.includes('png')) ext = '.png';
      else if (mime.includes('jpeg') || mime.includes('jpg')) ext = '.jpg';
      else if (mime.startsWith('video/')) ext = '.mp4';

      if (ext === '.png' || ext === '.jpg') {
        res.status(502).json({
          ok: false,
          error:
            'AnimateDiff devolvió una imagen fija en lugar de un video. Verificá el formato de salida del notebook (mp4/gif/webp) y el modelo AnimateDiff.',
        });
        return;
      }

      ensureDataDirs();
      const mediaId = `video_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
      const filename = `${mediaId}${ext}`;
      const fullPath = path.resolve(VIDEOS_DIR, filename);
      if (!fullPath.startsWith(VIDEOS_DIR + path.sep)) {
        throw new Error('Ruta de archivo de video inválida.');
      }
      fs.writeFileSync(fullPath, videoBuffer);

      res.json({
        ok: true,
        engineUsed: useImg2Img ? 'automatic1111-img2img-animatediff' : 'automatic1111-txt2img-animatediff',
        video: {
          media_id: mediaId,
          url: `/api/videos/file/${encodeURIComponent(filename)}`,
          caption: built.caption || '',
          tags: built.tags,
          trigger,
          seed: safeSeed,
          mime: ext === '.gif' ? 'image/gif' : ext === '.webm' ? 'video/webm' : 'video/mp4',
        },
      });
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'No se pudo generar el video.';
      res.status(502).json({ ok: false, error: msg });
    }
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

  const cardToCharacter = (
    data: CardRecord,
    avatarUrl: string,
    worldId: string
  ): CharacterCard => {
    const name = cardStr(data.name) || cardStr(data.char_name) || 'Personaje importado';
    const mesExample =
      cardStr(data.mes_example) ||
      cardStr(data.example_dialogue) ||
      cardStr(data.exampleDialogs);
    const creatorNotes = cardStr(data.creator_notes);
    const postHistory = cardStr(data.post_history_instructions);
    return {
      id: `char-${Date.now().toString(36)}`,
      name,
      tagline:
        (cardStr(data.tagline) || creatorNotes).slice(0, 72) || 'Personaje importado',
      avatar: avatarUrl || cardStr(data.avatar),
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
      worldId,
      voiceWavFile: '',
      voiceId: process.env.DEFAULT_VOICE?.trim() || 'camila-ar',
      voiceSpeed: 1,
      voiceExaggeration: 0.5,
      voiceCfgWeight: 0.5,
    };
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
          res.status(400).json({ error: message });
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
          res.status(400).json({ error: 'Falta el archivo de la tarjeta (campo "file").' });
          return;
        }
        const isPng =
          file.buffer.readUInt32BE(0) === 0x89504e47;
        let data: CardRecord | null = null;
        let avatarUrl = '';

        if (isPng) {
          const rawChunk =
            pngTextChunk(file.buffer, ['ccv3']) ||
            pngTextChunk(file.buffer, ['chara']);
          if (!rawChunk) {
            res.status(400).json({
              error: 'El PNG no tiene metadatos de personaje (chunk chara/ccv3).',
            });
            return;
          }
          data = parseCardPayload(rawChunk);
          if (!data) {
            res.status(400).json({ error: 'Los metadatos del PNG no son una tarjeta válida.' });
            return;
          }
          const filename = sanitizeAvatarFilename(`${cardStr(data.name) || 'tarjeta'}.png`);
          fs.writeFileSync(path.join(AVATARS_DIR, filename), file.buffer);
          avatarUrl = `/api/avatars/file/${encodeURIComponent(filename)}`;
        } else {
          const text = file.buffer.toString('utf-8');
          data = parseCardPayload(text);
          if (!data) {
            res.status(400).json({
              error: 'El archivo no es un JSON de personaje válido (ni .png con metadatos).',
            });
            return;
          }
          const avatarField = cardStr(data.avatar);
          if (avatarField.startsWith('data:image/')) {
            const b64 = avatarField.split(',', 2)[1] || '';
            const blob = Buffer.from(b64, 'base64');
            if (blob.length > 50) {
              const filename = sanitizeAvatarFilename(`${cardStr(data.name) || 'tarjeta'}.png`);
              fs.writeFileSync(path.join(AVATARS_DIR, filename), blob);
              avatarUrl = `/api/avatars/file/${encodeURIComponent(filename)}`;
            }
          }
        }

        const { workspaceFile } = getScopedFiles(
          res.locals.telegramUserId as number | undefined
        );
        const { root, body } = readWorkspaceDoc(workspaceFile);
        const mundos = Array.isArray(body.mundos) ? (body.mundos as CardRecord[]) : [];
        const firstWorldId = cardStr(mundos[0]?.id);
        const character = cardToCharacter(data, avatarUrl, firstWorldId);
        const personajes = Array.isArray(body.personajes)
          ? (body.personajes as CardRecord[])
          : [];
        const nextPersonajes: CardRecord[] = [
          ...personajes,
          character as unknown as CardRecord,
        ];
        const nextBody: CardRecord = {
          version: typeof body.version === 'number' ? body.version : 1,
          usuario: body.usuario,
          mundos,
          personajes: nextPersonajes,
          chats:
            body.chats && typeof body.chats === 'object' ? body.chats : {},
          personajeActivoId: character.id,
        };
        saveWorkspaceDoc(workspaceFile, root, nextBody);

        res.json({
          ok: true,
          character,
          total: nextPersonajes.length,
          source: isPng ? 'png' : 'json',
        });
      } catch (err) {
        res.status(500).json({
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
          post_history_instructions: char.authorNote || '',
          system_prompt: char.systemPrompt || '',
          avatar: 'none',
          tags: [],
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
      voices: GEMINI_TTS_VOICES,
      wavVoices: listWavVoices(),
      prebuiltVoices: ['Kore', 'Zephyr', 'Puck', 'Charon', 'Fenrir'],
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
          ? `El túnel de Google Colab / Cloudflare (${rawHost}) ya expiró o está apagado (no resuelve DNS). Generá una nueva URL en Colab o usá Gemini Integrado.`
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
            'El túnel de Google Colab / Cloudflare está desconectado o expiró (HTTP 530 / error 1033). Generá una nueva URL en Colab/VPS o usá Gemini Integrado.',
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
    const hasGeminiKey = Boolean(getGeminiClient());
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

    const recommendedChatProvider: 'gemini' | 'custom' =
      ollamaReachable && installedOllamaModels.length > 0
        ? 'custom'
        : hasOpenRouterKey && safeIsOpenRouterUrl(customChatUrl)
          ? 'custom'
          : hasGeminiKey
            ? 'gemini'
            : 'custom';

    const recommendedChatModel =
      recommendedChatProvider === 'gemini'
        ? 'gemini-4-hydrogen'
        : installedOllamaModels[0] ||
          (hasOpenRouterKey ? DEFAULT_OPENROUTER_MODEL : studioConfig.active_model || 'qwen-uncensored');

    res.json({
      hasGeminiKey,
      hasGeminiTtsKey: Boolean(getGeminiTtsClient()),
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
      provider: 'gemini' | 'custom';
      baseUrl: string;
      providerLabel: 'Ollama' | 'OpenRouter' | 'Gemini' | 'Custom';
      model: string;
      ok: boolean;
      status: number;
      latencyMs: number;
      error?: string;
      sample?: string;
    }

    const working: ProbeResult[] = [];
    const failed: ProbeResult[] = [];

    const probeGemini = async (): Promise<void> => {
      const ai = getGeminiClient();
      if (!ai) {
        failed.push({
          provider: 'gemini',
          baseUrl: 'gemini',
          providerLabel: 'Gemini',
          model: 'gemini-4-hydrogen',
          ok: false,
          status: 400,
          latencyMs: 0,
          error: 'GEMINI_API_KEY no configurada en el servidor.',
        });
        return;
      }
      for (const candidate of [
        'gemini-3.1-flash-lite',
        'gemini-4-hydrogen',
        'gemini-3.5-flash-lite',
      ]) {
        const started = Date.now();
        try {
          const resp = await ai.models.generateContent({
            model: candidate,
            contents: [{ role: 'user', parts: [{ text: 'Responde solo: OK' }] }],
            config: {
              abortSignal: AbortSignal.timeout(10000),
            },
          });
          const sample = (resp.text || '').trim();
          const latencyMs = Date.now() - started;
          if (sample) {
            working.push({
              provider: 'gemini',
              baseUrl: 'gemini',
              providerLabel: 'Gemini',
              model: candidate,
              ok: true,
              status: 200,
              latencyMs,
              sample: sample.slice(0, 80),
            });
            return;
          }
        } catch (err) {
          failed.push({
            provider: 'gemini',
            baseUrl: 'gemini',
            providerLabel: 'Gemini',
            model: candidate,
            ok: false,
            status: 500,
            latencyMs: Date.now() - started,
            error: err instanceof Error ? err.message.slice(0, 140) : 'Error Gemini',
          });
        }
      }
    };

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
      if (working.length === 0 && getGeminiClient()) {
        await probeGemini();
      }
    } else {
      if (primaryUrl) {
        await probeOllamaOrCustom(primaryUrl);
      }
      if (working.length === 0 && (getOpenRouterApiKey() || process.env.CUSTOM_CHAT_API_KEY?.trim())) {
        await probeOpenRouter();
      }
      if (working.length === 0 && getGeminiClient()) {
        await probeGemini();
      }
    }

    // Even if custom failed/worked, always offer Gemini if configured and not probed yet when nothing worked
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

    const wantsGemini =
      body.provider === 'gemini' ||
      body.customBaseUrl?.trim().toLowerCase() === 'gemini' ||
      (body.provider !== 'custom' && (body.model || '').trim().startsWith('gemini-'));

    if (wantsGemini) {
      const systemInstruction = buildSystemInstruction(body, false);
      const postHistoryNote = buildPostHistoryNote(body, false);
      const continueMode = Boolean(body.continueMode);
      await handleGeminiChat(
        res,
        body.model?.trim() || 'gemini-4-hydrogen',
        systemInstruction,
        messages,
        continueMode,
        postHistoryNote,
        typeof body.temperature === 'number' ? body.temperature : 0.85
      );
      return;
    }

    const baseStr = (body.customBaseUrl || '').trim();
    const isSmallLocalLlm =
      !safeIsOpenRouterUrl(baseStr) &&
      /1b|1\.5b|2b|3b|tiny|mini|llama3\.2/i.test(body.model || '');

    const systemInstruction = buildSystemInstruction(body, isSmallLocalLlm);
    const postHistoryNote = buildPostHistoryNote(body, isSmallLocalLlm);
    const continueMode = Boolean(body.continueMode);

    await handleCustomChat(
      res,
      body,
      systemInstruction,
      messages,
      continueMode,
      postHistoryNote,
      resolveReqOrigin(req)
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

    const systemInstruction = buildSystemInstruction(body, false);
    const postHistoryNote = buildPostHistoryNote(body, false);
    const continueMode = Boolean(body.continueMode);

    await handleCustomChat(
      res,
      body,
      systemInstruction,
      messages,
      continueMode,
      postHistoryNote,
      resolveReqOrigin(req)
    );
  });

  const handleTtsProxy = async (req: Request, res: Response): Promise<void> => {
    applyBridgeCors(req, res);
    if (req.path.startsWith('/v1/') && !verifyBridgeAuth(req, res)) {
      return;
    }

    const body = (req.body || {}) as {
      engineMode?: 'chatterbox' | 'elevenlabs' | 'gemini' | 'custom';
      endpointUrl?: string;
      fallbackToGemini?: boolean;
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
    const fallbackToGemini = body.fallbackToGemini === true; // Gemini desactivado por configuracion
    const configuredChatterbox = getConfiguredChatterboxUrl();
    const rawEndpoint = body.endpointUrl?.trim() || configuredChatterbox;

    let engineMode = body.engineMode || getDefaultTtsEngine();
    if (!body.engineMode) {
      const lowerEndpoint = rawEndpoint.toLowerCase();
      if (lowerEndpoint === 'elevenlabs') {
        engineMode = 'elevenlabs';
      } else if (lowerEndpoint === 'gemini' || lowerEndpoint === 'native') {
        engineMode = 'gemini';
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

        if (fallbackToGemini && getGeminiTtsClient()) {
          try {
            const { audioBuffer, modelUsed } = await synthesizeGeminiSpeech({
              text,
              voice,
            });
            const safeWarning = `ElevenLabs no disponible (${msg}) - usando voz integrada Gemini.`
              .replace(/[^\x20-\x7E]/g, ' ')
              .slice(0, 220);
            res.setHeader('Content-Type', 'audio/wav');
            res.setHeader('X-TTS-Engine', modelUsed);
            res.setHeader('X-TTS-Fallback', 'elevenlabs->gemini');
            res.setHeader('X-TTS-Warning', safeWarning);
            res.setHeader('X-TTS-Latency-Ms', String(Date.now() - startMs));
            res.send(audioBuffer);
            return;
          } catch (fallbackErr) {
            console.error('[TTS Error][ElevenLabs->Gemini Fallback]', fallbackErr);
          }
        }

        res.status(502).json({ error: msg });
      }
      return;
    }

    if (engineMode === 'gemini') {
      try {
        const { audioBuffer, modelUsed } = await synthesizeGeminiSpeech({
          text,
          voice,
          model: body.model,
        });
        res.setHeader('Content-Type', 'audio/wav');
        res.setHeader('X-TTS-Engine', modelUsed);
        res.setHeader('X-TTS-Latency-Ms', String(Date.now() - startMs));
        res.send(audioBuffer);
      } catch (err) {
        console.error('[TTS Error][Gemini]', err);
        res.status(500).json({
          error: err instanceof Error ? err.message : String(err),
        });
      }
      return;
    }

    // Chatterbox / Custom HTTP TTS with optional .wav cloning
    if (!rawEndpoint) {
      if (fallbackToGemini && getGeminiTtsClient()) {
        try {
          const { audioBuffer, modelUsed } = await synthesizeGeminiSpeech({
            text,
            voice,
          });
          res.setHeader('Content-Type', 'audio/wav');
          res.setHeader('X-TTS-Engine', modelUsed);
          res.setHeader('X-TTS-Fallback', 'chatterbox->gemini');
          res.setHeader(
            'X-TTS-Warning',
            'CHATTERBOX_URL no configurada - usando voz integrada de Gemini.'
          );
          res.setHeader('X-TTS-Latency-Ms', String(Date.now() - startMs));
          res.send(audioBuffer);
          return;
        } catch (err) {
          console.error('[TTS Error][Fallback Gemini]', err);
        }
      }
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

      if (fallbackToGemini && getGeminiTtsClient()) {
        try {
          const { audioBuffer, modelUsed } = await synthesizeGeminiSpeech({
            text,
            voice,
          });
          const safeWarning = `Chatterbox no disponible (${msg}) - usando voz integrada Gemini.`
            .replace(/[^\x20-\x7E]/g, ' ')
            .slice(0, 220);
          res.setHeader('Content-Type', 'audio/wav');
          res.setHeader('X-TTS-Engine', modelUsed);
          res.setHeader('X-TTS-Fallback', 'chatterbox->gemini');
          res.setHeader('X-TTS-Warning', safeWarning);
          res.setHeader('X-TTS-Latency-Ms', String(Date.now() - startMs));
          res.send(audioBuffer);
          return;
        } catch (fallbackErr) {
          console.error('[TTS Error][Chatterbox->Gemini Fallback]', fallbackErr);
        }
      }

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
    res.json({
      object: 'list',
      data: [
        { id: 'gemini-4-hydrogen', object: 'model', owned_by: 'google' },
        { id: 'gemini-3.1-flash-lite', object: 'model', owned_by: 'google' },
        ...(process.env.CUSTOM_CHAT_MODEL?.trim()
          ? [
              {
                id: process.env.CUSTOM_CHAT_MODEL.trim(),
                object: 'model',
                owned_by: 'custom',
              },
            ]
          : []),
      ],
    });
  });

  app.post('/v1/chat/completions', async (req: Request, res: Response) => {
    applyBridgeCors(req, res);
    if (!verifyBridgeAuth(req, res)) return;

    const body = (req.body || {}) as {
      model?: string;
      stream?: boolean;
      messages?: Array<{ role?: string; content?: string }>;
    };

    const rawMessages = Array.isArray(body.messages) ? body.messages : [];
    const systemParts: string[] = [];
    const chatTurns: Array<{ role: 'user' | 'assistant'; content: string }> = [];

    for (const m of rawMessages) {
      if (!m || typeof m.content !== 'string' || !m.content.trim()) continue;
      if (m.role === 'system') {
        systemParts.push(m.content.trim());
      } else if (m.role === 'assistant' || m.role === 'user') {
        chatTurns.push({ role: m.role, content: m.content });
      }
    }

    const ai = getGeminiClient();
    if (!ai) {
      res.status(503).json({
        error: { message: 'GEMINI_API_KEY is not configured on the server.' },
      });
      return;
    }

    const allowedModels = new Set(['gemini-4-hydrogen', 'gemini-3.1-flash-lite']);
    const selectedModel =
      body.model && allowedModels.has(body.model)
        ? body.model
        : 'gemini-4-hydrogen';

    const contents = chatTurns.map((m) => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: m.content }],
    }));

    if (contents.length === 0) {
      contents.push({ role: 'user', parts: [{ text: 'Hola' }] });
    }

    const systemInstruction = systemParts.join('\n\n') || undefined;

    if (body.stream) {
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      const id = `chatcmpl-${Date.now().toString(36)}`;
      try {
        const stream = await ai.models.generateContentStream({
          model: selectedModel,
          contents,
          config: systemInstruction ? { systemInstruction } : undefined,
        });
        for await (const chunk of stream) {
          if (chunk.text) {
            res.write(
              `data: ${JSON.stringify({
                id,
                object: 'chat.completion.chunk',
                created: Math.floor(Date.now() / 1000),
                model: selectedModel,
                choices: [{ index: 0, delta: { content: chunk.text }, finish_reason: null }],
              })}\n\n`
            );
          }
        }
        res.write(
          `data: ${JSON.stringify({
            id,
            object: 'chat.completion.chunk',
            created: Math.floor(Date.now() / 1000),
            model: selectedModel,
            choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
          })}\n\n`
        );
        res.write('data: [DONE]\n\n');
        res.end();
      } catch (err) {
        res.write(
          `data: ${JSON.stringify({
            error: {
              message:
                err instanceof Error ? err.message : 'Chat completion failed.',
            },
          })}\n\n`
        );
        res.end();
      }
      return;
    }

    try {
      const response = await ai.models.generateContent({
        model: selectedModel,
        contents,
        config: systemInstruction ? { systemInstruction } : undefined,
      });
      res.json({
        id: `chatcmpl-${Date.now().toString(36)}`,
        object: 'chat.completion',
        created: Math.floor(Date.now() / 1000),
        model: selectedModel,
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: response.text || '' },
            finish_reason: 'stop',
          },
        ],
      });
    } catch (err) {
      res.status(500).json({
        error: {
          message:
            err instanceof Error ? err.message : 'Chat completion failed.',
        },
      });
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
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      if (fs.existsSync(indexHtml)) {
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
