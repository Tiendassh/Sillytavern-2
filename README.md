# SillyTavern Voz — Ollama & Configuración Avanzada

Panel de roleplay en español conectado directamente a **Ollama local** (`http://127.0.0.1:11434`) y síntesis de voz (Chatterbox / ElevenLabs / Web Speech).

## Variables de entorno de Ollama (CORS y red)

El backend de esta aplicación actúa como proxy hacia Ollama (`http://127.0.0.1:11434`), pero si además querés que Ollama acepte peticiones directas desde el navegador, túneles (Cloudflare/ngrok) o la Mini App de Telegram, configurá estas variables de entorno antes de iniciar Ollama:

| Variable | Valor recomendado | Descripción |
| :--- | :--- | :--- |
| `OLLAMA_ORIGINS` | `*` (o tu dominio exacto, ej. `https://tu-tunel.trycloudflare.com,http://localhost:3000`) | Habilita cabeceras CORS en Ollama para evitar errores `403 Forbidden` / bloqueos del navegador. |
| `OLLAMA_HOST` | `127.0.0.1:11434` (o `0.0.0.0:11434` en LAN/Docker) | Dirección y puerto donde escucha el demonio de Ollama. |
| `OLLAMA_NUM_PARALLEL` | `1` | Recomendado en servidores con poca RAM (2–4 GB) para evitar OOM al procesar prompts largos. |
| `OLLAMA_MAX_LOADED_MODELS` | `1` | Mantiene solo 1 modelo cargado en memoria a la vez. |

### Configurar en Linux (systemd)

```bash
sudo systemctl edit ollama.service
```

Agregá dentro de `[Service]`:

```ini
[Service]
Environment="OLLAMA_ORIGINS=*"
Environment="OLLAMA_HOST=127.0.0.1:11434"
Environment="OLLAMA_MAX_LOADED_MODELS=1"
Environment="OLLAMA_NUM_PARALLEL=1"
```

Luego recargá y reiniciá el servicio:

```bash
sudo systemctl daemon-reload
sudo systemctl restart ollama
```

### Perfil listo para 2 GB de RAM

El repo incluye `scripts/ollama-2gb.conf` (drop-in de systemd) con:

```bash
sudo mkdir -p /etc/systemd/system/ollama.service.d
sudo cp scripts/ollama-2gb.conf /etc/systemd/system/ollama.service.d/10-2gb.conf
sudo systemctl daemon-reload && sudo systemctl restart ollama
```

Valores: `OLLAMA_MAX_LOADED_MODELS=1`, `OLLAMA_NUM_PARALLEL=1`,
`OLLAMA_KEEP_ALIVE=5m`, `OLLAMA_FLASH_ATTENTION=1`, `OLLAMA_CTX_SIZE=2048`.

### Límites del panel para 2 GB

| Ajuste | Valor por defecto | Motivo |
| :--- | :--- | :--- |
| `contextDepth` | 12 mensajes | Menos KV cache por turno. |
| `num_ctx` | 2048 tokens | Techo seguro para 2 GB según `getRamCompatibilityWarnings`. |
| `maxTokens` | 260 tokens | Respuestas cortas, menor latencia y menos RAM. |
| `temperature` / `top_p` | 0.75 / 0.9 | Creatividad sin disparar divagues. |
| `repeat_penalty` | 1.15 (mínimo en modelos 1B-3B) | Corta el bucle de palabras repetidas. |
| `repeat_last_n` | 256 tokens | Ventana de penalización acotada. |
| Límite de body | 2 MB | Evita picos de memoria al guardar settings. |

Modelos sugeridos: `llama3.2:1b`, `llama1b-abliterated`,
`qwen15-abliterated`, `llama3.2:3b`. Evitá 7B o superiores en esta VPS.

### Variables de entorno opcionales del panel

```env
OLLAMA_BASE_URL=http://127.0.0.1:11434
OLLAMA_MODEL=qwen-uncensored
PORT=3000
```

## Endpoints nuevos del backend

- `GET /api/models` — Consulta `GET /api/tags` en Ollama y devuelve nombre, tamaño en GB, cuantización y cantidad de parámetros.
- `POST /api/models/pull` — Proxy SSE hacia `POST /api/pull` con progreso por capa, bytes, porcentaje y soporte de cancelación al abortar.
- `POST /api/models/delete` (y `DELETE /api/models/delete`) — Proxy hacia `DELETE /api/delete` para eliminar un modelo local.
- `GET /api/config` / `PUT /api/config` — Lee y persiste en disco (`data/ollama-config.json`) el esquema versionado (`version: 1`, `active_model`, `ram_budget_gb`, `models`, `prompts`, `presets`, `prompt_presets`) con validación de tipos/rangos y migración automática.
