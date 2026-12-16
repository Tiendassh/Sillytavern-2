import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookmarkPlus,
  CheckCircle2,
  Cpu,
  Download,
  FileJson,
  Image as ImageIcon,
  Loader2,
  Play,
  RotateCcw,
  Sparkles,
  Trash2,
  Upload,
  Volume2,
} from 'lucide-react';
import type {
  AutodetectChatResponse,
  CharacterCard,
  ChatMediaMode,
  ChatModelConfig,
  ImageGenConfig,
  ModelValidationResult,
  MotorPresetCollection,
  SavedChatMotorPreset,
  SavedImageMotorPreset,
  SavedTtsMotorPreset,
  MediaProviderStatus,
  PromptProfilesFile,
  ServerConfigInfo,
  TtsConfig,
} from '../types/tavern';
import {
  CAMI_POST_HISTORY_NOTE,
  CAMI_ROLEPLAY_SYSTEM_PROMPT,
  DEFAULT_IMAGE_GEN_CONFIG,
  DEFAULT_MOTOR_PRESET_COLLECTION,
  ELEVENLABS_PRESET_VOICES,
  PRESET_VOICES,
} from '../data/presets';
import { synthesizeSpeechAudio } from '../utils/tavernHelpers';
import {
  IMAGE_MODEL_PRESETS,
  SD_PARAMETER_GUIDE,
  SD_SAMPLERS,
  getSdModelPreset,
  presetConfigPatch,
} from '../data/sdPresets';
import { AdultPresetPicker } from './AdultPresetPicker';
import { AdultPresetCreator } from './AdultPresetCreator';
import {
  NSFW_PHI_PRESETS,
  NSFW_PHI_SAMPLER_TABLE,
  buildNsfwPhiText,
  getNsfwPhiPreset,
  normalizeNsfwPhiLevel,
} from '../data/nsfwPhiPresets';
import {
  DEFAULT_OPENROUTER_MODEL,
  isOpenRouterEndpoint,
  normalizeChatBaseUrl,
  OPENROUTER_API_BASE_URL,
} from '../utils/roleplayCore';
import { apiFetch } from '../utils/telegram';

interface SettingsViewProps {
  ttsConfig: TtsConfig;
  chatConfig: ChatModelConfig;
  imageConfig: ImageGenConfig;
  motorPresets?: MotorPresetCollection;
  serverInfo: ServerConfigInfo | null;
  activeCharacter: CharacterCard;
  unifiedJsonPreview: string;
  onChangeTtsConfig: (patch: Partial<TtsConfig>) => void;
  onChangeChatConfig: (patch: Partial<ChatModelConfig>) => void;
  onChangeImageConfig: (patch: Partial<ImageGenConfig>) => void;
  onChangeMotorPresets?: (next: MotorPresetCollection) => void;
  onExportUnifiedJson: () => void;
  onImportUnifiedJson: (rawJson: string) => void;
  onResetFromZero: () => Promise<void>;
  onRestoreStarterCami: () => Promise<void>;
  autodetectingModel?: boolean;
  onAutodetectModel?: (overrideBaseUrl?: string) => Promise<AutodetectChatResponse>;
  promptProfiles?: PromptProfilesFile | null;
  onSelectPromptProfile?: (profileId: string) => void;
  onSelectAdultPreset?: (presetId: string | null) => void;
  adultPresetNotice?: string | null;
  mediaStatus?: MediaProviderStatus | null;
  onRefreshMediaStatus?: () => void;
}

export function SettingsView({
  ttsConfig,
  chatConfig,
  imageConfig,
  motorPresets = DEFAULT_MOTOR_PRESET_COLLECTION,
  serverInfo,
  activeCharacter,
  unifiedJsonPreview,
  onChangeTtsConfig,
  onChangeChatConfig,
  onChangeImageConfig,
  onChangeMotorPresets,
  onExportUnifiedJson,
  onImportUnifiedJson,
  onResetFromZero,
  onRestoreStarterCami,
  autodetectingModel = false,
  onAutodetectModel,
  promptProfiles = null,
  onSelectPromptProfile,
  onSelectAdultPreset,
  adultPresetNotice = null,
  mediaStatus = null,
  onRefreshMediaStatus,
}: SettingsViewProps) {
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (window.location.hash === '#adult-preset-creator') {
      const timer = setTimeout(() => {
        document
          .getElementById('adult-preset-creator')
          ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 150);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, []);

  // Flag único del backend: si es false, las acciones de medios no se muestran
  // (se reactivan solas cuando /api/media/status vuelve a decir available=true).
  const mediaAvailable = mediaStatus?.available === true;
  const canGenerateVideo = mediaStatus?.canGenerateVideo === true;
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [jsonDraft, setJsonDraft] = useState('');
  const [bundleMsg, setBundleMsg] = useState<{ ok: boolean; text: string } | null>(
    null
  );
  const [confirmResetZero, setConfirmResetZero] = useState(false);

  const [testPhrase, setTestPhrase] = useState(
    'Hola, esta es una prueba de voz desde nuestro panel unificado.'
  );
  const [testingTts, setTestingTts] = useState(false);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    message: string;
    audioUrl?: string;
  } | null>(null);

  const [detectedModels, setDetectedModels] = useState<string[]>([]);
  const [detectingModels, setDetectingModels] = useState(false);
  const [modelDetectError, setModelDetectError] = useState<string | null>(null);
  const [modelValidation, setModelValidation] = useState<ModelValidationResult | null>(null);
  const [validatingModel, setValidatingModel] = useState(false);
  const [autodetectResult, setAutodetectResult] = useState<AutodetectChatResponse | null>(null);
  const [autodetectError, setAutodetectError] = useState<string | null>(null);
  const [showFailedProbes, setShowFailedProbes] = useState(false);
  const [testingChat, setTestingChat] = useState(false);
  const [chatTestResult, setChatTestResult] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);
  const [newChatPresetLabel, setNewChatPresetLabel] = useState('');
  const [newImagePresetLabel, setNewImagePresetLabel] = useState('');
  const [newTtsPresetLabel, setNewTtsPresetLabel] = useState('');


  const [elevenVoices, setElevenVoices] = useState<
    Array<{ voice_id: string; name: string; category: string }>
  >(ELEVENLABS_PRESET_VOICES);
  const [loadingEleven, setLoadingEleven] = useState(false);
  const [elevenError, setElevenError] = useState<string | null>(null);
  const [renderVoices, setRenderVoices] = useState<
    Array<{ id: string; name: string }>
  >([]);

  const handleLoadElevenLabsVoices = async (refresh = false) => {
    setLoadingEleven(true);
    setElevenError(null);
    try {
      const res = await apiFetch(
        `/api/elevenlabs/voices${refresh ? '?refresh=1' : ''}`
      );
      const data = (await res.json()) as {
        configured?: boolean;
        voices?: Array<{ voice_id: string; name: string; category: string }>;
        error?: string;
      };
      if (Array.isArray(data.voices)) {
        const seen = new Set(data.voices.map((v) => v.voice_id));
        const presets = ELEVENLABS_PRESET_VOICES.filter((v) => !seen.has(v.voice_id));
        setElevenVoices([...presets, ...data.voices]);
      }
      if (data.error) throw new Error(data.error);
    } catch (err) {
      setElevenError(
        err instanceof Error
          ? err.message
          : 'No se pudieron cargar las voces de ElevenLabs.'
      );
    } finally {
      setLoadingEleven(false);
    }
  };

  useEffect(() => {
    if (serverInfo?.hasElevenLabsKey || ttsConfig.engineMode === 'elevenlabs') {
      void handleLoadElevenLabsVoices(false);
    }
  }, [serverInfo?.hasElevenLabsKey, ttsConfig.engineMode]);

  useEffect(() => {
    if (ttsConfig.engineMode !== 'chatterbox') return;
    const ep = ttsConfig.endpointUrl.trim();
    const qs = ep ? `?endpointUrl=${encodeURIComponent(ep)}` : '';
    apiFetch(`/api/render/voices${qs}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { voices?: Array<{ id: string; name: string }> } | null) => {
        if (Array.isArray(data?.voices)) {
          setRenderVoices(data.voices.filter((v) => Boolean(v.id)));
        }
      })
      .catch(() => {});
  }, [ttsConfig.engineMode, ttsConfig.endpointUrl]);

  const handleValidateOllamaModel = async (
    overrideBaseUrl?: string,
    overrideModel?: string
  ): Promise<ModelValidationResult | null> => {
    const base = normalizeChatBaseUrl(
      overrideBaseUrl?.trim() ||
        chatConfig.customBaseUrl.trim() ||
        serverInfo?.defaultCustomBaseUrl ||
        'http://127.0.0.1:11434'
    );
    const targetModel = (
      overrideModel ??
      (chatConfig.customModel.trim() || serverInfo?.envCustomChatModel || '')
    ).trim();

    setValidatingModel(true);
    try {
      const res = await apiFetch('/api/chat/validate-model', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          baseUrl: base,
          model: targetModel,
        }),
      });
      const data = (await res.json().catch(() => null)) as ModelValidationResult | null;
      if (data) {
        setModelValidation(data);
        if (data.availableModels.length > 0) {
          setDetectedModels(data.availableModels);
        }
      }
      return data;
    } catch {
      return null;
    } finally {
      setValidatingModel(false);
    }
  };

  const handleDetectOllamaModels = async (overrideBaseUrl?: string) => {
    const base = normalizeChatBaseUrl(
      overrideBaseUrl?.trim() ||
        chatConfig.customBaseUrl.trim() ||
        serverInfo?.defaultCustomBaseUrl ||
        'http://127.0.0.1:11434'
    );
    setDetectingModels(true);
    setModelDetectError(null);
    try {
      const res = await apiFetch(
        `/api/chat/models?baseUrl=${encodeURIComponent(base)}`
      );
      const rawModelsText = await res.text();
      let data: {
        models?: string[];
        error?: string;
        baseUrl?: string;
      } = {};
      if (rawModelsText) {
        try {
          data = JSON.parse(rawModelsText) as typeof data;
        } catch {
          throw new Error(
            `El endpoint devolvió respuesta no JSON (HTTP ${res.status}). Verifica que Ollama o el túnel de Colab sigan activos.`
          );
        }
      }
      if (!res.ok) {
        throw new Error(data.error || 'No se pudo consultar los modelos.');
      }
      const list = Array.isArray(data.models) ? data.models : [];
      setDetectedModels(list);
      if (!isOpenRouterEndpoint(base)) {
        await handleValidateOllamaModel(base);
      }
      if (list.length === 0) {
        setModelDetectError(
          `Conexión a ${base} sin modelos devueltos. Verifica el endpoint / túnel de Colab y que Ollama esté activo.`
        );
      } else {
        const current = chatConfig.customModel.trim();
        const isOR = isOpenRouterEndpoint(base);
        const currentValidForTarget = isOR
          ? current.includes('/') && current !== 'qwen-uncensored'
          : list.some((m) => m.toLowerCase() === current.toLowerCase());

        if (!current || !currentValidForTarget) {
          const preferred =
            (isOR
              ? list.find((m) => m === DEFAULT_OPENROUTER_MODEL)
              : list.find((m) => /llama3\.2|qwen2\.5|qwen-uncensored/i.test(m))) ||
            list[0];
          onChangeChatConfig({ provider: 'custom', customModel: preferred });
        }
      }
    } catch (err) {
      setModelDetectError(
        err instanceof Error ? err.message : 'Error consultando el proveedor.'
      );
    } finally {
      setDetectingModels(false);
    }
  };

  const handleUseLocalOllama = () => {
    const localUrl = 'http://127.0.0.1:11434';
    const currentLooksRemote =
      chatConfig.customModel.includes('/') ||
      chatConfig.customModel.includes(':free') ||
      chatConfig.customModel.trim() === 'qwen-uncensored';
    onChangeChatConfig({
      provider: 'custom',
      customBaseUrl: localUrl,
      ...(currentLooksRemote ? { customModel: '' } : {}),
    });
    setChatTestResult(null);
    void handleDetectOllamaModels(localUrl);
  };

  const handleUseOpenRouterGemma = () => {
    onChangeChatConfig({
      provider: 'custom',
      customBaseUrl: OPENROUTER_API_BASE_URL,
      customModel: DEFAULT_OPENROUTER_MODEL,
      openrouterPreset: 'roly-prosa-gema',
    });
    setModelValidation(null);
    setModelDetectError(null);
    setChatTestResult(null);
  };

  const handleRunAutodetect = async (overrideBaseUrl?: string) => {
    if (!onAutodetectModel) return;
    setAutodetectError(null);
    setModelDetectError(null);
    setShowFailedProbes(false);
    try {
      const result = await onAutodetectModel(overrideBaseUrl);
      setAutodetectResult(result);
      if (result.working.length > 0) {
        setDetectedModels(result.working.map((w) => w.model));
        setChatTestResult({
          ok: true,
          message: `Autodetectado: ${result.recommended?.providerLabel} · ${result.recommended?.model} (${result.recommended?.latencyMs} ms). ${result.recommended?.sample ? `Respuesta: "${result.recommended.sample}"` : ''}`,
        });
      } else {
        setChatTestResult({
          ok: false,
          message: result.summary,
        });
      }
    } catch (err) {
      setAutodetectError(
        err instanceof Error ? err.message : 'No se pudo completar la autodetección.'
      );
    }
  };

  const usingOpenRouter = isOpenRouterEndpoint(chatConfig.customBaseUrl);

  const handleTestChatConnection = async () => {
    setTestingChat(true);
    setChatTestResult(null);
    try {
      const customBaseUrl = normalizeChatBaseUrl(chatConfig.customBaseUrl);
      const modelName =
        chatConfig.customModel.trim() ||
        (isOpenRouterEndpoint(customBaseUrl)
          ? DEFAULT_OPENROUTER_MODEL
          : serverInfo?.envCustomChatModel || 'qwen-uncensored');

      if (!isOpenRouterEndpoint(customBaseUrl)) {
        void handleValidateOllamaModel(customBaseUrl, modelName);
      }

      const res = await apiFetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: 'custom',
          model: modelName,
          customBaseUrl,
          allowFallback: false,
          openrouterPreset: chatConfig.openrouterPreset,
          temperature: chatConfig.temperature,
          maxTokens: 120,
          character: { name: activeCharacter.name },
          userPersona: { name: 'Usuario' },
          messages: [{ role: 'user', content: 'Responde solo con: Conexión lista.' }],
        }),
      });
      if (!res.ok) {
        const errData = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errData.error || `HTTP ${res.status}`);
      }
      const reader = res.body?.getReader();
      if (!reader) throw new Error('Stream vacío.');
      const decoder = new TextDecoder();
      let buf = '';
      let reply = '';
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const events = buf.split('\n\n');
        buf = events.pop() ?? '';
        for (const evt of events) {
          const line = evt.split('\n').find((l) => l.startsWith('data:'))?.slice(5).trim();
          if (!line || line === '[DONE]') continue;
          try {
            const p = JSON.parse(line) as { token?: string; error?: string };
            if (p.error) throw new Error(p.error);
            if (p.token) reply += p.token;
          } catch (e) {
            if (e instanceof Error && !e.message.includes('JSON')) throw e;
          }
        }
      }
      setChatTestResult({
        ok: true,
        message: reply.trim() || 'Respuesta recibida correctamente.',
      });
    } catch (err) {
      setChatTestResult({
        ok: false,
        message: err instanceof Error ? err.message : 'Falló la prueba de chat.',
      });
    } finally {
      setTestingChat(false);
    }
  };

  const matchedTtsPreset = motorPresets.ttsPresets.find(
    (p) =>
      p.engineMode === ttsConfig.engineMode &&
      (p.endpointUrl || '').trim().replace(/\/+$/, '') ===
        (ttsConfig.endpointUrl || '').trim().replace(/\/+$/, '')
  );

  const matchedChatPreset = motorPresets.chatPresets.find((p) => {
    if (p.provider !== 'custom') return false;
    return (
      normalizeChatBaseUrl(p.customBaseUrl || '') === normalizeChatBaseUrl(chatConfig.customBaseUrl || '') &&
      (p.customModel || '').trim() === (chatConfig.customModel || '').trim()
    );
  });

  // El selector se limita a lo que puede funcionar en esta VPS: Ollama local
  // y OpenRouter. Se ocultan tuneles muertos y duplicados.
  const isSelectableChatPreset = (p: SavedChatMotorPreset): boolean => {
    const host = (p.customBaseUrl || '').toLowerCase();
    if (host.includes('trycloudflare.com') || host.includes('ngrok')) return false;
    if (host.includes('127.0.0.1:11434') || host.includes('localhost:11434')) return true;
    return host.includes('openrouter.ai');
  };
  const selectableChatPresets = motorPresets.chatPresets.filter(
    isSelectableChatPreset
  );

  // Se ocultan presets con tuneles muertos, igual que en el selector de chat.
  const isSelectableImagePreset = (p: SavedImageMotorPreset): boolean => {
    // Fuera los presets del proveedor legacy (Automatic1111 / AnimateDiff por túnel).
    if (p.source === 'automatic1111') return false;
    const host = (p.endpointUrl || '').toLowerCase();
    if (host.includes('trycloudflare.com') || host.includes('ngrok')) return false;
    return true;
  };
  const selectableImagePresets = motorPresets.imagePresets.filter(
    isSelectableImagePreset
  );

  const matchedImagePreset = motorPresets.imagePresets.find(
    (p) =>
      p.source === imageConfig.source &&
      (p.endpointUrl || '').trim().replace(/\/+$/, '') ===
        (imageConfig.endpointUrl || '').trim().replace(/\/+$/, '')
  );

  const handleSaveTtsPreset = () => {
    if (!onChangeMotorPresets) return;
    const label =
      newTtsPresetLabel.trim() ||
      `${ttsConfig.engineMode} (${ttsConfig.endpointUrl.trim() || 'integrado'})`;
    const created: SavedTtsMotorPreset = {
      id: `tts-custom-${Date.now().toString(36)}`,
      label,
      engineMode: ttsConfig.engineMode,
      endpointUrl: ttsConfig.endpointUrl.trim(),
    };
    onChangeMotorPresets({
      ...motorPresets,
      ttsPresets: [...motorPresets.ttsPresets, created],
    });
    setNewTtsPresetLabel('');
  };

  const handleSaveChatPreset = () => {
    if (!onChangeMotorPresets) return;
    const label =
      newChatPresetLabel.trim() ||
      `${chatConfig.customModel || 'Ollama'} (${normalizeChatBaseUrl(chatConfig.customBaseUrl)})`;
    const created: SavedChatMotorPreset = {
      id: `chat-custom-${Date.now().toString(36)}`,
      label,
      provider: 'custom',
      customBaseUrl: normalizeChatBaseUrl(chatConfig.customBaseUrl),
      customModel: chatConfig.customModel.trim(),
      openrouterPreset: chatConfig.openrouterPreset,
    };
    onChangeMotorPresets({
      ...motorPresets,
      chatPresets: [...motorPresets.chatPresets, created],
    });
    setNewChatPresetLabel('');
  };

  const handleSaveImagePreset = () => {
    if (!onChangeMotorPresets) return;
    const cleanUrl = imageConfig.endpointUrl.trim().replace(/\/+$/, '');
    const label =
      newImagePresetLabel.trim() ||
      `Retrato ${imageConfig.width}×${imageConfig.height}`;
    const created: SavedImageMotorPreset = {
      id: `img-custom-${Date.now().toString(36)}`,
      label,
      source: imageConfig.source,
      endpointUrl: cleanUrl,
      width: imageConfig.width,
      height: imageConfig.height,
      steps: imageConfig.steps,
      cfgScale: imageConfig.cfgScale,
      samplerName: imageConfig.samplerName,
    };
    onChangeMotorPresets({
      ...motorPresets,
      imagePresets: [...motorPresets.imagePresets, created],
    });
    setNewImagePresetLabel('');
  };

  const handleLoadFile = async (file: File | undefined) => {
    if (!file) return;
    setBundleMsg(null);
    try {
      const text = await file.text();
      onImportUnifiedJson(text);
      setBundleMsg({
        ok: true,
        text: `Archivo "${file.name}" cargado: usuario, mundos, personajes y chats actualizados.`,
      });
    } catch (err) {
      setBundleMsg({
        ok: false,
        text:
          err instanceof Error
            ? err.message
            : 'No se pudo leer el archivo JSON.',
      });
    }
  };

  const handleApplyPastedJson = () => {
    if (!jsonDraft.trim()) return;
    setBundleMsg(null);
    try {
      onImportUnifiedJson(jsonDraft);
      setJsonDraft('');
      setBundleMsg({
        ok: true,
        text: 'JSON unificado cargado y enlazado correctamente.',
      });
    } catch (err) {
      setBundleMsg({
        ok: false,
        text: err instanceof Error ? err.message : 'JSON inválido.',
      });
    }
  };

  const handleRunTtsTest = async () => {
    if (!testPhrase.trim()) return;
    setTestingTts(true);
    setTestResult(null);
    try {
      const result = await synthesizeSpeechAudio({
        text: testPhrase,
        character: activeCharacter,
        ttsConfig,
      });
      setTestResult({
        ok: true,
        message: `Audio generado (${(result.bytes / 1024).toFixed(1)} KB · ${result.latencyMs} ms${result.engineUsed ? ` · ${result.engineUsed}` : ''})${result.warning ? ` · ${result.warning}` : ''}`,
        audioUrl: result.blobUrl,
      });
      const audio = new Audio(result.blobUrl);
      void audio.play().catch(() => {
        // User can click play on controls
      });
    } catch (err) {
      setTestResult({
        ok: false,
        message:
          err instanceof Error ? err.message : 'Falló la prueba de voz.',
      });
    } finally {
      setTestingTts(false);
    }
  };

  return (
    <div className="h-full overflow-y-auto px-3 sm:px-6 py-4 sm:py-8 bg-[#0d1117]">
      <div className="max-w-4xl mx-auto space-y-4 sm:space-y-6">
        <div>
          <h1 className="font-display text-xl sm:text-2xl font-semibold text-slate-100">
            Motores (texto / imagen / voz) y Backup
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Texto, imagen y voz. Guardá o restaurá una copia abajo.
          </p>
        </div>

        {/* Chat Model Configuration (Ollama local, Colab u OpenRouter) */}
        <section className="rounded-xl border border-slate-800 bg-[#131922] p-4 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
              <Cpu className="w-4 h-4 text-violet-300" />
              <span>
                {usingOpenRouter
                  ? 'Modelo de Chat · OpenRouter'
                  : 'Modelo de Chat · Ollama / Local / Colab'}
              </span>
            </div>
            <span className="text-xs font-mono-tabular text-emerald-300">
              {usingOpenRouter
                ? OPENROUTER_API_BASE_URL
                : normalizeChatBaseUrl(chatConfig.customBaseUrl)}
            </span>
          </div>

          <div className="rounded-lg border border-slate-800 bg-[#0d1117]/80 p-3 space-y-2.5">
            <label className="block text-xs font-medium text-slate-300">
              Selector preguardado de Completador de Texto (sin escribir enlace)
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={matchedChatPreset?.id || ''}
                onChange={(e) => {
                  const found = motorPresets.chatPresets.find(
                    (p) => p.id === e.target.value
                  );
                  if (!found) return;
                  onChangeChatConfig({
                    provider: 'custom',
                    ...(found.customBaseUrl !== undefined
                      ? { customBaseUrl: found.customBaseUrl }
                      : {}),
                    ...(found.customModel !== undefined
                      ? { customModel: found.customModel }
                      : {}),
                    ...(found.openrouterPreset !== undefined
                      ? { openrouterPreset: found.openrouterPreset }
                      : {}),
                  });
                  setModelDetectError(null);
                  setChatTestResult(null);
                }}
                className="flex-1 min-w-[180px] min-h-[44px] rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-violet-400"
              >
                <option value="">Personalizado / Manual</option>
                {selectableChatPresets.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </select>
              {matchedChatPreset && !matchedChatPreset.isBuiltin && onChangeMotorPresets && (
                <button
                  type="button"
                  onClick={() =>
                    onChangeMotorPresets({
                      ...motorPresets,
                      chatPresets: motorPresets.chatPresets.filter(
                        (p) => p.id !== matchedChatPreset.id
                      ),
                    })
                  }
                  className="inline-flex items-center gap-1 px-2.5 py-2 text-xs rounded-lg border border-red-800/60 text-red-300 hover:bg-red-950/40 cursor-pointer"
                  title="Quitar del selector"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
            {onChangeMotorPresets && (
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={newChatPresetLabel}
                  onChange={(e) => setNewChatPresetLabel(e.target.value)}
                  placeholder="Nombre para guardar enlace/modelo actual (ej. Colab LLaMA 3.2)..."
                  className="flex-1 min-w-[200px] rounded-lg bg-[#0d1117] border border-slate-800 px-2.5 py-1.5 text-xs text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-violet-400"
                />
                <button
                  type="button"
                  onClick={handleSaveChatPreset}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-violet-400/40 bg-violet-400/10 text-violet-200 hover:bg-violet-400/20 cursor-pointer"
                >
                  <BookmarkPlus className="w-3.5 h-3.5" />
                  <span>Guardar en selector</span>
                </button>
              </div>
            )}
          </div>

          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              {onAutodetectModel && (
                <button
                  type="button"
                  onClick={() => void handleRunAutodetect()}
                  disabled={autodetectingModel || detectingModels || validatingModel}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-md bg-violet-400 text-slate-950 hover:bg-violet-300 disabled:opacity-50 cursor-pointer"
                >
                  {autodetectingModel ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {autodetectingModel ? 'Autodetectando...' : 'Autodetectar'}
                  </span>
                </button>
              )}
              <button
                type="button"
                onClick={handleUseLocalOllama}
                className={`px-3 py-1.5 text-xs font-semibold rounded-md border cursor-pointer ${
                  !usingOpenRouter
                    ? 'bg-violet-400 text-slate-950 border-violet-300'
                    : 'bg-slate-800/80 border-slate-700 text-slate-200 hover:border-slate-500'
                }`}
              >
                Usar Ollama / Llama / Colab
              </button>
              <button
                type="button"
                onClick={handleUseOpenRouterGemma}
                className={`px-3 py-1.5 text-xs font-semibold rounded-md border cursor-pointer ${
                  usingOpenRouter
                    ? 'bg-violet-400 text-slate-950 border-violet-300'
                    : 'bg-violet-400/10 border-violet-400/40 text-violet-200 hover:bg-violet-400/20'
                }`}
              >
                Usar OpenRouter ({DEFAULT_OPENROUTER_MODEL})
              </button>
              <button
                type="button"
                onClick={() => void handleDetectOllamaModels()}
                disabled={detectingModels || autodetectingModel || validatingModel}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-700 bg-slate-800/70 text-slate-200 hover:border-slate-600 disabled:opacity-50 cursor-pointer"
              >
                {detectingModels && <Loader2 className="w-3 h-3 animate-spin" />}
                <span>
                  {usingOpenRouter ? 'Listar modelos OpenRouter' : 'Listar /api/tags'}
                </span>
              </button>
              {!usingOpenRouter && (
                <button
                  type="button"
                  onClick={() => void handleValidateOllamaModel()}
                  disabled={validatingModel || detectingModels || autodetectingModel}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md border border-violet-400/50 bg-violet-400/10 text-violet-200 hover:bg-violet-400/20 disabled:opacity-50 cursor-pointer"
                >
                  {validatingModel && <Loader2 className="w-3 h-3 animate-spin" />}
                  <span>Validar modelo (/api/tags)</span>
                </button>
              )}
            </div>

            {/* Alert from server /api/config or explicit /api/chat/validate-model */}
            {!usingOpenRouter && (modelValidation || serverInfo?.customChatModelAlert) && (
              <div
                className={`rounded-lg border px-4 py-3 text-xs space-y-2 ${
                  modelValidation
                    ? modelValidation.alertSeverity === 'ok'
                      ? 'border-emerald-700/60 bg-emerald-950/30 text-emerald-200'
                      : modelValidation.alertSeverity === 'warning'
                        ? 'border-violet-700/70 bg-violet-950/35 text-violet-200'
                        : 'border-red-800/80 bg-red-950/45 text-red-200'
                    : 'border-red-800/80 bg-red-950/45 text-red-200'
                }`}
              >
                <div className="flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <p className="break-words">
                    {modelValidation?.alertMessage || serverInfo?.customChatModelAlert}
                  </p>
                </div>
                {modelValidation &&
                  !modelValidation.modelExists &&
                  modelValidation.availableModels.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5 pt-1">
                      <span className="text-[11px] text-slate-300">
                        Elegir modelo válido de /api/tags:
                      </span>
                      {modelValidation.availableModels.map((m) => (
                        <button
                          key={m}
                          type="button"
                          onClick={() => {
                            onChangeChatConfig({ provider: 'custom', customModel: m });
                            void handleValidateOllamaModel(chatConfig.customBaseUrl, m);
                          }}
                          className="px-2 py-0.5 text-[11px] font-mono-tabular rounded bg-violet-400 text-slate-950 font-semibold hover:bg-violet-300 cursor-pointer"
                        >
                          Usar {m}
                        </button>
                      ))}
                    </div>
                  )}
              </div>
            )}

            {autodetectError && (
              <div className="rounded-lg border border-red-800/70 bg-red-950/40 px-3.5 py-2.5 text-xs text-red-200">
                {autodetectError}
              </div>
            )}

            {autodetectResult && (
              <div
                className={`rounded-lg border px-4 py-3 text-xs space-y-2.5 ${
                  autodetectResult.ok
                    ? 'border-emerald-700/60 bg-emerald-950/25 text-emerald-100'
                    : 'border-red-800/70 bg-red-950/35 text-red-200'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium">{autodetectResult.summary}</span>
                  {autodetectResult.failed.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setShowFailedProbes((v) => !v)}
                      className="text-[11px] underline text-slate-300 hover:text-white cursor-pointer"
                    >
                      {showFailedProbes
                        ? 'Ocultar descartados'
                        : `Ver ${autodetectResult.failed.length} con error`}
                    </button>
                  )}
                </div>

                {autodetectResult.working.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {autodetectResult.working.map((w) => {
                      const active =
                        chatConfig.provider === 'custom' &&
                        chatConfig.customModel === w.model &&
                        normalizeChatBaseUrl(chatConfig.customBaseUrl) ===
                          normalizeChatBaseUrl(w.baseUrl);
                      return (
                        <button
                          key={`${w.baseUrl}::${w.model}`}
                          type="button"
                          onClick={() => {
                            onChangeChatConfig({
                              provider: 'custom',
                              customBaseUrl: normalizeChatBaseUrl(w.baseUrl),
                              customModel: w.model,
                            });
                          }}
                          className={`px-2.5 py-1 text-xs font-mono-tabular rounded border cursor-pointer ${
                            active
                              ? 'bg-emerald-500 text-slate-950 border-emerald-400 font-semibold'
                              : 'bg-[#0d1117] text-emerald-200 border-emerald-700/60 hover:border-emerald-400'
                          }`}
                        >
                          ✓ {w.model} · {w.providerLabel} · {w.latencyMs} ms
                        </button>
                      );
                    })}
                  </div>
                )}

                {showFailedProbes && autodetectResult.failed.length > 0 && (
                  <div className="max-h-36 overflow-y-auto rounded bg-[#0d1117]/90 border border-slate-800 p-2.5 space-y-1 font-mono-tabular text-[11px] text-slate-400">
                    {autodetectResult.failed.map((f, idx) => (
                      <div key={`${f.model}-${idx}`} className="break-words">
                        <span className="text-red-300">✕ {f.model}</span> — {f.error}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            <>
              {usingOpenRouter && (
                <p
                  className={`text-xs rounded-lg px-3 py-2 border ${
                    serverInfo?.hasOpenRouterKey
                      ? 'text-emerald-200 bg-emerald-950/30 border-emerald-700/60'
                      : 'text-violet-200 bg-violet-950/30 border-violet-800/50'
                  }`}
                >
                  {serverInfo?.hasOpenRouterKey ? (
                    <>
                      <span className="font-mono-tabular font-semibold">OPENROUTER_API_KEY</span>{' '}
                      vinculada en el servidor. Listo para probar conexión o chatear.
                    </>
                  ) : (
                    <>
                      Falta <span className="font-mono-tabular">OPENROUTER_API_KEY</span> en el archivo{' '}
                      <span className="font-mono-tabular">.env</span> del servidor para autenticar OpenRouter.
                    </>
                  )}
                </p>
              )}

              {!usingOpenRouter && (
                <p className="text-xs text-slate-400">
                  Pegá <span className="font-mono-tabular text-slate-300">http://127.0.0.1:11434</span> para Ollama en esta VPS, o la URL de OpenRouter. Es el único motor de chat local con modelos instalados (llama3.2 / qwen2.5).
                </p>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">
                    {usingOpenRouter ? 'Endpoint OpenRouter' : 'Endpoint Ollama local'}
                  </label>
                  <input
                    type="url"
                    value={chatConfig.customBaseUrl}
                    onChange={(e) =>
                      onChangeChatConfig({
                        provider: 'custom',
                        customBaseUrl: e.target.value,
                      })
                    }
                    placeholder="http://127.0.0.1:11434"
                    className="w-full min-h-[44px] rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm font-mono-tabular text-slate-100 focus:outline-none focus:border-violet-400"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">
                    Modelo Llama / Qwen / Custom (verificado en /api/tags)
                  </label>
                  <input
                    type="text"
                    value={chatConfig.customModel}
                    onChange={(e) =>
                      onChangeChatConfig({
                        provider: 'custom',
                        customModel: e.target.value,
                      })
                    }
                    placeholder={
                      usingOpenRouter
                        ? DEFAULT_OPENROUTER_MODEL
                        : serverInfo?.envCustomChatModel || serverInfo?.defaultCustomModel || 'llama3.2:3b'
                    }
                    className="w-full min-h-[44px] rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm font-mono-tabular text-slate-100 focus:outline-none focus:border-violet-400"
                  />
                </div>
              </div>

              {!usingOpenRouter && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] text-slate-400 mr-1">Modelos Llama / Qwen frecuentes:</span>
                  {['llama3.2:3b', 'llama3.1:8b', 'llama3:8b', 'qwen2.5:14b', 'qwen2.5:7b', 'qwen-uncensored'].map((mName) => (
                    <button
                      key={mName}
                      type="button"
                      onClick={() => {
                        onChangeChatConfig({ provider: 'custom', customModel: mName });
                      }}
                      className={`px-2 py-1 text-[11px] font-mono-tabular rounded border cursor-pointer ${
                        chatConfig.provider === 'custom' && chatConfig.customModel === mName
                          ? 'bg-violet-400 text-slate-950 border-violet-300 font-semibold'
                          : 'bg-[#0d1117] text-slate-300 border-slate-700 hover:border-slate-500'
                      }`}
                    >
                      {mName}
                    </button>
                  ))}
                </div>
              )}

              {usingOpenRouter && (
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">
                    Preset opcional de OpenRouter (si el slug no existe en tu cuenta, se usa el modelo base automáticamente)
                  </label>
                  <input
                    type="text"
                    value={chatConfig.openrouterPreset || ''}
                    onChange={(e) =>
                      onChangeChatConfig({
                        openrouterPreset: e.target.value,
                      })
                    }
                    placeholder="roly-prosa-gema"
                    className="w-full min-h-[44px] rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm font-mono-tabular text-slate-100 focus:outline-none focus:border-violet-400"
                  />
                </div>
              )}

              {detectedModels.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-xs text-slate-400">
                    Modelos disponibles en /api/tags (clic para elegir):
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {detectedModels.map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => {
                          onChangeChatConfig({ provider: 'custom', customModel: m });
                          if (!usingOpenRouter) {
                            void handleValidateOllamaModel(chatConfig.customBaseUrl, m);
                          }
                        }}
                        className={`px-2.5 py-1 text-xs font-mono-tabular rounded border cursor-pointer ${
                          chatConfig.customModel === m
                            ? 'bg-violet-400 text-slate-950 border-violet-300 font-semibold'
                            : 'bg-[#0d1117] text-slate-300 border-slate-700 hover:border-slate-500'
                        }`}
                      >
                        {m}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {modelDetectError && (
                <p className="text-xs text-violet-200">{modelDetectError}</p>
              )}
            </>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">
                  Memoria de mensajes recientes
                </label>
                <input
                  type="number"
                  min={4}
                  max={60}
                  value={chatConfig.contextDepth}
                  onChange={(e) =>
                    onChangeChatConfig({
                      contextDepth: Math.min(60, Math.max(4, Number(e.target.value) || 12)),
                    })
                  }
                  className="w-full min-h-[44px] rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm font-mono-tabular text-slate-100 focus:outline-none focus:border-violet-400"
                />
              </div>

              <div className="flex items-end">
                <button
                  type="button"
                  onClick={() => void handleTestChatConnection()}
                  disabled={testingChat || validatingModel}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg bg-violet-400 text-slate-950 hover:bg-violet-300 disabled:opacity-50 cursor-pointer"
                >
                  {testingChat || validatingModel ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Play className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {testingChat
                      ? 'Probando...'
                      : usingOpenRouter
                        ? 'Probar conexión con OpenRouter'
                        : 'Validar /api/tags y Probar conexión'}
                  </span>
                </button>
              </div>
            </div>

            {chatTestResult && (
              <div
                className={`rounded-lg border px-4 py-2.5 text-xs break-words ${
                  chatTestResult.ok
                    ? 'border-emerald-700/60 bg-emerald-950/30 text-emerald-200'
                    : 'border-red-800/70 bg-red-950/40 text-red-200'
                }`}
              >
                {chatTestResult.message}
              </div>
            )}
          </div>

          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="block text-xs font-medium text-slate-300">
                Regla general del rol (System Prompt)
              </label>
              <button
                type="button"
                onClick={() =>
                  onChangeChatConfig({
                    customBaseUrl:
                      normalizeChatBaseUrl(chatConfig.customBaseUrl) ||
                      'http://127.0.0.1:11434',
                    temperature: 0.75,
                    maxTokens: 260,
                    globalSystemPrompt: CAMI_ROLEPLAY_SYSTEM_PROMPT,
                    postHistoryNote: CAMI_POST_HISTORY_NOTE,
                  })
                }
                className="px-2.5 py-1 text-xs font-medium rounded-md border border-violet-400/40 bg-violet-400/10 text-violet-200 hover:bg-violet-400/20 cursor-pointer"
              >
                Aplicar System Prompt + Nota de Cami
              </button>
            </div>
            <textarea
              value={chatConfig.globalSystemPrompt}
              onChange={(e) =>
                onChangeChatConfig({ globalSystemPrompt: e.target.value })
              }
              rows={6}
              className="w-full min-h-[44px] rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-violet-400"
            />

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Nota final post-historial ([System Note] antes de responder)
              </label>
              <textarea
                value={chatConfig.postHistoryNote ?? ''}
                onChange={(e) =>
                  onChangeChatConfig({ postHistoryNote: e.target.value })
                }
                rows={3}
                placeholder={CAMI_POST_HISTORY_NOTE}
                className="w-full min-h-[44px] rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-violet-400"
              />
            </div>
          </div>

          <div className="pt-3 border-t border-slate-800 flex flex-wrap gap-6 text-xs text-slate-300 font-mono-tabular">
            <div className="flex items-center gap-2">
              <span
                className={`status-dot ${
                  serverInfo?.ollamaReachable
                    ? 'status-dot--ok'
                    : serverInfo?.hasOpenRouterKey
                      ? 'status-dot--warn'
                      : 'status-dot--down'
                }`}
                aria-hidden="true"
              />
              <span>
                OLLAMA: {serverInfo?.ollamaReachable
                  ? 'CONECTADO'
                  : serverInfo?.hasOpenRouterKey
                    ? 'DEGRADADO (fallback OpenRouter)'
                    : 'SIN CONEXIÓN'}
              </span>
            </div>
            {serverInfo?.envCustomChatModel && (
              <div className="flex items-center gap-2">
                <CheckCircle2
                  className={`w-3.5 h-3.5 ${
                    serverInfo.customChatModelValid === false
                      ? 'text-red-400'
                      : serverInfo.customChatModelValid === true
                        ? 'text-emerald-400'
                        : 'text-slate-500'
                  }`}
                />
                <span>CUSTOM_CHAT_MODEL: {serverInfo.envCustomChatModel}</span>
              </div>
            )}
            <div className="flex items-center gap-2">
              <CheckCircle2
                className={`w-3.5 h-3.5 ${
                  serverInfo?.hasOpenRouterKey ? 'text-emerald-400' : 'text-slate-500'
                }`}
              />
              <span>OPENROUTER_API_KEY</span>
            </div>
            <div className="flex items-center gap-2">
              <CheckCircle2
                className={`w-3.5 h-3.5 ${
                  serverInfo?.hasElevenLabsKey ? 'text-emerald-400' : 'text-slate-500'
                }`}
              />
              <span>ELEVENLABS_API_KEY</span>
            </div>
            <div className="flex items-center gap-2">
              <CheckCircle2
                className={`w-3.5 h-3.5 ${
                  serverInfo?.hasChatterboxUrl ? 'text-emerald-400' : 'text-slate-500'
                }`}
              />
              <span>URL de voz configurada</span>
            </div>
            {serverInfo?.activePort && (
              <div className="flex items-center gap-2">
                <CheckCircle2 className="w-3.5 h-3.5 text-violet-300" />
                <span>
                  PUERTO: {serverInfo.activePort} · {serverInfo.buildMode || 'production'} ·{' '}
                  {serverInfo.buildTag || 'broadcast-v2'}
                </span>
              </div>
            )}
          </div>
        </section>

        {/* Image Generation (Colab / Local) */}
        <section className="rounded-xl border border-slate-800 bg-[#131922] p-4 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
              <ImageIcon className="w-4 h-4 text-violet-300" />
              <span>Generación de Imágenes · Local / Colab</span>
            </div>
            <button
              type="button"
              onClick={() =>
                onChangeImageConfig({
                  ...DEFAULT_IMAGE_GEN_CONFIG,
                  endpointUrl: imageConfig.endpointUrl,
                })
              }
              className="text-xs text-violet-300 hover:text-violet-200 cursor-pointer"
            >
              Restaurar preset realista (832×1216)
            </button>
          </div>

          <div className="rounded-lg border border-slate-800 bg-[#0d1117]/80 p-3 space-y-2.5">
            <label className="block text-xs font-medium text-slate-300">
              Ajustes guardados (tamaño, steps y estilo)
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <select
                disabled={!mediaAvailable}
                value={matchedImagePreset?.id || ''}
                onChange={(e) => {
                  const found = selectableImagePresets.find(
                    (p) => p.id === e.target.value
                  );
                  if (!found) return;
                  onChangeImageConfig({
                    ...(found.width ? { width: found.width } : {}),
                    ...(found.height ? { height: found.height } : {}),
                    ...(found.steps ? { steps: found.steps } : {}),
                    ...(found.cfgScale ? { cfgScale: found.cfgScale } : {}),
                    ...(found.samplerName ? { samplerName: found.samplerName } : {}),
                  });
                }}
                className="flex-1 min-w-[180px] min-h-[44px] rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-violet-400"
              >
                <option value="">Personalizado / Manual</option>
                {selectableImagePresets.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </select>
              {matchedImagePreset && !matchedImagePreset.isBuiltin && onChangeMotorPresets && (
                <button
                  type="button"
                  onClick={() =>
                    onChangeMotorPresets({
                      ...motorPresets,
                      imagePresets: motorPresets.imagePresets.filter(
                        (p) => p.id !== matchedImagePreset.id
                      ),
                    })
                  }
                  className="inline-flex items-center gap-1 px-2.5 py-2 text-xs rounded-lg border border-red-800/60 text-red-300 hover:bg-red-950/40 cursor-pointer"
                  title="Quitar del selector"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
            {onChangeMotorPresets && (
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={newImagePresetLabel}
                  onChange={(e) => setNewImagePresetLabel(e.target.value)}
                  placeholder="Nombre para guardar los ajustes actuales (ej. Retrato 832×1216)..."
                  className="flex-1 min-w-[200px] rounded-lg bg-[#0d1117] border border-slate-800 px-2.5 py-1.5 text-xs text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-violet-400"
                />
                <button
                  type="button"
                  disabled={!mediaAvailable}
                  onClick={handleSaveImagePreset}
                  className="min-h-[44px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-violet-400/40 bg-violet-400/10 text-violet-200 hover:bg-violet-400/20 disabled:opacity-40 cursor-pointer"
                >
                  <BookmarkPlus className="w-3.5 h-3.5" />
                  <span>Guardar en selector</span>
                </button>
              </div>
            )}
          </div>

          <div className="rounded-lg border border-slate-800 bg-[#0d1117]/80 p-3 text-xs text-slate-400">
            Imagen por GPU Colab o SD-Turbo local (sin costo).
          </div>

          {/* Selector de modelo + parámetros SD */}
          <div className="rounded-xl border border-[#3b1a22] bg-[#130c0f] p-3 sm:p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-semibold text-[#f7e9ec]">
                Modelo de imagen (SDXL / Pony / Illustrious / SD-Turbo)
              </div>
              <span className="text-[11px] text-[#b98b96]">
                CFG, pasos y sampler se aplican de verdad al pipeline
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-[#e9cfd5] mb-1">
                  Preset de modelo
                </label>
                <select
                  value={imageConfig.modelPreset || 'sdxl-realistic'}
                  onChange={(e) =>
                    onChangeImageConfig(
                      presetConfigPatch(e.target.value as Parameters<typeof presetConfigPatch>[0])
                    )
                  }
                  className="w-full min-h-[44px] rounded-lg bg-[#090607] border border-[#3b1a22] px-3 py-2 text-sm text-[#f7e9ec] focus:outline-none focus:border-[#e11d48]"
                >
                  {IMAGE_MODEL_PRESETS.map((preset) => (
                    <option key={preset.id} value={preset.id}>
                      {preset.label}
                    </option>
                  ))}
                </select>
                <p className="mt-1 text-[11px] text-[#b98b96]">
                  {getSdModelPreset(imageConfig.modelPreset).description}
                </p>
              </div>
              <div>
                <label className="block text-xs font-medium text-[#e9cfd5] mb-1">
                  Id de modelo (HuggingFace o alias)
                </label>
                <input
                  type="text"
                  value={imageConfig.model}
                  onChange={(e) => onChangeImageConfig({ model: e.target.value })}
                  placeholder={getSdModelPreset(imageConfig.modelPreset).model || 'usuario/repo-modelo'}
                  className="w-full min-h-[44px] rounded-lg bg-[#090607] border border-[#3b1a22] px-3 py-2 text-xs font-mono-tabular text-[#f7e9ec] placeholder:text-[#7d6a70] focus:outline-none focus:border-[#e11d48]"
                />
                <p className="mt-1 text-[11px] text-[#b98b96]">
                  Si la API de Colab no soporta el campo, se reintenta sin él y sigue con el modelo cargado.
                </p>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
            <div>
              <label className="block text-xs font-medium text-[#e9cfd5] mb-1">
                Ancho
              </label>
              <input
                type="number"
                min={256}
                max={1536}
                step={8}
                value={imageConfig.width}
                onChange={(e) =>
                  onChangeImageConfig({ width: Number(e.target.value) || 832 })
                }
                className="w-full rounded-lg bg-[#090607] border border-[#3b1a22] px-2.5 py-1.5 text-sm font-mono-tabular text-[#f7e9ec] focus:outline-none focus:border-[#e11d48]"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#e9cfd5] mb-1">
                Alto
              </label>
              <input
                type="number"
                min={256}
                max={1536}
                step={8}
                value={imageConfig.height}
                onChange={(e) =>
                  onChangeImageConfig({ height: Number(e.target.value) || 1216 })
                }
                className="w-full rounded-lg bg-[#090607] border border-[#3b1a22] px-2.5 py-1.5 text-sm font-mono-tabular text-[#f7e9ec] focus:outline-none focus:border-[#e11d48]"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#e9cfd5] mb-1">
                Steps ({getSdModelPreset(imageConfig.modelPreset).stepsHint})
              </label>
              <input
                type="number"
                min={1}
                max={80}
                value={imageConfig.steps}
                onChange={(e) =>
                  onChangeImageConfig({
                    steps: Math.max(1, Math.min(80, Number(e.target.value) || 25)),
                  })
                }
                className="w-full rounded-lg bg-[#090607] border border-[#3b1a22] px-2.5 py-1.5 text-sm font-mono-tabular text-[#f7e9ec] focus:outline-none focus:border-[#e11d48]"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#e9cfd5] mb-1">
                CFG ({getSdModelPreset(imageConfig.modelPreset).cfgHint})
              </label>
              <input
                type="range"
                min={1}
                max={20}
                step={0.5}
                value={imageConfig.cfgScale}
                onChange={(e) =>
                  onChangeImageConfig({ cfgScale: Number(e.target.value) || 6 })
                }
                className="w-full accent-[#e11d48]"
                aria-label="CFG Scale"
              />
              <input
                type="number"
                min={1}
                max={20}
                step={0.5}
                value={imageConfig.cfgScale}
                onChange={(e) =>
                  onChangeImageConfig({
                    cfgScale: Math.max(1, Math.min(20, Number(e.target.value) || 6)),
                  })
                }
                className="mt-1 w-full rounded-lg bg-[#090607] border border-[#3b1a22] px-2.5 py-1.5 text-sm font-mono-tabular text-[#f7e9ec] focus:outline-none focus:border-[#e11d48]"
              />
            </div>
            <div className="col-span-2 sm:col-span-1">
              <label className="block text-xs font-medium text-[#e9cfd5] mb-1">
                Sampler
              </label>
              <select
                value={
                  (SD_SAMPLERS as readonly string[]).includes(imageConfig.samplerName)
                    ? imageConfig.samplerName
                    : '__custom'
                }
                onChange={(e) => {
                  if (e.target.value !== '__custom') {
                    onChangeImageConfig({ samplerName: e.target.value });
                  }
                }}
                className="w-full min-h-[44px] rounded-lg bg-[#090607] border border-[#3b1a22] px-2.5 py-2 text-xs text-[#f7e9ec] focus:outline-none focus:border-[#e11d48]"
              >
                {SD_SAMPLERS.map((sampler) => (
                  <option key={sampler} value={sampler}>
                    {sampler}
                  </option>
                ))}
                {!(SD_SAMPLERS as readonly string[]).includes(imageConfig.samplerName) && (
                  <option value="__custom">{imageConfig.samplerName || 'Personalizado'}</option>
                )}
              </select>
              <input
                type="text"
                value={imageConfig.samplerName}
                onChange={(e) => onChangeImageConfig({ samplerName: e.target.value })}
                placeholder="DPM++ 2M Karras"
                className="mt-1 w-full rounded-lg bg-[#090607] border border-[#3b1a22] px-2.5 py-1.5 text-xs font-mono-tabular text-[#f7e9ec] placeholder:text-[#7d6a70] focus:outline-none focus:border-[#e11d48]"
              />
            </div>
          </div>

          <div className="rounded-xl border border-[#3b1a22] bg-[#130c0f] p-3 sm:p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-semibold text-[#f7e9ec]">
                Control del prompt (SD)
              </div>
              <button
                type="button"
                onClick={() =>
                  onChangeImageConfig({
                    ...DEFAULT_IMAGE_GEN_CONFIG,
                    endpointUrl: imageConfig.endpointUrl,
                  })
                }
                className="min-h-[36px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-lg border border-[#e11d48]/50 bg-[#e11d48]/10 text-[#fda4af] hover:bg-[#e11d48]/20 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Restaurar defaults</span>
              </button>
            </div>

            <div>
              <label className="block text-xs font-medium text-[#e9cfd5] mb-1.5">
                Plantilla de prompt LLM → SD (editable)
              </label>
              <textarea
                rows={4}
                value={imageConfig.sdPromptTemplate}
                onChange={(e) =>
                  onChangeImageConfig({ sdPromptTemplate: e.target.value })
                }
                className="w-full rounded-lg bg-[#090607] border border-[#3b1a22] px-3 py-2 text-xs text-[#f7e9ec] focus:outline-none focus:border-[#e11d48]"
              />
              <p className="mt-1 text-[11px] text-[#b98b96]">
                Se usa para convertir el contexto del chat (pose, expresión, lugar) en prompt SD.
                Si el LLM falla o no hay contexto, se usa el prompt built-in del personaje.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-[#e9cfd5] mb-1.5">
                  Common Prompt Prefix (usa {'{prompt}'} para insertar la escena)
                </label>
                <textarea
                  rows={3}
                  value={imageConfig.commonPromptPrefix}
                  onChange={(e) =>
                    onChangeImageConfig({ commonPromptPrefix: e.target.value })
                  }
                  placeholder="photorealistic, detailed skin, cinematic lighting, {prompt}"
                  className="w-full rounded-lg bg-[#090607] border border-[#3b1a22] px-3 py-2 text-xs font-mono-tabular text-[#f7e9ec] placeholder:text-[#7d6a70] focus:outline-none focus:border-[#e11d48]"
                />
                <p className="mt-1 text-[11px] text-[#b98b96]">
                  Se antepone a CADA prompt generado. Sin {'{prompt}'} se agrega antes de la escena.
                </p>
              </div>
              <div>
                <label className="block text-xs font-medium text-[#e9cfd5] mb-1.5">
                  Negative Prompt global
                </label>
                <textarea
                  rows={3}
                  value={imageConfig.negativePrompt}
                  onChange={(e) =>
                    onChangeImageConfig({ negativePrompt: e.target.value })
                  }
                  className="w-full rounded-lg bg-[#090607] border border-[#3b1a22] px-3 py-2 text-xs font-mono-tabular text-[#f7e9ec] focus:outline-none focus:border-[#e11d48]"
                />
                <p className="mt-1 text-[11px] text-[#b98b96]">
                  Se combina con el negative del personaje, el preset +18 y el negativo adulto base.
                </p>
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-[#e9cfd5] mb-1.5">
                Style (se suma al prompt; legacy)
              </label>
              <textarea
                rows={2}
                value={imageConfig.stylePrompt}
                onChange={(e) =>
                  onChangeImageConfig({ stylePrompt: e.target.value })
                }
                className="w-full rounded-lg bg-[#090607] border border-[#3b1a22] px-3 py-2 text-xs font-mono-tabular text-[#f7e9ec] focus:outline-none focus:border-[#e11d48]"
              />
            </div>

            <div className="overflow-x-auto rounded-lg border border-[#3b1a22]">
              <table className="w-full text-[11px] text-[#e9cfd5]">
                <thead className="bg-[#1a0d12] text-[#fda4af]">
                  <tr>
                    <th className="text-left px-2.5 py-1.5 font-medium">Modelo</th>
                    <th className="text-left px-2.5 py-1.5 font-medium">CFG</th>
                    <th className="text-left px-2.5 py-1.5 font-medium">Steps</th>
                    <th className="text-left px-2.5 py-1.5 font-medium">Sampler</th>
                  </tr>
                </thead>
                <tbody>
                  {SD_PARAMETER_GUIDE.map((row) => (
                    <tr key={row.model} className="border-t border-[#2a141a]">
                      <td className="px-2.5 py-1.5">{row.model}</td>
                      <td className="px-2.5 py-1.5">{row.cfg}</td>
                      <td className="px-2.5 py-1.5">{row.steps}</td>
                      <td className="px-2.5 py-1.5">{row.sampler}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-[11px] text-[#b98b96]">
              Rangos recomendados: CFG 5-7 SDXL, 1 turbo/lightning, 6-8 Pony; pasos 20-30 (4-8 en turbo);
              samplers DPM++ 2M Karras, DPM++ SDE Karras, Euler a o Euler. En el chat:
              <span className="font-mono"> /sd &lt;prompt&gt;</span> y
              <span className="font-mono"> /sd raw_last</span>.
            </p>
          </div>
        </section>

        {/* Perfil de rol (data/prompt-profiles.json) */}
        <section className="rounded-xl border border-slate-800 bg-[#131922] p-4 sm:p-6 space-y-4">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
            <BookmarkPlus className="w-4 h-4 text-violet-300" />
            <span>Perfil de rol</span>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">
              Perfil activo
            </label>
            <select
              value={chatConfig.promptProfile || ''}
              onChange={(e) => onSelectPromptProfile?.(e.target.value)}
              className="w-full min-h-[44px] rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-violet-400"
            >
              <option value="">Sin perfil (usar el system prompt actual)</option>
              {(promptProfiles?.profiles || []).map((profile) => (
                <option key={profile.id} value={profile.id}>
                  {profile.name} · nivel {profile.level}
                </option>
              ))}
            </select>
            <p className="mt-1.5 text-[11px] text-slate-400">
              Al elegir un perfil se aplican su system prompt, su nota posterior al historial y su
              estilo visual para foto y video. Después podés editar los textos a mano.
            </p>
            <label className="mt-3 flex items-start gap-2.5 rounded-lg border border-pink-200 bg-[#1b0d12] px-3 py-2.5 text-xs text-[#d3bcc2] cursor-pointer">
              <input
                type="checkbox"
                checked={chatConfig.adultMode === true}
                onChange={(e) =>
                  onChangeChatConfig({ adultMode: e.target.checked })
                }
                className="accent-rose-600 w-4 h-4 mt-0.5"
              />
              <span>
                <strong className="text-[#f43f5e]">Modo adulto +18</strong>: inyecta una directiva explícita
                para personajes adultos, sin moralizar ni romper personaje, y evita censura en los prompts de
                imagen y video. Respeta los system prompts del personaje y del usuario.
              </span>
            </label>
            <div className="mt-4 rounded-lg border border-[#7f1d1d]/70 bg-[#130c0f] p-3 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[#f7e9ec]">
                  Nivel NSFW en PHI (post-history instructions)
                </span>
                <span className="text-[10px] text-[#b99aa1]">
                  Global · se inyecta al final del historial
                </span>
              </div>
              <select
                value={normalizeNsfwPhiLevel(chatConfig.nsfwPhiLevel)}
                onChange={(e) => {
                  const level = normalizeNsfwPhiLevel(Number(e.target.value));
                  onChangeChatConfig({
                    nsfwPhiLevel: level,
                    nsfwPhiCustomText: undefined,
                    ...(level > 0 ? { adultMode: true } : {}),
                  });
                }}
                className="w-full min-h-[44px] rounded-lg bg-[#090607] border border-[#3b1a22] px-3 py-2 text-sm text-[#f7e9ec] focus:outline-none focus:border-[#e11d48]"
              >
                <option value={0}>0 · Desactivado (sin PHI NSFW)</option>
                {NSFW_PHI_PRESETS.map((preset) => (
                  <option key={preset.id} value={preset.level}>
                    {preset.level} · {preset.name}
                  </option>
                ))}
              </select>
              {(() => {
                const level = normalizeNsfwPhiLevel(chatConfig.nsfwPhiLevel);
                if (level === 0) {
                  return (
                    <p className="text-[11px] text-[#b99aa1]">
                      La PHI NSFW no se inyecta. Si elegís un nivel 1-4 se activa
                      automáticamente el Modo adulto +18.
                    </p>
                  );
                }
                const preset = getNsfwPhiPreset(level);
                if (!preset) return null;
                const includeControlNote = chatConfig.nsfwPhiControlNote !== false;
                const effectiveText = buildNsfwPhiText(level, {
                  customText: chatConfig.nsfwPhiCustomText,
                  includeControlNote,
                });
                return (
                  <div className="space-y-3">
                    <p className="text-[11px] leading-relaxed text-[#e9cfd5]">
                      {preset.description}
                    </p>
                    <label className="flex items-start gap-2 text-[11px] text-[#e9cfd5] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={chatConfig.nsfwPhiAutoSampler === true}
                        onChange={(e) =>
                          onChangeChatConfig({ nsfwPhiAutoSampler: e.target.checked })
                        }
                        className="accent-rose-600 w-4 h-4 mt-0.5"
                      />
                      <span>
                        Aplicar sampler recomendado del nivel {level}: temperature{' '}
                        {preset.recommendedSampler.temperature}, top_p{' '}
                        {preset.recommendedSampler.topP}, maxTokens{' '}
                        {preset.recommendedSampler.maxTokens}, repeat_penalty{' '}
                        {preset.recommendedSampler.repeatPenalty}. Si está apagado se
                        respetan tus valores manuales.
                      </span>
                    </label>
                    {preset.controlNote && (
                      <label className="flex items-start gap-2 text-[11px] text-[#e9cfd5] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={includeControlNote}
                          onChange={(e) =>
                            onChangeChatConfig({ nsfwPhiControlNote: e.target.checked })
                          }
                          className="accent-rose-600 w-4 h-4 mt-0.5"
                        />
                        <span>
                          Incluir nota de control (recomendado): “{preset.controlNote}”
                        </span>
                      </label>
                    )}
                    <div>
                      <label className="block text-[11px] font-medium text-[#e9cfd5] mb-1">
                        Plantilla editable del nivel {level}
                      </label>
                      <textarea
                        rows={5}
                        value={chatConfig.nsfwPhiCustomText ?? preset.phiText}
                        onChange={(e) =>
                          onChangeChatConfig({ nsfwPhiCustomText: e.target.value })
                        }
                        className="w-full rounded-lg bg-[#090607] border border-[#3b1a22] px-3 py-2 text-xs font-mono-tabular text-[#f7e9ec] focus:outline-none focus:border-[#e11d48]"
                      />
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[10px] text-[#b99aa1] break-words">
                        Se envía: {effectiveText.replace(/\n+/g, ' ').slice(0, 180)}
                        {effectiveText.length > 180 ? '…' : ''}
                      </span>
                      <button
                        type="button"
                        onClick={() => onChangeChatConfig({ nsfwPhiCustomText: undefined })}
                        className="px-2.5 py-1.5 text-[11px] font-medium rounded-md border border-[#3b1a22] text-[#fda4af] hover:bg-[#1a0d12] cursor-pointer"
                      >
                        Restaurar plantilla
                      </button>
                    </div>
                    <details className="text-[11px] text-[#b99aa1]">
                      <summary className="cursor-pointer text-[#fda4af]">
                        Tabla de sampler recomendado por nivel
                      </summary>
                      <div className="mt-2 overflow-x-auto rounded-lg border border-[#3b1a22]">
                        <table className="w-full text-[10px]">
                          <thead className="bg-[#1a0d12] text-[#fda4af]">
                            <tr>
                              <th className="text-left px-2 py-1">Nivel</th>
                              <th className="text-left px-2 py-1">Temp</th>
                              <th className="text-left px-2 py-1">Top-P</th>
                              <th className="text-left px-2 py-1">Max Tokens</th>
                              <th className="text-left px-2 py-1">Rep Penalty</th>
                            </tr>
                          </thead>
                          <tbody>
                            {NSFW_PHI_SAMPLER_TABLE.map((row) => (
                              <tr key={row.level} className="border-t border-[#2a141a]">
                                <td className="px-2 py-1">{row.level} · {row.name}</td>
                                <td className="px-2 py-1">{row.temperature}</td>
                                <td className="px-2 py-1">{row.topP}</td>
                                <td className="px-2 py-1">{row.maxTokens}</td>
                                <td className="px-2 py-1">{row.repeatPenalty}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </details>
                  </div>
                );
              })()}
            </div>
            {promptProfiles === null && (
              <p className="mt-1.5 text-[11px] text-amber-300">
                No pude leer los perfiles del servidor (¿falta data/prompt-profiles.json?).
              </p>
            )}
          </div>

          {(() => {
            const selected = (promptProfiles?.profiles || []).find(
              (profile) => profile.id === chatConfig.promptProfile
            );
            if (!selected) return null;
            return (
              <div className="rounded-lg border border-slate-800 bg-[#0d1117]/80 p-3 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-100">{selected.name}</span>
                  <span className="text-[10px] uppercase tracking-wide text-violet-300">
                    nivel {selected.level} · {selected.intensity}
                  </span>
                </div>
                <p className="text-[11px] leading-relaxed text-slate-400">{selected.description}</p>
                <p className="text-[11px] leading-relaxed text-slate-500 font-mono-tabular break-words">
                  Estilo visual: {selected.mediaStyle}
                </p>
              </div>
            );
          })()}
        </section>

        {/* Presets +18 / Contenido adulto */}
        <section className="rounded-xl border border-[#7f1d1d]/70 bg-[#130c0f] p-4 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-[#f7e9ec]">
              <span className="text-base leading-none">🔥</span>
              <span>Presets +18 / Contenido adulto</span>
            </div>
            <span className="px-2 py-0.5 rounded-full border border-[#e11d48]/60 bg-[#1f0c12] text-[10px] font-bold text-[#fda4af]">
              Solo adultos 18+
            </span>
          </div>

          <p className="text-[11px] leading-relaxed text-[#b99aa1]">
            Elegí un preset de estilo, escena e intensidad para{' '}
            <strong className="text-[#f7e9ec]">{activeCharacter.name}</strong>. Se guarda por personaje
            y se aplica de verdad al system prompt del chat, a los prompts de imagen/video y al stream
            en vivo. Si el Modo adulto +18 está apagado, se activa automáticamente al elegir un preset.
          </p>

          {adultPresetNotice && (
            <div className="rounded-lg border border-[#e11d48]/60 bg-[#1b0a10] px-3 py-2 text-[11px] text-[#fecdd3]">
              {adultPresetNotice}
            </div>
          )}

          {onSelectAdultPreset ? (
            <AdultPresetPicker
              selectedId={activeCharacter.adultPresetId || null}
              onSelect={onSelectAdultPreset}
            />
          ) : (
            <p className="text-[11px] text-amber-300">
              No se pudo conectar el selector de presets con el personaje activo.
            </p>
          )}
        </section>

        {/* Creador de presets · Comportamiento adulto */}
        <AdultPresetCreator
          chatConfig={chatConfig}
          onChangeChatConfig={onChangeChatConfig}
        />

        {/* Estado de medios local / Colab */}
        <section className="rounded-xl border border-slate-800 bg-[#131922] p-4 sm:p-6 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
              <ImageIcon className="w-4 h-4 text-violet-300" />
              <span>Medios · Local / Colab GPU</span>
            </div>
            <button
              type="button"
              onClick={() => onRefreshMediaStatus?.()}
              className="min-h-[44px] inline-flex items-center gap-1.5 px-3 rounded-lg border border-slate-700 bg-[#0d1117] text-xs text-slate-200 hover:border-violet-400/60 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Revisar
            </button>
          </div>

          <div
            className={`rounded-lg border p-3 text-xs space-y-1.5 ${
              mediaAvailable
                ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
                : 'border-amber-500/40 bg-amber-500/10 text-amber-200'
            }`}
          >
            <div className="flex flex-wrap items-center gap-2 font-semibold">
              <span>{mediaStatus == null ? 'Consultando…' : mediaAvailable ? 'Imagen lista' : 'Imagen no disponible'}</span>
              <span className="opacity-70">·</span>
              <span>{canGenerateVideo ? 'Video listo' : 'Video no disponible'}</span>
            </div>
            <p className="leading-relaxed break-words">
              {mediaStatus?.reason || 'Tocá Revisar para consultar los motores.'}
            </p>
            {mediaStatus?.imageModel && (
              <p className="text-[11px] opacity-80">
                Imagen: {mediaStatus.imageModel} · Video: {mediaStatus.videoModel}
              </p>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Proveedor de medios
              </label>
              <select
                value={chatConfig.mediaProvider === 'legacy' ? 'local' : (chatConfig.mediaProvider || 'local')}
                onChange={(e) =>
                  onChangeChatConfig({
                    mediaProvider: e.target.value as 'local' | 'colab' | 'local-slideshow',
                  })
                }
                className="w-full min-h-[44px] rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-violet-400"
              >
                <option value="local">Local / Colab GPU (recomendado)</option>
                <option value="colab">Solo Colab GPU</option>
                <option value="local-slideshow">Video slideshow local</option>
              </select>
            </div>
            <div className="rounded-lg border border-slate-800 bg-[#0d1117]/80 p-3 text-xs text-slate-400 flex items-center">
              Sin costo por imagen. Colab se usa si está activo; si no, cae a SD-Turbo local.
            </div>
          </div>
        </section>

        {/* Medios del chat: imagen y video */}
        <section className="rounded-xl border border-slate-800 bg-[#131922] p-4 sm:p-6 space-y-4">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
            <Sparkles className="w-4 h-4 text-violet-300" />
            <span>Medios en el chat · imagen y/o video</span>
          </div>

          {!mediaAvailable && (
            <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
              Imagen no disponible: {mediaStatus?.reason || 'el motor no responde.'}
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Qué generar cuando la escena lo pida
              </label>
              <select
                value={chatConfig.mediaMode || 'image'}
                onChange={(e) =>
                  onChangeChatConfig({
                    mediaMode: e.target.value as ChatMediaMode,
                  })
                }
                className="w-full min-h-[44px] rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-violet-400"
              >
                <option value="off">Sin medios automáticos</option>
                <option value="image" disabled={!mediaAvailable}>Imagen automática</option>
                <option value="video" disabled={!canGenerateVideo}>Solo video</option>
                <option value="both" disabled={!mediaAvailable || !canGenerateVideo}>Imagen y video</option>
              </select>
              <p className="mt-1.5 text-[11px] text-slate-400">
                Solo se habilitan las opciones disponibles ahora.
              </p>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Motor de medios (imagen / video)
              </label>
              <select
                value={chatConfig.mediaProvider === 'legacy' ? 'local' : (chatConfig.mediaProvider || 'local')}
                onChange={(e) =>
                  onChangeChatConfig({
                    mediaProvider: e.target.value as 'local' | 'colab' | 'local-slideshow',
                  })
                }
                className="w-full min-h-[44px] rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-violet-400"
              >
                <option value="local">Local / Colab GPU</option>
                <option value="colab">Solo Colab GPU</option>
                <option value="local-slideshow">Slideshow local</option>
              </select>
              <p className="mt-1.5 text-[11px] text-slate-400">
                Imagen: Colab o SD-Turbo local. Video: Colab si está activo.
              </p>
            </div>

          </div>
        </section>
        {/* Motor de voz (Piper / XTTS local / Colab / Custom) */}
        <section className="rounded-xl border border-slate-800 bg-[#131922] p-4 sm:p-6 space-y-4">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
            <Volume2 className="w-4 h-4 text-violet-300" />
            <span>Motor de Voz · Piper / XTTS local / Colab / Custom</span>
          </div>

          <div className="rounded-lg border border-slate-800 bg-[#0d1117]/80 p-3 space-y-2.5">
            <label className="block text-xs font-medium text-slate-300">
              Selector preguardado de Voz (sin escribir enlace)
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={matchedTtsPreset?.id || ''}
                onChange={(e) => {
                  const found = motorPresets.ttsPresets.find(
                    (p) => p.id === e.target.value
                  );
                  if (!found) return;
                  onChangeTtsConfig({
                    engineMode: found.engineMode,
                    endpointUrl: found.endpointUrl,
                  });
                }}
                className="flex-1 min-w-[180px] min-h-[44px] rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-violet-400"
              >
                <option value="">Personalizado / Manual</option>
                {motorPresets.ttsPresets.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </select>
              {matchedTtsPreset && !matchedTtsPreset.isBuiltin && onChangeMotorPresets && (
                <button
                  type="button"
                  onClick={() =>
                    onChangeMotorPresets({
                      ...motorPresets,
                      ttsPresets: motorPresets.ttsPresets.filter(
                        (p) => p.id !== matchedTtsPreset.id
                      ),
                    })
                  }
                  className="inline-flex items-center gap-1 px-2.5 py-2 text-xs rounded-lg border border-red-800/60 text-red-300 hover:bg-red-950/40 cursor-pointer"
                  title="Quitar del selector"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
            {onChangeMotorPresets && (
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={newTtsPresetLabel}
                  onChange={(e) => setNewTtsPresetLabel(e.target.value)}
                  placeholder="Nombre para guardar el motor de voz actual..."
                  className="flex-1 min-w-[200px] rounded-lg bg-[#0d1117] border border-slate-800 px-2.5 py-1.5 text-xs text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-violet-400"
                />
                <button
                  type="button"
                  onClick={handleSaveTtsPreset}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-violet-400/40 bg-violet-400/10 text-violet-200 hover:bg-violet-400/20 cursor-pointer"
                >
                  <BookmarkPlus className="w-3.5 h-3.5" />
                  <span>Guardar en selector</span>
                </button>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() =>
                onChangeTtsConfig({
                  engineMode: 'chatterbox',
                  endpointUrl: 'http://127.0.0.1:8004',
                })
              }
              className="px-3 py-1.5 text-xs rounded-md border border-slate-700 bg-slate-800/70 text-slate-200 hover:border-slate-600 cursor-pointer"
            >
              Usar Piper local :8004
            </button>
            <button
              type="button"
              onClick={() =>
                onChangeTtsConfig({
                  engineMode: 'chatterbox',
                  endpointUrl: 'https://tts-delivery.onrender.com/v1/audio/speech',
                })
              }
              className={`px-3 py-1.5 text-xs font-medium rounded-md border cursor-pointer ${
                ttsConfig.engineMode === 'chatterbox' &&
                ttsConfig.endpointUrl.includes('tts-delivery.onrender.com')
                  ? 'border-violet-300 bg-violet-400 text-slate-950 font-semibold'
                  : 'border-slate-700 bg-slate-800/70 text-slate-200 hover:border-slate-600'
              }`}
            >
              Usar Render (tts-delivery.onrender.com/v1/audio/speech)
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Motor principal
              </label>
              <select
                value={ttsConfig.engineMode}
                onChange={(e) =>
                  onChangeTtsConfig({
                    engineMode: e.target.value as
                      | 'chatterbox'
                      | 'elevenlabs'
                      | 'custom',
                  })
                }
                className="w-full min-h-[44px] rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-violet-400"
              >
                <option value="chatterbox">
                  Voz local · Piper / XTTS (esta VPS, sin cuota)
                </option>
                <option value="elevenlabs">ElevenLabs (voz clonada)</option>
                <option value="custom">Endpoint TTS custom</option>
              </select>
            </div>

            {ttsConfig.engineMode === 'elevenlabs' ? (
              <div className="rounded-lg border border-slate-800 bg-[#0d1117] px-3.5 py-2.5 flex flex-col justify-center space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-slate-200">
                    ElevenLabs API · Voces clonadas
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleLoadElevenLabsVoices(true)}
                    disabled={loadingEleven}
                    className="text-xs text-violet-300 hover:text-violet-200 disabled:opacity-50 cursor-pointer"
                  >
                    {loadingEleven ? 'Cargando...' : 'Actualizar voces'}
                  </button>
                </div>
                <p className="text-xs text-slate-400">
                  {serverInfo?.hasElevenLabsKey
                    ? elevenVoices.length > 0
                      ? `${elevenVoices.length} voces disponibles en tu cuenta.`
                      : 'ELEVENLABS_API_KEY activa en el servidor.'
                    : 'Falta ELEVENLABS_API_KEY en el archivo .env de tu VPS.'}
                </p>
                {elevenError && (
                  <p className="text-xs text-red-300">{elevenError}</p>
                )}
              </div>
            ) : (
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">
                  URL del servidor de voz
                </label>
                <input
                  type="text"
                  value={ttsConfig.endpointUrl}
                  onChange={(e) =>
                    onChangeTtsConfig({ endpointUrl: e.target.value })
                  }
                  placeholder={
                    serverInfo?.chatterboxUrlConfigured ||
                    'https://tts-delivery.onrender.com/v1/audio/speech (o http://127.0.0.1:8004)'
                  }
                  className="w-full min-h-[44px] rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm font-mono-tabular text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-violet-400"
                />
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Qué texto leer en voz alta
              </label>
              <select
                value={ttsConfig.textFilter}
                onChange={(e) =>
                  onChangeTtsConfig({
                    textFilter: e.target.value as
                      | 'all'
                      | 'dialogue_only'
                      | 'strip_asterisks',
                  })
                }
                className="w-full min-h-[44px] rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-violet-400"
              >
                <option value="strip_asterisks">
                  Quitar *acciones* (leer narración y diálogo)
                </option>
                <option value="dialogue_only">Solo texto entre "comillas"</option>
                <option value="all">Leer todo el mensaje completo</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Voz por defecto de respaldo
              </label>
              <select
                value={ttsConfig.defaultVoiceId}
                onChange={(e) =>
                  onChangeTtsConfig({ defaultVoiceId: e.target.value })
                }
                className="w-full min-h-[44px] rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-violet-400"
              >
                {renderVoices.length > 0 && (
                  <optgroup label="Render · voces clonadas">
                    {renderVoices.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.name} (Render)
                      </option>
                    ))}
                  </optgroup>
                )}
                {elevenVoices.length > 0 && (
                  <optgroup label="Tus voces de ElevenLabs">
                    {elevenVoices.map((v) => (
                      <option key={v.voice_id} value={v.voice_id}>
                        {v.name} ({v.category === 'cloned' ? 'Clonada' : v.category})
                      </option>
                    ))}
                  </optgroup>
                )}
                <optgroup label="Voces Piper locales">
                  {PRESET_VOICES.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.label}
                    </option>
                  ))}
                </optgroup>
              </select>
            </div>
          </div>

          {/* Live Voice Test */}
          <div className="pt-4 border-t border-slate-800 space-y-3">
            <label className="block text-xs font-medium text-slate-300">
              Probar voz actual de {activeCharacter.name} (
              {activeCharacter.voiceWavFile || activeCharacter.voiceId})
            </label>
            <div className="flex flex-col sm:flex-row gap-3">
              <input
                type="text"
                value={testPhrase}
                onChange={(e) => setTestPhrase(e.target.value)}
                className="flex-1 rounded-lg bg-[#0d1117] border border-slate-700/80 px-3.5 py-2 text-sm text-slate-100 focus:outline-none focus:border-violet-400"
              />
              <button
                type="button"
                onClick={() => void handleRunTtsTest()}
                disabled={testingTts || !testPhrase.trim()}
                className="inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg bg-violet-400 text-slate-950 hover:bg-violet-300 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
              >
                {testingTts ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Play className="w-3.5 h-3.5" />
                )}
                <span>{testingTts ? 'Generando...' : 'Probar voz'}</span>
              </button>
            </div>

            {testResult && (
              <div
                className={`rounded-lg border px-4 py-3 text-xs space-y-2 ${
                  testResult.ok
                    ? 'border-emerald-700/60 bg-emerald-950/30 text-emerald-200'
                    : 'border-red-800/70 bg-red-950/40 text-red-200'
                }`}
              >
                <p className="font-mono-tabular">{testResult.message}</p>
                {testResult.audioUrl && (
                  <audio
                    controls
                    src={testResult.audioUrl}
                    className="w-full h-9"
                  />
                )}
              </div>
            )}
          </div>
        </section>

        {/* Single-File Unified Workspace */}
        <section className="rounded-xl border border-slate-800 bg-[#131922] p-4 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
              <FileJson className="w-4 h-4 text-violet-300" />
              <span>Un solo archivo para rellenar y cargar todo</span>
            </div>

            <a
              href="/mundo-unificado.json"
              download="mundo-unificado.json"
              className="text-xs text-violet-300 hover:text-violet-200"
            >
              Descargar plantilla limpia
            </a>
          </div>

          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              onClick={onExportUnifiedJson}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg bg-violet-400 text-slate-950 hover:bg-violet-300 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Descargar todo en 1 JSON</span>
            </button>

            <input
              ref={fileRef}
              type="file"
              accept=".json,application/json"
              className="hidden"
              onChange={(e) => {
                void handleLoadFile(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-lg border border-slate-700 bg-slate-800 text-slate-100 hover:bg-slate-700 cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>Cargar archivo JSON completo</span>
            </button>

            <button
              type="button"
              onClick={() => void onRestoreStarterCami()}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-lg border border-slate-700 bg-slate-800/70 text-slate-200 hover:bg-slate-700 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Restaurar Cami + Mundo de Cami</span>
            </button>

            {!confirmResetZero ? (
              <button
                type="button"
                onClick={() => setConfirmResetZero(true)}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-lg border border-red-800/60 text-red-300 hover:bg-red-950/40 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Borrar todo y empezar de cero</span>
              </button>
            ) : (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    void onResetFromZero().then(() => {
                      setConfirmResetZero(false);
                      setBundleMsg({
                        ok: true,
                        text: 'Se borró todo. Empezaste limpio desde cero con tu perfil de usuario.',
                      });
                    });
                  }}
                  className="px-3.5 py-2 text-xs font-semibold rounded-lg bg-red-600 text-white hover:bg-red-500 cursor-pointer"
                >
                  Confirmar borrado total
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmResetZero(false)}
                  className="px-3 py-2 text-xs rounded-lg border border-slate-700 text-slate-300 hover:bg-slate-800 cursor-pointer"
                >
                  Cancelar
                </button>
              </div>
            )}
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs font-medium text-slate-300">
                O pega / edita aquí tu JSON único directamente:
              </label>
              <button
                type="button"
                onClick={() => setJsonDraft(unifiedJsonPreview)}
                className="text-xs text-slate-400 hover:text-violet-200 cursor-pointer"
              >
                Cargar JSON actual para editar
              </button>
            </div>
            <textarea
              value={jsonDraft}
              onChange={(e) => setJsonDraft(e.target.value)}
              rows={6}
              placeholder='Pega aquí el contenido de mundo-unificado.json...'
              className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-xs font-mono-tabular text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-violet-400"
            />
            <div className="flex justify-end">
              <button
                type="button"
                disabled={!jsonDraft.trim()}
                onClick={handleApplyPastedJson}
                className="px-4 py-2 text-xs font-semibold rounded-lg bg-violet-400 text-slate-950 hover:bg-violet-300 disabled:opacity-40 cursor-pointer"
              >
                Aplicar JSON pegado
              </button>
            </div>
          </div>

          {bundleMsg && (
            <div
              className={`rounded-lg border px-4 py-3 text-xs ${
                bundleMsg.ok
                  ? 'border-emerald-700/60 bg-emerald-950/30 text-emerald-200'
                  : 'border-red-800/70 bg-red-950/40 text-red-200'
              }`}
            >
              {bundleMsg.text}
            </div>
          )}
        </section>

      </div>
    </div>
  );
}
