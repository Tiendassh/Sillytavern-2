# Cami Night — chat independiente

Aplicación independiente dentro de este repositorio, desplegable desde Render usando `rootDir: cami-night`. No importa ni ejecuta el backend del panel anterior.

## Arquitectura
- UI propia, móvil primero, grafito/violeta.
- Render sirve el HTML y el proxy HTTP.
- Ollama queda en la VPS y nunca se expone directamente al navegador.
- El acceso al proxy de la VPS se autentica con `VPS_PROXY_TOKEN`.
- El avatar principal se sirve desde `public/assets/cami-identidad-principal.jpg` (pendiente de incorporar el archivo aprobado).

## Variables de entorno
- `VPS_PROXY_URL`: URL HTTPS del gateway seguro de la VPS que reenvía a Ollama.
- `VPS_PROXY_TOKEN`: secreto compartido entre Render y el gateway de la VPS.
- `OLLAMA_MODEL`: modelo disponible en la VPS.

## Estado
Primer esqueleto funcional del chat y del proxy. Persistencia Supabase, TTS Piper y autenticación de usuario quedan como siguientes integraciones; no se simulan como si estuvieran conectadas.
