import type {
  CharacterCard,
  ChatMessage,
  SceneState,
  UserPersona,
  UserProfile,
  WorldInfo,
} from '../types/tavern';
import {
  CAMI_POST_HISTORY_NOTE,
  CAMI_ROLEPLAY_SYSTEM_PROMPT,
} from '../data/presets';
import { applyTavernMacros } from './tavernHelpers';
import {
  buildActiveSceneInjection,
  buildDistilledUserSheet,
  buildEmotionalSystemDirective,
  getCharacterAddressName,
  NON_AGGRESSIVE_ROLEPLAY_RULES,
  serializeChatMessageForModel,
} from './roleplayCore';

export const OLLAMA_CONFIG_SCHEMA_VERSION = 1;

export type NumericParamKey =
  | 'temperature'
  | 'top_p'
  | 'top_k'
  | 'min_p'
  | 'repeat_penalty'
  | 'repeat_last_n'
  | 'max_tokens'
  | 'num_ctx'
  | 'seed';

export interface ModelParamBlock {
  temperature: number;
  top_p: number;
  top_k: number;
  min_p: number;
  repeat_penalty: number;
  repeat_last_n: number;
  max_tokens: number;
  num_ctx: number;
  seed: number;
  stop_sequences: string[];
}

export interface CharacterPromptBlock {
  system_prompt: string;
  post_history_instructions: string;
}

export interface OllamaPanelPreset {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  params: ModelParamBlock;
  prompt: CharacterPromptBlock;
}

export interface PromptOnlyPreset {
  id: string;
  name: string;
  system_prompt: string;
  post_history_instructions: string;
}

export interface OllamaStudioConfig {
  version: 1;
  active_model: string;
  ram_budget_gb: number;
  models: Record<string, ModelParamBlock>;
  prompts: Record<string, CharacterPromptBlock>;
  presets?: OllamaPanelPreset[];
  prompt_presets?: PromptOnlyPreset[];
}

export interface OllamaModelInfo {
  name: string;
  model: string;
  sizeBytes: number;
  sizeGb: number;
  quantization: string;
  parameterSize: string;
  family: string;
  modifiedAt: string;
}

export interface ParamSpec {
  key: NumericParamKey;
  label: string;
  min: number;
  max: number;
  step: number;
  defaultValue: number;
  isInt: boolean;
  tooltip: string;
}

export const RAM_BUDGET_PRESETS = [2, 4, 8, 16] as const;

export const PARAM_SPECS: ParamSpec[] = [
  {
    key: 'temperature',
    label: 'Temperature',
    min: 0,
    max: 2,
    step: 0.05,
    defaultValue: 0.75,
    isInt: false,
    tooltip:
      'Controla la creatividad: subirlo genera respuestas más variadas; bajarlo las vuelve más directas y estables.',
  },
  {
    key: 'top_p',
    label: 'Top P',
    min: 0,
    max: 1,
    step: 0.01,
    defaultValue: 0.9,
    isInt: false,
    tooltip:
      'Filtra palabras por probabilidad acumulada: subirlo amplía el vocabulario; bajarlo enfoca las respuestas.',
  },
  {
    key: 'top_k',
    label: 'Top K',
    min: 0,
    max: 200,
    step: 1,
    defaultValue: 40,
    isInt: true,
    tooltip:
      'Limita candidatos por token: subirlo aporta variedad; bajarlo evita giros raros (0 lo desactiva).',
  },
  {
    key: 'min_p',
    label: 'Min P',
    min: 0,
    max: 1,
    step: 0.01,
    defaultValue: 0.05,
    isInt: false,
    tooltip:
      'Descarta tokens débiles frente al más probable: subirlo reduce incoherencias; bajarlo permite más libertad.',
  },
  {
    key: 'repeat_penalty',
    label: 'Repeat Penalty',
    min: 0.8,
    max: 2.0,
    step: 0.01,
    defaultValue: 1.12,
    isInt: false,
    tooltip:
      'Penaliza repetir palabras o frases recientes: subirlo corta muletillas; demasiado alto rompe la naturalidad.',
  },
  {
    key: 'repeat_last_n',
    label: 'Repeat Last N',
    min: 0,
    max: 2048,
    step: 16,
    defaultValue: 256,
    isInt: true,
    tooltip:
      'Cuántos tokens previos revisa contra repeticiones: subirlo cubre más historial; 0 desactiva el control.',
  },
  {
    key: 'max_tokens',
    label: 'Max Tokens',
    min: 32,
    max: 4096,
    step: 16,
    defaultValue: 220,
    isInt: true,
    tooltip:
      'Límite máximo por respuesta: subirlo da turnos largos; bajarlo acelera la respuesta y ahorra memoria.',
  },
  {
    key: 'num_ctx',
    label: 'Num Ctx',
    min: 512,
    max: 32768,
    step: 256,
    defaultValue: 2048,
    isInt: true,
    tooltip:
      'Memoria total de contexto en tokens: subirlo recuerda más charla pero exige bastante más RAM.',
  },
  {
    key: 'seed',
    label: 'Seed',
    min: -1,
    max: 2147483647,
    step: 1,
    defaultValue: -1,
    isInt: true,
    tooltip:
      'Semilla de generación (-1 es aleatoria): fijar un número repite la misma salida ante el mismo prompt.',
  },
];

export const PARAM_SPEC_MAP: Record<NumericParamKey, ParamSpec> = PARAM_SPECS.reduce(
  (acc, spec) => {
    acc[spec.key] = spec;
    return acc;
  },
  {} as Record<NumericParamKey, ParamSpec>
);

export const DEFAULT_MODEL_PARAMS: ModelParamBlock = {
  temperature: 0.75,
  top_p: 0.9,
  top_k: 40,
  min_p: 0.05,
  repeat_penalty: 1.15,
  repeat_last_n: 256,
  max_tokens: 220,
  num_ctx: 2048,
  seed: -1,
  stop_sequences: ['\\n{{user}}:', '\\nUsuario:'],
};

export function createDefaultModelParams(): ModelParamBlock {
  return {
    ...DEFAULT_MODEL_PARAMS,
    stop_sequences: [...DEFAULT_MODEL_PARAMS.stop_sequences],
  };
}

export function createDefaultPromptBlock(character?: CharacterCard): CharacterPromptBlock {
  return {
    system_prompt: character?.systemPrompt?.trim()
      ? `${CAMI_ROLEPLAY_SYSTEM_PROMPT}\n\n${character.systemPrompt.trim()}`
      : CAMI_ROLEPLAY_SYSTEM_PROMPT,
    post_history_instructions: CAMI_POST_HISTORY_NOTE,
  };
}

export function createDefaultStudioConfig(
  activeModel = 'qwen-uncensored',
  characters: CharacterCard[] = []
): OllamaStudioConfig {
  const prompts: Record<string, CharacterPromptBlock> = {};
  for (const c of characters) {
    prompts[c.id] = createDefaultPromptBlock(c);
  }
  return {
    version: OLLAMA_CONFIG_SCHEMA_VERSION,
    active_model: activeModel || 'qwen-uncensored',
    ram_budget_gb: 2,
    models: {
      [activeModel || 'qwen-uncensored']: createDefaultModelParams(),
    },
    prompts,
    presets: [],
    prompt_presets: [],
  };
}

export function clampParamValue(key: NumericParamKey, raw: number): number {
  const spec = PARAM_SPEC_MAP[key];
  if (!Number.isFinite(raw)) return spec.defaultValue;
  const clamped = Math.min(spec.max, Math.max(spec.min, raw));
  return spec.isInt ? Math.round(clamped) : Number(clamped.toFixed(4));
}

export function validateParamValue(
  key: NumericParamKey,
  raw: unknown
): string | null {
  const spec = PARAM_SPEC_MAP[key];
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return `${spec.label} debe ser un número válido.`;
  }
  if (spec.isInt && !Number.isInteger(raw)) {
    return `${spec.label} debe ser un número entero.`;
  }
  if (raw < spec.min || raw > spec.max) {
    return `${spec.label} debe estar entre ${spec.min} y ${spec.max}.`;
  }
  return null;
}

export function validateModelParams(
  modelName: string,
  params: ModelParamBlock
): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const spec of PARAM_SPECS) {
    const err = validateParamValue(spec.key, params[spec.key]);
    if (err) {
      errors[`models.${modelName}.${spec.key}`] = err;
    }
  }
  if (!Array.isArray(params.stop_sequences)) {
    errors[`models.${modelName}.stop_sequences`] =
      'stop_sequences debe ser una lista de textos.';
  } else if (params.stop_sequences.some((s) => typeof s !== 'string')) {
    errors[`models.${modelName}.stop_sequences`] =
      'Todas las stop sequences deben ser cadenas de texto.';
  }
  return errors;
}

export function validateStudioConfig(
  config: OllamaStudioConfig
): Record<string, string> {
  const errors: Record<string, string> = {};
  if (!config.active_model || !config.active_model.trim()) {
    errors.active_model = 'Debe haber un modelo activo configurado.';
  }
  if (
    typeof config.ram_budget_gb !== 'number' ||
    !Number.isFinite(config.ram_budget_gb) ||
    config.ram_budget_gb < 1 ||
    config.ram_budget_gb > 256
  ) {
    errors.ram_budget_gb = 'El presupuesto de RAM debe estar entre 1 y 256 GB.';
  }
  for (const [modelName, params] of Object.entries(config.models || {})) {
    Object.assign(errors, validateModelParams(modelName, params));
  }
  return errors;
}

export function isModelOverRamBudget(
  sizeGb: number,
  ramBudgetGb: number
): boolean {
  if (!Number.isFinite(sizeGb) || sizeGb <= 0) return false;
  if (!Number.isFinite(ramBudgetGb) || ramBudgetGb <= 0) return false;
  return sizeGb >= ramBudgetGb;
}

export function getRamCompatibilityWarnings(
  params: ModelParamBlock,
  ramBudgetGb: number
): Partial<Record<NumericParamKey, string>> {
  const warnings: Partial<Record<NumericParamKey, string>> = {};
  const maxSafeCtx =
    ramBudgetGb <= 2
      ? 2048
      : ramBudgetGb <= 4
        ? 4096
        : ramBudgetGb <= 8
          ? 8192
          : 16384;
  const maxSafeTokens =
    ramBudgetGb <= 2
      ? 512
      : ramBudgetGb <= 4
        ? 1024
        : ramBudgetGb <= 8
          ? 2048
          : 4096;

  if (Number.isFinite(params.num_ctx) && params.num_ctx > maxSafeCtx) {
    warnings.num_ctx = `num_ctx (${params.num_ctx}) excede lo recomendado (${maxSafeCtx}) para ${ramBudgetGb} GB de RAM.`;
  }
  if (Number.isFinite(params.max_tokens) && params.max_tokens > maxSafeTokens) {
    warnings.max_tokens = `max_tokens (${params.max_tokens}) puede volver lento o saturar ${ramBudgetGb} GB de RAM (máx. sugerido ${maxSafeTokens}).`;
  }
  if (ramBudgetGb <= 2 && Number.isFinite(params.repeat_last_n) && params.repeat_last_n > 512) {
    warnings.repeat_last_n = `repeat_last_n alto (${params.repeat_last_n}) agrega carga extra con ${ramBudgetGb} GB de RAM.`;
  }
  return warnings;
}

export function migrateStudioConfig(
  raw: unknown,
  fallbackActiveModel = 'qwen-uncensored',
  characters: CharacterCard[] = []
): OllamaStudioConfig {
  const base = createDefaultStudioConfig(fallbackActiveModel, characters);
  if (!raw || typeof raw !== 'object') {
    return base;
  }

  const obj = raw as Record<string, unknown>;
  const activeModel =
    typeof obj.active_model === 'string' && obj.active_model.trim()
      ? obj.active_model.trim()
      : typeof obj.customModel === 'string' && obj.customModel.trim()
        ? obj.customModel.trim()
        : base.active_model;

  const ramBudget =
    typeof obj.ram_budget_gb === 'number' && Number.isFinite(obj.ram_budget_gb)
      ? Math.min(256, Math.max(1, obj.ram_budget_gb))
      : base.ram_budget_gb;

  const migratedModels: Record<string, ModelParamBlock> = {};
  if (obj.models && typeof obj.models === 'object') {
    for (const [mName, mVal] of Object.entries(obj.models as Record<string, unknown>)) {
      if (!mName.trim() || !mVal || typeof mVal !== 'object') continue;
      const mObj = mVal as Record<string, unknown>;
      const block = createDefaultModelParams();
      for (const spec of PARAM_SPECS) {
        const candidate = mObj[spec.key];
        if (typeof candidate === 'number' && Number.isFinite(candidate)) {
          block[spec.key] = clampParamValue(spec.key, candidate);
        }
      }
      if (Array.isArray(mObj.stop_sequences)) {
        block.stop_sequences = mObj.stop_sequences
          .filter((s): s is string => typeof s === 'string' && s.length > 0);
      }
      migratedModels[mName.trim()] = block;
    }
  }

  // Legacy migration from v0 flat chatConfig if models map was empty
  if (Object.keys(migratedModels).length === 0) {
    const legacyBlock = createDefaultModelParams();
    if (typeof obj.temperature === 'number') {
      legacyBlock.temperature = clampParamValue('temperature', obj.temperature);
    }
    if (typeof obj.maxTokens === 'number') {
      legacyBlock.max_tokens = clampParamValue('max_tokens', obj.maxTokens);
    }
    migratedModels[activeModel] = legacyBlock;
  } else if (!migratedModels[activeModel]) {
    migratedModels[activeModel] = createDefaultModelParams();
  }

  const migratedPrompts: Record<string, CharacterPromptBlock> = { ...base.prompts };
  if (obj.prompts && typeof obj.prompts === 'object') {
    for (const [charId, pVal] of Object.entries(obj.prompts as Record<string, unknown>)) {
      if (!charId.trim() || !pVal || typeof pVal !== 'object') continue;
      const pObj = pVal as Record<string, unknown>;
      migratedPrompts[charId] = {
        system_prompt:
          typeof pObj.system_prompt === 'string'
            ? pObj.system_prompt
            : CAMI_ROLEPLAY_SYSTEM_PROMPT,
        post_history_instructions:
          typeof pObj.post_history_instructions === 'string'
            ? pObj.post_history_instructions
            : CAMI_POST_HISTORY_NOTE,
      };
    }
  } else if (
    typeof obj.globalSystemPrompt === 'string' ||
    typeof obj.postHistoryNote === 'string'
  ) {
    for (const c of characters) {
      migratedPrompts[c.id] = {
        system_prompt:
          typeof obj.globalSystemPrompt === 'string'
            ? obj.globalSystemPrompt
            : CAMI_ROLEPLAY_SYSTEM_PROMPT,
        post_history_instructions:
          typeof obj.postHistoryNote === 'string'
            ? obj.postHistoryNote
            : CAMI_POST_HISTORY_NOTE,
      };
    }
  }

  const presets: OllamaPanelPreset[] = Array.isArray(obj.presets)
    ? obj.presets
        .map((p): OllamaPanelPreset | null => {
          if (!p || typeof p !== 'object') return null;
          const pObj = p as Record<string, unknown>;
          if (typeof pObj.name !== 'string' || !pObj.name.trim()) return null;
          const res = validateImportedPresetJson(pObj);
          if (!res.ok || !res.preset) return null;
          return res.preset;
        })
        .filter((x): x is OllamaPanelPreset => Boolean(x))
    : [];

  const promptPresets: PromptOnlyPreset[] = Array.isArray(obj.prompt_presets)
    ? obj.prompt_presets
        .map((p): PromptOnlyPreset | null => {
          if (!p || typeof p !== 'object') return null;
          const pObj = p as Record<string, unknown>;
          if (typeof pObj.name !== 'string' || !pObj.name.trim()) return null;
          return {
            id:
              typeof pObj.id === 'string' && pObj.id.trim()
                ? pObj.id
                : `pp-${Date.now().toString(36)}`,
            name: pObj.name.trim(),
            system_prompt:
              typeof pObj.system_prompt === 'string' ? pObj.system_prompt : '',
            post_history_instructions:
              typeof pObj.post_history_instructions === 'string'
                ? pObj.post_history_instructions
                : '',
          };
        })
        .filter((x): x is PromptOnlyPreset => Boolean(x))
    : [];

  return {
    version: OLLAMA_CONFIG_SCHEMA_VERSION,
    active_model: activeModel,
    ram_budget_gb: ramBudget,
    models: migratedModels,
    prompts: migratedPrompts,
    presets,
    prompt_presets: promptPresets,
  };
}

export function validateImportedPresetJson(raw: unknown): {
  ok: boolean;
  errors: string[];
  preset?: OllamaPanelPreset;
} {
  const errors: string[] = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      ok: false,
      errors: ['El archivo debe ser un objeto JSON válido.'],
    };
  }
  const obj = raw as Record<string, unknown>;

  if (typeof obj.name !== 'string' || !obj.name.trim()) {
    errors.push('name: debe ser un texto no vacío.');
  }

  if (!obj.params || typeof obj.params !== 'object' || Array.isArray(obj.params)) {
    errors.push('params: falta el objeto de parámetros.');
  } else {
    const pObj = obj.params as Record<string, unknown>;
    for (const spec of PARAM_SPECS) {
      if (!(spec.key in pObj)) {
        errors.push(`params.${spec.key}: campo obligatorio faltante.`);
      } else {
        const valErr = validateParamValue(spec.key, pObj[spec.key]);
        if (valErr) errors.push(`params.${spec.key}: ${valErr}`);
      }
    }
    if (!Array.isArray(pObj.stop_sequences)) {
      errors.push('params.stop_sequences: debe ser un arreglo de textos.');
    } else {
      pObj.stop_sequences.forEach((item, idx) => {
        if (typeof item !== 'string') {
          errors.push(`params.stop_sequences[${idx}]: debe ser una cadena de texto.`);
        }
      });
    }
  }

  if (!obj.prompt || typeof obj.prompt !== 'object' || Array.isArray(obj.prompt)) {
    errors.push('prompt: falta el objeto de prompt.');
  } else {
    const pr = obj.prompt as Record<string, unknown>;
    if (typeof pr.system_prompt !== 'string') {
      errors.push('prompt.system_prompt: debe ser una cadena de texto.');
    }
    if (typeof pr.post_history_instructions !== 'string') {
      errors.push('prompt.post_history_instructions: debe ser una cadena de texto.');
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  const pObj = obj.params as Record<string, unknown>;
  const prObj = obj.prompt as Record<string, unknown>;
  const now = Date.now();
  return {
    ok: true,
    errors: [],
    preset: {
      id:
        typeof obj.id === 'string' && obj.id.trim()
          ? obj.id.trim()
          : `preset-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      name: (obj.name as string).trim(),
      createdAt:
        typeof obj.createdAt === 'number' && Number.isFinite(obj.createdAt)
          ? obj.createdAt
          : now,
      updatedAt: now,
      params: {
        temperature: pObj.temperature as number,
        top_p: pObj.top_p as number,
        top_k: pObj.top_k as number,
        min_p: pObj.min_p as number,
        repeat_penalty: pObj.repeat_penalty as number,
        repeat_last_n: pObj.repeat_last_n as number,
        max_tokens: pObj.max_tokens as number,
        num_ctx: pObj.num_ctx as number,
        seed: pObj.seed as number,
        stop_sequences: [...(pObj.stop_sequences as string[])],
      },
      prompt: {
        system_prompt: prObj.system_prompt as string,
        post_history_instructions: prObj.post_history_instructions as string,
      },
    },
  };
}

export function escapeStopSequence(raw: string): string {
  return raw
    .replace(/\\/g, '\\\\')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t');
}

export function formatReadableStop(raw: string): string {
  return raw
    .replace(/\\n/g, '↵ ')
    .replace(/\n/g, '↵ ')
    .replace(/\\t/g, '⇥ ')
    .replace(/\t/g, '⇥ ')
    .replace(/\\r/g, '');
}

export function formatStopDisplayEscaped(raw: string): string {
  if (
    raw.includes('\\n') ||
    raw.includes('\\r') ||
    raw.includes('\\t')
  ) {
    return raw;
  }
  return escapeStopSequence(raw);
}

export function resolveStopSequenceForRuntime(
  raw: string,
  charName: string,
  userName: string
): string {
  const withMacros = applyTavernMacros(raw, charName, userName);
  return withMacros
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t')
    .replace(/\\\\/g, '\\');
}

export function estimateTokenCount(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return Math.max(1, Math.ceil(trimmed.length / 3.8));
}

export interface PromptAssemblyBlock {
  id: string;
  label: string;
  roleTag: string;
  content: string;
  tokens: number;
}

export function assemblePromptPreviewBlocks(params: {
  character: CharacterCard;
  userPersona: UserPersona;
  userProfile?: UserProfile;
  sceneState?: SceneState;
  world?: WorldInfo;
  messages: ChatMessage[];
  contextDepth: number;
  promptBlock: CharacterPromptBlock;
}): PromptAssemblyBlock[] {
  const {
    character,
    userPersona,
    userProfile,
    sceneState,
    world,
    messages,
    contextDepth,
    promptBlock,
  } = params;
  const charName = character.name.trim() || 'Personaje';
  const userName = getCharacterAddressName(userProfile, userPersona.name);
  const blocks: PromptAssemblyBlock[] = [];

  const pushBlock = (
    id: string,
    label: string,
    roleTag: string,
    rawText: string
  ) => {
    const resolved = applyTavernMacros(rawText.trim(), charName, userName);
    if (!resolved) return;
    blocks.push({
      id,
      label,
      roleTag,
      content: resolved,
      tokens: estimateTokenCount(resolved),
    });
  };

  pushBlock(
    'system_prompt',
    '1. System Prompt',
    'system',
    promptBlock.system_prompt
  );

  pushBlock(
    'non_aggressive_rules',
    '2. Generación no agresiva (reglas fijas)',
    'system',
    NON_AGGRESSIVE_ROLEPLAY_RULES
  );

  pushBlock(
    'emotional_directive',
    '3. Lectura emocional (<estado>)',
    'system',
    buildEmotionalSystemDirective()
  );

  if (character.systemPrompt.trim()) {
    pushBlock(
      'char_system_prompt',
      '4. System Prompt del Personaje',
      'system',
      character.systemPrompt
    );
  }

  pushBlock(
    'description',
    '5. Descripción del Personaje',
    'system',
    `Nombre del personaje (${charName})\nDescripción:\n${character.description}`
  );

  if (character.personality.trim()) {
    pushBlock(
      'personality',
      '6. Personalidad',
      'system',
      `Personalidad:\n${character.personality}`
    );
  }

  const distilledSheet = userProfile
    ? buildDistilledUserSheet(userProfile)
    : userPersona.description.trim()
      ? `Sobre ${userName}:\n${userPersona.description}`
      : '';

  if (character.scenario.trim() || distilledSheet || sceneState) {
    pushBlock(
      'scenario',
      '7. Escenario, Perfil Destilado y Escena',
      'system',
      [
        character.scenario.trim()
          ? `Escenario actual:\n${character.scenario}`
          : '',
        distilledSheet,
        sceneState ? buildActiveSceneInjection(sceneState) : '',
      ]
        .filter(Boolean)
        .join('\n\n')
    );
  }

  if (world) {
    const recentText = messages
      .slice(-8)
      .map((m) => serializeChatMessageForModel(m, charName).toLowerCase())
      .join('\n');
    const enabledEntries = world.entries.filter(
      (e) => e.enabled && e.content.trim()
    );
    let activeLore = enabledEntries.filter((e) =>
      e.keys.some((k) => k.trim() && recentText.includes(k.trim().toLowerCase()))
    );
    if (activeLore.length === 0 && enabledEntries.length > 0) {
      activeLore = enabledEntries.slice(0, 2);
    }
    const worldLines = [`Mundo activo: ${world.name}`];
    if (world.description.trim()) worldLines.push(world.description.trim());
    if (activeLore.length > 0) {
      worldLines.push(
        `Datos del Mundo:\n${activeLore
          .map((e) => `- ${e.name}: ${e.content}`)
          .join('\n')}`
      );
    }
    pushBlock('world', '8. Mundo y Lorebook', 'system', worldLines.join('\n\n'));
  }

  if (character.exampleDialogue.trim()) {
    pushBlock(
      'examples',
      '9. Ejemplos de diálogo',
      'system',
      `Ejemplo de diálogo:\n${character.exampleDialogue}`
    );
  }

  const windowed = messages
    .slice(-Math.max(1, contextDepth))
    .map((m) => {
      const txt = applyTavernMacros(
        serializeChatMessageForModel(m, charName),
        charName,
        userName
      ).trim();
      if (!txt) return '';
      return `${m.role === 'assistant' ? charName : userName}: ${txt}`;
    })
    .filter(Boolean);

  if (windowed.length > 0) {
    pushBlock(
      'history',
      `10. Historial de chat (${windowed.length} mensajes)`,
      'user/assistant',
      windowed.join('\n\n')
    );
  }

  if (promptBlock.post_history_instructions.trim()) {
    pushBlock(
      'post_history',
      '11. Post-History Instructions',
      'system',
      promptBlock.post_history_instructions
    );
  }

  return blocks;
}

export interface ConfigDiffItem {
  path: string;
  section: string;
  label: string;
  before: string;
  after: string;
}

export function computeStudioConfigDiff(
  saved: OllamaStudioConfig,
  draft: OllamaStudioConfig
): ConfigDiffItem[] {
  const diffs: ConfigDiffItem[] = [];

  if (saved.active_model !== draft.active_model) {
    diffs.push({
      path: 'active_model',
      section: 'Modelos',
      label: 'Modelo activo',
      before: saved.active_model || '(vacío)',
      after: draft.active_model || '(vacío)',
    });
  }

  if (saved.ram_budget_gb !== draft.ram_budget_gb) {
    diffs.push({
      path: 'ram_budget_gb',
      section: 'Parámetros',
      label: 'Presupuesto de RAM (GB)',
      before: `${saved.ram_budget_gb} GB`,
      after: `${draft.ram_budget_gb} GB`,
    });
  }

  const allModels = new Set([
    ...Object.keys(saved.models),
    ...Object.keys(draft.models),
  ]);
  for (const modelName of allModels) {
    const sBlock = saved.models[modelName];
    const dBlock = draft.models[modelName];
    if (!sBlock && dBlock) {
      diffs.push({
        path: `models.${modelName}`,
        section: 'Modelos',
        label: `Configuración añadida (${modelName})`,
        before: '(sin configurar)',
        after: `temp ${dBlock.temperature}, ctx ${dBlock.num_ctx}`,
      });
      continue;
    }
    if (sBlock && !dBlock) {
      diffs.push({
        path: `models.${modelName}`,
        section: 'Modelos',
        label: `Configuración eliminada (${modelName})`,
        before: 'configurada',
        after: '(eliminada)',
      });
      continue;
    }
    if (!sBlock || !dBlock) continue;

    for (const spec of PARAM_SPECS) {
      if (sBlock[spec.key] !== dBlock[spec.key]) {
        diffs.push({
          path: `models.${modelName}.${spec.key}`,
          section: `Parámetros · ${modelName}`,
          label: spec.label,
          before: String(sBlock[spec.key]),
          after: String(dBlock[spec.key]),
        });
      }
    }

    const sStops = JSON.stringify(sBlock.stop_sequences);
    const dStops = JSON.stringify(dBlock.stop_sequences);
    if (sStops !== dStops) {
      diffs.push({
        path: `models.${modelName}.stop_sequences`,
        section: `Stop Strings · ${modelName}`,
        label: 'Stop sequences',
        before: sBlock.stop_sequences.join(', ') || '(ninguna)',
        after: dBlock.stop_sequences.join(', ') || '(ninguna)',
      });
    }
  }

  const allPrompts = new Set([
    ...Object.keys(saved.prompts),
    ...Object.keys(draft.prompts),
  ]);
  for (const charId of allPrompts) {
    const sPrompt = saved.prompts[charId];
    const dPrompt = draft.prompts[charId];
    if ((sPrompt?.system_prompt ?? '') !== (dPrompt?.system_prompt ?? '')) {
      diffs.push({
        path: `prompts.${charId}.system_prompt`,
        section: `System Prompt · ${charId}`,
        label: 'System Prompt',
        before: `${(sPrompt?.system_prompt ?? '').slice(0, 60)}${(sPrompt?.system_prompt ?? '').length > 60 ? '…' : ''}`,
        after: `${(dPrompt?.system_prompt ?? '').slice(0, 60)}${(dPrompt?.system_prompt ?? '').length > 60 ? '…' : ''}`,
      });
    }
    if (
      (sPrompt?.post_history_instructions ?? '') !==
      (dPrompt?.post_history_instructions ?? '')
    ) {
      diffs.push({
        path: `prompts.${charId}.post_history_instructions`,
        section: `System Prompt · ${charId}`,
        label: 'Post-History Instructions',
        before: `${(sPrompt?.post_history_instructions ?? '').slice(0, 60)}${(sPrompt?.post_history_instructions ?? '').length > 60 ? '…' : ''}`,
        after: `${(dPrompt?.post_history_instructions ?? '').slice(0, 60)}${(dPrompt?.post_history_instructions ?? '').length > 60 ? '…' : ''}`,
      });
    }
  }

  if (JSON.stringify(saved.presets ?? []) !== JSON.stringify(draft.presets ?? [])) {
    diffs.push({
      path: 'presets',
      section: 'Presets',
      label: 'Biblioteca de presets',
      before: `${(saved.presets ?? []).length} presets`,
      after: `${(draft.presets ?? []).length} presets`,
    });
  }

  if (
    JSON.stringify(saved.prompt_presets ?? []) !==
    JSON.stringify(draft.prompt_presets ?? [])
  ) {
    diffs.push({
      path: 'prompt_presets',
      section: 'System Prompt',
      label: 'Presets de prompt',
      before: `${(saved.prompt_presets ?? []).length} presets`,
      after: `${(draft.prompt_presets ?? []).length} presets`,
    });
  }

  return diffs;
}
