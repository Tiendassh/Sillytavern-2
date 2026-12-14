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
  ImageGenSource,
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
  mediaStatus = null,
  onRefreshMediaStatus,
}: SettingsViewProps) {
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
  const [testingImage, setTestingImage] = useState(false);
  const [imageTestResult, setImageTestResult] = useState<{
    ok: boolean;
    message: string;
    models?: string[];
  } | null>(null);
  const [newChatPresetLabel, setNewChatPresetLabel] = useState('');
  const [newImagePresetLabel, setNewImagePresetLabel] = useState('');
  const [newTtsPresetLabel, setNewTtsPresetLabel] = useState('');

  const [detectingTts, setDetectingTts] = useState(false);
  const [detectedTtsUrls, setDetectedTtsUrls] = useState<string[]>([]);
  const [ttsDetectMsg, setTtsDetectMsg] = useState<string | null>(null);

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

  const handleDetectChatterbox = async () => {
    setDetectingTts(true);
    setTtsDetectMsg(null);
    try {
      const res = await apiFetch('/api/tts/detect');
      const data = (await res.json()) as {
        configured?: string;
        found?: Array<{ url: string; status: number }>;
      };
      const urls = (data.found || []).map((f) => f.url);
      setDetectedTtsUrls(urls);
      if (urls.length > 0) {
        onChangeTtsConfig({
          engineMode: 'chatterbox',
          endpointUrl: urls[0],
        });
        setTtsDetectMsg(`Chatterbox detectado y seleccionado: ${urls[0]}`);
      } else {
        setTtsDetectMsg(
          'No se detectó ningún Chatterbox local en los puertos 8004/8005/8001/5000/7860. Si está en Render o en otro puerto, escribe la URL manualmente.'
        );
      }
    } catch {
      setTtsDetectMsg('No se pudo consultar los puertos locales de Chatterbox.');
    } finally {
      setDetectingTts(false);
    }
  };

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

  const handleUseGeminiIntegrado = () => {
    onChangeChatConfig({
      provider: 'gemini',
      geminiModel: chatConfig.geminiModel || 'gemini-4-hydrogen',
    });
    setModelDetectError(null);
    setChatTestResult(null);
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

  const usingGemini = chatConfig.provider === 'gemini';
  const usingOpenRouter = !usingGemini && isOpenRouterEndpoint(chatConfig.customBaseUrl);

  const handleTestChatConnection = async () => {
    setTestingChat(true);
    setChatTestResult(null);
    try {
      const customBaseUrl = normalizeChatBaseUrl(chatConfig.customBaseUrl);
      const modelName = usingGemini
        ? chatConfig.geminiModel || 'gemini-4-hydrogen'
        : chatConfig.customModel.trim() ||
          (isOpenRouterEndpoint(customBaseUrl)
            ? DEFAULT_OPENROUTER_MODEL
            : serverInfo?.envCustomChatModel || 'qwen-uncensored');

      if (!usingGemini && !isOpenRouterEndpoint(customBaseUrl)) {
        void handleValidateOllamaModel(customBaseUrl, modelName);
      }

      const res = await apiFetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: chatConfig.provider,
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

  const handleTestAutomatic1111 = async () => {
    setTestingImage(true);
    setImageTestResult(null);
    try {
      const targetUrl =
        imageConfig.endpointUrl.trim() || serverInfo?.defaultImageEndpointUrl || '';
      const res = await apiFetch('/api/photos/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ endpointUrl: targetUrl }),
      });
      const rawTestText = await res.text();
      let data: {
        ok?: boolean;
        modelsCount?: number;
        models?: string[];
        error?: string;
      } = {};
      if (rawTestText) {
        try {
          data = JSON.parse(rawTestText) as typeof data;
        } catch {
          throw new Error(
            `Automatic1111 devolvió respuesta no JSON (HTTP ${res.status}). Verifica que el túnel de Colab siga encendido.`
          );
        }
      }
      if (!res.ok || !data.ok) {
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      const list = Array.isArray(data.models) ? data.models : [];
      setImageTestResult({
        ok: true,
        message:
          list.length > 0
            ? `Automatic1111 conectado (200 OK). Modelos SD detectados: ${list.length}.`
            : 'Automatic1111 respondió 200 OK en /sdapi/v1/sd-models.',
        models: list,
      });
    } catch (err) {
      setImageTestResult({
        ok: false,
        message:
          err instanceof Error
            ? err.message
            : 'No se pudo conectar a Automatic1111.',
      });
    } finally {
      setTestingImage(false);
    }
  };

  const matchedTtsPreset = motorPresets.ttsPresets.find(
    (p) =>
      p.engineMode === ttsConfig.engineMode &&
      (p.endpointUrl || '').trim().replace(/\/+$/, '') ===
        (ttsConfig.endpointUrl || '').trim().replace(/\/+$/, '')
  );

  const matchedChatPreset = motorPresets.chatPresets.find((p) => {
    if (p.provider !== chatConfig.provider) return false;
    if (p.provider === 'gemini') {
      return (p.geminiModel || 'gemini-4-hydrogen') === (chatConfig.geminiModel || 'gemini-4-hydrogen');
    }
    return (
      normalizeChatBaseUrl(p.customBaseUrl || '') === normalizeChatBaseUrl(chatConfig.customBaseUrl || '') &&
      (p.customModel || '').trim() === (chatConfig.customModel || '').trim()
    );
  });

  // El selector se limita a lo que puede funcionar en esta VPS: Ollama local,
  // OpenRouter y (solo con key) Gemini. Se ocultan tuneles muertos y duplicados.
  const isSelectableChatPreset = (p: SavedChatMotorPreset): boolean => {
    if (p.provider === 'gemini') return Boolean(serverInfo?.hasGeminiKey);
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
      (chatConfig.provider === 'gemini'
        ? `Gemini · ${chatConfig.geminiModel}`
        : `${chatConfig.customModel || 'Ollama'} (${normalizeChatBaseUrl(chatConfig.customBaseUrl)})`);
    const created: SavedChatMotorPreset = {
      id: `chat-custom-${Date.now().toString(36)}`,
      label,
      provider: chatConfig.provider,
      geminiModel: chatConfig.geminiModel,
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
      (imageConfig.source === 'gemini'
        ? 'Gemini Imagen'
        : `Automatic1111 (${cleanUrl || 'sin URL'})`);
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
    <div className="h-full overflow-y-auto px-6 py-8 bg-[#0d1117]">
      <div className="max-w-4xl mx-auto space-y-8">
        <div>
          <h1 className="font-display text-2xl font-semibold text-slate-100">
            Motores (Llama / Stable Diffusion / Voz) y Backup
          </h1>
          <p className="mt-1.5 text-sm text-slate-400 max-w-2xl">
            Elegí tus modelos locales o de Colab para texto (Llama / Ollama), imágenes (Stable Diffusion / Automatic1111) y voz (Chatterbox / ElevenLabs), o guardá una copia JSON abajo.
          </p>
        </div>

        {/* Chat Model Configuration (Gemini Integrado, Ollama / Google Colab u OpenRouter) */}
        <section className="rounded-xl border border-slate-800 bg-[#131922] p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
              <Cpu className="w-4 h-4 text-violet-300" />
              <span>
                {usingGemini
                  ? 'Modelo de Chat · Gemini Integrado'
                  : usingOpenRouter
                    ? 'Modelo de Chat · OpenRouter'
                    : 'Modelo de Chat · Ollama / Google Colab'}
              </span>
            </div>
            <span className="text-xs font-mono-tabular text-emerald-300">
              {usingGemini
                ? chatConfig.geminiModel
                : usingOpenRouter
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
                    provider: found.provider,
                    ...(found.geminiModel ? { geminiModel: found.geminiModel } : {}),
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
                className="flex-1 min-w-[220px] rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-violet-400"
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
                  !usingGemini && !usingOpenRouter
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
                onClick={handleUseGeminiIntegrado}
                className={`px-3 py-1.5 text-xs font-semibold rounded-md border cursor-pointer ${
                  usingGemini
                    ? 'bg-emerald-500 text-slate-950 border-emerald-400'
                    : 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/25'
                }`}
              >
                Usar Gemini Integrado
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
                      const isGeminiProbe = w.provider === 'gemini' || w.providerLabel === 'Gemini' || w.baseUrl === 'gemini';
                      const active = isGeminiProbe
                        ? chatConfig.provider === 'gemini' && chatConfig.geminiModel === w.model
                        : chatConfig.provider === 'custom' &&
                          chatConfig.customModel === w.model &&
                          normalizeChatBaseUrl(chatConfig.customBaseUrl) ===
                            normalizeChatBaseUrl(w.baseUrl);
                      return (
                        <button
                          key={`${w.baseUrl}::${w.model}`}
                          type="button"
                          onClick={() => {
                            if (isGeminiProbe) {
                              onChangeChatConfig({
                                provider: 'gemini',
                                geminiModel:
                                  w.model === 'gemini-3.1-flash-lite' ||
                                  w.model === 'gemini-3.5-flash-lite'
                                    ? w.model
                                    : 'gemini-4-hydrogen',
                              });
                            } else {
                              onChangeChatConfig({
                                provider: 'custom',
                                customBaseUrl: normalizeChatBaseUrl(w.baseUrl),
                                customModel: w.model,
                              });
                            }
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

            {usingGemini && (
              <div className="space-y-3 rounded-lg border border-slate-800 bg-[#0d1117]/70 p-3.5">
                <p
                  className={`text-xs rounded-lg px-3 py-2 border ${
                    serverInfo?.hasGeminiKey
                      ? 'text-emerald-200 bg-emerald-950/30 border-emerald-700/60'
                      : 'text-violet-200 bg-violet-950/30 border-violet-800/50'
                  }`}
                >
                  {serverInfo?.hasGeminiKey
                    ? 'Proveedor activo: Gemini Integrado. Podés cambiar a Ollama / Llama o Colab en cualquier momento usando el selector o los botones de arriba.'
                    : 'Falta GEMINI_API_KEY en el servidor.'}
                </p>
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">
                    Modelo de Gemini Integrado
                  </label>
                  <select
                    value={chatConfig.geminiModel || 'gemini-4-hydrogen'}
                    onChange={(e) =>
                      onChangeChatConfig({
                        provider: 'gemini',
                        geminiModel:
                          e.target.value === 'gemini-3.1-flash-lite' ||
                          e.target.value === 'gemini-3.5-flash-lite'
                            ? e.target.value
                            : 'gemini-4-hydrogen',
                      })
                    }
                    className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm font-mono-tabular text-slate-100 focus:outline-none focus:border-violet-400"
                  >
                    <option value="gemini-4-hydrogen">gemini-4-hydrogen</option>
                    <option value="gemini-3.1-flash-lite">gemini-3.1-flash-lite</option>
                    <option value="gemini-3.5-flash-lite">gemini-3.5-flash-lite</option>
                  </select>
                </div>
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
                  Pegá <span className="font-mono-tabular text-slate-300">http://127.0.0.1:11434</span> para Ollama local (en tu PC o VPS) o la URL de túnel Cloudflare de Kaggle/Colab (<span className="font-mono-tabular text-slate-300">https://...trycloudflare.com</span>). Nota: desde el preview web de AI Studio en la nube, <span className="font-mono-tabular text-slate-300">127.0.0.1:11434</span> no llega a tu máquina salvo que uses un túnel HTTPS o lo abras directo en tu VPS puerto 8010.
                </p>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">
                    {usingOpenRouter ? 'Endpoint OpenRouter' : 'Endpoint Ollama / Kaggle / Cloudflare'}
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
                    placeholder="http://127.0.0.1:11434 o https://....trycloudflare.com"
                    className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm font-mono-tabular text-slate-100 focus:outline-none focus:border-violet-400"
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
                    className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm font-mono-tabular text-slate-100 focus:outline-none focus:border-violet-400"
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
                    className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm font-mono-tabular text-slate-100 focus:outline-none focus:border-violet-400"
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
                  className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm font-mono-tabular text-slate-100 focus:outline-none focus:border-violet-400"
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
                      : usingGemini
                        ? 'Probar conexión con Gemini'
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
              className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-violet-400"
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
                className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-violet-400"
              />
            </div>
          </div>

          <div className="pt-3 border-t border-slate-800 flex flex-wrap gap-6 text-xs text-slate-300 font-mono-tabular">
            <div className="flex items-center gap-2">
              <CheckCircle2
                className={`w-3.5 h-3.5 ${
                  serverInfo?.hasGeminiKey ? 'text-emerald-400' : 'text-slate-500'
                }`}
              />
              <span>GEMINI_API_KEY</span>
            </div>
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
              <span>CHATTERBOX_URL</span>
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

        {/* Image Generation (Automatic1111 / Google Colab or Gemini) */}
        <section className="rounded-xl border border-slate-800 bg-[#131922] p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
              <ImageIcon className="w-4 h-4 text-violet-300" />
              <span>Generación de Imágenes · Automatic1111 (Colab) / Gemini</span>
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
              Selector preguardado de Motor de Imagen (sin escribir enlace)
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={matchedImagePreset?.id || ''}
                onChange={(e) => {
                  const found = selectableImagePresets.find(
                    (p) => p.id === e.target.value
                  );
                  if (!found) return;
                  onChangeImageConfig({
                    source: found.source,
                    endpointUrl: found.endpointUrl,
                    ...(found.width ? { width: found.width } : {}),
                    ...(found.height ? { height: found.height } : {}),
                    ...(found.steps ? { steps: found.steps } : {}),
                    ...(found.cfgScale ? { cfgScale: found.cfgScale } : {}),
                    ...(found.samplerName ? { samplerName: found.samplerName } : {}),
                  });
                  setImageTestResult(null);
                }}
                className="flex-1 min-w-[220px] rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-violet-400"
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
                  placeholder="Nombre para guardar enlace actual (ej. Colab RealVisXL)..."
                  className="flex-1 min-w-[200px] rounded-lg bg-[#0d1117] border border-slate-800 px-2.5 py-1.5 text-xs text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-violet-400"
                />
                <button
                  type="button"
                  onClick={handleSaveImagePreset}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-violet-400/40 bg-violet-400/10 text-violet-200 hover:bg-violet-400/20 cursor-pointer"
                >
                  <BookmarkPlus className="w-3.5 h-3.5" />
                  <span>Guardar en selector</span>
                </button>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Fuente de generación
              </label>
              <select
                value={imageConfig.source}
                onChange={(e) =>
                  onChangeImageConfig({
                    source: e.target.value as ImageGenSource,
                  })
                }
                className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-violet-400"
              >
                <option value="auto">Automático (Automatic1111 si hay URL, sino Gemini)</option>
                <option value="automatic1111">Automatic1111 (Colab / Local /sdapi)</option>
                <option value="gemini">Gemini Imagen integrado</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                URL de Automatic1111 (Notebook Colab / Local)
              </label>
              <input
                type="url"
                value={imageConfig.endpointUrl}
                onChange={(e) =>
                  onChangeImageConfig({ endpointUrl: e.target.value })
                }
                placeholder="https://....trycloudflare.com o http://127.0.0.1:7860"
                className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm font-mono-tabular text-slate-100 focus:outline-none focus:border-violet-400"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              disabled={testingImage}
              onClick={() => void handleTestAutomatic1111()}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg bg-violet-400 text-slate-950 hover:bg-violet-300 disabled:opacity-50 cursor-pointer"
            >
              {testingImage ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Play className="w-3.5 h-3.5" />
              )}
              <span>
                {testingImage
                  ? 'Probando Automatic1111...'
                  : 'Probar Automatic1111 (/sdapi/v1/sd-models)'}
              </span>
            </button>
            <span className="text-xs text-slate-400">
              Primera imagen ~2 min (carga modelo en VRAM); luego 20-30 s. La URL de Colab cambia en cada sesión y no tiene auth (no la publiques).
            </span>
          </div>

          {imageTestResult && (
            <div
              className={`rounded-lg border px-4 py-3 text-xs space-y-1.5 ${
                imageTestResult.ok
                  ? 'border-emerald-700/60 bg-emerald-950/30 text-emerald-200'
                  : 'border-red-800/70 bg-red-950/40 text-red-200'
              }`}
            >
              <p>{imageTestResult.message}</p>
              {imageTestResult.models && imageTestResult.models.length > 0 && (
                <p className="font-mono-tabular text-[11px] text-emerald-300/90 break-words">
                  Checkpoints: {imageTestResult.models.join(' · ')}
                </p>
              )}
            </div>
          )}

          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">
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
                className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-2.5 py-1.5 text-sm font-mono-tabular text-slate-100 focus:outline-none focus:border-violet-400"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">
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
                className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-2.5 py-1.5 text-sm font-mono-tabular text-slate-100 focus:outline-none focus:border-violet-400"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">
                Steps
              </label>
              <input
                type="number"
                min={4}
                max={80}
                value={imageConfig.steps}
                onChange={(e) =>
                  onChangeImageConfig({ steps: Number(e.target.value) || 28 })
                }
                className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-2.5 py-1.5 text-sm font-mono-tabular text-slate-100 focus:outline-none focus:border-violet-400"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">
                CFG Scale
              </label>
              <input
                type="number"
                min={1}
                max={20}
                step={0.5}
                value={imageConfig.cfgScale}
                onChange={(e) =>
                  onChangeImageConfig({ cfgScale: Number(e.target.value) || 6 })
                }
                className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-2.5 py-1.5 text-sm font-mono-tabular text-slate-100 focus:outline-none focus:border-violet-400"
              />
            </div>
            <div className="col-span-2 sm:col-span-1">
              <label className="block text-xs font-medium text-slate-300 mb-1">
                Sampler
              </label>
              <input
                type="text"
                value={imageConfig.samplerName}
                onChange={(e) =>
                  onChangeImageConfig({ samplerName: e.target.value })
                }
                placeholder="DPM++ 2M Karras"
                className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-2.5 py-1.5 text-sm font-mono-tabular text-slate-100 focus:outline-none focus:border-violet-400"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Style (se suma al prompt)
              </label>
              <textarea
                rows={2}
                value={imageConfig.stylePrompt}
                onChange={(e) =>
                  onChangeImageConfig({ stylePrompt: e.target.value })
                }
                className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-xs font-mono-tabular text-slate-100 focus:outline-none focus:border-violet-400"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Negative Prompt
              </label>
              <textarea
                rows={2}
                value={imageConfig.negativePrompt}
                onChange={(e) =>
                  onChangeImageConfig({ negativePrompt: e.target.value })
                }
                className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-xs font-mono-tabular text-slate-100 focus:outline-none focus:border-violet-400"
              />
            </div>
          </div>
        </section>

        {/* Perfil de rol (data/prompt-profiles.json) */}
        <section className="rounded-xl border border-slate-800 bg-[#131922] p-6 space-y-5">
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
              className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-violet-400"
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

        {/* Proveedor de medios (OpenRouter) */}
        <section className="rounded-xl border border-slate-800 bg-[#131922] p-6 space-y-5">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
            <ImageIcon className="w-4 h-4 text-violet-300" />
            <span>Proveedor de medios · OpenRouter</span>
          </div>

          <div
            className={`rounded-lg border p-3 text-xs space-y-1 ${
              mediaStatus?.canGenerateImage
                ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
                : 'border-amber-500/40 bg-amber-500/10 text-amber-200'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold">
                {mediaStatus == null
                  ? 'Sin datos del proveedor'
                  : mediaStatus.canGenerateImage
                    ? 'OpenRouter listo'
                    : 'OpenRouter sin saldo para medios'}
              </span>
              <button
                type="button"
                onClick={() => onRefreshMediaStatus?.()}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white/10 hover:bg-white/20 text-[11px] font-semibold cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
                Revisar
              </button>
            </div>
            <p className="leading-relaxed break-words">
              {mediaStatus?.reason ||
                'Tocá "Revisar" para consultar la clave y el saldo de OpenRouter.'}
            </p>
            {mediaStatus && typeof mediaStatus.balanceUsd === 'number' && (
              <p className="text-[11px] opacity-80">
                Saldo: US$ {mediaStatus.balanceUsd.toFixed(4)} · imagen: {mediaStatus.imageModel} ·
                video: {mediaStatus.videoModel}
              </p>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Proveedor de imagen y video
              </label>
              <select
                value={chatConfig.mediaProvider || 'openrouter'}
                onChange={(e) =>
                  onChangeChatConfig({
                    mediaProvider: e.target.value as 'openrouter' | 'legacy',
                  })
                }
                className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-violet-400"
              >
                <option value="openrouter">OpenRouter (recomendado)</option>
                <option value="legacy">Legacy: Automatic1111 / AnimateDiff (Kaggle)</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Modelo de imagen (OpenRouter)
              </label>
              <input
                type="text"
                value={chatConfig.openrouterImageModel || ''}
                onChange={(e) =>
                  onChangeChatConfig({ openrouterImageModel: e.target.value })
                }
                placeholder="google/gemini-3.1-flash-image"
                className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm font-mono-tabular text-slate-100 focus:outline-none focus:border-violet-400"
              />
            </div>

            <div className="md:col-span-2">
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Modelo de video (OpenRouter)
              </label>
              <input
                type="text"
                value={chatConfig.openrouterVideoModel || ''}
                onChange={(e) =>
                  onChangeChatConfig({ openrouterVideoModel: e.target.value })
                }
                placeholder="google/gemini-omni-1.2-flash"
                className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm font-mono-tabular text-slate-100 focus:outline-none focus:border-violet-400"
              />
              <p className="mt-1.5 text-[11px] text-slate-400">
                Se usa para «Grabame un video» y «Generar avatar en video». Si el campo queda vacío
                se usa google/gemini-omni-1.2-flash.
              </p>
            </div>
          </div>
        </section>

        {/* Medios del chat: imagen y video */}
        <section className="rounded-xl border border-slate-800 bg-[#131922] p-6 space-y-5">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
            <Sparkles className="w-4 h-4 text-violet-300" />
            <span>Medios en el chat · imagen y/o video</span>
          </div>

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
                className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-violet-400"
              >
                <option value="off">Sin medios automáticos (solo texto y voz)</option>
                <option value="image">Imagen automática en escenas</option>
                <option value="video">Video automático (solo proveedor legacy)</option>
                <option value="both">Imagen y video automáticos</option>
              </select>
              <p className="mt-1.5 text-[11px] text-slate-400">
                Los botones «Mandame una foto», «Grabame un video» y «Generar avatar en video»
                del chat funcionan siempre, sin importar este modo. El modo automático solo decide
                si además se generan medios solos durante la conversación.
              </p>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                URL de video del proveedor legacy (Automatic1111 + AnimateDiff)
              </label>
              <input
                type="url"
                value={chatConfig.videoEndpointUrl || ''}
                onChange={(e) =>
                  onChangeChatConfig({ videoEndpointUrl: e.target.value })
                }
                placeholder="https://....trycloudflare.com o http://127.0.0.1:7860"
                className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm font-mono-tabular text-slate-100 focus:outline-none focus:border-violet-400"
              />
              <p className="mt-1.5 text-[11px] text-slate-400">
                Si queda vacía se usa la URL del servicio Kaggle "sd" registrado por el notebook.
              </p>
            </div>
          </div>
        </section>
        {/* Chatterbox & Voice Setup */}
        <section className="rounded-xl border border-slate-800 bg-[#131922] p-6 space-y-5">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
            <Volume2 className="w-4 h-4 text-violet-300" />
            <span>Motor de Voz (Chatterbox .wav + Voz Integrada)</span>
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
                className="flex-1 min-w-[220px] rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-violet-400"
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
                  placeholder="Nombre para guardar enlace actual (ej. Chatterbox VPS)..."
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
              onClick={() => void handleDetectChatterbox()}
              disabled={detectingTts}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/25 disabled:opacity-50 cursor-pointer"
            >
              {detectingTts && <Loader2 className="w-3 h-3 animate-spin" />}
              <span>Detectar Chatterbox en la VPS</span>
            </button>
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
              Usar local :8004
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

          {detectedTtsUrls.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {detectedTtsUrls.map((u) => (
                <button
                  key={u}
                  type="button"
                  onClick={() =>
                    onChangeTtsConfig({ engineMode: 'chatterbox', endpointUrl: u })
                  }
                  className={`px-2.5 py-1 text-xs font-mono-tabular rounded border cursor-pointer ${
                    ttsConfig.endpointUrl === u
                      ? 'bg-violet-400 text-slate-950 border-violet-300 font-semibold'
                      : 'bg-[#0d1117] text-slate-300 border-slate-700 hover:border-slate-500'
                  }`}
                >
                  {u}
                </button>
              ))}
            </div>
          )}

          {ttsDetectMsg && (
            <p className="text-xs text-violet-200">{ttsDetectMsg}</p>
          )}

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
                      | 'gemini'
                      | 'custom',
                  })
                }
                className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-violet-400"
              >
                <option value="chatterbox">
                  Render TTS (tts-delivery.onrender.com/v1/audio/speech)
                </option>
                <option value="elevenlabs">
                  ElevenLabs directo (API Key local)
                </option>
                <option value="gemini">
                  Voz integrada Gemini (sin servidor GPU)
                </option>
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
                  URL de tu servidor Chatterbox / Render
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
                  className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm font-mono-tabular text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-violet-400"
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
                className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-violet-400"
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
                className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-violet-400"
              >
                {renderVoices.length > 0 && (
                  <optgroup label="Render · Chatterbox / Replicate (Clonadas)">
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
                <optgroup label="Voces integradas (Gemini / Render)">
                  {PRESET_VOICES.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.label}
                    </option>
                  ))}
                </optgroup>
              </select>
            </div>
          </div>

          <label className="flex items-center gap-2.5 text-xs text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={ttsConfig.fallbackToGemini}
              onChange={(e) =>
                onChangeTtsConfig({ fallbackToGemini: e.target.checked })
              }
              className="accent-violet-400 w-4 h-4"
            />
            <span>
              Si Chatterbox no está encendido o falta CHATTERBOX_URL, usar automáticamente la voz integrada de Gemini como respaldo.
            </span>
          </label>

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
        <section className="rounded-xl border border-slate-800 bg-[#131922] p-6 space-y-5">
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
