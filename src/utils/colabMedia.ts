/* ---------------------------------------------------------------------------
   Cliente de la API GPU del Colab (FastAPI "Colab Media API 0.1.0").

   Único lugar del fork donde vive la URL del Colab y el contrato HTTP. El
   proveedor primario de imagen/video es esta GPU; si el Colab está caído, sin
   pipelines cargados o tarda demasiado, el llamador cae al motor local
   (sd-turbo :8021 / local-media :8022) sin romper el chat.

   Variables de entorno:
     COLAB_MEDIA_URL       URL base (default https://colab.laclaveargentina.shop)
     COLAB_MEDIA_ENABLED   "1"/"true" habilita (default: habilitado)
     COLAB_IMAGE_ENGINE    "auto" (colab->local) | "colab" | "local"
     COLAB_HEALTH_TTL_MS   TTL del caché de /health (default 60000)

   El notebook devuelve los binarios de /image y /video; igualmente se acepta
   JSON con {file|filename|url|b64_json} porque el contrato no está tipado en
   el OpenAPI del Colab (schema {} en /image y /video).
--------------------------------------------------------------------------- */

const DEFAULT_COLAB_URL = 'https://colab.laclaveargentina.shop';

export interface ColabConfig {
  enabled: boolean;
  baseUrl: string;
  imageEngine: 'auto' | 'colab' | 'local';
  healthTtlMs: number;
}

export interface ColabHealth {
  /** El servicio respondió /health (aunque no tenga modelos cargados). */
  reachable: boolean;
  ok: boolean;
  gpu: string;
  image: boolean;
  video: boolean;
  tts: boolean;
  checkedAt: number;
  latencyMs: number;
  error?: string;
}

export class ColabMediaError extends Error {
  status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = 'ColabMediaError';
    this.status = status;
  }
}

export interface ColabBinaryResult {
  buffer: Buffer;
  mime: string;
  remoteName?: string;
  latencyMs: number;
}

function envFlag(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value === '') return fallback;
  return /^(1|true|yes|on|si|sí)$/i.test(value.trim());
}

export function getColabConfig(): ColabConfig {
  const rawEngine = (process.env.COLAB_IMAGE_ENGINE || 'auto').trim().toLowerCase();
  const imageEngine =
    rawEngine === 'colab' || rawEngine === 'local' ? rawEngine : 'auto';
  const ttl = Number(process.env.COLAB_HEALTH_TTL_MS);
  return {
    enabled: envFlag(process.env.COLAB_MEDIA_ENABLED, true),
    baseUrl: (process.env.COLAB_MEDIA_URL || DEFAULT_COLAB_URL).replace(/\/+$/, ''),
    imageEngine,
    healthTtlMs: Number.isFinite(ttl) && ttl >= 5_000 ? ttl : 60_000,
  };
}

export function isColabEnabled(): boolean {
  return getColabConfig().enabled;
}

/* ------------------------------ Logging ------------------------------ */

// Un log por motivo distinto: no spamea el journal si el Colab sigue caído.
const loggedReasons = new Map<string, number>();

export function colabLogOnce(reasonKey: string, message: string): void {
  const now = Date.now();
  const last = loggedReasons.get(reasonKey);
  if (last && now - last < 10 * 60 * 1000) return;
  loggedReasons.set(reasonKey, now);
  console.log(`[colab] ${message}`);
}

export function colabResetLog(reasonKey: string): void {
  loggedReasons.delete(reasonKey);
}

/* ------------------------------- Health ------------------------------ */

let healthCache: ColabHealth | null = null;
let healthInFlight: Promise<ColabHealth> | null = null;

function offlineHealth(reason: string, latencyMs = 0): ColabHealth {
  return {
    reachable: false,
    ok: false,
    gpu: '',
    image: false,
    video: false,
    tts: false,
    checkedAt: Date.now(),
    latencyMs,
    error: reason,
  };
}

async function fetchHealth(cfg: ColabConfig): Promise<ColabHealth> {
  const startedAt = Date.now();
  try {
    const res = await fetch(`${cfg.baseUrl}/health`, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(8_000),
    });
    const latencyMs = Date.now() - startedAt;
    if (!res.ok) {
      return offlineHealth(`/health respondió HTTP ${res.status}`, latencyMs);
    }
    const json: any = await res.json().catch(() => null);
    if (!json || typeof json !== 'object') {
      return offlineHealth('/health devolvió una respuesta inválida', latencyMs);
    }
    const health: ColabHealth = {
      reachable: true,
      ok: json.ok !== false,
      gpu: typeof json.gpu === 'string' ? json.gpu : '',
      image: json.image === true,
      video: json.video === true,
      tts: json.tts === true,
      checkedAt: Date.now(),
      latencyMs,
    };
    return health;
  } catch (err) {
    const latencyMs = Date.now() - startedAt;
    const msg =
      err instanceof Error
        ? err.name === 'TimeoutError' || err.name === 'AbortError'
          ? 'el Colab no respondió /health en 8 s'
          : err.message
        : String(err);
    return offlineHealth(msg, latencyMs);
  }
}

/**
 * Estado del Colab con caché de 60 s (configurable). Nunca lanza: si falla,
 * devuelve `reachable:false` para que el llamador use el fallback local.
 */
export async function getColabHealth(force = false): Promise<ColabHealth> {
  const cfg = getColabConfig();
  if (!cfg.enabled) {
    return offlineHealth('COLAB_MEDIA_ENABLED=false');
  }
  if (!force && healthCache && Date.now() - healthCache.checkedAt < cfg.healthTtlMs) {
    return healthCache;
  }
  if (healthInFlight) return healthInFlight;
  healthInFlight = fetchHealth(cfg)
    .then((health) => {
      healthCache = health;
      if (health.reachable && health.image) colabResetLog('image-off');
      if (health.reachable && health.video) colabResetLog('video-off');
      if (!health.reachable) {
        colabLogOnce('unreachable', `Colab inaccesible (${health.error || 'sin detalle'}); uso fallback local.`);
      } else if (!health.image) {
        colabLogOnce('image-off', 'Colab accesible pero con image:false (pipeline sin cargar); uso fallback local.');
      }
      if (health.reachable && !health.video) {
        colabLogOnce('video-off', 'Colab accesible pero con video:false; el video queda deshabilitado.');
      }
      return health;
    })
    .finally(() => {
      healthInFlight = null;
    });
  return healthInFlight;
}

export function invalidateColabHealth(): void {
  healthCache = null;
}

/* --------------------------- HTTP genérico --------------------------- */

function guessMime(kind: 'image' | 'video', contentType: string, name?: string): string {
  const ct = (contentType || '').split(';')[0].trim().toLowerCase();
  if (ct.startsWith('image/') || ct.startsWith('video/')) return ct;
  const lower = (name || '').toLowerCase();
  if (kind === 'video') {
    if (lower.endsWith('.webm')) return 'video/webm';
    if (lower.endsWith('.mov')) return 'video/quicktime';
    return 'video/mp4';
  }
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  return 'image/png';
}

function fileNameFromDisposition(header: string | null): string | undefined {
  if (!header) return undefined;
  const m = /filename\*?=(?:UTF-8''|")?([^";]+)"?/i.exec(header);
  if (!m) return undefined;
  try {
    return decodeURIComponent(m[1].trim());
  } catch {
    return m[1].trim();
  }
}

function basenameOf(value: string): string {
  const clean = value.split('?')[0].split('#')[0];
  const parts = clean.split(/[\\/]/);
  return parts[parts.length - 1] || '';
}

async function bytesFromJson(
  json: any,
  cfg: ColabConfig,
  kind: 'image' | 'video',
  timeoutMs: number
): Promise<ColabBinaryResult> {
  const b64 =
    (typeof json?.b64_json === 'string' && json.b64_json) ||
    (typeof json?.image_base64 === 'string' && json.image_base64) ||
    (typeof json?.video_base64 === 'string' && json.video_base64) ||
    (typeof json?.data?.[0]?.b64_json === 'string' && json.data[0].b64_json) ||
    '';
  if (b64) {
    const clean = b64.includes(',') ? b64.slice(b64.indexOf(',') + 1) : b64;
    return {
      buffer: Buffer.from(clean, 'base64'),
      mime: guessMime(kind, '', typeof json?.file === 'string' ? json.file : undefined),
      remoteName: typeof json?.file === 'string' ? basenameOf(json.file) : undefined,
      latencyMs: 0,
    };
  }

  const candidate =
    [json?.file, json?.filename, json?.name, json?.path, json?.url, json?.data?.file, json?.data?.url]
      .find((v) => typeof v === 'string' && v.trim().length > 0) || '';
  if (!candidate) {
    throw new ColabMediaError(
      `El Colab respondió JSON sin archivo reconocible: ${JSON.stringify(json).slice(0, 200)}`
    );
  }

  let target: string;
  if (/^https?:\/\//i.test(candidate)) {
    target = candidate;
  } else if (candidate.startsWith('data:')) {
    const comma = candidate.indexOf(',');
    return {
      buffer: Buffer.from(candidate.slice(comma + 1), 'base64'),
      mime: guessMime(kind, candidate.slice(5, comma)),
      latencyMs: 0,
    };
  } else {
    const name = basenameOf(candidate);
    target = `${cfg.baseUrl}/files/${encodeURIComponent(name)}`;
  }

  const res = await fetch(target, {
    signal: AbortSignal.timeout(Math.min(timeoutMs, 120_000)),
  });
  if (!res.ok) {
    throw new ColabMediaError(
      `No se pudo descargar el ${kind} del Colab (HTTP ${res.status} en ${target}).`,
      res.status
    );
  }
  const buffer = Buffer.from(await res.arrayBuffer());
  if (buffer.length < 64) {
    throw new ColabMediaError(`El archivo descargado del Colab está vacío (${buffer.length} bytes).`);
  }
  return {
    buffer,
    mime: guessMime(kind, res.headers.get('content-type') || '', target),
    remoteName: basenameOf(target),
    latencyMs: 0,
  };
}

async function postGenerate(
  pathName: '/image' | '/video',
  kind: 'image' | 'video',
  body: Record<string, unknown>,
  timeoutMs: number
): Promise<ColabBinaryResult> {
  const cfg = getColabConfig();
  if (!cfg.enabled) throw new ColabMediaError('COLAB_MEDIA_ENABLED=false');
  const startedAt = Date.now();
  let res: globalThis.Response;
  try {
    res = await fetch(`${cfg.baseUrl}${pathName}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: '*/*' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const msg =
      err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')
        ? `el Colab no respondió ${pathName} en ${Math.round(timeoutMs / 1000)} s`
        : err instanceof Error
          ? err.message
          : String(err);
    throw new ColabMediaError(`Colab inaccesible en ${pathName}: ${msg}`);
  }

  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new ColabMediaError(
      `El Colab devolvió HTTP ${res.status} en ${pathName}${
        detail ? `: ${detail.replace(/\s+/g, ' ').slice(0, 200)}` : ''
      }`,
      res.status
    );
  }

  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  const latency = () => Date.now() - startedAt;
  if (!contentType.includes('application/json')) {
    const buffer = Buffer.from(await res.arrayBuffer());
    if (buffer.length < 64) {
      throw new ColabMediaError(`El Colab devolvió un ${kind} vacío (${buffer.length} bytes).`);
    }
    return {
      buffer,
      mime: guessMime(kind, contentType, fileNameFromDisposition(res.headers.get('content-disposition'))),
      remoteName: fileNameFromDisposition(res.headers.get('content-disposition')),
      latencyMs: latency(),
    };
  }

  const json: any = await res.json().catch(() => null);
  const parsed = await bytesFromJson(json, cfg, kind, timeoutMs);
  return { ...parsed, latencyMs: latency() };
}

/* ------------------------------- Imagen ------------------------------ */

export interface ColabImageParams {
  prompt: string;
  negativePrompt?: string;
  /** Preset +18 opcional: sus fragmentos se suman al prompt/negativo. */
  adultPreset?: { promptFragment?: string; negativeFragment?: string } | null;
  width?: number;
  height?: number;
  steps?: number;
  seed?: number;
  /** CFG / guidance scale (opcional; la API vieja lo ignora o lo rechaza y se reintenta). */
  cfg?: number;
  /** Sampler (ej. DPM++ 2M Karras). Opcional. */
  sampler?: string;
  /** Id de HuggingFace o alias del modelo. Opcional. */
  model?: string;
  /** Imagen de perfil / referencia para img2img (data URL base64 o URL). */
  image?: string;
  /** Fuerza de img2img (0-1). Recomendado 0.35-0.55 para partir del avatar. */
  strength?: number;
  timeoutMs?: number;
}

export async function colabGenerateImage(params: ColabImageParams): Promise<ColabBinaryResult> {
  const negative = [
    params.negativePrompt?.trim(),
    params.adultPreset?.negativeFragment?.trim(),
  ]
    .filter(Boolean)
    .join(', ');
  const prompt = [
    (params.prompt || '').trim(),
    params.adultPreset?.promptFragment?.trim() || '',
    negative ? `Evitar: ${negative}.` : '',
  ]
    .filter(Boolean)
    .join(' ');
  if (!prompt) throw new ColabMediaError('Prompt de imagen vacío.');
  const width = Number(params.width) || 640;
  const height = Number(params.height) || 832;
  const baseBody: Record<string, unknown> = {
    prompt,
    ...(negative ? { negativePrompt: negative } : {}),
    width,
    height,
    steps: Math.max(1, Math.min(80, Math.round(Number(params.steps) || 6))),
    seed: Number.isFinite(params.seed) ? params.seed : undefined,
    ...(params.image ? { image: params.image } : {}),
    ...(typeof params.strength === 'number' && Number.isFinite(params.strength)
      ? { strength: Math.min(0.95, Math.max(0.05, params.strength)) }
      : {}),
  };
  const optionalBody: Record<string, unknown> = {};
  if (typeof params.cfg === 'number' && Number.isFinite(params.cfg)) {
    const cfgVal = Math.min(20, Math.max(1, params.cfg));
    optionalBody.cfg = cfgVal;
    // La API de Colab actual lee guidance_scale/guidance; enviamos ambos alias.
    optionalBody.guidance_scale = cfgVal;
    optionalBody.guidance = cfgVal;
  }
  if (typeof params.sampler === 'string' && params.sampler.trim()) {
    optionalBody.sampler = params.sampler.trim();
  }
  if (typeof params.model === 'string' && params.model.trim()) {
    optionalBody.model = params.model.trim();
  }
  const timeoutMs = Number(params.timeoutMs) || 180_000;
  if (Object.keys(optionalBody).length === 0) {
    return postGenerate('/image', 'image', baseBody, timeoutMs);
  }
  try {
    return await postGenerate('/image', 'image', { ...baseBody, ...optionalBody }, timeoutMs);
  } catch (err) {
    // Compatibilidad: si la API de Colab no soporta model/cfg/sampler
    // (400/404/422/500/501), reintentamos una vez sin esos campos opcionales.
    const status = err instanceof ColabMediaError ? err.status : undefined;
    const retriable =
      status === undefined ||
      [400, 404, 422, 500, 501].includes(status) ||
      /model|sampler|cfg|guidance|unexpected|extra/i.test(String(err));
    if (!retriable) throw err;
    colabLogOnce(
      'image-optional-retry',
      `El Colab rechazó cfg/sampler/model (${err instanceof Error ? err.message : String(err)}); reintento sin campos opcionales.`
    );
    return postGenerate('/image', 'image', baseBody, timeoutMs);
  }
}

/* -------------------------------- Video ------------------------------ */

export interface ColabVideoParams {
  prompt: string;
  /** Negative prompt opcional (se envía si la API lo soporta). */
  negativePrompt?: string;
  /** Preset +18 opcional: su fragmento se suma al prompt de video. */
  adultPreset?: { promptFragment?: string; negativeFragment?: string } | null;
  frames?: number;
  fps?: number;
  width?: number;
  height?: number;
  /** Imagen de perfil / referencia para img2vid (data URL base64 o URL). */
  image?: string;
  /** Fuerza de img2vid (0-1). Recomendado 0.35-0.55. */
  strength?: number;
  timeoutMs?: number;
}

export async function colabGenerateVideo(params: ColabVideoParams): Promise<ColabBinaryResult> {
  const prompt = [
    (params.prompt || '').trim(),
    params.adultPreset?.promptFragment?.trim() || '',
    params.adultPreset?.negativeFragment?.trim()
      ? `Evitar: ${params.adultPreset.negativeFragment.trim()}.`
      : '',
  ]
    .filter(Boolean)
    .join(' ');
  if (!prompt) throw new ColabMediaError('Prompt de video vacío.');
  const videoBody: Record<string, unknown> = {
    prompt,
    frames: Math.min(49, Math.max(16, Number(params.frames) || 49)),
    fps: Math.min(24, Math.max(8, Number(params.fps) || 16)),
    width: Number(params.width) || 480,
    height: Number(params.height) || 832,
    ...(params.image ? { image: params.image } : {}),
    ...(typeof params.strength === 'number' && Number.isFinite(params.strength)
      ? { strength: Math.min(0.95, Math.max(0.05, params.strength)) }
      : {}),
  };
  const negative = (params.negativePrompt || '').trim();
  const timeoutMs = Number(params.timeoutMs) || 300_000;
  if (!negative) return postGenerate('/video', 'video', videoBody, timeoutMs);
  try {
    return await postGenerate('/video', 'video', { ...videoBody, negativePrompt: negative }, timeoutMs);
  } catch (err) {
    const status = err instanceof ColabMediaError ? err.status : undefined;
    if (status !== undefined && ![400, 404, 422, 500, 501].includes(status)) throw err;
    return postGenerate('/video', 'video', videoBody, timeoutMs);
  }
}

/* ------------------------- Estado legible ---------------------------- */

export async function describeColabForPanel(): Promise<{
  enabled: boolean;
  baseUrl: string;
  engine: string;
  health: ColabHealth;
}> {
  const cfg = getColabConfig();
  return {
    enabled: cfg.enabled,
    baseUrl: cfg.baseUrl,
    engine: cfg.imageEngine,
    health: await getColabHealth(),
  };
}
