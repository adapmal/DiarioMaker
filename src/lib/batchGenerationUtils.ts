import type { StoryboardScene } from "../types";

/**
 * Combines per-cell creation guidelines with global batch instructions WITHOUT losing or overwriting
 * what the user wrote inside each scene card. Cell instructions always take top priority.
 */
export function mergeSceneAndGlobalGuidelines(sceneGuidelines?: string, globalGuidelines?: string): string {
  const cell = (sceneGuidelines || "").trim();
  const global = (globalGuidelines || "").trim();
  if (cell && global) {
    if (cell.includes(global)) return cell;
    return `INSTRUÇÃO ESPECÍFICA DESTA CENA (PRIORIDADE MÁXIMA):\n${cell}\n\nINSTRUÇÕES GLOBAIS DO LOTE:\n${global}`;
  }
  return cell || global;
}

/**
 * Resolves the effective global guidelines for a scene: a transient per-batch override
 * (`pendingBatchGuidelines`) takes precedence over the persisted `globalGenerationGuidelines`
 * field applied to the card. Per-cell `generationGuidelines` remain strictly separate.
 */
export function resolveEffectiveGlobalGuidelines(
  scene: Pick<StoryboardScene, "pendingBatchGuidelines" | "globalGenerationGuidelines">
): string {
  if (scene.pendingBatchGuidelines !== undefined) {
    return scene.pendingBatchGuidelines.trim();
  }
  return (scene.globalGenerationGuidelines || "").trim();
}

/**
 * Returns true ONLY when the scene's prompt/description is empty or contains auto-placeholder text.
 * Does NOT treat `isPromptModified === false` as a placeholder, since completed rendered scenes
 * also set `isPromptModified: false`.
 */
export function isPlaceholderScenePrompt(scene: Pick<StoryboardScene, "prompt" | "description">): boolean {
  const prompt = (scene.prompt || "").trim();
  const description = (scene.description || "").trim();
  return (
    !prompt ||
    prompt.includes("Aguardando") ||
    prompt.includes("Cinematic landscape or scenery:") ||
    description.includes("Aguardando") ||
    description.includes("Cena extraída da narração em áudio")
  );
}

/**
 * Determines whether a scene should have its prompt (re)generated in batch mode ("Gerar Cenas Vazias").
 * Scenes that already have an active image are NEVER overwritten unless `forceGeneratePrompts` is true.
 */
export function shouldQueueScenePrompt(
  scene: Pick<
    StoryboardScene,
    | "prompt"
    | "description"
    | "generatedImageUrl"
    | "disableImageStatus"
    | "generationGuidelines"
    | "globalGenerationGuidelines"
    | "isPromptModified"
  >,
  opts: {
    forceGeneratePrompts?: boolean;
    hasBatchStyleOverride?: boolean;
    hasGlobalGuidelines?: boolean;
    promptsOnlyMode?: boolean;
  } = {}
): boolean {
  if (opts.forceGeneratePrompts) return true;

  // CRITICAL: Check whether the scene already has an active image BEFORE checking placeholder/stale state.
  // Never leave an existing image paired with a newly regenerated prompt unless explicitly forced.
  const isEmptyScene = !scene.generatedImageUrl || Boolean(scene.disableImageStatus);
  if (!isEmptyScene) return false;

  if (isPlaceholderScenePrompt(scene)) return true;
  if (scene.isPromptModified === false) return true;

  const hasCellGuidelines = Boolean((scene.generationGuidelines || "").trim());
  const hasAppliedGlobal = Boolean((scene.globalGenerationGuidelines || "").trim());
  if ((hasCellGuidelines || hasAppliedGlobal) && scene.isPromptModified !== true) return true;
  if (opts.hasBatchStyleOverride || opts.hasGlobalGuidelines) return true;
  if (opts.promptsOnlyMode && scene.isPromptModified !== true) return true;
  if (scene.isPromptModified === undefined) return true;

  return false;
}

export interface PromptModelRoutingResult {
  provider: "ollama" | "openai" | "gemini";
  model: string;
  explicit: boolean;
}

export function isExplicitOllamaPromptModel(model?: string): boolean {
  if (!model) return false;
  const lower = model.trim().toLowerCase();
  return lower === "ollama" || lower.startsWith("ollama:");
}

export function isExplicitGeminiPromptModel(model?: string): boolean {
  if (!model) return false;
  const lower = model.trim().toLowerCase();
  return lower.startsWith("gemini") || lower.startsWith("google:");
}

export function isExplicitOpenAiPromptModel(model?: string): boolean {
  if (!model) return false;
  const lower = model.trim().toLowerCase();
  return (
    lower === "chatgpt" ||
    lower.startsWith("gpt-") ||
    lower.startsWith("o1") ||
    lower.startsWith("o3") ||
    lower.startsWith("o4") ||
    lower.startsWith("openai:") ||
    lower.includes("openai")
  );
}

/**
 * Resolves the authoritative provider and normalized model name for prompt generation.
 * An explicit Gemini selection ALWAYS routes to Gemini even when the global `useOpenAiForPrompts`
 * preference is enabled. An explicit OpenAI or Ollama selection ALWAYS routes to its provider.
 * The global `useOpenAiForPrompts` fallback applies only when no explicit model was chosen.
 */
export function resolvePromptModelRouting(params: {
  scenePromptModel?: string;
  useOpenAiForPrompts?: boolean;
  defaultOpenAiModel?: string;
  defaultGeminiModel?: string;
  hasOpenAiKey?: boolean;
}): PromptModelRoutingResult {
  const raw = (params.scenePromptModel || "").trim();
  const defaultOpenAi =
    (params.defaultOpenAiModel || "gpt-4o-mini").trim().replace(/^openai:/i, "") || "gpt-4o-mini";
  const defaultGemini = (params.defaultGeminiModel || "gemini-3.5-flash").trim() || "gemini-3.5-flash";

  if (isExplicitOllamaPromptModel(raw)) {
    return { provider: "ollama", model: raw, explicit: true };
  }
  if (isExplicitGeminiPromptModel(raw)) {
    return { provider: "gemini", model: raw.replace(/^google:/i, ""), explicit: true };
  }
  if (isExplicitOpenAiPromptModel(raw)) {
    const normalized =
      raw.toLowerCase() === "chatgpt" ? defaultOpenAi : raw.replace(/^openai:/i, "");
    return { provider: "openai", model: normalized || defaultOpenAi, explicit: true };
  }

  if (!raw && params.useOpenAiForPrompts && params.hasOpenAiKey !== false) {
    return { provider: "openai", model: defaultOpenAi, explicit: false };
  }

  return { provider: "gemini", model: raw || defaultGemini, explicit: Boolean(raw) };
}

export function resolveBuiltinStyleFallback(styleId?: string): { name?: string; prompt?: string } {
  if (styleId === "caravaggio") {
    return {
      name: "Caravaggio (Chiaroscuro)",
      prompt:
        "Caravaggio-inspired dramatic chiaroscuro historical/religious oil painting style, borderless full-bleed 16:9 image with no picture frames, wooden borders, museum background, or canvas edges",
    };
  }
  if (styleId === "urban_realism") {
    return {
      name: "Realismo Urbano (Rústico)",
      prompt:
        "Gritty, naturalistic Brazilian urban realism, authentic human textures, cinematic documentary photography",
    };
  }
  return {};
}

/**
 * Builds the effective image render prompt for batch "Imagens" renders so that a newly selected
 * image style and per-cell / global creation guidelines actively govern image generation instead
 * of silently reusing an outdated base prompt.
 */
export function buildBatchImageRenderPrompt(params: {
  basePrompt?: string;
  sceneText?: string;
  styleId?: string;
  styleName?: string;
  stylePrompt?: string;
  sceneGuidelines?: string;
  globalGuidelines?: string;
  includeStyleDirective?: boolean;
}): string {
  const rawBase = (params.basePrompt || "").trim();
  const isPlaceholder =
    !rawBase ||
    rawBase.includes("Aguardando") ||
    rawBase.includes("Cinematic landscape or scenery:");
  const effectiveCoreRaw = isPlaceholder ? (params.sceneText || "").trim() : rawBase;
  const coreWithoutRatio = effectiveCoreRaw
    .replace(/[,.\s-]*16:9\s+aspect\s+ratio\.?$/i, "")
    .trim();

  const fallbackStyle = resolveBuiltinStyleFallback(params.styleId);
  const resolvedStylePrompt = (params.stylePrompt || fallbackStyle.prompt || "").trim();
  const resolvedStyleName = (params.styleName || fallbackStyle.name || "").trim();
  const effectiveGuidelines = mergeSceneAndGlobalGuidelines(
    params.sceneGuidelines,
    params.globalGuidelines
  );

  const hasStyleToInject =
    Boolean(params.includeStyleDirective) &&
    Boolean(resolvedStylePrompt || resolvedStyleName) &&
    !(resolvedStylePrompt && coreWithoutRatio.toLowerCase().includes(resolvedStylePrompt.toLowerCase()));

  if (!hasStyleToInject && !effectiveGuidelines) {
    return rawBase || (coreWithoutRatio ? `${coreWithoutRatio}, 16:9 aspect ratio` : "");
  }

  const sections: string[] = [];
  if (hasStyleToInject) {
    const styleBody =
      resolvedStyleName && resolvedStylePrompt
        ? `${resolvedStyleName}: ${resolvedStylePrompt}`
        : resolvedStylePrompt || resolvedStyleName;
    sections.push(
      `MANDATORY VISUAL STYLE (strictly apply this style and override any conflicting older style cues below): ${styleBody}.`
    );
  }
  if (effectiveGuidelines) {
    sections.push(
      `MANDATORY CREATIVE INSTRUCTIONS (strictly prioritize and incorporate over conflicting details below):\n${effectiveGuidelines}`
    );
  }
  if (coreWithoutRatio) {
    sections.push(`BASE SCENE DESCRIPTION:\n${coreWithoutRatio}`);
  }
  sections.push("16:9 aspect ratio");
  return sections.join("\n\n");
}

/**
 * Returns true only if at least one Undo-tracked user-editable field actually changed value.
 */
export function hasUserEditedFieldChanges(
  scene: Pick<
    StoryboardScene,
    "text" | "prompt" | "description" | "generatedImageUrl" | "generationGuidelines" | "globalGenerationGuidelines"
  >,
  fields: Partial<StoryboardScene>
): boolean {
  const hasOwn = (key: keyof StoryboardScene) => Object.prototype.hasOwnProperty.call(fields, key);
  if (hasOwn("text") && fields.text !== scene.text) return true;
  if (hasOwn("prompt") && fields.prompt !== scene.prompt) return true;
  if (hasOwn("description") && fields.description !== scene.description) return true;
  if (hasOwn("generatedImageUrl") && (fields.generatedImageUrl ?? "") !== (scene.generatedImageUrl ?? "")) return true;
  if (
    hasOwn("generationGuidelines") &&
    (fields.generationGuidelines ?? "") !== (scene.generationGuidelines ?? "")
  ) {
    return true;
  }
  if (
    hasOwn("globalGenerationGuidelines") &&
    (fields.globalGenerationGuidelines ?? "") !== (scene.globalGenerationGuidelines ?? "")
  ) {
    return true;
  }
  return false;
}

/**
 * Returns true if at least one key in `fields` actually modifies the existing `scene`.
 */
export function hasAnySceneFieldChanges(
  scene: StoryboardScene,
  fields: Partial<StoryboardScene>
): boolean {
  return (Object.keys(fields) as Array<keyof StoryboardScene>).some((key) => {
    const nextVal = fields[key];
    const prevVal = scene[key];
    if (key === "generationGuidelines" || key === "globalGenerationGuidelines") {
      return (nextVal ?? "") !== (prevVal ?? "");
    }
    return nextVal !== prevVal;
  });
}

export interface QueueOperationHandle {
  token: number;
  sceneId: string;
  signal: AbortSignal;
}

export interface QueueOperationController {
  start(sceneId: string): QueueOperationHandle;
  isCurrent(token: number): boolean;
  suppressFollowUp(sceneId?: string): boolean;
  isFollowUpSuppressed(token: number): boolean;
  cancel(sceneId: string): boolean;
  cancelAll(): void;
  release(token: number): boolean;
  getActiveSceneId(): string | null;
}

/**
 * Tracks a single active async queue operation with a monotonic token and an AbortController.
 * Supports two distinct modes:
 * - Graceful queue cancellation (`suppressFollowUp`): lets the already in-flight operation finish
 *   and apply its paid AI result to the card, while preventing follow-up chaining (e.g. prompt -> image).
 * - Hard invalidation (`cancel` / `cancelAll`): used only when the target context disappears
 *   (deleting the active scene, loading another project, or unmounting), aborting the request and
 *   invalidating stale responses.
 */
export function createQueueOperationController(): QueueOperationController {
  let nextToken = 1;
  let active: {
    token: number;
    sceneId: string;
    controller: AbortController;
    followUpSuppressed: boolean;
  } | null = null;

  return {
    start(sceneId: string): QueueOperationHandle {
      if (active) {
        const previous = active;
        active = null;
        try {
          previous.controller.abort();
        } catch {}
      }
      const token = nextToken++;
      const controller = new AbortController();
      active = { token, sceneId, controller, followUpSuppressed: false };
      return { token, sceneId, signal: controller.signal };
    },
    isCurrent(token: number): boolean {
      return active !== null && active.token === token && !active.controller.signal.aborted;
    },
    suppressFollowUp(sceneId?: string): boolean {
      if (active && (!sceneId || active.sceneId === sceneId)) {
        active.followUpSuppressed = true;
        return true;
      }
      return false;
    },
    isFollowUpSuppressed(token: number): boolean {
      return active !== null && active.token === token && active.followUpSuppressed;
    },
    cancel(sceneId: string): boolean {
      if (active && active.sceneId === sceneId) {
        const toAbort = active;
        active = null;
        try {
          toAbort.controller.abort();
        } catch {}
        return true;
      }
      return false;
    },
    cancelAll(): void {
      if (active) {
        const toAbort = active;
        active = null;
        try {
          toAbort.controller.abort();
        } catch {}
      }
    },
    release(token: number): boolean {
      if (active && active.token === token) {
        active = null;
        return true;
      }
      return false;
    },
    getActiveSceneId(): string | null {
      return active ? active.sceneId : null;
    },
  };
}
