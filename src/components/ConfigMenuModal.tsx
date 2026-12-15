import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  FileJson,
  Info,
  Loader2,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Settings,
  Sparkles,
  Square,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {
  AutodetectChatResponse,
  CharacterCard,
  ChatMediaMode,
  ChatMessage,
  ChatModelConfig,
  ChatProvider,
  ImageGenConfig,
  ImageGenSource,
  MediaProviderStatus,
  ModelValidationResult,
  MotorPresetCollection,
  SceneState,
  UserPersona,
  UserProfile,
  WorldInfo,
} from '../types/tavern';
import { DEFAULT_MOTOR_PRESET_COLLECTION } from '../data/presets';
import {
  assemblePromptPreviewBlocks,
  clampParamValue,
  computeStudioConfigDiff,
  createDefaultModelParams,
  createDefaultPromptBlock,
  createDefaultStudioConfig,
  formatReadableStop,
  formatStopDisplayEscaped,
  getRamCompatibilityWarnings,
  isModelOverRamBudget,
  PARAM_SPEC_MAP,
  PARAM_SPECS,
  RAM_BUDGET_PRESETS,
  resolveStopSequenceForRuntime,
  validateImportedPresetJson,
  validateModelParams,
  validateParamValue,
  validateStudioConfig,
  type CharacterPromptBlock,
  type ModelParamBlock,
  type NumericParamKey,
  type OllamaModelInfo,
  type OllamaPanelPreset,
  type OllamaStudioConfig,
} from '../utils/ollamaConfigSchema';
import { applyTavernMacros } from '../utils/tavernHelpers';
import {
  DEFAULT_OPENROUTER_MODEL,
  getCharacterAddressName,
  isOpenRouterEndpoint,
  normalizeChatBaseUrl,
} from '../utils/roleplayCore';
import { apiFetch } from '../utils/telegram';
import { UserProfilePanel } from './UserProfilePanel';

export type ConfigTabId =
  | 'models'
  | 'params'
  | 'prompt'
  | 'presets'
  | 'stops'
  | 'profile';

interface ConfigMenuModalProps {
  isOpen: boolean;
  initialTab?: ConfigTabId;
  onClose: () => void;
  savedConfig: OllamaStudioConfig;
  onSaveConfig: (next: OllamaStudioConfig) => Promise<void>;
  ollamaBaseUrl: string;
  chatProvider?: ChatProvider;
  geminiModel?: string;
  chatConfig?: ChatModelConfig;
  imageConfig?: ImageGenConfig;
  motorPresets?: MotorPresetCollection;
  mediaStatus?: MediaProviderStatus | null;
  onChangeChatConfig?: (patch: Partial<ChatModelConfig>) => void;
  onChangeImageConfig?: (patch: Partial<ImageGenConfig>) => void;
  onChangeMotorPresets?: (next: MotorPresetCollection) => void;
  autodetectingModel?: boolean;
  onAutodetectModel?: (overrideBaseUrl?: string) => Promise<AutodetectChatResponse>;
  characters: CharacterCard[];
  activeCharacter: CharacterCard;
  worlds: WorldInfo[];
  userPersona: UserPersona;
  userProfile: UserProfile;
  onSaveUserProfile: (next: UserProfile) => Promise<void>;
  sceneState?: SceneState;
  onSaveSceneState?: (next: SceneState) => Promise<void>;
  photoRandomChance?: number;
  onChangePhotoRandomChance?: (val: number) => void;
  sessions: Record<string, { messages: ChatMessage[] }>;
  contextDepth: number;
}

function renderHighlightedMarkers(text: string) {
  if (!text) {
    return <span className="text-slate-500 italic">Vacío</span>;
  }
  const parts = text.split(/(\{\{char\}\}|\{\{user\}\})/gi);
  return parts.map((part, idx) => {
    const lower = part.toLowerCase();
    if (lower === '{{char}}') {
      return (
        <span
          key={idx}
          className="px-1 py-0.5 rounded bg-violet-400/20 text-violet-200 font-semibold"
        >
          {part}
        </span>
      );
    }
    if (lower === '{{user}}') {
      return (
        <span
          key={idx}
          className="px-1 py-0.5 rounded bg-emerald-500/20 text-emerald-300 font-semibold"
        >
          {part}
        </span>
      );
    }
    return <span key={idx}>{part}</span>;
  });
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

function cloneConfig(cfg: OllamaStudioConfig): OllamaStudioConfig {
  return JSON.parse(JSON.stringify(cfg)) as OllamaStudioConfig;
}

export function ConfigMenuModal({
  isOpen,
  initialTab,
  onClose,
  savedConfig,
  onSaveConfig,
  ollamaBaseUrl,
  chatProvider = 'custom',
  geminiModel = 'gemini-4-hydrogen',
  chatConfig,
  imageConfig,
  motorPresets = DEFAULT_MOTOR_PRESET_COLLECTION,
  mediaStatus = null,
  onChangeChatConfig,
  onChangeImageConfig,
  onChangeMotorPresets,
  autodetectingModel = false,
  onAutodetectModel,
  characters,
  activeCharacter,
  worlds,
  userPersona,
  userProfile,
  onSaveUserProfile,
  sceneState,
  onSaveSceneState,
  photoRandomChance,
  onChangePhotoRandomChance,
  sessions,
  contextDepth,
}: ConfigMenuModalProps) {
  const [activeTab, setActiveTab] = useState<ConfigTabId>(initialTab || 'models');
  const [draft, setDraft] = useState<OllamaStudioConfig>(() =>
    cloneConfig(savedConfig)
  );
  const [selectedModel, setSelectedModel] = useState<string>(
    savedConfig.active_model || 'qwen-uncensored'
  );
  const [selectedCharId, setSelectedCharId] = useState<string>(
    activeCharacter.id
  );
  const [rawInputs, setRawInputs] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  // Ocultar presets con tuneles muertos (mismo criterio que el panel principal).
  const selectableImagePresets = motorPresets.imagePresets.filter((p) => {
    const host = (p.endpointUrl || '').toLowerCase();
    return !host.includes('trycloudflare.com') && !host.includes('ngrok');
  });
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const [showDiff, setShowDiff] = useState(false);

  // Models tab state
  const [installedModels, setInstalledModels] = useState<OllamaModelInfo[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [pullModelName, setPullModelName] = useState('');
  const [pulling, setPulling] = useState(false);
  const [pullProgress, setPullProgress] = useState<{
    status: string;
    digest: string;
    completed: number;
    total: number;
    percent: number | null;
    error?: string;
  } | null>(null);
  const pullAbortRef = useRef<AbortController | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const [deleteConfirmName, setDeleteConfirmName] = useState('');
  const [deletingModel, setDeletingModel] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [duplicateSource, setDuplicateSource] = useState<string | null>(null);
  const [duplicateTargetName, setDuplicateTargetName] = useState('');
  const [autodetectResult, setAutodetectResult] = useState<AutodetectChatResponse | null>(null);
  const [autodetectError, setAutodetectError] = useState<string | null>(null);
  const [modelValidation, setModelValidation] = useState<ModelValidationResult | null>(null);
  const [testingSdModal, setTestingSdModal] = useState(false);
  const [sdModalResult, setSdModalResult] = useState<{
    ok: boolean;
    message: string;
    models?: string[];
  } | null>(null);
  const [newSdLabelModal, setNewSdLabelModal] = useState('');

  // Prompt tab state
  const [focusedPromptField, setFocusedPromptField] = useState<
    'system_prompt' | 'post_history_instructions'
  >('system_prompt');
  const systemPromptRef = useRef<HTMLTextAreaElement | null>(null);
  const postHistoryRef = useRef<HTMLTextAreaElement | null>(null);
  const [collapsedBlocks, setCollapsedBlocks] = useState<Record<string, boolean>>({});
  const [testingPrompt, setTestingPrompt] = useState(false);
  const [promptTestOutput, setPromptTestOutput] = useState<string | null>(null);
  const [promptTestError, setPromptTestError] = useState<string | null>(null);
  const [newPromptPresetName, setNewPromptPresetName] = useState('');

  // Presets tab state
  const [newPresetName, setNewPresetName] = useState('');
  const [renamingPresetId, setRenamingPresetId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [importErrors, setImportErrors] = useState<string[]>([]);
  const [importSuccess, setImportSuccess] = useState<string | null>(null);
  const presetFileInputRef = useRef<HTMLInputElement | null>(null);

  // Stop strings tab state
  const [newStopInput, setNewStopInput] = useState('');

  // Sync draft when modal opens or savedConfig updates cleanly
  useEffect(() => {
    if (!isOpen) return;
    if (initialTab) setActiveTab(initialTab);
    setDraft(cloneConfig(savedConfig));
    setSelectedModel(savedConfig.active_model || 'qwen-uncensored');
    setSelectedCharId(activeCharacter.id);
    setRawInputs({});
    setSaveError(null);
    setSaveNotice(null);
    setShowDiff(false);
    setImportErrors([]);
    setImportSuccess(null);
  }, [isOpen, initialTab, savedConfig, activeCharacter.id]);

  const fetchInstalledModels = useCallback(async () => {
    setLoadingModels(true);
    setModelsError(null);
    try {
      const targetUrl = ollamaBaseUrl || 'http://127.0.0.1:11434';
      const [res, valRes] = await Promise.all([
        apiFetch(`/api/models?baseUrl=${encodeURIComponent(targetUrl)}`),
        !isOpenRouterEndpoint(targetUrl)
          ? apiFetch('/api/chat/validate-model', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                baseUrl: targetUrl,
                model: savedConfig.active_model || undefined,
              }),
            })
              .then((r) => (r.ok ? (r.json() as Promise<ModelValidationResult>) : null))
              .catch(() => null)
          : Promise.resolve(null),
      ]);
      if (valRes) {
        setModelValidation(valRes);
      } else {
        setModelValidation(null);
      }
      const rawModelsText = await res.text();
      let data: { models?: OllamaModelInfo[]; error?: string } = {};
      if (rawModelsText) {
        try {
          data = JSON.parse(rawModelsText) as typeof data;
        } catch {
          throw new Error(
            `Respuesta no JSON desde /api/models (HTTP ${res.status}). Verifica que la URL apunte a Ollama activo.`
          );
        }
      }
      if (!res.ok || data.error) {
        setModelsError(
          data.error || `Error consultando modelos (${res.status}).`
        );
      }
      setInstalledModels(Array.isArray(data.models) ? data.models : []);
    } catch (err) {
      setModelsError(
        err instanceof Error
          ? err.message
          : 'No se pudo consultar GET /api/models.'
      );
      setInstalledModels([]);
    } finally {
      setLoadingModels(false);
    }
  }, [ollamaBaseUrl, savedConfig.active_model]);

  useEffect(() => {
    if (!isOpen) return;
    void fetchInstalledModels();
  }, [isOpen, fetchInstalledModels]);

  const handleAutodetectInModal = async () => {
    if (!onAutodetectModel) return;
    setAutodetectError(null);
    try {
      const result = await onAutodetectModel(ollamaBaseUrl);
      setAutodetectResult(result);
      if (result.recommended) {
        const rec = result.recommended;
        const isGem = rec.provider === 'gemini' || rec.providerLabel === 'Gemini' || rec.baseUrl === 'gemini';
        if (!isGem) {
          const chosen = rec.model;
          setDraft((prev) => ({
            ...prev,
            active_model: chosen,
            models: {
              ...prev.models,
              [chosen]: prev.models[chosen] ?? createDefaultModelParams(),
            },
          }));
          setSelectedModel(chosen);
        }
      }
      void fetchInstalledModels();
    } catch (err) {
      setAutodetectError(
        err instanceof Error ? err.message : 'No se pudo completar la autodetección.'
      );
    }
  };

  // Ensure selectedModel always has an entry in draft.models
  const ensureModelBlock = useCallback(
    (modelName: string, currentDraft: OllamaStudioConfig): ModelParamBlock => {
      return currentDraft.models[modelName] ?? createDefaultModelParams();
    },
    []
  );

  const currentModelParams = useMemo(
    () => ensureModelBlock(selectedModel, draft),
    [draft, selectedModel, ensureModelBlock]
  );

  const targetChar = useMemo(
    () => characters.find((c) => c.id === selectedCharId) ?? activeCharacter,
    [characters, selectedCharId, activeCharacter]
  );

  const currentPromptBlock = useMemo(
    () =>
      draft.prompts[targetChar.id] ?? createDefaultPromptBlock(targetChar),
    [draft.prompts, targetChar]
  );

  // Validation: combine schema validation + any unparseable/out-of-range raw numeric inputs
  const rawInputErrors = useMemo(() => {
    const errs: Record<string, string> = {};
    for (const [fieldKey, strVal] of Object.entries(rawInputs)) {
      const dotIdx = fieldKey.lastIndexOf('::');
      if (dotIdx === -1) continue;
      const mName = fieldKey.slice(0, dotIdx);
      const paramKey = fieldKey.slice(dotIdx + 2) as NumericParamKey;
      const spec = PARAM_SPEC_MAP[paramKey];
      if (!spec) continue;
      const trimmed = strVal.trim();
      if (!trimmed) {
        errs[`models.${mName}.${paramKey}`] = `${spec.label} es obligatorio (${spec.min} a ${spec.max}).`;
        continue;
      }
      const parsed = Number(trimmed);
      const err = validateParamValue(paramKey, parsed);
      if (err) {
        errs[`models.${mName}.${paramKey}`] = err;
      }
    }
    return errs;
  }, [rawInputs]);

  const schemaErrors = useMemo(
    () => validateStudioConfig(draft),
    [draft]
  );

  const allValidationErrors = useMemo(
    () => ({ ...schemaErrors, ...rawInputErrors }),
    [schemaErrors, rawInputErrors]
  );

  const hasValidationErrors = Object.keys(allValidationErrors).length > 0;

  const diffs = useMemo(
    () => computeStudioConfigDiff(savedConfig, draft),
    [savedConfig, draft]
  );

  const isDirty = diffs.length > 0 || Object.keys(rawInputErrors).length > 0;

  const ramWarnings = useMemo(
    () => getRamCompatibilityWarnings(currentModelParams, draft.ram_budget_gb),
    [currentModelParams, draft.ram_budget_gb]
  );

  const linkedWorld = useMemo(
    () => worlds.find((w) => w.id === targetChar.worldId),
    [worlds, targetChar.worldId]
  );

  const assembledPreviewBlocks = useMemo(
    () =>
      assemblePromptPreviewBlocks({
        character: targetChar,
        userPersona,
        userProfile,
        sceneState,
        world: linkedWorld,
        messages: sessions[targetChar.id]?.messages ?? [],
        contextDepth,
        promptBlock: currentPromptBlock,
      }),
    [
      targetChar,
      userPersona,
      userProfile,
      sceneState,
      linkedWorld,
      sessions,
      contextDepth,
      currentPromptBlock,
    ]
  );

  const totalPromptTokens = useMemo(
    () => assembledPreviewBlocks.reduce((sum, b) => sum + b.tokens, 0),
    [assembledPreviewBlocks]
  );

  const ctxLimitThreshold = Math.round(currentModelParams.num_ctx * 0.6);
  const promptOver60Pct = totalPromptTokens > ctxLimitThreshold;

  const handleSave = useCallback(async () => {
    if (hasValidationErrors) {
      setSaveError(
        'Corrige los campos fuera de rango o inválidos antes de guardar.'
      );
      return;
    }
    setSaving(true);
    setSaveError(null);
    setSaveNotice(null);
    try {
      await onSaveConfig(draft);
      setRawInputs({});
      setShowDiff(false);
      setSaveNotice('Configuración guardada en el servidor.');
    } catch (err) {
      setSaveError(
        err instanceof Error ? err.message : 'No se pudo guardar la configuración.'
      );
    } finally {
      setSaving(false);
    }
  }, [hasValidationErrors, onSaveConfig, draft]);

  const handleDiscard = useCallback(() => {
    setDraft(cloneConfig(savedConfig));
    setSelectedModel(savedConfig.active_model || 'qwen-uncensored');
    setRawInputs({});
    setSaveError(null);
    setSaveNotice(null);
    setShowDiff(false);
  }, [savedConfig]);

  // Keyboard shortcuts: Ctrl+S saves, Escape discards (or closes when clean)
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (isDirty) {
          void handleSave();
        }
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        if (deleteTarget) {
          setDeleteTarget(null);
          setDeleteConfirmName('');
          return;
        }
        if (isDirty) {
          handleDiscard();
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, isDirty, deleteTarget, handleSave, handleDiscard, onClose]);

  if (!isOpen) return null;

  const updateModelBlock = (
    modelName: string,
    updater: (prev: ModelParamBlock) => ModelParamBlock
  ) => {
    setDraft((prev) => {
      const existing = prev.models[modelName] ?? createDefaultModelParams();
      return {
        ...prev,
        models: {
          ...prev.models,
          [modelName]: updater(existing),
        },
      };
    });
  };

  const updatePromptBlock = (
    charId: string,
    patch: Partial<CharacterPromptBlock>
  ) => {
    const charObj = characters.find((c) => c.id === charId);
    setDraft((prev) => {
      const existing =
        prev.prompts[charId] ?? createDefaultPromptBlock(charObj);
      return {
        ...prev,
        prompts: {
          ...prev.prompts,
          [charId]: { ...existing, ...patch },
        },
      };
    });
  };

  const handlePullModel = async () => {
    const cleanName = pullModelName.trim();
    if (!cleanName || pulling) return;
    setPulling(true);
    setPullProgress({
      status: `Iniciando descarga de ${cleanName}...`,
      digest: '',
      completed: 0,
      total: 0,
      percent: 0,
    });

    const controller = new AbortController();
    pullAbortRef.current = controller;

    try {
      const res = await apiFetch('/api/models/pull', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          name: cleanName,
          baseUrl: ollamaBaseUrl || 'http://127.0.0.1:11434',
        }),
      });
      if (!res.ok || !res.body) {
        const errJson = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errJson.error || `HTTP ${res.status}`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const events = buf.split('\n\n');
        buf = events.pop() ?? '';
        for (const evt of events) {
          const line = evt
            .split('\n')
            .find((l) => l.startsWith('data:'))
            ?.slice(5)
            .trim();
          if (!line) continue;
          try {
            const p = JSON.parse(line) as {
              status?: string;
              digest?: string;
              completed?: number;
              total?: number;
              percent?: number | null;
              done?: boolean;
              error?: string;
            };
            if (p.error) {
              setPullProgress((prev) => ({
                status: prev?.status || 'Error',
                digest: prev?.digest || '',
                completed: prev?.completed || 0,
                total: prev?.total || 0,
                percent: prev?.percent ?? null,
                error: p.error,
              }));
              return;
            }
            setPullProgress({
              status: p.status || 'Descargando...',
              digest: p.digest || '',
              completed: p.completed || 0,
              total: p.total || 0,
              percent: p.percent ?? null,
            });
            if (p.done) {
              setPullModelName('');
              await fetchInstalledModels();
            }
          } catch {
            // ignore parse failure
          }
        }
      }
    } catch (err) {
      if (controller.signal.aborted) {
        setPullProgress((prev) => ({
          status: 'Cancelado por el usuario',
          digest: prev?.digest || '',
          completed: prev?.completed || 0,
          total: prev?.total || 0,
          percent: prev?.percent ?? null,
        }));
      } else {
        setPullProgress({
          status: 'Error en descarga',
          digest: '',
          completed: 0,
          total: 0,
          percent: null,
          error: err instanceof Error ? err.message : 'Error desconocido.',
        });
      }
    } finally {
      setPulling(false);
      pullAbortRef.current = null;
    }
  };

  const handleConfirmDeleteModel = async () => {
    if (!deleteTarget || deleteConfirmName.trim() !== deleteTarget) return;
    setDeletingModel(true);
    setDeleteError(null);
    try {
      const res = await apiFetch('/api/models/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: deleteTarget,
          baseUrl: ollamaBaseUrl || 'http://127.0.0.1:11434',
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      setDeleteTarget(null);
      setDeleteConfirmName('');
      await fetchInstalledModels();
    } catch (err) {
      setDeleteError(
        err instanceof Error ? err.message : 'No se pudo borrar el modelo.'
      );
    } finally {
      setDeletingModel(false);
    }
  };

  const handleDuplicateModelConfig = (sourceModel: string, destModel: string) => {
    const cleanDest = destModel.trim();
    if (!cleanDest) return;
    const sourceBlock = draft.models[sourceModel] ?? createDefaultModelParams();
    updateModelBlock(cleanDest, () => ({
      ...sourceBlock,
      stop_sequences: [...sourceBlock.stop_sequences],
    }));
    setSelectedModel(cleanDest);
    setDuplicateSource(null);
    setDuplicateTargetName('');
  };

  const insertMarker = (marker: '{{char}}' | '{{user}}') => {
    const targetRef =
      focusedPromptField === 'system_prompt'
        ? systemPromptRef.current
        : postHistoryRef.current;
    const currentText = currentPromptBlock[focusedPromptField];
    if (!targetRef) {
      updatePromptBlock(targetChar.id, {
        [focusedPromptField]: `${currentText}${marker}`,
      });
      return;
    }
    const start = targetRef.selectionStart ?? currentText.length;
    const end = targetRef.selectionEnd ?? currentText.length;
    const nextText =
      currentText.slice(0, start) + marker + currentText.slice(end);
    updatePromptBlock(targetChar.id, { [focusedPromptField]: nextText });
    requestAnimationFrame(() => {
      targetRef.focus();
      targetRef.setSelectionRange(start + marker.length, start + marker.length);
    });
  };

  const handleTestPrompt = async () => {
    setTestingPrompt(true);
    setPromptTestError(null);
    setPromptTestOutput(null);
    try {
      const charName = targetChar.name.trim() || 'Personaje';
      const userName = getCharacterAddressName(userProfile, userPersona.name);
      const isOR = isOpenRouterEndpoint(ollamaBaseUrl || '');
      const rawDraftModel = draft.active_model.trim() || selectedModel;
      const modelToUse = isOR
        ? rawDraftModel && rawDraftModel !== 'qwen-uncensored' && rawDraftModel.includes('/')
          ? rawDraftModel
          : DEFAULT_OPENROUTER_MODEL
        : rawDraftModel || 'qwen-uncensored';
      const modelParams = ensureModelBlock(modelToUse, draft);
      const stops = modelParams.stop_sequences
        .map((s) => resolveStopSequenceForRuntime(s, charName, userName))
        .filter(Boolean);

      const res = await apiFetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: chatProvider,
          model: chatProvider === 'gemini' ? geminiModel : modelToUse,
          customBaseUrl: normalizeChatBaseUrl(ollamaBaseUrl || 'http://127.0.0.1:11434'),
          allowFallback: chatProvider === 'gemini',
          temperature: modelParams.temperature,
          maxTokens: modelParams.max_tokens,
          top_p: modelParams.top_p,
          top_k: modelParams.top_k,
          min_p: modelParams.min_p,
          repeat_penalty: modelParams.repeat_penalty,
          repeat_last_n: modelParams.repeat_last_n,
          num_ctx: modelParams.num_ctx,
          seed: modelParams.seed,
          stop: stops,
          globalSystemPrompt: currentPromptBlock.system_prompt,
          postHistoryNote: currentPromptBlock.post_history_instructions,
          character: {
            name: targetChar.name,
            description: targetChar.description,
            personality: targetChar.personality,
            scenario: targetChar.scenario,
            exampleDialogue: targetChar.exampleDialogue,
            systemPrompt: targetChar.systemPrompt,
          },
          userPersona: {
            name: userName,
            description: userPersona.description,
          },
          userProfile,
          sceneState,
          worldName: linkedWorld?.name || '',
          worldDescription: linkedWorld?.description || '',
          worldInfo: linkedWorld?.entries || [],
          messages: [
            {
              role: 'user',
              content: applyTavernMacros(
                'Hola {{char}}, responde brevemente en personaje.',
                charName,
                userName
              ),
            },
          ],
        }),
      });

      if (!res.ok || !res.body) {
        const errData = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errData.error || `HTTP ${res.status}`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      let rawOut = '';

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const events = buf.split('\n\n');
        buf = events.pop() ?? '';
        for (const evt of events) {
          const line = evt
            .split('\n')
            .find((l) => l.startsWith('data:'))
            ?.slice(5)
            .trim();
          if (!line || line === '[DONE]') continue;
          try {
            const p = JSON.parse(line) as { token?: string; error?: string };
            if (p.error) throw new Error(p.error);
            if (p.token) {
              rawOut += p.token;
              setPromptTestOutput(rawOut);
            }
          } catch (parseErr) {
            if (parseErr instanceof Error && !parseErr.message.includes('JSON')) {
              throw parseErr;
            }
          }
        }
      }

      if (!rawOut) {
        setPromptTestOutput('(El modelo respondió vacío)');
      }
    } catch (err) {
      setPromptTestError(
        err instanceof Error ? err.message : 'Error al probar el prompt.'
      );
    } finally {
      setTestingPrompt(false);
    }
  };

  const handleSaveNewPreset = () => {
    const cleanName = newPresetName.trim();
    if (!cleanName) return;
    const now = Date.now();
    const newPreset: OllamaPanelPreset = {
      id: `preset-${now.toString(36)}`,
      name: cleanName,
      createdAt: now,
      updatedAt: now,
      params: {
        ...currentModelParams,
        stop_sequences: [...currentModelParams.stop_sequences],
      },
      prompt: {
        system_prompt: currentPromptBlock.system_prompt,
        post_history_instructions: currentPromptBlock.post_history_instructions,
      },
    };
    setDraft((prev) => ({
      ...prev,
      presets: [newPreset, ...(prev.presets ?? [])],
    }));
    setNewPresetName('');
  };

  const handleExportPreset = (preset: OllamaPanelPreset) => {
    const blob = new Blob([JSON.stringify(preset, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${preset.name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-') || 'preset'}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportPresetFile = async (file: File | undefined) => {
    if (!file) return;
    setImportErrors([]);
    setImportSuccess(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as unknown;
      const result = validateImportedPresetJson(parsed);
      if (!result.ok || !result.preset) {
        setImportErrors(result.errors);
        return;
      }
      setDraft((prev) => ({
        ...prev,
        presets: [result.preset!, ...(prev.presets ?? [])],
      }));
      setImportSuccess(`Preset "${result.preset.name}" importado correctamente.`);
    } catch (err) {
      setImportErrors([
        err instanceof Error
          ? `Error al leer JSON: ${err.message}`
          : 'El archivo no contiene JSON válido.',
      ]);
    }
  };

  const handleAddStopString = () => {
    const raw = newStopInput;
    if (!raw.trim() && raw !== '\\n') return;
    const candidate = raw;
    updateModelBlock(selectedModel, (prev) => {
      if (prev.stop_sequences.includes(candidate)) return prev;
      return {
        ...prev,
        stop_sequences: [...prev.stop_sequences, candidate],
      };
    });
    setNewStopInput('');
  };

  const tabs: Array<{ id: ConfigTabId; label: string }> = [
    { id: 'profile', label: 'Tu perfil' },
    { id: 'models', label: 'Modelos' },
    { id: 'params', label: 'Parámetros' },
    { id: 'prompt', label: 'System Prompt' },
    { id: 'presets', label: 'Presets' },
    { id: 'stops', label: 'Stop Strings' },
  ];

  const modelChoices = Array.from(
    new Set([
      ...Object.keys(draft.models),
      ...installedModels.map((m) => m.name),
      draft.active_model,
    ].filter(Boolean))
  );

  const estimatedPullWarn =
    /(13b|14b|27b|32b|34b|70b|72b)/i.test(pullModelName) &&
    draft.ram_budget_gb <= 8;

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-[#2d1b33]/35 backdrop-blur-sm p-0 sm:p-5">
      <div
        className="candy-sheet w-full sm:max-w-6xl h-[92dvh] sm:h-[90dvh] rounded-t-[28px] sm:rounded-[28px] flex flex-col overflow-hidden bg-white text-[#2d1b33]"
        role="dialog"
        aria-modal="true"
        aria-label="Menú de configuración"
      >
      {/* Top Modal Bar */}
      <header className="shrink-0 h-14 flex items-center justify-between gap-4 px-4 sm:px-6 border-b border-slate-800 bg-[#11161f]">
        <div className="flex items-center gap-3 min-w-0">
          <Settings className="w-4 h-4 text-violet-300 shrink-0" />
          <h2 className="font-display text-sm sm:text-base font-semibold text-slate-100 truncate">
            Configuración de Ollama y Prompts
          </h2>
          {isDirty && (
            <span className="inline-flex items-center gap-1.5 text-xs text-violet-200 whitespace-nowrap shrink-0">
              <AlertTriangle className="w-3.5 h-3.5" />
              <span>Sin guardar ({diffs.length})</span>
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <span className="hidden md:inline text-xs text-slate-400 font-mono-tabular">
            Ctrl+S guardar · Esc descartar
          </span>
          <button
            type="button"
            onClick={() => {
              if (isDirty) handleDiscard();
              onClose();
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-700 text-slate-300 hover:text-slate-100 hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
            <span>Cerrar</span>
          </button>
        </div>
      </header>

      {/* Tabs Bar */}
      <div className="shrink-0 border-b border-slate-800 bg-[#131922] px-4 sm:px-6 overflow-x-auto">
        <nav className="flex items-center gap-6" aria-label="Secciones de configuración">
          {tabs.map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`relative py-3 text-xs sm:text-sm font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                  active
                    ? 'text-violet-300'
                    : 'text-slate-400 hover:text-slate-100'
                }`}
              >
                {tab.label}
                {active && (
                  <span className="absolute inset-x-0 bottom-0 h-0.5 bg-violet-300" />
                )}
              </button>
            );
          })}
        </nav>
      </div>

      {/* Main Content */}
      <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-6 bg-[#fdf8fc]">
        <div className="max-w-6xl mx-auto space-y-6 pb-20">
          {/* TAB 1: MODELOS */}
          {activeTab === 'models' && (
            <div className="space-y-6">
              {/* Direct Motor & Llama/Colab/SD Selectors */}
              {chatConfig && onChangeChatConfig && (
                <section className="rounded-xl border border-slate-800 bg-[#131922] p-5 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-semibold text-slate-100">
                        Completador de Texto (Llama / Ollama / Colab / OpenRouter / Gemini)
                      </h3>
                      <p className="text-xs text-slate-400 mt-0.5">
                        Elegí un modelo preguardado o pegá la URL de tu Ollama local / túnel Colab.
                      </p>
                    </div>
                    <span className="text-xs font-mono-tabular text-violet-200">
                      Activo:{' '}
                      {chatConfig.provider === 'gemini'
                        ? `Gemini (${chatConfig.geminiModel})`
                        : `${chatConfig.customModel || 'sin modelo'} @ ${normalizeChatBaseUrl(chatConfig.customBaseUrl)}`}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-300 mb-1">
                        Selector rápido de modelo / motor
                      </label>
                      <select
                        value={
                          motorPresets.chatPresets.find((p) => {
                            if (p.provider !== chatConfig.provider) return false;
                            if (p.provider === 'gemini') {
                              return (p.geminiModel || 'gemini-4-hydrogen') === (chatConfig.geminiModel || 'gemini-4-hydrogen');
                            }
                            return (
                              normalizeChatBaseUrl(p.customBaseUrl || '') === normalizeChatBaseUrl(chatConfig.customBaseUrl || '') &&
                              (p.customModel || '').trim() === (chatConfig.customModel || '').trim()
                            );
                          })?.id || ''
                        }
                        onChange={(e) => {
                          const found = motorPresets.chatPresets.find((p) => p.id === e.target.value);
                          if (!found) return;
                          onChangeChatConfig({
                            provider: found.provider,
                            ...(found.geminiModel ? { geminiModel: found.geminiModel } : {}),
                            ...(found.customBaseUrl !== undefined ? { customBaseUrl: found.customBaseUrl } : {}),
                            ...(found.customModel !== undefined ? { customModel: found.customModel } : {}),
                            ...(found.openrouterPreset !== undefined ? { openrouterPreset: found.openrouterPreset } : {}),
                          });
                          if (found.provider === 'custom' && found.customModel) {
                            setDraft((prev) => ({
                              ...prev,
                              active_model: found.customModel!,
                              models: {
                                ...prev.models,
                                [found.customModel!]: prev.models[found.customModel!] ?? createDefaultModelParams(),
                              },
                            }));
                            setSelectedModel(found.customModel);
                          }
                        }}
                        className="w-full min-h-[44px] rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-violet-400"
                      >
                        <option value="">Personalizado / Manual</option>
                        {motorPresets.chatPresets.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.label}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-300 mb-1">
                        Proveedor activo
                      </label>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => onChangeChatConfig({ provider: 'custom' })}
                          className={`px-3 py-2 text-xs font-semibold rounded-lg border cursor-pointer ${
                            chatConfig.provider === 'custom' && !isOpenRouterEndpoint(chatConfig.customBaseUrl)
                              ? 'bg-violet-400 text-slate-950 border-violet-300'
                              : 'bg-[#0d1117] border-slate-700 text-slate-200 hover:border-slate-500'
                          }`}
                        >
                          Ollama / Llama / Kaggle
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            onChangeChatConfig({
                              provider: 'custom',
                              customBaseUrl: 'https://openrouter.ai/api/v1',
                              customModel: DEFAULT_OPENROUTER_MODEL,
                            })
                          }
                          className={`px-3 py-2 text-xs font-semibold rounded-lg border cursor-pointer ${
                            chatConfig.provider === 'custom' && isOpenRouterEndpoint(chatConfig.customBaseUrl)
                              ? 'bg-violet-400 text-slate-950 border-violet-300'
                              : 'bg-[#0d1117] border-slate-700 text-slate-200 hover:border-slate-500'
                          }`}
                        >
                          OpenRouter
                        </button>
                        <button
                          type="button"
                          onClick={() => onChangeChatConfig({ provider: 'gemini' })}
                          className={`px-3 py-2 text-xs font-semibold rounded-lg border cursor-pointer ${
                            chatConfig.provider === 'gemini'
                              ? 'bg-emerald-500 text-slate-950 border-emerald-400'
                              : 'bg-[#0d1117] border-slate-700 text-slate-200 hover:border-slate-500'
                          }`}
                        >
                          Gemini
                        </button>
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-300 mb-1">
                        URL de Ollama / Kaggle / Cloudflare / OpenRouter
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
                        className="w-full min-h-[44px] rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm font-mono-tabular text-slate-100 focus:outline-none focus:border-violet-400"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-300 mb-1">
                        Modelo Llama / Qwen / Custom
                      </label>
                      <input
                        type="text"
                        value={chatConfig.customModel}
                        onChange={(e) => {
                          const val = e.target.value;
                          onChangeChatConfig({ provider: 'custom', customModel: val });
                          if (val.trim()) {
                            setDraft((prev) => ({
                              ...prev,
                              active_model: val.trim(),
                            }));
                            setSelectedModel(val.trim());
                          }
                        }}
                        placeholder="llama3.2:3b"
                        className="w-full min-h-[44px] rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm font-mono-tabular text-slate-100 focus:outline-none focus:border-violet-400"
                      />
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] text-slate-400 mr-1">Elegir rápido:</span>
                    {['llama3.2:3b', 'llama3.1:8b', 'llama3:8b', 'qwen2.5:14b', 'qwen2.5:7b', 'qwen-uncensored'].map((mName) => (
                      <button
                        key={mName}
                        type="button"
                        onClick={() => {
                          onChangeChatConfig({ provider: 'custom', customModel: mName });
                          setDraft((prev) => ({
                            ...prev,
                            active_model: mName,
                            models: {
                              ...prev.models,
                              [mName]: prev.models[mName] ?? createDefaultModelParams(),
                            },
                          }));
                          setSelectedModel(mName);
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
                </section>
              )}

              {/* Medios en el chat: imagen y/o video */}
              {chatConfig && onChangeChatConfig && (
                <section className="rounded-xl border border-slate-800 bg-[#131922] p-5 space-y-4">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-100">
                      Medios en el chat
                    </h3>
                    <p className="text-xs text-slate-400 mt-0.5">
                      Solo se habilitan las opciones disponibles.
                    </p>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-300 mb-1">
                        Modo de medios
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
                        <option value="off">Sin medios</option>
                        <option value="image" disabled={mediaStatus?.canGenerateImage === false}>Solo imagen</option>
                        <option value="video" disabled={mediaStatus?.canGenerateVideo !== true}>Solo video</option>
                        <option value="both" disabled={mediaStatus?.canGenerateImage === false || mediaStatus?.canGenerateVideo !== true}>Imagen y video</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-300 mb-1">
                        URL de video (vacía = servicio Kaggle "sd")
                      </label>
                      <input
                        type="url"
                        disabled={mediaStatus?.canGenerateVideo !== true}
                        value={chatConfig.videoEndpointUrl || ''}
                        onChange={(e) =>
                          onChangeChatConfig({ videoEndpointUrl: e.target.value })
                        }
                        placeholder="https://....trycloudflare.com"
                        className="w-full min-h-[44px] rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm font-mono-tabular text-slate-100 focus:outline-none focus:border-violet-400"
                      />
                    </div>
                  </div>
                </section>
              )}

              {/* Stable Diffusion / Automatic1111 (Colab) */}
              {imageConfig && onChangeImageConfig && (
                <section className="rounded-xl border border-slate-800 bg-[#131922] p-5 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-semibold text-slate-100">
                        Stable Diffusion / Automatic1111 (Colab y Local)
                      </h3>
                      <p className="text-xs text-slate-400 mt-0.5">
                        Tus enlaces de Colab/Cloudflare y Automatic1111 para generar fotos en escena y retratos.
                      </p>
                    </div>
                    <span className="text-xs font-mono-tabular text-slate-300">
                      {imageConfig.source === 'gemini'
                        ? 'Gemini Imagen'
                        : imageConfig.endpointUrl || 'Sin URL'}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-300 mb-1">
                        Selector preguardado (Colab / Local / Gemini)
                      </label>
                      <select
                        value={
                          selectableImagePresets.find(
                            (p) =>
                              p.source === imageConfig.source &&
                              (p.endpointUrl || '').trim().replace(/\/+$/, '') ===
                                (imageConfig.endpointUrl || '').trim().replace(/\/+$/, '')
                          )?.id || ''
                        }
                        onChange={(e) => {
                          const found = selectableImagePresets.find((p) => p.id === e.target.value);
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
                          setSdModalResult(null);
                        }}
                        className="w-full min-h-[44px] rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-violet-400"
                      >
                        <option value="">Personalizado / Manual</option>
                        {selectableImagePresets.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.label}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-300 mb-1">
                        Fuente de imagen
                      </label>
                      <select
                        value={imageConfig.source}
                        onChange={(e) =>
                          onChangeImageConfig({ source: e.target.value as ImageGenSource })
                        }
                        className="w-full min-h-[44px] rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-violet-400"
                      >
                        <option value="automatic1111">Automatic1111 / Stable Diffusion (Colab / Local)</option>
                        <option value="auto">Automático (Automatic1111 si hay URL, sino Gemini)</option>
                        <option value="gemini">Gemini Imagen integrado</option>
                      </select>
                    </div>
                  </div>

                  <div className="flex flex-col sm:flex-row gap-2">
                    <input
                      type="url"
                      value={imageConfig.endpointUrl}
                      onChange={(e) => onChangeImageConfig({ endpointUrl: e.target.value })}
                      placeholder="https://....trycloudflare.com o http://127.0.0.1:7860"
                      className="flex-1 rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-xs font-mono-tabular text-slate-100 focus:outline-none focus:border-violet-400"
                    />
                    <button
                      type="button"
                      disabled={testingSdModal}
                      onClick={() => {
                        setTestingSdModal(true);
                        setSdModalResult(null);
                        void apiFetch('/api/photos/test', {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({ endpointUrl: imageConfig.endpointUrl.trim() }),
                        })
                          .then(async (r) => {
                            const txt = await r.text();
                            let d: { ok?: boolean; models?: string[]; error?: string } = {};
                            try {
                              d = JSON.parse(txt) as typeof d;
                            } catch {
                              throw new Error(`Respuesta no JSON (HTTP ${r.status}).`);
                            }
                            if (!r.ok || !d.ok) throw new Error(d.error || `HTTP ${r.status}`);
                            const list = Array.isArray(d.models) ? d.models : [];
                            setSdModalResult({
                              ok: true,
                              message:
                                list.length > 0
                                  ? `Automatic1111 conectado (200 OK). Modelos: ${list.length}.`
                                  : 'Automatic1111 conectado (200 OK).',
                              models: list,
                            });
                          })
                          .catch((err) => {
                            setSdModalResult({
                              ok: false,
                              message: err instanceof Error ? err.message : 'No se pudo conectar a Automatic1111.',
                            });
                          })
                          .finally(() => setTestingSdModal(false));
                      }}
                      className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-violet-400 text-slate-950 hover:bg-violet-300 disabled:opacity-50 whitespace-nowrap cursor-pointer"
                    >
                      {testingSdModal ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
                      <span>Probar SD (/sdapi/v1/sd-models)</span>
                    </button>
                  </div>

                  {onChangeMotorPresets && (
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        type="text"
                        value={newSdLabelModal}
                        onChange={(e) => setNewSdLabelModal(e.target.value)}
                        placeholder="Etiqueta para guardar nueva URL de Colab..."
                        className="flex-1 min-w-[200px] rounded-lg bg-[#0d1117] border border-slate-800 px-2.5 py-1.5 text-xs text-slate-200 focus:outline-none focus:border-violet-400"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          const clean = imageConfig.endpointUrl.trim().replace(/\/+$/, '');
                          if (!clean && imageConfig.source !== 'gemini') return;
                          onChangeMotorPresets({
                            ...motorPresets,
                            imagePresets: [
                              ...motorPresets.imagePresets,
                              {
                                id: `img-custom-${Date.now().toString(36)}`,
                                label: newSdLabelModal.trim() || `Colab SD (${clean})`,
                                source: imageConfig.source,
                                endpointUrl: clean,
                                width: imageConfig.width,
                                height: imageConfig.height,
                                steps: imageConfig.steps,
                                cfgScale: imageConfig.cfgScale,
                                samplerName: imageConfig.samplerName,
                              },
                            ],
                          });
                          setNewSdLabelModal('');
                        }}
                        className="px-3 py-1.5 text-xs font-medium rounded-lg border border-violet-400/40 bg-violet-400/10 text-violet-200 hover:bg-violet-400/20 cursor-pointer"
                      >
                        Guardar URL en selector
                      </button>
                    </div>
                  )}

                  {sdModalResult && (
                    <div
                      className={`rounded-lg border px-3.5 py-2.5 text-xs space-y-1 ${
                        sdModalResult.ok
                          ? 'border-emerald-700/60 bg-emerald-950/30 text-emerald-200'
                          : 'border-red-800/70 bg-red-950/40 text-red-200'
                      }`}
                    >
                      <p>{sdModalResult.message}</p>
                      {sdModalResult.models && sdModalResult.models.length > 0 && (
                        <p className="font-mono-tabular text-[11px] break-words">
                          Checkpoints: {sdModalResult.models.join(' · ')}
                        </p>
                      )}
                    </div>
                  )}
                </section>
              )}

              {/* Pull New Model */}
              <section className="rounded-xl border border-slate-800 bg-[#131922] p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-100">
                      Descargar modelo nuevo desde Ollama
                    </h3>
                    <p className="text-xs text-slate-400 mt-0.5">
                      Presupuesto de RAM actual: {draft.ram_budget_gb} GB (endpoint {ollamaBaseUrl || 'http://127.0.0.1:11434'})
                    </p>
                  </div>
                </div>

                <div className="flex flex-col sm:flex-row gap-3">
                  <input
                    type="text"
                    value={pullModelName}
                    onChange={(e) => setPullModelName(e.target.value)}
                    disabled={pulling}
                    placeholder="Ej. qwen2.5:3b, llama3.2:3b, qwen2.5:14b"
                    className="flex-1 rounded-lg bg-[#0d1117] border border-slate-700/80 px-3.5 py-2 text-sm font-mono-tabular text-slate-100 focus:outline-none focus:border-violet-400 disabled:opacity-60"
                  />
                  {!pulling ? (
                    <button
                      type="button"
                      onClick={() => void handlePullModel()}
                      disabled={!pullModelName.trim()}
                      className="inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg bg-violet-400 text-slate-950 hover:bg-violet-300 disabled:opacity-40 whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Descargar modelo</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => pullAbortRef.current?.abort()}
                      className="inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg bg-red-600 text-white hover:bg-red-500 whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <Square className="w-3.5 h-3.5" />
                      <span>Cancelar</span>
                    </button>
                  )}
                </div>

                {estimatedPullWarn && (
                  <div className="flex items-center gap-2 rounded-lg border border-violet-700/60 bg-violet-950/30 px-3.5 py-2 text-xs text-violet-200">
                    <AlertTriangle className="w-4 h-4 text-violet-300 shrink-0" />
                    <span>
                      Advertencia: ese modelo suele superar tu presupuesto de {draft.ram_budget_gb} GB de RAM. La descarga sigue habilitada si deseas probarlo.
                    </span>
                  </div>
                )}

                {pullProgress && (
                  <div className="rounded-lg border border-slate-800 bg-[#0d1117] p-4 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="text-slate-200 font-medium">
                        {pullProgress.status}
                      </span>
                      <span className="font-mono-tabular text-violet-200">
                        {pullProgress.percent !== null
                          ? `${pullProgress.percent}%`
                          : 'Preparando...'}
                      </span>
                    </div>
                    <div className="h-2 rounded-full bg-slate-800 overflow-hidden">
                      <div
                        className="h-full bg-violet-400 transition-all duration-200"
                        style={{ width: `${pullProgress.percent ?? 15}%` }}
                      />
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400 font-mono-tabular">
                      <span>
                        {pullProgress.digest
                          ? `Capa: ${pullProgress.digest.slice(0, 18)}…`
                          : 'Conectando capas'}
                      </span>
                      <span>
                        {pullProgress.total > 0
                          ? `${formatBytes(pullProgress.completed)} / ${formatBytes(pullProgress.total)}`
                          : ''}
                      </span>
                    </div>
                    {pullProgress.error && (
                      <p className="text-xs text-red-300">{pullProgress.error}</p>
                    )}
                  </div>
                )}
              </section>

              {/* Installed Models Table */}
              <section className="rounded-xl border border-slate-800 bg-[#131922] p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-100">
                      Modelos instalados en Ollama
                    </h3>
                    <p className="text-xs text-slate-400 mt-0.5">
                      Modelo activo actual:{' '}
                      <span className="font-mono-tabular text-violet-200">
                        {draft.active_model}
                      </span>
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {onAutodetectModel && (
                      <button
                        type="button"
                        onClick={() => void handleAutodetectInModal()}
                        disabled={autodetectingModel || loadingModels}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md bg-violet-400 text-slate-950 hover:bg-violet-300 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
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
                      onClick={() => void fetchInstalledModels()}
                      disabled={loadingModels || autodetectingModel}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <RefreshCw
                        className={`w-3.5 h-3.5 ${loadingModels ? 'animate-spin' : ''}`}
                      />
                      <span>Actualizar lista</span>
                    </button>
                  </div>
                </div>

                {autodetectError && (
                  <div className="rounded-lg border border-red-800/70 bg-red-950/40 px-4 py-3 text-xs text-red-200">
                    {autodetectError}
                  </div>
                )}

                {modelValidation && !modelValidation.ok && (
                  <div className="rounded-lg border border-red-800/80 bg-red-950/40 px-4 py-3 text-xs text-red-200 space-y-2">
                    <div className="flex items-start gap-2">
                      <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-violet-200" />
                      <span className="break-words">{modelValidation.alertMessage}</span>
                    </div>
                    {modelValidation.availableModels.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {modelValidation.availableModels.map((mName) => (
                          <button
                            key={mName}
                            type="button"
                            onClick={() => {
                              setDraft((prev) => ({
                                ...prev,
                                active_model: mName,
                                models: {
                                  ...prev.models,
                                  [mName]:
                                    prev.models[mName] ?? createDefaultModelParams(),
                                },
                              }));
                              setSelectedModel(mName);
                            }}
                            className="px-2 py-0.5 text-[11px] font-mono-tabular rounded bg-violet-400 text-slate-950 font-semibold hover:bg-violet-300 cursor-pointer"
                          >
                            Usar {mName}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {autodetectResult && (
                  <div
                    className={`rounded-lg border px-4 py-3 text-xs space-y-2 ${
                      autodetectResult.ok
                        ? 'border-emerald-700/60 bg-emerald-950/25 text-emerald-100'
                        : 'border-red-800/70 bg-red-950/35 text-red-200'
                    }`}
                  >
                    <p className="font-medium">{autodetectResult.summary}</p>
                    {autodetectResult.working.length > 0 && (
                      <div className="flex flex-wrap gap-2">
                        {autodetectResult.working.map((w) => (
                          <button
                            key={`${w.baseUrl}::${w.model}`}
                            type="button"
                            onClick={() => {
                              setDraft((prev) => ({
                                ...prev,
                                active_model: w.model,
                                models: {
                                  ...prev.models,
                                  [w.model]:
                                    prev.models[w.model] ??
                                    createDefaultModelParams(),
                                },
                              }));
                              setSelectedModel(w.model);
                            }}
                            className={`px-2.5 py-1 text-xs font-mono-tabular rounded border cursor-pointer ${
                              draft.active_model === w.model
                                ? 'bg-emerald-500 text-slate-950 border-emerald-400 font-semibold'
                                : 'bg-[#0d1117] text-emerald-200 border-emerald-700/60 hover:border-emerald-400'
                            }`}
                          >
                            ✓ {w.model} · {w.providerLabel} · {w.latencyMs} ms
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {modelsError && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-red-800/70 bg-red-950/40 px-4 py-3 text-xs text-red-200">
                    <span>{modelsError}</span>
                    <button
                      type="button"
                      onClick={() => void fetchInstalledModels()}
                      className="px-2.5 py-1 rounded border border-red-700 text-red-100 hover:bg-red-900/40 cursor-pointer"
                    >
                      Reintentar
                    </button>
                  </div>
                )}

                {loadingModels && installedModels.length === 0 ? (
                  <div className="space-y-2">
                    {[1, 2, 3].map((row) => (
                      <div
                        key={row}
                        className="h-12 rounded-lg bg-[#0d1117] border border-slate-800 animate-pulse"
                      />
                    ))}
                  </div>
                ) : installedModels.length === 0 ? (
                  <div className="rounded-lg border border-slate-800 bg-[#0d1117] p-6 text-center text-xs text-slate-400">
                    No se encontraron modelos instalados o Ollama no respondió en{' '}
                    <span className="font-mono-tabular text-slate-300">
                      {ollamaBaseUrl || 'http://127.0.0.1:11434'}
                    </span>
                    . Puedes descargar uno arriba o configurar parámetros manualmente para{' '}
                    <span className="font-mono-tabular text-violet-200">
                      {draft.active_model}
                    </span>
                    .
                  </div>
                ) : (
                  <div className="divide-y divide-slate-800 rounded-lg border border-slate-800 bg-[#0d1117]">
                    {installedModels.map((m) => {
                      const isActive = draft.active_model === m.name;
                      const overRam = isModelOverRamBudget(
                        m.sizeGb,
                        draft.ram_budget_gb
                      );
                      return (
                        <div key={m.name} className="p-4 space-y-3">
                          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                            <div className="min-w-0 space-y-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-mono-tabular text-sm font-semibold text-slate-100 break-all">
                                  {m.name}
                                </span>
                                {isActive && (
                                  <span className="text-xs font-medium text-emerald-300">
                                    · Activo
                                  </span>
                                )}
                              </div>
                              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400 font-mono-tabular">
                                <span>{m.sizeGb.toFixed(2)} GB</span>
                                <span aria-hidden="true">·</span>
                                <span>Quant: {m.quantization}</span>
                                <span aria-hidden="true">·</span>
                                <span>Parámetros: {m.parameterSize}</span>
                              </div>
                              {overRam && (
                                <div className="inline-flex items-center gap-1.5 text-xs text-violet-200 pt-0.5">
                                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                                  <span>
                                    Advertencia: tamaño ({m.sizeGb.toFixed(2)} GB) iguala o supera tu presupuesto de RAM ({draft.ram_budget_gb} GB)
                                  </span>
                                </div>
                              )}
                            </div>

                            <div className="flex flex-wrap items-center gap-2 shrink-0">
                              <button
                                type="button"
                                onClick={() => {
                                  setDraft((prev) => ({
                                    ...prev,
                                    active_model: m.name,
                                    models: {
                                      ...prev.models,
                                      [m.name]:
                                        prev.models[m.name] ??
                                        createDefaultModelParams(),
                                    },
                                  }));
                                  setSelectedModel(m.name);
                                }}
                                className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                                  isActive
                                    ? 'bg-emerald-500/20 border border-emerald-500/50 text-emerald-200'
                                    : 'bg-violet-400 text-slate-950 hover:bg-violet-300'
                                }`}
                              >
                                {isActive ? 'En uso' : 'Usar'}
                              </button>

                              <button
                                type="button"
                                onClick={() => {
                                  setDuplicateSource(
                                    duplicateSource === m.name ? null : m.name
                                  );
                                  setDuplicateTargetName('');
                                }}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700 whitespace-nowrap shrink-0 cursor-pointer"
                              >
                                <Copy className="w-3.5 h-3.5" />
                                <span>Duplicar config</span>
                              </button>

                              <button
                                type="button"
                                onClick={() => {
                                  setDeleteTarget(m.name);
                                  setDeleteConfirmName('');
                                  setDeleteError(null);
                                }}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-red-800/60 text-red-300 hover:bg-red-950/40 whitespace-nowrap shrink-0 cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                                <span>Borrar</span>
                              </button>
                            </div>
                          </div>

                          {duplicateSource === m.name && (
                            <div className="pt-3 border-t border-slate-800 flex flex-col sm:flex-row gap-2 items-stretch sm:items-center">
                              <input
                                type="text"
                                value={duplicateTargetName}
                                onChange={(e) => setDuplicateTargetName(e.target.value)}
                                placeholder="Nombre del modelo destino (ej. qwen2.5:14b)"
                                list="installed-model-targets"
                                className="flex-1 rounded-md bg-[#131922] border border-slate-700 px-3 py-1.5 text-xs font-mono-tabular text-slate-100 focus:outline-none focus:border-violet-400"
                              />
                              <datalist id="installed-model-targets">
                                {installedModels
                                  .filter((other) => other.name !== m.name)
                                  .map((other) => (
                                    <option key={other.name} value={other.name} />
                                  ))}
                              </datalist>
                              <button
                                type="button"
                                onClick={() =>
                                  handleDuplicateModelConfig(m.name, duplicateTargetName)
                                }
                                disabled={!duplicateTargetName.trim()}
                                className="px-3 py-1.5 text-xs font-semibold rounded-md bg-violet-400 text-slate-950 hover:bg-violet-300 disabled:opacity-40 cursor-pointer"
                              >
                                Copiar parámetros a destino
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            </div>
          )}

          {/* TAB 2: PARÁMETROS */}
          {activeTab === 'params' && (
            <div className="space-y-6">
              {/* Header Bar: Model Selector + RAM Budget Presets + Restores */}
              <section className="rounded-xl border border-slate-800 bg-[#131922] p-5 space-y-5">
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1.5">
                      Bloque de parámetros por modelo
                    </label>
                    <div className="flex gap-2">
                      <select
                        value={selectedModel}
                        onChange={(e) => setSelectedModel(e.target.value)}
                        className="flex-1 rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm font-mono-tabular text-slate-100 focus:outline-none focus:border-violet-400"
                      >
                        {modelChoices.map((mName) => (
                          <option key={mName} value={mName}>
                            {mName}
                            {mName === draft.active_model ? ' (Activo)' : ''}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={() => {
                          updateModelBlock(selectedModel, () =>
                            createDefaultModelParams()
                          );
                          setRawInputs((prev) => {
                            const next = { ...prev };
                            for (const spec of PARAM_SPECS) {
                              delete next[`${selectedModel}::${spec.key}`];
                            }
                            return next;
                          });
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700 whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>Restaurar defaults</span>
                      </button>
                    </div>
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <label className="text-xs font-medium text-slate-300">
                        Presupuesto de RAM (Ajustes &gt; Avanzado)
                      </label>
                      <button
                        type="button"
                        onClick={() => {
                          const fresh = createDefaultStudioConfig(
                            draft.active_model,
                            characters
                          );
                          setDraft(fresh);
                          setRawInputs({});
                        }}
                        className="text-xs text-red-300 hover:text-red-200 cursor-pointer"
                      >
                        Restaurar todo
                      </button>
                    </div>
                    <div className="grid grid-cols-4 gap-2">
                      {RAM_BUDGET_PRESETS.map((gb) => {
                        const selected = draft.ram_budget_gb === gb;
                        return (
                          <button
                            key={gb}
                            type="button"
                            onClick={() =>
                              setDraft((prev) => ({ ...prev, ram_budget_gb: gb }))
                            }
                            className={`py-2 text-xs font-mono-tabular font-semibold rounded-lg border transition-colors cursor-pointer ${
                              selected
                                ? 'bg-violet-400 text-slate-950 border-violet-300'
                                : 'bg-[#0d1117] border-slate-700/80 text-slate-300 hover:border-slate-500'
                            }`}
                          >
                            {gb} GB
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </section>

              {/* 2-Column Parameter Sliders + Synced Inputs */}
              <section className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                {PARAM_SPECS.map((spec) => {
                  const val = currentModelParams[spec.key];
                  const rawKey = `${selectedModel}::${spec.key}`;
                  const displayStr =
                    rawKey in rawInputs ? rawInputs[rawKey] : String(val);
                  const validationErr =
                    allValidationErrors[`models.${selectedModel}.${spec.key}`];
                  const ramWarn = ramWarnings[spec.key];
                  const hasRed = Boolean(validationErr || ramWarn);
                  const sliderVal = clampParamValue(
                    spec.key,
                    typeof val === 'number' && Number.isFinite(val)
                      ? val
                      : spec.defaultValue
                  );

                  return (
                    <div
                      key={spec.key}
                      className={`rounded-xl border p-4 space-y-3 transition-colors ${
                        hasRed
                          ? 'border-red-700/80 bg-red-950/20'
                          : 'border-slate-800 bg-[#131922]'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <label
                              htmlFor={`param-${spec.key}`}
                              className={`text-sm font-semibold ${
                                hasRed ? 'text-red-300' : 'text-slate-100'
                              }`}
                            >
                              {spec.label}
                            </label>
                            <span
                              title={spec.tooltip}
                              className="text-slate-400 hover:text-violet-200 cursor-help"
                            >
                              <Info className="w-3.5 h-3.5" />
                            </span>
                          </div>
                          <p className="text-xs text-slate-400 mt-0.5 leading-relaxed">
                            {spec.tooltip}
                          </p>
                        </div>

                        <input
                          id={`param-${spec.key}`}
                          type="number"
                          min={spec.min}
                          max={spec.max}
                          step={spec.step}
                          value={displayStr}
                          onChange={(e) => {
                            const nextRaw = e.target.value;
                            setRawInputs((prev) => ({
                              ...prev,
                              [rawKey]: nextRaw,
                            }));
                            const parsed = Number(nextRaw);
                            if (nextRaw.trim() !== '' && Number.isFinite(parsed)) {
                              updateModelBlock(selectedModel, (prev) => ({
                                ...prev,
                                [spec.key]: parsed,
                              }));
                            }
                          }}
                          className={`w-28 rounded-lg bg-[#0d1117] border px-2.5 py-1.5 text-right text-sm font-mono-tabular focus:outline-none ${
                            hasRed
                              ? 'border-red-500 text-red-200 focus:border-red-400'
                              : 'border-slate-700 text-slate-100 focus:border-violet-400'
                          }`}
                        />
                      </div>

                      <input
                        type="range"
                        min={spec.min}
                        max={spec.max}
                        step={spec.step}
                        value={sliderVal}
                        aria-label={`${spec.label} slider`}
                        onChange={(e) => {
                          const clamped = clampParamValue(
                            spec.key,
                            Number(e.target.value)
                          );
                          setRawInputs((prev) => {
                            const copy = { ...prev };
                            delete copy[rawKey];
                            return copy;
                          });
                          updateModelBlock(selectedModel, (prev) => ({
                            ...prev,
                            [spec.key]: clamped,
                          }));
                        }}
                        className="w-full accent-violet-400 cursor-pointer"
                      />

                      <div className="flex items-center justify-between text-[11px] font-mono-tabular text-slate-400">
                        <span>
                          Rango: {spec.min} – {spec.max}
                        </span>
                        <span>Default: {spec.defaultValue}</span>
                      </div>

                      {validationErr && (
                        <div className="flex items-center justify-between gap-2 text-xs text-red-300">
                          <span>{validationErr}</span>
                          <button
                            type="button"
                            onClick={() => {
                              const clamped = clampParamValue(spec.key, Number(displayStr));
                              setRawInputs((prev) => {
                                const copy = { ...prev };
                                delete copy[rawKey];
                                return copy;
                              });
                              updateModelBlock(selectedModel, (prev) => ({
                                ...prev,
                                [spec.key]: clamped,
                              }));
                            }}
                            className="underline text-violet-200 hover:text-violet-200 whitespace-nowrap cursor-pointer"
                          >
                            Ajustar al rango
                          </button>
                        </div>
                      )}

                      {!validationErr && ramWarn && (
                        <p className="text-xs text-red-300 flex items-center gap-1.5">
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                          <span>{ramWarn}</span>
                        </p>
                      )}
                    </div>
                  );
                })}
              </section>
            </div>
          )}

          {/* TAB 3: SYSTEM PROMPT */}
          {activeTab === 'prompt' && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
              {/* Left: Editor + Chips + Test */}
              <div className="space-y-5">
                <section className="rounded-xl border border-slate-800 bg-[#131922] p-5 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex-1 min-w-[200px]">
                      <label className="block text-xs font-medium text-slate-300 mb-1.5">
                        Personaje a configurar
                      </label>
                      <select
                        value={targetChar.id}
                        onChange={(e) => setSelectedCharId(e.target.value)}
                        className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-violet-400"
                      >
                        {characters.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="text-right font-mono-tabular">
                      <div className="text-xs text-slate-400">
                        Tokens del prompt armado
                      </div>
                      <div
                        className={`text-sm font-semibold ${
                          promptOver60Pct ? 'text-violet-200' : 'text-emerald-300'
                        }`}
                      >
                        {totalPromptTokens} / {currentModelParams.num_ctx} (
                        {Math.round(
                          (totalPromptTokens /
                            Math.max(1, currentModelParams.num_ctx)) *
                            100
                        )}
                        %)
                      </div>
                    </div>
                  </div>

                  {promptOver60Pct && (
                    <div className="flex items-center gap-2 rounded-lg border border-violet-700/60 bg-violet-950/30 px-3.5 py-2 text-xs text-violet-200">
                      <AlertTriangle className="w-4 h-4 text-violet-300 shrink-0" />
                      <span>
                        El prompt armado supera el 60% del num_ctx configurado ({ctxLimitThreshold} tokens). Queda menos memoria libre para nuevos mensajes.
                      </span>
                    </div>
                  )}

                  {/* Marker insertion chips */}
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs text-slate-400">
                      Insertar marcador:
                    </span>
                    <button
                      type="button"
                      onClick={() => insertMarker('{{char}}')}
                      className="px-2.5 py-1 text-xs font-mono-tabular font-semibold rounded-md border border-violet-400/40 bg-violet-400/15 text-violet-200 hover:bg-violet-400/25 cursor-pointer"
                    >
                      + {'{{char}}'}
                    </button>
                    <button
                      type="button"
                      onClick={() => insertMarker('{{user}}')}
                      className="px-2.5 py-1 text-xs font-mono-tabular font-semibold rounded-md border border-emerald-500/40 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25 cursor-pointer"
                    >
                      + {'{{user}}'}
                    </button>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1.5">
                      System Prompt ({targetChar.name})
                    </label>
                    <textarea
                      ref={systemPromptRef}
                      onFocus={() => setFocusedPromptField('system_prompt')}
                      value={currentPromptBlock.system_prompt}
                      onChange={(e) =>
                        updatePromptBlock(targetChar.id, {
                          system_prompt: e.target.value,
                        })
                      }
                      rows={8}
                      className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-violet-400"
                    />
                    <div className="mt-2 rounded-lg border border-slate-800 bg-[#0d1117] px-3 py-2 text-xs text-slate-300 leading-relaxed whitespace-pre-wrap max-h-28 overflow-y-auto">
                      {renderHighlightedMarkers(currentPromptBlock.system_prompt)}
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1.5">
                      Post-History Instructions
                    </label>
                    <textarea
                      ref={postHistoryRef}
                      onFocus={() =>
                        setFocusedPromptField('post_history_instructions')
                      }
                      value={currentPromptBlock.post_history_instructions}
                      onChange={(e) =>
                        updatePromptBlock(targetChar.id, {
                          post_history_instructions: e.target.value,
                        })
                      }
                      rows={4}
                      className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-violet-400"
                    />
                    <div className="mt-2 rounded-lg border border-slate-800 bg-[#0d1117] px-3 py-2 text-xs text-slate-300 leading-relaxed whitespace-pre-wrap max-h-24 overflow-y-auto">
                      {renderHighlightedMarkers(
                        currentPromptBlock.post_history_instructions
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => void handleTestPrompt()}
                      disabled={testingPrompt}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-violet-400 text-slate-950 hover:bg-violet-300 disabled:opacity-50 cursor-pointer"
                    >
                      {testingPrompt ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Play className="w-3.5 h-3.5" />
                      )}
                      <span>{testingPrompt ? 'Probando...' : 'Probar'}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        updatePromptBlock(
                          targetChar.id,
                          createDefaultPromptBlock(targetChar)
                        )
                      }
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700 cursor-pointer"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>Restaurar al original del personaje</span>
                    </button>
                  </div>

                  {/* Save as new prompt preset */}
                  <div className="pt-3 border-t border-slate-800 flex flex-col sm:flex-row gap-2">
                    <input
                      type="text"
                      value={newPromptPresetName}
                      onChange={(e) => setNewPromptPresetName(e.target.value)}
                      placeholder="Nombre del nuevo preset de prompt..."
                      className="flex-1 rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-1.5 text-xs text-slate-100 focus:outline-none focus:border-violet-400"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const clean = newPromptPresetName.trim();
                        if (!clean) return;
                        setDraft((prev) => ({
                          ...prev,
                          prompt_presets: [
                            {
                              id: `pp-${Date.now().toString(36)}`,
                              name: clean,
                              system_prompt: currentPromptBlock.system_prompt,
                              post_history_instructions:
                                currentPromptBlock.post_history_instructions,
                            },
                            ...(prev.prompt_presets ?? []),
                          ],
                        }));
                        setNewPromptPresetName('');
                      }}
                      disabled={!newPromptPresetName.trim()}
                      className="px-3 py-1.5 text-xs font-medium rounded-lg border border-violet-400/40 bg-violet-400/10 text-violet-200 hover:bg-violet-400/20 disabled:opacity-40 whitespace-nowrap cursor-pointer"
                    >
                      Guardar como nuevo preset de prompt
                    </button>
                  </div>

                  {(draft.prompt_presets ?? []).length > 0 && (
                    <div className="flex flex-wrap gap-2">
                      {(draft.prompt_presets ?? []).map((pp) => (
                        <button
                          key={pp.id}
                          type="button"
                          onClick={() =>
                            updatePromptBlock(targetChar.id, {
                              system_prompt: pp.system_prompt,
                              post_history_instructions:
                                pp.post_history_instructions,
                            })
                          }
                          className="px-2.5 py-1 text-xs rounded-md border border-slate-700 bg-[#0d1117] text-slate-300 hover:border-violet-400 hover:text-violet-200 cursor-pointer"
                        >
                          Cargar: {pp.name}
                        </button>
                      ))}
                    </div>
                  )}
                </section>

                {(promptTestOutput !== null || promptTestError) && (
                  <section className="rounded-xl border border-slate-800 bg-[#131922] p-5 space-y-2">
                    <div className="flex items-center justify-between">
                      <h4 className="text-xs font-semibold text-slate-200">
                        Respuesta cruda de prueba (no guardada en el chat)
                      </h4>
                      <button
                        type="button"
                        onClick={() => {
                          setPromptTestOutput(null);
                          setPromptTestError(null);
                        }}
                        className="text-xs text-slate-400 hover:text-slate-200 cursor-pointer"
                      >
                        Limpiar
                      </button>
                    </div>
                    {promptTestError ? (
                      <p className="text-xs text-red-300">{promptTestError}</p>
                    ) : (
                      <pre className="rounded-lg border border-slate-800 bg-[#0d1117] p-3 text-xs font-mono-tabular text-slate-200 whitespace-pre-wrap max-h-60 overflow-y-auto">
                        {promptTestOutput}
                      </pre>
                    )}
                  </section>
                )}
              </div>

              {/* Right: Live Prompt Final Assembly Preview */}
              <section className="rounded-xl border border-slate-800 bg-[#131922] p-5 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-100">
                      Vista previa del prompt final
                    </h3>
                    <p className="text-xs text-slate-400 mt-0.5">
                      Orden exacto enviado al modelo ({assembledPreviewBlocks.length} bloques ·{' '}
                      <span className="font-mono-tabular">
                        ~{totalPromptTokens} tokens
                      </span>
                      )
                    </p>
                  </div>
                </div>

                <div className="space-y-2.5">
                  {assembledPreviewBlocks.map((block) => {
                    const collapsed = Boolean(collapsedBlocks[block.id]);
                    return (
                      <div
                        key={block.id}
                        className="rounded-lg border border-slate-800 bg-[#0d1117] overflow-hidden"
                      >
                        <button
                          type="button"
                          onClick={() =>
                            setCollapsedBlocks((prev) => ({
                              ...prev,
                              [block.id]: !collapsed,
                            }))
                          }
                          className="w-full flex items-center justify-between gap-2 px-3.5 py-2.5 text-left hover:bg-slate-800/40 cursor-pointer"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            {collapsed ? (
                              <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                            ) : (
                              <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                            )}
                            <span className="text-xs font-semibold text-slate-200 truncate">
                              {block.label}
                            </span>
                            <span className="text-[11px] font-mono-tabular text-slate-500">
                              [{block.roleTag}]
                            </span>
                          </div>
                          <span className="text-[11px] font-mono-tabular text-violet-200 shrink-0">
                            {block.tokens} tok
                          </span>
                        </button>
                        {!collapsed && (
                          <div className="px-3.5 pb-3 pt-1 border-t border-slate-800/70 text-xs text-slate-300 whitespace-pre-wrap leading-relaxed max-h-48 overflow-y-auto">
                            {block.content}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </section>
            </div>
          )}

          {/* TAB 4: PRESETS */}
          {activeTab === 'presets' && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
              {/* Save & Import */}
              <section className="rounded-xl border border-slate-800 bg-[#131922] p-5 space-y-5">
                <div>
                  <h3 className="text-sm font-semibold text-slate-100">
                    Guardar preset completo
                  </h3>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Incluye parámetros de{' '}
                    <span className="font-mono-tabular text-violet-200">
                      {selectedModel}
                    </span>
                    , stop strings y el prompt de {targetChar.name}.
                  </p>
                </div>

                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    type="text"
                    value={newPresetName}
                    onChange={(e) => setNewPresetName(e.target.value)}
                    placeholder="Nombre del preset (ej. Cami Rol Intenso)"
                    className="flex-1 rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-violet-400"
                  />
                  <button
                    type="button"
                    onClick={handleSaveNewPreset}
                    disabled={!newPresetName.trim() || hasValidationErrors}
                    className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-violet-400 text-slate-950 hover:bg-violet-300 disabled:opacity-40 whitespace-nowrap cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Guardar preset</span>
                  </button>
                </div>

                <div className="pt-4 border-t border-slate-800 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-slate-300">
                      Importar preset desde archivo .json
                    </span>
                    <input
                      ref={presetFileInputRef}
                      type="file"
                      accept=".json,application/json"
                      className="hidden"
                      onChange={(e) => {
                        void handleImportPresetFile(e.target.files?.[0]);
                        e.target.value = '';
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => presetFileInputRef.current?.click()}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700 cursor-pointer"
                    >
                      <Upload className="w-3.5 h-3.5" />
                      <span>Importar .json</span>
                    </button>
                  </div>

                  {importSuccess && (
                    <div className="rounded-lg border border-emerald-700/60 bg-emerald-950/30 px-3.5 py-2 text-xs text-emerald-200">
                      {importSuccess}
                    </div>
                  )}

                  {importErrors.length > 0 && (
                    <div className="rounded-lg border border-red-800/70 bg-red-950/40 p-3.5 space-y-1.5 text-xs text-red-200">
                      <div className="font-semibold text-red-300">
                        Importación rechazada (no se modificó la configuración):
                      </div>
                      <ul className="list-disc pl-4 space-y-1 font-mono-tabular">
                        {importErrors.map((err, i) => (
                          <li key={i}>{err}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              </section>

              {/* Presets List */}
              <section className="rounded-xl border border-slate-800 bg-[#131922] p-5 space-y-4">
                <h3 className="text-sm font-semibold text-slate-100">
                  Presets guardados ({(draft.presets ?? []).length})
                </h3>

                {(draft.presets ?? []).length === 0 ? (
                  <div className="rounded-lg border border-slate-800 bg-[#0d1117] p-6 text-center text-xs text-slate-400">
                    Todavía no hay presets guardados. Crea uno a la izquierda o importa un archivo .json.
                  </div>
                ) : (
                  <div className="space-y-3">
                    {(draft.presets ?? []).map((preset) => (
                      <div
                        key={preset.id}
                        className="rounded-lg border border-slate-800 bg-[#0d1117] p-4 space-y-3"
                      >
                        <div className="flex items-start justify-between gap-3">
                          {renamingPresetId === preset.id ? (
                            <div className="flex-1 flex items-center gap-2">
                              <input
                                type="text"
                                value={renameDraft}
                                onChange={(e) => setRenameDraft(e.target.value)}
                                className="flex-1 rounded bg-[#131922] border border-slate-700 px-2.5 py-1 text-xs text-slate-100 focus:outline-none focus:border-violet-400"
                              />
                              <button
                                type="button"
                                onClick={() => {
                                  const clean = renameDraft.trim();
                                  if (!clean) return;
                                  setDraft((prev) => ({
                                    ...prev,
                                    presets: (prev.presets ?? []).map((p) =>
                                      p.id === preset.id
                                        ? { ...p, name: clean, updatedAt: Date.now() }
                                        : p
                                    ),
                                  }));
                                  setRenamingPresetId(null);
                                }}
                                className="p-1.5 text-emerald-300 hover:bg-slate-800 rounded cursor-pointer"
                                aria-label="Confirmar nombre"
                              >
                                <Check className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          ) : (
                            <div className="min-w-0">
                              <div className="text-sm font-semibold text-slate-100 truncate">
                                {preset.name}
                              </div>
                              <div className="text-xs text-slate-400 font-mono-tabular mt-0.5">
                                temp {preset.params.temperature} · ctx {preset.params.num_ctx} · {preset.params.stop_sequences.length} stops
                              </div>
                            </div>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              updateModelBlock(selectedModel, () => ({
                                ...preset.params,
                                stop_sequences: [...preset.params.stop_sequences],
                              }));
                              updatePromptBlock(targetChar.id, {
                                system_prompt: preset.prompt.system_prompt,
                                post_history_instructions:
                                  preset.prompt.post_history_instructions,
                              });
                              setRawInputs({});
                            }}
                            className="px-3 py-1.5 text-xs font-semibold rounded-md bg-violet-400 text-slate-950 hover:bg-violet-300 cursor-pointer"
                          >
                            Cargar
                          </button>

                          <button
                            type="button"
                            onClick={() => {
                              setRenamingPresetId(preset.id);
                              setRenameDraft(preset.name);
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs rounded-md border border-slate-700 text-slate-300 hover:bg-slate-800 cursor-pointer"
                          >
                            <Pencil className="w-3 h-3" />
                            <span>Renombrar</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => {
                              const copy: OllamaPanelPreset = {
                                ...preset,
                                id: `preset-${Date.now().toString(36)}`,
                                name: `${preset.name} (copia)`,
                                createdAt: Date.now(),
                                updatedAt: Date.now(),
                                params: {
                                  ...preset.params,
                                  stop_sequences: [...preset.params.stop_sequences],
                                },
                                prompt: { ...preset.prompt },
                              };
                              setDraft((prev) => ({
                                ...prev,
                                presets: [copy, ...(prev.presets ?? [])],
                              }));
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs rounded-md border border-slate-700 text-slate-300 hover:bg-slate-800 cursor-pointer"
                          >
                            <Copy className="w-3 h-3" />
                            <span>Duplicar</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => handleExportPreset(preset)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs rounded-md border border-slate-700 text-slate-300 hover:bg-slate-800 cursor-pointer"
                          >
                            <FileJson className="w-3 h-3" />
                            <span>Exportar</span>
                          </button>

                          <button
                            type="button"
                            onClick={() =>
                              setDraft((prev) => ({
                                ...prev,
                                presets: (prev.presets ?? []).filter(
                                  (p) => p.id !== preset.id
                                ),
                              }))
                            }
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs rounded-md border border-red-800/60 text-red-300 hover:bg-red-950/40 cursor-pointer"
                          >
                            <Trash2 className="w-3 h-3" />
                            <span>Borrar</span>
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>
          )}

          {/* TAB 5: STOP STRINGS */}
          {activeTab === 'stops' && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
              <section className="rounded-xl border border-slate-800 bg-[#131922] p-5 space-y-4">
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">
                    Modelo para Stop Strings
                  </label>
                  <select
                    value={selectedModel}
                    onChange={(e) => setSelectedModel(e.target.value)}
                    className="w-full rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm font-mono-tabular text-slate-100 focus:outline-none focus:border-violet-400"
                  >
                    {modelChoices.map((mName) => (
                      <option key={mName} value={mName}>
                        {mName}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">
                    Agregar stop sequence (pulsa Enter para añadir)
                  </label>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={newStopInput}
                      onChange={(e) => setNewStopInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          handleAddStopString();
                        }
                      }}
                      placeholder="Ej. \n{{user}}: o \nUsuario:"
                      className="flex-1 rounded-lg bg-[#0d1117] border border-slate-700/80 px-3 py-2 text-sm font-mono-tabular text-slate-100 focus:outline-none focus:border-violet-400"
                    />
                    <button
                      type="button"
                      onClick={handleAddStopString}
                      className="px-3.5 py-2 text-xs font-semibold rounded-lg bg-violet-400 text-slate-950 hover:bg-violet-300 cursor-pointer"
                    >
                      Agregar
                    </button>
                  </div>
                  <p className="text-xs text-slate-400 mt-1.5">
                    Usa <span className="font-mono-tabular text-slate-300">\n</span> para saltos de línea y <span className="font-mono-tabular text-slate-300">{'{{user}}'}</span> para el nombre del usuario.
                  </p>
                </div>
              </section>

              <section className="rounded-xl border border-slate-800 bg-[#131922] p-5 space-y-4">
                <h3 className="text-sm font-semibold text-slate-100">
                  Stop sequences activas ({currentModelParams.stop_sequences.length})
                </h3>

                {currentModelParams.stop_sequences.length === 0 ? (
                  <div className="rounded-lg border border-slate-800 bg-[#0d1117] p-6 text-center text-xs text-slate-400">
                    Sin stop sequences configuradas para este modelo.
                  </div>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {currentModelParams.stop_sequences.map((stopStr, idx) => (
                      <button
                        key={`${stopStr}-${idx}`}
                        type="button"
                        onClick={() =>
                          updateModelBlock(selectedModel, (prev) => ({
                            ...prev,
                            stop_sequences: prev.stop_sequences.filter(
                              (_, i) => i !== idx
                            ),
                          }))
                        }
                        title="Clic para eliminar"
                        className="group inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-[#0d1117] px-3 py-2 text-left hover:border-red-700 hover:bg-red-950/30 cursor-pointer"
                      >
                        <div className="space-y-0.5">
                          <div className="text-xs font-mono-tabular text-violet-200">
                            {formatStopDisplayEscaped(stopStr)}
                          </div>
                          <div className="text-[11px] text-slate-400">
                            Texto: {formatReadableStop(stopStr)}
                          </div>
                        </div>
                        <X className="w-3.5 h-3.5 text-slate-500 group-hover:text-red-300 shrink-0" />
                      </button>
                    ))}
                  </div>
                )}
              </section>
            </div>
          )}

          {/* TAB 6: TU PERFIL */}
          {activeTab === 'profile' && (
            <UserProfilePanel
              profile={userProfile}
              activeCharacter={activeCharacter}
              sceneState={sceneState}
              photoRandomChance={photoRandomChance}
              onSaveProfile={onSaveUserProfile}
              onSaveSceneState={onSaveSceneState}
              onChangePhotoRandomChance={onChangePhotoRandomChance}
            />
          )}
        </div>
      </div>

      {/* Delete Confirmation Modal */}
      {deleteTarget && (
        <div className="fixed inset-0 z-60 flex items-center justify-center bg-black/70 p-4">
          <div className="w-full max-w-md rounded-xl border border-slate-700 bg-[#131922] p-6 space-y-4">
            <h3 className="text-base font-semibold text-slate-100">
              Confirmar borrado de modelo
            </h3>
            <p className="text-xs text-slate-300 leading-relaxed">
              Esta acción eliminará el modelo{' '}
              <span className="font-mono-tabular font-semibold text-red-300">
                {deleteTarget}
              </span>{' '}
              de Ollama. Escribe su nombre exacto abajo para confirmar:
            </p>
            <input
              type="text"
              value={deleteConfirmName}
              onChange={(e) => setDeleteConfirmName(e.target.value)}
              placeholder={deleteTarget}
              autoFocus
              className="w-full rounded-lg bg-[#0d1117] border border-slate-700 px-3 py-2 text-sm font-mono-tabular text-slate-100 focus:outline-none focus:border-red-500"
            />
            {deleteError && (
              <p className="text-xs text-red-300">{deleteError}</p>
            )}
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => {
                  setDeleteTarget(null);
                  setDeleteConfirmName('');
                }}
                className="px-3 py-1.5 text-xs font-medium rounded-md border border-slate-700 text-slate-300 hover:bg-slate-800 cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmDeleteModel()}
                disabled={
                  deletingModel || deleteConfirmName.trim() !== deleteTarget
                }
                className="px-4 py-1.5 text-xs font-semibold rounded-md bg-red-600 text-white hover:bg-red-500 disabled:opacity-40 cursor-pointer"
              >
                {deletingModel ? 'Borrando...' : 'Confirmar borrado'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Diff Drawer + Sticky Dirty Bar */}
      {(isDirty || saveError || saveNotice || hasValidationErrors) && (
        <footer className="shrink-0 border-t border-slate-800 bg-[#11161f] px-4 sm:px-6 py-3 space-y-3">
          {showDiff && diffs.length > 0 && (
            <div className="max-w-6xl mx-auto rounded-lg border border-slate-800 bg-[#0d1117] p-3.5 max-h-48 overflow-y-auto space-y-2">
              <div className="text-xs font-semibold text-slate-200">
                Cambios pendientes antes de guardar ({diffs.length})
              </div>
              <div className="divide-y divide-slate-800/80 text-xs">
                {diffs.map((d) => (
                  <div
                    key={d.path}
                    className="py-1.5 grid grid-cols-1 sm:grid-cols-3 gap-2 font-mono-tabular"
                  >
                    <span className="text-slate-300">
                      {d.section} · {d.label}
                    </span>
                    <span className="text-red-300 truncate">- {d.before}</span>
                    <span className="text-emerald-300 truncate">+ {d.after}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="max-w-6xl mx-auto flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 text-xs">
              {hasValidationErrors ? (
                <span className="text-red-300 font-medium">
                  Guardado bloqueado: {Object.values(allValidationErrors)[0]}
                </span>
              ) : saveError ? (
                <span className="text-red-300">{saveError}</span>
              ) : saveNotice ? (
                <span className="text-emerald-300">{saveNotice}</span>
              ) : (
                <span className="text-violet-200">
                  Tienes {diffs.length} cambio{diffs.length === 1 ? '' : 's'} sin guardar.
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {diffs.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowDiff((v) => !v)}
                  className="px-3 py-1.5 text-xs font-medium rounded-md border border-slate-700 text-slate-200 hover:bg-slate-800 cursor-pointer"
                >
                  {showDiff ? 'Ocultar diff' : 'Ver diff'}
                </button>
              )}

              {isDirty && (
                <button
                  type="button"
                  onClick={handleDiscard}
                  className="px-3 py-1.5 text-xs font-medium rounded-md border border-slate-700 text-slate-300 hover:bg-slate-800 cursor-pointer"
                >
                  Descartar
                </button>
              )}

              <button
                type="button"
                onClick={() => void handleSave()}
                disabled={!isDirty || saving || hasValidationErrors}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold rounded-md bg-violet-400 text-slate-950 hover:bg-violet-300 disabled:opacity-40 cursor-pointer"
              >
                {saving ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Save className="w-3.5 h-3.5" />
                )}
                <span>{saving ? 'Guardando...' : 'Guardar'}</span>
              </button>
            </div>
          </div>
        </footer>
      )}
      </div>
    </div>
  );
}
