import type {
  VisualAnnotation,
  VisualAreaAnnotation,
  VisualMarkerCandidate,
  VisualMarkerDraft,
  VisualPointAnnotation,
  VisualReferenceImage,
  VisualStudioAttempt,
  VisualStudioCheckpoint,
} from "../types";
import { isSameImage } from "./imageUtils";

export const DEFAULT_COMPARE_POSITION = 0.05; // 5% Antes on left, 95% Depois visible

export interface AnnotationConflict {
  changeId: string;
  preserveId: string;
  changeNumber: number;
  preserveNumber: number;
  message: string;
}

export interface StudioContradiction {
  kind: "overlap" | "global-vs-preserve-rest" | "preserve-only-without-request";
  message: string;
  changeId?: string;
  preserveId?: string;
}

export interface StudioReferenceManifestItem {
  url: string;
  role: "base" | "annotation_map" | "general_reference" | "annotation_reference";
  index: number; // 1-based positional index matching prompt text and OpenAI image[]
  label: string;
  markerNumber?: number;
  name?: string;
}

export interface MarkerHistoryState {
  past: VisualAnnotation[][];
  present: VisualAnnotation[];
  future: VisualAnnotation[][];
}

export interface AspectRatioCheckResult {
  mismatched: boolean;
  baseRatio: number;
  candidateRatio: number;
  diffPercent: number;
}

export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

export function formatPercent(normalized: number): string {
  return `${(clamp01(normalized) * 100).toFixed(1).replace(".", ",")}%`;
}

export function formatAnnotationCoords(ann: VisualAnnotation): string {
  if (ann.kind === "point") {
    return `x: ${formatPercent(ann.x)}, y: ${formatPercent(ann.y)}`;
  }
  const x2 = clamp01(ann.x + ann.width);
  const y2 = clamp01(ann.y + ann.height);
  return `x: ${formatPercent(ann.x)}–${formatPercent(x2)}, y: ${formatPercent(ann.y)}–${formatPercent(y2)}`;
}

/**
 * Normalizes a dragged rectangle from any start/end corner into top-left (x, y) + (width, height) in 0..1.
 */
export function normalizeAreaFromDrag(
  startX: number,
  startY: number,
  endX: number,
  endY: number
): { x: number; y: number; width: number; height: number } {
  const x1 = clamp01(Math.min(startX, endX));
  const y1 = clamp01(Math.min(startY, endY));
  const x2 = clamp01(Math.max(startX, endX));
  const y2 = clamp01(Math.max(startY, endY));
  return {
    x: x1,
    y: y1,
    width: Math.max(0, x2 - x1),
    height: Math.max(0, y2 - y1),
  };
}

/**
 * Distinguishes a real pointer drag from an unintentional click jitter (prevents spawning a duplicate pin on release).
 */
export function isDragExceedingThreshold(dxPx: number, dyPx: number, thresholdPx = 5): boolean {
  return Math.hypot(dxPx, dyPx) >= thresholdPx;
}

/**
 * Computes normalized (0..1) image coordinates from client pointer coordinates and rendered stage rect.
 * Coordinates are strictly relative to the full natural image regardless of zoom level or panel size.
 */
export function clientPointToNormalized(
  clientX: number,
  clientY: number,
  rect: { left: number; top: number; width: number; height: number }
): { x: number; y: number } | null {
  if (!rect || rect.width <= 0 || rect.height <= 0) return null;
  const x = (clientX - rect.left) / rect.width;
  const y = (clientY - rect.top) / rect.height;
  if (x < 0 || x > 1 || y < 0 || y > 1) return null;
  return { x: clamp01(x), y: clamp01(y) };
}

function pointInsideArea(point: VisualPointAnnotation, area: VisualAreaAnnotation, pad = 0.015): boolean {
  return (
    point.x >= area.x - pad &&
    point.x <= area.x + area.width + pad &&
    point.y >= area.y - pad &&
    point.y <= area.y + area.height + pad
  );
}

function areasOverlap(a: VisualAreaAnnotation, b: VisualAreaAnnotation): boolean {
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  );
}

/**
 * Detects geometric overlaps or contradictions between "Alterar" and "Preservar" annotations.
 * Whenever an overlap occurs, "Preservar" takes precedence — and the UI highlights the overlap before generation.
 */
export function detectAnnotationConflicts(annotations: VisualAnnotation[]): AnnotationConflict[] {
  const conflicts: AnnotationConflict[] = [];
  for (let i = 0; i < annotations.length; i++) {
    const a = annotations[i];
    if (a.intent !== "change") continue;
    for (let j = 0; j < annotations.length; j++) {
      const b = annotations[j];
      if (b.intent !== "preserve") continue;

      let overlaps = false;
      if (a.kind === "point" && b.kind === "area") {
        overlaps = pointInsideArea(a, b);
      } else if (a.kind === "area" && b.kind === "point") {
        overlaps = pointInsideArea(b, a);
      } else if (a.kind === "area" && b.kind === "area") {
        overlaps = areasOverlap(a, b);
      } else if (a.kind === "point" && b.kind === "point") {
        overlaps = Math.hypot(a.x - b.x, a.y - b.y) < 0.04;
      }

      if (overlaps) {
        conflicts.push({
          changeId: a.id,
          preserveId: b.id,
          changeNumber: i + 1,
          preserveNumber: j + 1,
          message: `Marcação #${i + 1} (Alterar) sobrepõe #${j + 1} (Preservar). Na sobreposição, PRESERVAR prevalece.`,
        });
      }
    }
  }
  return conflicts;
}

/**
 * Returns every "change" annotation that has an empty instruction text (must be completed before sending).
 */
export function getIncompleteChangeAnnotations(annotations: VisualAnnotation[]): VisualAnnotation[] {
  return annotations.filter((ann) => ann.intent === "change" && !ann.text.trim());
}

/**
 * Checks whether a given image model supports multi-reference visual editing.
 */
export function isMarkerImageModelSupported(
  modelId?: string,
  defaultOpenAiModel = "gpt-image-2"
): { supported: boolean; reason?: string } {
  const raw = (modelId || "nano_banana").trim().toLowerCase();
  const clean = raw.replace(/^(openai:|google:|models\/)/, "");

  if (clean.startsWith("imagen-")) {
    return {
      supported: false,
      reason: "Modelos Imagen aceitam somente texto. Selecione Nano Banana / Gemini Image ou GPT Image para editar com marcações.",
    };
  }
  if (clean.startsWith("dall-e-") || (clean === "chatgpt_dalle3" && defaultOpenAiModel.toLowerCase().startsWith("dall-e-"))) {
    return {
      supported: false,
      reason: "DALL-E não suporta edição visual multi-referência. Selecione GPT Image (ex.: gpt-image-2) ou Nano Banana / Gemini Image.",
    };
  }
  return { supported: true };
}

/**
 * Detects ALL Studio contradictions before dispatch:
 * 1. Geometric overlap between Alterar and Preservar (Preservar wins).
 * 2. Broad/general chat request combined with preserveRest=true (clarifies precedence & offers unchecking).
 * 3. Only Preservar markers present with no Alterar markers and no general chat request (blocks no-op call).
 */
export function detectStudioContradictions(
  annotations: VisualAnnotation[],
  options: { generalPrompt?: string; preserveRest: boolean }
): StudioContradiction[] {
  const results: StudioContradiction[] = [];

  for (const c of detectAnnotationConflicts(annotations)) {
    results.push({
      kind: "overlap",
      message: c.message,
      changeId: c.changeId,
      preserveId: c.preserveId,
    });
  }

  const trimmedGeneral = (options.generalPrompt || "").trim();
  const hasChange = annotations.some((a) => a.intent === "change");
  const hasPreserve = annotations.some((a) => a.intent === "preserve");

  if (trimmedGeneral && options.preserveRest) {
    results.push({
      kind: "global-vs-preserve-rest",
      message:
        "Pedido geral no chat + 'Preservar todo o restante' estão ativos juntos. Para transformar livremente cenário, iluminação ou estilo (mantendo protegidas apenas as marcações verdes 'Preservar'), desmarque 'Preservar todo o restante'.",
    });
  }

  if (hasPreserve && !hasChange && !trimmedGeneral) {
    results.push({
      kind: "preserve-only-without-request",
      message:
        "Você marcou regiões para 'Preservar', mas ainda não pediu nenhuma mudança. Escreva um pedido geral no chat abaixo ou adicione uma marcação 'Alterar'.",
    });
  }

  return results;
}

/**
 * Builds the strictly ordered, explicitly distinguished image manifest for unified Studio dispatch:
 * 1. Base image (when present)
 * 2. Annotation map (ONLY when annotations.length > 0 && annotatedMapDataUrl is provided)
 * 3. General visual references (each numbered)
 * 4. Per-annotation dedicated references (each tied explicitly to its Marker #N)
 */
export function buildUnifiedReferenceManifest(params: {
  baseImageUrl?: string;
  annotatedMapDataUrl?: string;
  annotations: VisualAnnotation[];
  generalReferences?: VisualReferenceImage[];
}): StudioReferenceManifestItem[] {
  const manifest: StudioReferenceManifestItem[] = [];
  let idx = 1;

  if (params.baseImageUrl) {
    manifest.push({
      url: params.baseImageUrl,
      role: "base",
      index: idx++,
      label:
        "BASE IMAGE TO EDIT (clean original scene; preserve full 16:9 framing and composition unless changed by instructions)",
    });
  }

  if (params.annotations.length > 0 && params.annotatedMapDataUrl) {
    manifest.push({
      url: params.annotatedMapDataUrl,
      role: "annotation_map",
      index: idx++,
      label:
        "VISUAL ANNOTATION MAP ONLY (blue markers = CHANGE, green markers = PRESERVE; PRESERVE wins all overlaps and global requests. NEVER draw pins, numbers, or boxes in the final image.)",
    });
  }

  const generalRefs = (params.generalReferences || []).filter((r) => Boolean(r?.url));
  generalRefs.forEach((ref, i) => {
    manifest.push({
      url: ref.url,
      role: "general_reference",
      index: idx++,
      name: ref.name,
      label: `GENERAL VISUAL REFERENCE #${i + 1}${ref.name ? ` (${ref.name})` : ""} — use as overall style, lighting, mood, or scenery reference for the general request`,
    });
  });

  params.annotations.forEach((ann, i) => {
    const num = i + 1;
    if (ann.referenceImage?.url) {
      manifest.push({
        url: ann.referenceImage.url,
        role: "annotation_reference",
        index: idx++,
        markerNumber: num,
        name: ann.referenceImage.name,
        label: `DEDICATED REFERENCE EXCLUSIVELY FOR MARKER #${num} (${ann.intent === "preserve" ? "PRESERVE" : "CHANGE"}${ann.referenceImage.name ? ` · ${ann.referenceImage.name}` : ""}) at (${formatAnnotationCoords(ann)}) — apply visual appearance from THIS image ONLY to Marker #${num}, NOT to unrelated regions`,
      });
    }
  });

  return manifest;
}

/**
 * Local undo/redo action stack for visual annotations (undoing a move restores the previous position,
 * never deleting an unrelated marker).
 */
export function cloneAnnotations(annotations: VisualAnnotation[]): VisualAnnotation[] {
  return annotations.map((ann) => ({
    ...ann,
    ...(ann.referenceImage ? { referenceImage: { ...ann.referenceImage } } : {}),
  }));
}

export function createMarkerHistory(initial: VisualAnnotation[]): MarkerHistoryState {
  return {
    past: [],
    present: cloneAnnotations(initial),
    future: [],
  };
}

export function pushMarkerHistory(
  state: MarkerHistoryState,
  next: VisualAnnotation[],
  maxEntries = 50
): MarkerHistoryState {
  // Compare values directly: serializing references allocates large Base64 copies
  // on the UI thread after each typing pause, even when nothing changed.
  if (state.present.length === next.length && state.present.every((prev, index) => {
    const ann = next[index];
    return prev.id === ann.id && prev.kind === ann.kind &&
      prev.x === ann.x && prev.y === ann.y && prev.intent === ann.intent && prev.text === ann.text &&
      (prev.kind !== "area" || (ann.kind === "area" && prev.width === ann.width && prev.height === ann.height)) &&
      prev.referenceImage?.id === ann.referenceImage?.id &&
      prev.referenceImage?.url === ann.referenceImage?.url &&
      prev.referenceImage?.name === ann.referenceImage?.name;
  })) {
    return state;
  }
  const nextCloned = cloneAnnotations(next);
  const past = [...state.past, cloneAnnotations(state.present)];
  if (past.length > maxEntries) past.shift();
  return {
    past,
    present: nextCloned,
    future: [],
  };
}

export function undoMarkerHistory(state: MarkerHistoryState): MarkerHistoryState {
  if (state.past.length === 0) return state;
  const previous = state.past[state.past.length - 1];
  return {
    past: state.past.slice(0, -1),
    present: cloneAnnotations(previous),
    future: [cloneAnnotations(state.present), ...state.future],
  };
}

export function redoMarkerHistory(state: MarkerHistoryState): MarkerHistoryState {
  if (state.future.length === 0) return state;
  const next = state.future[0];
  return {
    past: [...state.past, cloneAnnotations(state.present)],
    present: cloneAnnotations(next),
    future: state.future.slice(1),
  };
}

/**
 * Clamps Before/After comparator zoom and pan so zoomed images stay aligned and reachable to every corner.
 */
export function clampCompareZoom(zoom: number, maxZoom = 6): number {
  if (!Number.isFinite(zoom)) return 1;
  return Math.max(1, Math.min(maxZoom, Number(zoom.toFixed(3))));
}

export function computeOneToOneCompareZoom(
  naturalSize: { width: number; height: number } | null | undefined,
  viewportSize: { width: number; height: number } | null | undefined,
  maxZoom = 6
): number {
  if (!naturalSize?.width || !naturalSize?.height || !viewportSize?.width || !viewportSize?.height) {
    return 2;
  }
  const fitScale = Math.min(viewportSize.width / naturalSize.width, viewportSize.height / naturalSize.height);
  if (!Number.isFinite(fitScale) || fitScale <= 0) return 1;
  return clampCompareZoom(Math.max(1, 1 / fitScale), maxZoom);
}

export function clampComparePan(
  pan: { x: number; y: number },
  zoom: number,
  stageSize: { width: number; height: number }
): { x: number; y: number } {
  if (zoom <= 1 || stageSize.width <= 0 || stageSize.height <= 0) {
    return { x: 0, y: 0 };
  }
  const maxX = ((zoom - 1) * stageSize.width) / 2;
  const maxY = ((zoom - 1) * stageSize.height) / 2;
  return {
    x: Math.max(-maxX, Math.min(maxX, Number.isFinite(pan.x) ? pan.x : 0)),
    y: Math.max(-maxY, Math.min(maxY, Number.isFinite(pan.y) ? pan.y : 0)),
  };
}

/**
 * Builds the unified visual direction & chat prompt with strict precedence of PRESERVE over BOTH
 * local CHANGE overlaps AND general chat transformations, plus explicit image role mapping.
 */
export function buildVisualDirectionPrompt(
  annotations: VisualAnnotation[],
  options: {
    preserveRest: boolean;
    scenePrompt?: string;
    generalPrompt?: string;
    generalReferences?: VisualReferenceImage[];
    hasBaseImage?: boolean;
  }
): string {
  const trimmedGeneral = (options.generalPrompt || "").trim();
  const hasAnnotations = annotations.length > 0;
  const hasBase = options.hasBaseImage !== false;

  if (!hasAnnotations && !trimmedGeneral) return "";

  const indexed = annotations.map((ann, idx) => ({ ann, num: idx + 1 }));
  const preserveItems = indexed.filter((item) => item.ann.intent === "preserve");
  const changeItems = indexed.filter((item) => item.ann.intent === "change");
  const conflicts = detectAnnotationConflicts(annotations);
  const generalRefs = (options.generalReferences || []).filter((r) => Boolean(r?.url));

  // Build exact 1-based index mapping matching buildUnifiedReferenceManifest
  const manifest = buildUnifiedReferenceManifest({
    baseImageUrl: hasBase ? "__base__" : undefined,
    annotatedMapDataUrl: hasAnnotations ? "__map__" : undefined,
    annotations,
    generalReferences: generalRefs,
  });

  const markerRefIndexByNumber = new Map<number, number>();
  const generalRefEntries: StudioReferenceManifestItem[] = [];
  manifest.forEach((item) => {
    if (item.role === "annotation_reference" && item.markerNumber) {
      markerRefIndexByNumber.set(item.markerNumber, item.index);
    } else if (item.role === "general_reference") {
      generalRefEntries.push(item);
    }
  });

  const lines: string[] = [];

  if (hasBase && hasAnnotations) {
    lines.push(
      "Edite a IMAGEM ORIGINAL LIMPA (Imagem 1) combinando exatamente as diretrizes abaixo. A Imagem 2 é APENAS um mapa visual de referência (marcadores AZUIS = Alterar; marcadores VERDES = Preservar).",
      "Todas as coordenadas são percentuais relativas à imagem inteira, com origem no canto superior esquerdo."
    );
  } else if (hasBase && !hasAnnotations) {
    lines.push(
      "Edite a IMAGEM ORIGINAL LIMPA (Imagem 1) aplicando o pedido geral abaixo, mantendo qualidade cinematográfica e enquadramento 16:9."
    );
  } else {
    lines.push(
      "Gere uma ilustração cinematográfica 16:9 seguindo o pedido geral abaixo."
    );
    if (options.scenePrompt?.trim()) {
      lines.push(`Contexto visual da cena: ${options.scenePrompt.trim()}`);
    }
  }

  if (generalRefEntries.length > 0 || markerRefIndexByNumber.size > 0) {
    lines.push("", "PAPEL DE CADA IMAGEM ANEXADA (NÃO MISTURE OS PAPÉIS):");
    manifest.forEach((item) => {
      if (item.role === "base") {
        lines.push(`- Imagem ${item.index}: IMAGEM-BASE ORIGINAL a ser editada.`);
      } else if (item.role === "annotation_map") {
        lines.push(`- Imagem ${item.index}: MAPA DE MARCAÇÕES (apenas guia de posição; nunca desenhar na saída).`);
      } else if (item.role === "general_reference") {
        lines.push(`- Imagem ${item.index}: REFERÊNCIA VISUAL GERAL${item.name ? ` (${item.name})` : ""} — guia global de estilo, luz, figurino ou atmosfera.`);
      } else if (item.role === "annotation_reference" && item.markerNumber) {
        lines.push(`- Imagem ${item.index}: REFERÊNCIA EXCLUSIVA DA MARCAÇÃO #${item.markerNumber}${item.name ? ` (${item.name})` : ""} — aplicar APENAS à marcação #${item.markerNumber}.`);
      }
    });
  }

  if (preserveItems.length > 0) {
    lines.push(
      "",
      "REGIÕES A PRESERVAR (PRECEDÊNCIA MÁXIMA — prevalecem sobre o pedido geral e sobre qualquer marcação de alteração em áreas sobrepostas):"
    );
    preserveItems.forEach(({ ann, num }) => {
      const kindLabel = ann.kind === "area" ? "Área" : "Ponto";
      const note = ann.text.trim() || "Preservar esta região intacta";
      const refIdx = markerRefIndexByNumber.get(num);
      const refSuffix = refIdx ? ` [Usar Imagem ${refIdx} como referência exclusiva da marcação #${num}]` : "";
      lines.push(`#${num} [PRESERVAR · ${kindLabel}] (${formatAnnotationCoords(ann)}) — ${note}${refSuffix}`);
    });
  }

  if (trimmedGeneral) {
    lines.push(
      "",
      preserveItems.length > 0
        ? "PEDIDO GERAL DO CHAT (aplicar amplamente à imagem, RESPEITANDO INTEGRALMENTE todas as regiões [PRESERVAR] acima):"
        : "PEDIDO GERAL DO CHAT:"
    );
    lines.push(trimmedGeneral);
  }

  if (changeItems.length > 0) {
    lines.push("", "ALTERAÇÕES SOLICITADAS:");
    changeItems.forEach(({ ann, num }) => {
      const kindLabel = ann.kind === "area" ? "Área" : "Ponto";
      const note = ann.text.trim() || "[Descreva a alteração]";
      const refIdx = markerRefIndexByNumber.get(num);
      const refSuffix = refIdx ? ` [Usar Imagem ${refIdx} como referência exclusiva para esta marcação #${num}]` : "";
      lines.push(`#${num} [ALTERAR · ${kindLabel}] (${formatAnnotationCoords(ann)}) — ${note}${refSuffix}`);
    });
  }

  if (conflicts.length > 0) {
    lines.push(
      "",
      "REGRA DE SOBREPOSIÇÃO: Onde uma região [ALTERAR] encostar ou sobrepor uma região [PRESERVAR], proteja integralmente a região [PRESERVAR] e aplique a mudança apenas fora dela."
    );
  }

  if (options.preserveRest && hasBase) {
    if (trimmedGeneral && !hasAnnotations) {
      lines.push(
        "",
        "Aplique o pedido geral preservando composição, identidade dos personagens, enquadramento e demais elementos não afetados pela solicitação."
      );
    } else if (trimmedGeneral && hasAnnotations) {
      lines.push(
        "",
        "Aplique o pedido geral e as alterações em [ALTERAR] preservando o enquadramento completo, as regiões [PRESERVAR] e os demais elementos não afetados."
      );
    } else {
      lines.push(
        "",
        "Altere somente as regiões indicadas em [ALTERAR]. Preserve a composição, o enquadramento completo, os rostos, as proporções, a iluminação, as cores e todos os elementos não mencionados."
      );
    }
  }

  if (hasAnnotations) {
    lines.push(
      "",
      "OBRIGATÓRIO: NÃO inclua pinos, números, caixas, bordas ou qualquer marcador da Imagem 2 na imagem final. Mantenha o enquadramento completo em proporção 16:9 sem cortes extras."
    );
  } else {
    lines.push(
      "",
      "OBRIGATÓRIO: Mantenha o enquadramento completo em proporção 16:9 sem cortes extras ou bordas artificiais."
    );
  }

  return lines.join("\n");
}

/**
 * Compares natural aspect ratios between base and candidate images to warn against silent framing/crop differences.
 */
export function detectAspectRatioMismatch(
  base?: { width?: number; height?: number } | null,
  candidate?: { width?: number; height?: number } | null,
  tolerance = 0.02
): AspectRatioCheckResult {
  if (!base?.width || !base?.height || !candidate?.width || !candidate?.height) {
    return { mismatched: false, baseRatio: 0, candidateRatio: 0, diffPercent: 0 };
  }
  const baseRatio = base.width / base.height;
  const candidateRatio = candidate.width / candidate.height;
  const diffRatio = Math.abs(baseRatio - candidateRatio) / baseRatio;
  return {
    mismatched: diffRatio > tolerance,
    baseRatio,
    candidateRatio,
    diffPercent: Number((diffRatio * 100).toFixed(1)),
  };
}

export function createCleanMarkerDraft(
  baseImageUrl: string,
  preserveRest = true,
  naturalWidth?: number,
  naturalHeight?: number
): VisualMarkerDraft {
  return {
    baseImage: {
      url: baseImageUrl,
      ...(naturalWidth ? { naturalWidth } : {}),
      ...(naturalHeight ? { naturalHeight } : {}),
    },
    annotations: [],
    preserveRest,
    generalPrompt: "",
    generalReferences: [],
    unappliedAttempts: [],
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Returns true if the target/active element is a text-editing control where normal text paste and Space key must never be intercepted.
 */
export function isEditableTextElement(el: any): boolean {
  if (!el || typeof el !== "object") return false;
  const tag = typeof el.tagName === "string" ? el.tagName.toUpperCase() : "";
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag === "INPUT") {
    const type = typeof el.type === "string" ? el.type.toLowerCase() : "text";
    return !["button", "submit", "reset", "checkbox", "radio", "file", "range", "color"].includes(type);
  }
  return Boolean(el.isContentEditable);
}

/**
 * Ctrl+Enter (or Cmd+Enter) submits from both general chat and marker instruction inputs; bare Enter inserts a newline; key repeat is ignored.
 */
export function shouldTriggerStudioGenerateShortcut(e: {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  repeat?: boolean;
}): boolean {
  return e.key === "Enter" && Boolean(e.ctrlKey || e.metaKey) && !e.repeat;
}

export function cloneReferenceImages(refs?: VisualReferenceImage[]): VisualReferenceImage[] {
  return (refs || []).map((r) => ({ ...r }));
}

export function cloneCheckpointFromDraft(draft: VisualMarkerDraft): VisualStudioCheckpoint {
  return {
    baseImage: { ...draft.baseImage },
    annotations: cloneAnnotations(draft.annotations || []),
    preserveRest: draft.preserveRest ?? true,
    generalPrompt: draft.generalPrompt || "",
    generalReferences: cloneReferenceImages(draft.generalReferences),
    updatedAt: draft.updatedAt || new Date().toISOString(),
  };
}

export function attemptFromCandidate(
  candidate: VisualMarkerCandidate,
  fallbackBaseUrl?: string
): VisualStudioAttempt {
  return {
    id: candidate.id || `attempt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    imageUrl: candidate.url,
    baseImageUrl: candidate.baseImageUrl || fallbackBaseUrl,
    model: candidate.model,
    engineName: candidate.engineName,
    promptUsed: candidate.promptUsed,
    assetRefsUsed: candidate.assetRefsUsed ? structuredClone(candidate.assetRefsUsed) : undefined,
    descriptionUsed: candidate.descriptionUsed,
    reasoning: candidate.reasoning,
    timestamp: candidate.timestamp,
    naturalWidth: candidate.naturalWidth,
    naturalHeight: candidate.naturalHeight,
    annotationsUsed: candidate.annotationsSnapshot ? cloneAnnotations(candidate.annotationsSnapshot) : undefined,
    preserveRestUsed: candidate.preserveRest,
    generalPromptUsed: candidate.generalPrompt,
    generalReferencesUsed: candidate.generalReferencesSnapshot
      ? cloneReferenceImages(candidate.generalReferencesSnapshot)
      : undefined,
  };
}

export function upsertUnappliedAttempt(
  existing: VisualStudioAttempt[] | undefined,
  incoming: VisualStudioAttempt,
  maxAttempts = Number.POSITIVE_INFINITY
): VisualStudioAttempt[] {
  const list = (existing || []).map((item) => ({ ...item }));
  const matchIdx = list.findIndex(
    (item) => item.id === incoming.id || (item.imageUrl && incoming.imageUrl && isSameImage(item.imageUrl, incoming.imageUrl))
  );
  if (matchIdx !== -1) {
    const prev = list[matchIdx];
    const merged: VisualStudioAttempt = {
      ...prev,
      ...incoming,
      followUpDraft: incoming.followUpDraft || prev.followUpDraft,
    };
    list.splice(matchIdx, 1);
    return [merged, ...list].slice(0, maxAttempts);
  }
  return [incoming, ...list].slice(0, maxAttempts);
}

/**
 * Transitions into "Continuar corrigindo este resultado" WITHOUT approving it on the card:
 * - Saves a return checkpoint (`originCheckpoint`) of the original working base + its markers (only on first hop).
 * - Preserves the candidate (and any experimental edits from a previous intermediate hop) in `unappliedAttempts`.
 * - Starts a clean editing canvas on top of the candidate image.
 */
export function beginContinueEditingOnCandidate(draft: VisualMarkerDraft): VisualMarkerDraft {
  const candidate = draft.candidate;
  if (!candidate?.url) return draft;

  const originCheckpoint = draft.originCheckpoint || cloneCheckpointFromDraft(draft);
  let attempts = upsertUnappliedAttempt(
    draft.unappliedAttempts,
    attemptFromCandidate(candidate, draft.baseImage?.url)
  );

  // If already refining an earlier unapproved attempt, archive any in-progress edits on it before hopping
  if (draft.activeAttemptId) {
    const hasExperimentalContent =
      (draft.annotations?.length || 0) > 0 ||
      Boolean((draft.generalPrompt || "").trim()) ||
      (draft.generalReferences?.length || 0) > 0;
    if (hasExperimentalContent) {
      attempts = attempts.map((item) =>
        item.id === draft.activeAttemptId
          ? { ...item, followUpDraft: cloneCheckpointFromDraft(draft) }
          : item
      );
    }
  }

  const targetAttempt = attempts.find(
    (item) => item.id === candidate.id || isSameImage(item.imageUrl, candidate.url)
  );

  return {
    baseImage: {
      url: candidate.url,
      ...(candidate.naturalWidth ? { naturalWidth: candidate.naturalWidth } : {}),
      ...(candidate.naturalHeight ? { naturalHeight: candidate.naturalHeight } : {}),
    },
    annotations: [],
    preserveRest: draft.preserveRest ?? true,
    generalPrompt: "",
    generalReferences: [],
    candidate: undefined,
    originCheckpoint,
    activeAttemptId: targetAttempt?.id || candidate.id,
    unappliedAttempts: attempts,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Closes/dismisses the Estúdio AI via Esc without approving any candidate:
 * - Never changes the approved card image (handled outside).
 * - Preserves the current candidate & any in-progress follow-up edits in `unappliedAttempts`.
 * - Restores the original working base and its original markers from `originCheckpoint` so reopening shows the original workspace.
 * - Clears `candidate` from forcing the Comparator open on reopen, while keeping all attempts recoverable in `unappliedAttempts`.
 */
export function dismissStudioDraftWithoutApproval(draft: VisualMarkerDraft): VisualMarkerDraft {
  let attempts = (draft.unappliedAttempts || []).map((a) => ({ ...a }));

  if (draft.candidate?.url) {
    attempts = upsertUnappliedAttempt(attempts, attemptFromCandidate(draft.candidate, draft.baseImage?.url));
  }

  if (draft.originCheckpoint) {
    // Archive any experimental edits made on the intermediate attempt so nothing is lost
    const targetId = draft.activeAttemptId;
    const experimentalCheckpoint = cloneCheckpointFromDraft(draft);
    const hasExperimentalWork =
      experimentalCheckpoint.annotations.length > 0 ||
      Boolean((experimentalCheckpoint.generalPrompt || "").trim()) ||
      (experimentalCheckpoint.generalReferences?.length || 0) > 0;

    if (targetId && hasExperimentalWork) {
      attempts = attempts.map((item) =>
        item.id === targetId ? { ...item, followUpDraft: experimentalCheckpoint } : item
      );
    } else if (draft.baseImage?.url && hasExperimentalWork) {
      attempts = attempts.map((item) =>
        isSameImage(item.imageUrl, draft.baseImage.url)
          ? { ...item, followUpDraft: experimentalCheckpoint }
          : item
      );
    }

    const origin = draft.originCheckpoint;
    return {
      baseImage: { ...origin.baseImage },
      annotations: cloneAnnotations(origin.annotations || []),
      preserveRest: origin.preserveRest ?? true,
      generalPrompt: origin.generalPrompt || "",
      generalReferences: cloneReferenceImages(origin.generalReferences),
      candidate: undefined,
      originCheckpoint: undefined,
      activeAttemptId: undefined,
      unappliedAttempts: attempts,
      updatedAt: new Date().toISOString(),
    };
  }

  return {
    ...draft,
    candidate: undefined,
    activeAttemptId: undefined,
    unappliedAttempts: attempts,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Recovers an unapplied attempt from the "Tentativas não aplicadas" list while preserving the return checkpoint to the original base.
 */
export function recoverUnappliedAttempt(
  draft: VisualMarkerDraft,
  attemptId: string,
  mode: "compare" | "continue" | "reedit"
): VisualMarkerDraft {
  const attempts = draft.unappliedAttempts || [];
  const attempt = attempts.find((a) => a.id === attemptId);
  if (!attempt) return draft;

  const candidateObj: VisualMarkerCandidate = {
    baseImageUrl: attempt.baseImageUrl,
    id: attempt.id,
    url: attempt.imageUrl,
    model: attempt.model,
    engineName: attempt.engineName,
    promptUsed: attempt.promptUsed,
    assetRefsUsed: attempt.assetRefsUsed ? structuredClone(attempt.assetRefsUsed) : undefined,
    descriptionUsed: attempt.descriptionUsed,
    reasoning: attempt.reasoning,
    timestamp: attempt.timestamp,
    naturalWidth: attempt.naturalWidth,
    naturalHeight: attempt.naturalHeight,
    annotationsSnapshot: attempt.annotationsUsed ? cloneAnnotations(attempt.annotationsUsed) : undefined,
    preserveRest: attempt.preserveRestUsed,
    generalPrompt: attempt.generalPromptUsed,
    generalReferencesSnapshot: attempt.generalReferencesUsed
      ? cloneReferenceImages(attempt.generalReferencesUsed)
      : undefined,
  };

  if (mode === "compare") {
    const compareBase = attempt.baseImageUrl || draft.baseImage?.url || "";
    const keepOrigin =
      draft.originCheckpoint ||
      (compareBase && draft.baseImage?.url && !isSameImage(compareBase, draft.baseImage.url)
        ? cloneCheckpointFromDraft(draft)
        : undefined);
    return {
      ...draft,
      baseImage: compareBase ? { url: compareBase } : draft.baseImage,
      candidate: candidateObj,
      originCheckpoint: keepOrigin,
      updatedAt: new Date().toISOString(),
    };
  }

  if (mode === "continue") {
    const originCheckpoint = draft.originCheckpoint || cloneCheckpointFromDraft(draft);
    const follow = attempt.followUpDraft;
    return {
      baseImage: follow?.baseImage?.url
        ? { ...follow.baseImage }
        : {
            url: attempt.imageUrl,
            ...(attempt.naturalWidth ? { naturalWidth: attempt.naturalWidth } : {}),
            ...(attempt.naturalHeight ? { naturalHeight: attempt.naturalHeight } : {}),
          },
      annotations: follow ? cloneAnnotations(follow.annotations) : [],
      preserveRest: follow ? follow.preserveRest : (attempt.preserveRestUsed ?? draft.preserveRest ?? true),
      generalPrompt: follow ? (follow.generalPrompt || "") : "",
      generalReferences: follow ? cloneReferenceImages(follow.generalReferences) : [],
      candidate: undefined,
      originCheckpoint,
      activeAttemptId: attempt.id,
      unappliedAttempts: attempts,
      updatedAt: new Date().toISOString(),
    };
  }

  // mode === "reedit": restore the exact original instructions, markers, preserveRest, and references that produced this attempt
  const originCheckpoint =
    draft.originCheckpoint ||
    (attempt.baseImageUrl && draft.baseImage?.url && !isSameImage(attempt.baseImageUrl, draft.baseImage.url)
      ? cloneCheckpointFromDraft(draft)
      : undefined);

  return {
    baseImage: { url: attempt.baseImageUrl || draft.baseImage?.url || "" },
    annotations: attempt.annotationsUsed ? cloneAnnotations(attempt.annotationsUsed) : [],
    preserveRest: typeof attempt.preserveRestUsed === "boolean" ? attempt.preserveRestUsed : (draft.preserveRest ?? true),
    generalPrompt: attempt.generalPromptUsed || "",
    generalReferences: cloneReferenceImages(attempt.generalReferencesUsed),
    candidate: candidateObj,
    originCheckpoint,
    activeAttemptId: undefined,
    unappliedAttempts: attempts,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Cleans up the unapplied attempt list and return checkpoint once the user explicitly approves an image via "Usar na Cena".
 */
export function markAttemptApprovedInDraft(
  draft: VisualMarkerDraft | undefined,
  approvedUrl: string
): VisualMarkerDraft | undefined {
  if (!draft) return undefined;
  const remainingAttempts = (draft.unappliedAttempts || []).filter(
    (item) => !isSameImage(item.imageUrl, approvedUrl)
  );
  return {
    ...draft,
    originCheckpoint: undefined,
    activeAttemptId: undefined,
    unappliedAttempts: remainingAttempts,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Renders the full-resolution annotated reference map onto an offscreen canvas without modifying the original image.
 * Draws CHANGE annotations (blue) first and PRESERVE annotations (green) on top to reflect visual precedence.
 */
export async function renderAnnotatedImageToDataUrl(
  imageSrc: string,
  annotations: VisualAnnotation[]
): Promise<{ dataUrl: string; width: number; height: number }> {
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    if (!imageSrc.startsWith("data:") && !imageSrc.startsWith("blob:")) {
      el.crossOrigin = "anonymous";
    }
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error("Não foi possível carregar a imagem base para desenhar os marcadores."));
    el.src = imageSrc;
  });

  const width = img.naturalWidth || img.width;
  const height = img.naturalHeight || img.height;
  if (!width || !height) {
    throw new Error("Dimensões inválidas da imagem base.");
  }

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D indisponível neste navegador.");

  ctx.drawImage(img, 0, 0, width, height);

  const radius = Math.max(12, Math.min(width, height) * 0.018);
  const strokeWidth = Math.max(2, radius * 0.16);

  const drawBadge = (x: number, y: number, num: number, fillColor: string) => {
    ctx.save();
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fillStyle = fillColor;
    ctx.fill();
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = strokeWidth;
    ctx.stroke();
    ctx.fillStyle = "#ffffff";
    ctx.font = `bold ${Math.round(radius * 1.15)}px sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(String(num), x, y);
    ctx.restore();
  };

  const drawAnnotation = (ann: VisualAnnotation, num: number) => {
    const isPreserve = ann.intent === "preserve";
    const mainColor = isPreserve ? "#10b981" : "#2379d8";
    const fillRgba = isPreserve ? "rgba(16, 185, 129, 0.18)" : "rgba(35, 121, 216, 0.16)";

    if (ann.kind === "area") {
      const rx = ann.x * width;
      const ry = ann.y * height;
      const rw = ann.width * width;
      const rh = ann.height * height;

      ctx.save();
      ctx.fillStyle = fillRgba;
      ctx.fillRect(rx, ry, rw, rh);

      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = strokeWidth + 2;
      if (!isPreserve) ctx.setLineDash([radius * 0.7, radius * 0.45]);
      ctx.strokeRect(rx, ry, rw, rh);

      ctx.strokeStyle = mainColor;
      ctx.lineWidth = strokeWidth;
      ctx.strokeRect(rx, ry, rw, rh);
      ctx.restore();

      drawBadge(
        Math.max(radius + 2, Math.min(width - radius - 2, rx + radius * 0.4)),
        Math.max(radius + 2, Math.min(height - radius - 2, ry + radius * 0.4)),
        num,
        mainColor
      );
    } else {
      const px = ann.x * width;
      const py = ann.y * height;
      drawBadge(px, py, num, mainColor);
    }
  };

  // Draw CHANGE layer first, then PRESERVE layer on top so PRESERVE visually dominates overlaps
  annotations.forEach((ann, idx) => {
    if (ann.intent === "change") drawAnnotation(ann, idx + 1);
  });
  annotations.forEach((ann, idx) => {
    if (ann.intent === "preserve") drawAnnotation(ann, idx + 1);
  });

  return {
    dataUrl: canvas.toDataURL("image/png"),
    width,
    height,
  };
}
