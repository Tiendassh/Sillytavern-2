# Medios por OpenRouter en SillyTavern 2

Fecha de la prueba: 2026-12-13 (VPS tienda-com, clave real del `.env`).
Todo lo de abajo está verificado contra la cuenta real salvo lo marcado como
"no verificable por saldo".

## Estado de la cuenta (importante)

- `GET /api/v1/key` → `is_free_tier: true`, `usage: 0.00132`.
- `GET /api/v1/credits` → `total_credits: 0`, `total_usage: 0.0104`.
- Cualquier pedido a un modelo con salida `image` o `video` responde **HTTP 402**
  con `"This request requires at least $1.00 in balance for image or video output"`
  (en `/api/v1/images`, `/api/v1/videos` y `/api/v1/chat/completions`).
- Salida de audio (p. ej. `google/lyria-3-clip-preview`, precio 0) sí funciona:
  200 en 8,6 s, `usage.completion_tokens_details.audio_tokens: 4`.
- **Conclusión:** la clave es válida y los modelos existen, pero generar una
  imagen o un video reales exige cargar ≥ US$ 1 en
  https://openrouter.ai/settings/credits. Hasta entonces el panel devuelve un
  error legible (`code: "SIN_SALDO"`), no un 502 mudo.

## Imagen

La forma correcta **no** es `/api/v1/chat/completions` sino el endpoint dedicado
de imágenes:

```
POST https://openrouter.ai/api/v1/images
Authorization: Bearer $OPENROUTER_API_KEY
Content-Type: application/json

{
  "model": "google/gemini-3.1-flash-image",
  "prompt": "cinematic photo, ... , retrato de una mujer adulta en un cafe",
  "aspect_ratio": "3:4",
  "n": 1,
  "input_references": [
    { "type": "image_url", "image_url": { "url": "data:image/png;base64,..." } }
  ]
}
```

Respuesta (síncrona, base64 embebido — sin URL remota):

```json
{
  "created": 1748372400,
  "data": [{ "b64_json": "<base64>", "media_type": "image/png" }],
  "usage": { "prompt_tokens": 0, "completion_tokens": 4175, "total_tokens": 4175, "cost": 0.04 }
}
```

- `aspect_ratio` admitidos por `google/gemini-3.1-flash-image`: 1:1, 1:4, 1:8,
  2:3, 3:2, 3:4, 4:1, 4:3, 4:5, 5:4, 8:1, 9:16, 16:9, 21:9. `resolution`:
  512 / 1K / 2K / 4K. `n` máximo 1. `input_references` hasta 14 (imagen→imagen).
- Precio del modelo: entrada US$ 0,5/M tok, imagen de salida US$ 0,06 por imagen
  (≈ US$ 0,06 por foto de 1K).
- No hay parámetro de *negative prompt*: el negativo del panel legacy se ignora
  en este camino.

Verificación hecha: el pedido llega validado hasta el control de saldo (400 de
validación cuando el payload estaba mal, 402 cuando el payload era correcto y
faltaba saldo). La forma de respuesta es la documentada por OpenRouter y está
cubierta además por un extractor tolerante en `server.ts`
(`extractOpenRouterImage`) que acepta `data[].b64_json`, `message.images[].image_url.url`
y `content[].image_url` por si el proveedor cambia de forma.

## Video

API **asíncrona** dedicada:

```
POST https://openrouter.ai/api/v1/videos
{ "model": "google/gemini-omni-1.2-flash", "prompt": "...",
  "duration": 5, "resolution": "720p", "aspect_ratio": "9:16",
  "frame_images": [ { "type": "image_url",
                      "image_url": { "url": "data:image/jpeg;base64,..." },
                      "frame_type": "first_frame" } ] }
```

Respuesta 202:

```json
{ "id": "abc123", "polling_url": "https://openrouter.ai/api/v1/videos/abc123", "status": "pending" }
```

Sondeo:

```
GET https://openrouter.ai/api/v1/videos/{id}
{ "id": "abc123", "status": "completed",
  "unsigned_urls": ["https://openrouter.ai/api/v1/videos/abc123/content?index=0"],
  "usage": { "cost": 0.25 } }
```

Estados: `pending` → `processing` → `completed` | `failed` | `cancelled` | `expired`.

Descarga (requiere el header de autorización):

```
GET https://openrouter.ai/api/v1/videos/{id}/content?index=0
Authorization: Bearer $OPENROUTER_API_KEY
```

Ficha real del modelo `google/gemini-omni-1.2-flash` (`/api/v1/videos/models`):

- resoluciones: 360p, 720p, 1080p, 4K
- aspect ratios: 16:9, 9:16
- duraciones: 3–15 s (enteros)
- `frame_images`: `first_frame` y `last_frame` (imagen→video)
- `generate_audio`: **siempre true** — mandar `generate_audio: false` devuelve
  `HTTP 400: generate_audio cannot be set to false for this model because it
  always generates audio.` (nos pasó y está corregido: el campo no se envía)
- precio: US$ 0,069504 por segundo con audio en 720p (≈ US$ 0,35 por clip de 5 s),
  US$ 0,023172/s en 360p, US$ 0,104256/s en 1080p, US$ 0,208512/s en 4K.

Verificación hecha: con el payload correcto el POST llega hasta el control de
saldo (402). Sin créditos no se puede completar un trabajo real, así que la
descarga y el tamaño final del MP4 quedan pendientes de la primera recarga.

## Diseño implementado en el panel

- `POST /api/image/generate` — texto→imagen e imagen→imagen. Guarda en
  `data/photos` y devuelve `{ok, photo:{url:"/api/photos/file/..."}}`. Síncrono,
  timeout 240 s. Devuelve `{code:"SIN_SALDO"}` cuando OpenRouter responde 402.
- `POST /api/video/generate` — rama OpenRouter (202 + `jobId`) y, si
  `mediaProvider: "legacy"`, deja pasar al handler Automatic1111/AnimateDiff.
- `POST /api/avatar/video` — anima el avatar del personaje (foto→video con
  `frame_images.first_frame`, 4 s, 720p, 1:1).
- `GET /api/video/jobs/:id` — estado del trabajo, con `elapsedMs` y `error`.
  Los trabajos viven en memoria 60 minutos.
- `GET /api/media/status` — clave presente, saldo, modelos y motivo del bloqueo.
- `GET /api/prompt-profiles` — sirve `data/prompt-profiles.json` tal cual, con
  caché invalidada por `mtime`.

Límites: los videos se cortan a 9 minutos de espera y 48 MB; las imágenes se
rechazan si pesan menos de 1 KB (respuesta vacía).
