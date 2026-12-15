# =============================================================================
# Celda: cargar XTTS-v2 (clonación de voz) en la GPU de Colab y enchufarlo
# a la "Colab Media API" para que /health marque tts:true y POST /tts funcione.
#
# HISTORIAL DE BUGS (y cómo quedaron resueltos)
#
#   FALLA 1 — TypeError: "The current model class (GPT2InferenceModel) is not
#   compatible with `.generate()`, as it doesn't have a language model head."
#     Causa real (verificada en el runtime, no es la obvia):
#       · coqui-tts 0.28.0 exige `transformers>=4.57`, pero el runtime tenía 4.38.2.
#       · Con 4.38.2, `PreTrainedModel.can_generate()` devuelve False cuando el
#         modelo NO sobreescribe ni `prepare_inputs_for_generation` ni `generate`
#         (heurística de esa versión). La versión nueva de Coqui ya no los
#         sobreescribe porque en transformers >= 5 dejaron de ser obligatorios.
#       · Además, con transformers >= 5 el KV-cache se pasa como `cache` y
#         `GPT2InferenceModel.forward` (de coqui 0.28) sólo mira
#         `past_key_values` → revienta con "NoneType has no attribute
#         get_seq_length".
#     Solución: exigir transformers>=4.57 (acá quedó 5.27.1) + un parche de
#     compatibilidad que copia `cache` a `past_key_values`. Con eso sintetiza.
#
#   FALLA 2 — RuntimeError: "Tried to instantiate class 'app.state'"
#     Causa: `hook_into_api()` recorría TODO sys.modules haciendo
#     getattr(mod, "app") sin filtrar. Al pasar por `torch.classes` el getattr
#     entra al proxy de torch, que intenta resolver 'app' como clase C++ y
#     explota con 'app.state'.
#     Solución: NUNCA hacer getattr sobre módulos de librerías. Las apps
#     FastAPI se descubren con gc.get_objects() + isinstance, y el resto se
#     mira sólo en el namespace del notebook, con try/except.
#
#   Extra: el original tenía `ry:` en lugar de `try:` (SyntaxError).
# =============================================================================

import os
import sys
import glob
import time
import json
import subprocess

# --- 1) Licencia/TOS de Coqui: ANTES de importar TTS -------------------------
os.environ["COQUI_TOS_AGREED"] = "1"
os.environ.setdefault("PYTHONWARNINGS", "ignore")

VOICES_DIR = "/content/voices"
os.makedirs(VOICES_DIR, exist_ok=True)

COQUI_MIN = (0, 28, 0)
TRANSFORMERS_MIN = (4, 57, 0)


def _ver_tuple(v: str) -> tuple:
    partes = []
    for chunk in str(v).replace("-", ".").split("."):
        num = ""
        for ch in chunk:
            if ch.isdigit():
                num += ch
            else:
                break
        if not num:
            break
        partes.append(int(num))
    return tuple(partes) or (0,)


def _ensure_deps() -> None:
    import importlib.metadata as md

    falta = []
    try:
        if _ver_tuple(md.version("coqui-tts")) < COQUI_MIN:
            falta.append("coqui-tts>=0.28.0")
    except Exception:
        falta.append("coqui-tts>=0.28.0")
    try:
        if _ver_tuple(md.version("transformers")) < TRANSFORMERS_MIN:
            falta.append(f"transformers>={'.'.join(map(str, TRANSFORMERS_MIN))}")
    except Exception:
        falta.append(f"transformers>={'.'.join(map(str, TRANSFORMERS_MIN))}")

    if not falta:
        print(
            f"[ok] coqui-tts {md.version('coqui-tts')} | "
            f"transformers {md.version('transformers')}"
        )
        return

    print("[..] Instalando/actualizando:", ", ".join(falta), "(1-3 min)...")
    subprocess.run(
        [sys.executable, "-m", "pip", "install", "-q", "-U", *falta],
        check=True,
    )
    print(
        f"[ok] ahora: coqui-tts {md.version('coqui-tts')} | "
        f"transformers {md.version('transformers')}"
    )
    if "TTS" in sys.modules or "transformers" in sys.modules:
        print("[!!] OJO: había módulos viejos ya importados en este kernel.")
        print("     Hacé 'Entorno de ejecución -> Reiniciar sesión' y volvé a correr esta celda.")


_ensure_deps()

import torch  # noqa: E402
from TTS.api import TTS  # noqa: E402


# --- 2) Parche de compatibilidad del KV-cache -------------------------------
def _patch_cache_compat() -> None:
    """transformers >= 5 pasa la cache como `cache`; coqui 0.28 lee
    `past_key_values`. Sin esto: NoneType has no attribute get_seq_length."""
    from transformers import GenerationMixin
    from TTS.tts.layers.xtts.gpt_inference import GPT2InferenceModel

    if getattr(GPT2InferenceModel, "_cache_patch_ok", False):
        print("[ok] parche de cache ya aplicado")
        return

    original = GPT2InferenceModel.forward

    def forward_compat(self, *args, **kwargs):
        if kwargs.get("past_key_values") is None and kwargs.get("cache") is not None:
            kwargs["past_key_values"] = kwargs.pop("cache")
        return original(self, *args, **kwargs)

    GPT2InferenceModel.forward = forward_compat
    GPT2InferenceModel._cache_patch_ok = True

    # Red de seguridad: si el transformers instalado sigue con la heurística
    # vieja de can_generate(), devolvemos True explícitamente.
    try:
        if GPT2InferenceModel.can_generate() is False:
            GPT2InferenceModel.can_generate = classmethod(lambda cls: True)
            print("[ok] can_generate() forzado a True (transformers viejo)")
    except Exception:
        pass

    print("[ok] parche de cache aplicado (cache -> past_key_values)")


_patch_cache_compat()


# --- 3) Cargar XTTS-v2 ------------------------------------------------------
DEVICE = "cuda" if torch.cuda.is_available() else "cpu"
if DEVICE == "cuda":
    print("[ok] GPU:", torch.cuda.get_device_name(0))
else:
    print("[!!] No hay GPU: XTTS va a andar muy lento en CPU")

MODEL_NAME = "tts_models/multilingual/multi-dataset/xtts_v2"

xtts = None
try:
    t0 = time.time()
    print(f"[..] Inicializando {MODEL_NAME} ...")
    xtts = TTS(MODEL_NAME).to(DEVICE)
    print(f"[ok] XTTS cargado en {time.time() - t0:.1f}s sobre {DEVICE}")
except Exception as exc:  # noqa: BLE001
    print("[!!] Error al inicializar XTTS:", repr(exc))
    if "ToS" in str(exc) or "terms" in str(exc).lower():
        print("     -> Falta aceptar el TOS: COQUI_TOS_AGREED=1 antes del import.")


# --- 4) Validación real: tiene que generar un wav ---------------------------
def _pick_reference_wav() -> str | None:
    candidatos = sorted(glob.glob(os.path.join(VOICES_DIR, "*.wav")))
    if candidatos:
        propias = [c for c in candidatos if not os.path.basename(c).startswith("_")]
        return (propias or candidatos)[0]

    try:
        import urllib.request

        muestra = os.path.join(VOICES_DIR, "_muestra.wav")
        if not os.path.exists(muestra):
            url = (
                "https://github.com/coqui-ai/TTS/raw/dev/tests/data/ljspeech/"
                "wavs/LJ001-0001.wav"
            )
            urllib.request.urlretrieve(url, muestra)
        return muestra
    except Exception as exc:  # noqa: BLE001
        print("[!!] No pude obtener un wav de referencia:", repr(exc))
        return None


ref = None
if xtts is not None:
    ref = _pick_reference_wav()
    if ref:
        salida = "/content/_test_xtts.wav"
        try:
            t0 = time.time()
            xtts.tts_to_file(
                text="Hola, esta es una prueba de clonación de voz.",
                speaker_wav=ref,
                language="es",
                file_path=salida,
            )
            kb = os.path.getsize(salida) / 1024
            print(f"[ok] Prueba de síntesis OK: {kb:.0f} KB en {time.time() - t0:.1f}s")
            print("     wav:", salida, "| referencia:", ref)
            if DEVICE == "cuda":
                print(
                    "     GPU pico:",
                    f"{torch.cuda.max_memory_allocated() / 1024**2:.0f} MB",
                )
        except Exception as exc:  # noqa: BLE001
            print("[!!] Cargó pero falló al sintetizar:", repr(exc))
            msg = repr(exc)
            if "GPT2InferenceModel" in msg:
                print("     -> Falla 1: reiniciá el entorno y volvé a correr esta celda.")
            if "get_seq_length" in msg:
                print("     -> Cache: el parche de compatibilidad no se aplicó.")
    else:
        print("[??] Sin wav de referencia: no pude validar la síntesis.")


# --- 5) Enganchar el motor al servidor de la API ----------------------------
# NO se recorre sys.modules a ciegas: hacer getattr() sobre módulos de
# librerías (sobre todo `torch.classes`) es lo que producía
# "Tried to instantiate class 'app.state'".
_MODULOS_PROHIBIDOS = (
    "torch", "transformers", "numpy", "pandas", "scipy", "TTS", "google",
    "jupyter", "ipykernel", "IPython", "asyncio", "importlib",
)


def _modulo_es_seguro(nombre: str) -> bool:
    if not nombre:
        return False
    if nombre == "__main__":
        return True
    if nombre.split(".")[0] in _MODULOS_PROHIBIDOS:
        return False
    mod = sys.modules.get(nombre)
    ruta = getattr(mod, "__file__", None) or ""
    if "site-packages" in ruta or "dist-packages" in ruta:
        return False
    return True


def hook_into_api(engine) -> list[str]:
    tocados: list[str] = []

    # a) Apps FastAPI vivas (descubrimiento por gc, sin traversal)
    apps = []
    try:
        import gc
        import fastapi

        for intento in (1, 2):
            try:
                for obj in gc.get_objects():
                    try:
                        if isinstance(obj, fastapi.FastAPI):
                            apps.append(obj)
                    except Exception:  # noqa: BLE001
                        continue
                break
            except ReferenceError:
                # algún objeto murió durante el recorrido: limpiar y reintentar
                gc.collect()
                apps = []
                continue
    except Exception as exc:  # noqa: BLE001
        print("[??] No pude escanear apps FastAPI:", repr(exc))

    for app in apps:
        for attr in ("tts", "tts_engine", "xtts"):
            try:
                setattr(app.state, attr, engine)
                tocados.append(f"app.state.{attr} (app id={id(app)})")
            except Exception:  # noqa: BLE001
                pass

    # b) Namespace del notebook
    principal = sys.modules.get("__main__")
    if principal is not None:
        try:
            items = list(vars(principal).items())
        except Exception:  # noqa: BLE001
            items = []
        for attr, valor in items:
            if isinstance(valor, dict) and "tts" in valor and "image" in valor:
                valor["tts"] = True
                tocados.append(f"__main__.{attr}['tts']=True")
        for attr in ("tts_engine", "engine_tts", "tts"):
            if attr in vars(principal):
                try:
                    setattr(principal, attr, engine)
                    tocados.append(f"__main__.{attr}")
                except Exception:  # noqa: BLE001
                    pass

    # c) Módulos propios del usuario que tengan una app
    for nombre, mod in list(sys.modules.items()):
        if mod is None or not _modulo_es_seguro(nombre) or nombre == "__main__":
            continue
        try:
            app = vars(mod).get("app")
        except Exception:  # noqa: BLE001
            continue
        if app is not None and hasattr(app, "state"):
            for attr in ("tts", "tts_engine", "xtts"):
                try:
                    setattr(app.state, attr, engine)
                    tocados.append(f"{nombre}.app.state.{attr}")
                except Exception:  # noqa: BLE001
                    pass

    return tocados


if xtts is not None:
    tocados = hook_into_api(xtts)
    if tocados:
        print("[ok] Motor enganchado al servidor:")
        for t in tocados:
            print("     -", t)
    else:
        print("[??] No encontré ninguna app FastAPI viva en este kernel.")
        print("     Corré primero la celda que hace `app = FastAPI(...)` y después esta.")
        print("     El hook tiene que ejecutarse en la MISMA sesión donde vive el server.")

    print("\nVerificación desde afuera:")
    print("  curl -s https://colab.laclaveargentina.shop/health")
    print('  # esperado: {"ok":true,...,"tts":true}')
    print("\n  curl -X POST https://colab.laclaveargentina.shop/tts \\")
    print("    -H 'Content-Type: application/json' \\")
    print("    -d '{\"text\":\"hola\",\"speaker_wav\":\"%s\",\"language\":\"es\"}' \\" % (ref or "/content/voices/karo.wav"))
    print("    --output prueba.wav -w '%{http_code} %{size_download}\\n'")
