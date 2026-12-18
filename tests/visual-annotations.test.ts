import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { transformSync } from "esbuild";
import type { VisualAnnotation, VisualMarkerDraft, VisualReferenceImage } from "../src/types";
import {
  DEFAULT_COMPARE_POSITION,
  attemptFromCandidate,
  beginContinueEditingOnCandidate,
  buildUnifiedReferenceManifest,
  buildVisualDirectionPrompt,
  clamp01,
  clampComparePan,
  clampCompareZoom,
  clientPointToNormalized,
  cloneAnnotations,
  computeOneToOneCompareZoom,
  createCleanMarkerDraft,
  createMarkerHistory,
  detectAnnotationConflicts,
  detectAspectRatioMismatch,
  detectStudioContradictions,
  dismissStudioDraftWithoutApproval,
  getIncompleteChangeAnnotations,
  isDragExceedingThreshold,
  isEditableTextElement,
  isMarkerImageModelSupported,
  markAttemptApprovedInDraft,
  normalizeAreaFromDrag,
  pushMarkerHistory,
  recoverUnappliedAttempt,
  redoMarkerHistory,
  shouldTriggerStudioGenerateShortcut,
  undoMarkerHistory,
  upsertUnappliedAttempt,
} from "../src/lib/visualAnnotations";
import { createQueueOperationController } from "../src/lib/batchGenerationUtils";
import { isSameImage } from "../src/lib/imageUtils";
import { resolveGroupInheritedAssetRefs, sanitizeAssetRefsForHistory } from "../src/lib/sceneConnections";
import { changeStudioBackground, collectStudioVersions } from "../src/lib/studioVersions";

test("visualAnnotations: unified prompt enforces PRESERVE > general & CHANGE, distinguishes all 4 image roles, and flags contradictions", () => {
  const generalRefs: VisualReferenceImage[] = [
    { id: "g1", url: "/img/lighting-ref.png", name: "sunset.png" },
    { id: "g2", url: "/img/palette-ref.png", name: "caravaggio.png" },
  ];
  const annotations: VisualAnnotation[] = [
    {
      id: "a1",
      kind: "area",
      x: 0.2,
      y: 0.2,
      width: 0.5,
      height: 0.6,
      intent: "change",
      text: "Trocar a túnica por tecido de linho cru",
      referenceImage: { id: "m1", url: "/img/tunic-ref.png", name: "tunic.png" },
    },
    {
      id: "p2",
      kind: "area",
      x: 0.35,
      y: 0.22,
      width: 0.2,
      height: 0.2,
      intent: "preserve",
      text: "Proteger rosto e expressão serena",
    },
    {
      id: "pt3",
      kind: "point",
      x: 0.82,
      y: 0.15,
      intent: "change",
      text: "Adicionar luz suave de janela",
    },
  ];

  // 1. Conflict & contradiction detection
  const conflicts = detectAnnotationConflicts(annotations);
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].changeNumber, 1);
  assert.equal(conflicts[0].preserveNumber, 2);
  assert.match(conflicts[0].message, /PRESERVAR prevalece/);

  const contradictions = detectStudioContradictions(annotations, {
    generalPrompt: "Mudar todo o cenário para pôr do sol dourado",
    preserveRest: true,
  });
  assert.ok(contradictions.some((c) => c.kind === "overlap"));
  assert.ok(contradictions.some((c) => c.kind === "global-vs-preserve-rest"));

  // Preserve-only without general request blocks no-op dispatch
  const preserveOnlyContradictions = detectStudioContradictions([annotations[1]], {
    generalPrompt: "   ",
    preserveRest: true,
  });
  assert.ok(preserveOnlyContradictions.some((c) => c.kind === "preserve-only-without-request"));

  // Preserve-only WITH general request is VALID (broad transformation while protecting Preservar region)
  const preserveWithGeneral = detectStudioContradictions([annotations[1]], {
    generalPrompt: "Mudar todo o fundo para oficina de carpintaria ao entardecer",
    preserveRest: false,
  });
  assert.equal(preserveWithGeneral.length, 0);

  // 2. Reference manifest distinguishes: 1=base, 2=annotation_map, 3..4=general_reference, 5=annotation_reference(#1)
  const manifest = buildUnifiedReferenceManifest({
    baseImageUrl: "/img/base.png",
    annotatedMapDataUrl: "data:image/png;base64,MAP",
    annotations,
    generalReferences: generalRefs,
  });
  assert.equal(manifest.length, 5);
  assert.equal(manifest[0].role, "base");
  assert.equal(manifest[1].role, "annotation_map");
  assert.equal(manifest[2].role, "general_reference");
  assert.equal(manifest[3].role, "general_reference");
  assert.equal(manifest[4].role, "annotation_reference");
  assert.equal(manifest[4].markerNumber, 1);

  // 3. Prompt without annotations omits annotation_map completely (general chat only)
  const chatOnlyManifest = buildUnifiedReferenceManifest({
    baseImageUrl: "/img/base.png",
    annotatedMapDataUrl: undefined,
    annotations: [],
    generalReferences: [generalRefs[0]],
  });
  assert.equal(chatOnlyManifest.length, 2);
  assert.equal(chatOnlyManifest[0].role, "base");
  assert.equal(chatOnlyManifest[1].role, "general_reference");
  const chatOnlyPrompt = buildVisualDirectionPrompt([], {
    preserveRest: false,
    generalPrompt: "Transformar a iluminação para luz de velas quente",
    generalReferences: [generalRefs[0]],
    hasBaseImage: true,
  });
  assert.match(chatOnlyPrompt, /PEDIDO GERAL DO CHAT/);
  assert.doesNotMatch(chatOnlyPrompt, /mapa visual de referência/i);
  assert.match(chatOnlyPrompt, /Imagem 2: REFERÊNCIA VISUAL GERAL/);

  // 4. Unified prompt places PRESERVE BEFORE general chat and CHANGE, referencing exact Image # indices
  const prompt = buildVisualDirectionPrompt(annotations, {
    preserveRest: true,
    generalPrompt: "Iluminação dourada de entardecer em toda a cena",
    generalReferences: generalRefs,
    hasBaseImage: true,
  });
  const preserveIdx = prompt.indexOf("REGIÕES A PRESERVAR");
  const generalIdx = prompt.indexOf("PEDIDO GERAL DO CHAT");
  const changeIdx = prompt.indexOf("ALTERAÇÕES SOLICITADAS");
  assert.ok(preserveIdx > 0 && generalIdx > preserveIdx && changeIdx > generalIdx);
  assert.match(prompt, /Imagem 3: REFERÊNCIA VISUAL GERAL/);
  assert.match(prompt, /Imagem 4: REFERÊNCIA VISUAL GERAL/);
  assert.match(prompt, /Imagem 5: REFERÊNCIA EXCLUSIVA DA MARCAÇÃO #1/);
  assert.match(prompt, /Usar Imagem 5 como referência exclusiva para esta marcação #1/);
  assert.match(prompt, /NÃO inclua pinos, números, caixas/);

  // 5. Incomplete change validation + reverse drag + aspect ratio + model gate
  const incomplete = getIncompleteChangeAnnotations([
    { id: "c1", kind: "point", x: 0.5, y: 0.5, intent: "change", text: "   " },
    { id: "p1", kind: "point", x: 0.1, y: 0.1, intent: "preserve", text: "" },
  ]);
  assert.equal(incomplete.length, 1);
  assert.equal(incomplete[0].id, "c1");

  const clamped = normalizeAreaFromDrag(-0.2, 1.4, 0.5, 0.5);
  assert.equal(clamped.x, 0);
  assert.equal(clamped.y, 0.5);
  assert.equal(clamped.width, 0.5);
  assert.equal(clamped.height, 0.5);

  assert.equal(detectAspectRatioMismatch({ width: 1536, height: 864 }, { width: 1920, height: 1080 }).mismatched, false);
  assert.equal(detectAspectRatioMismatch({ width: 1536, height: 864 }, { width: 1024, height: 1024 }).mismatched, true);

  assert.equal(isMarkerImageModelSupported("nano_banana").supported, true);
  assert.equal(isMarkerImageModelSupported("gpt-image-2").supported, true);
  assert.equal(isMarkerImageModelSupported("imagen-4.0-generate-001").supported, false);
  assert.equal(isMarkerImageModelSupported("dall-e-3").supported, false);
});

test("markerHistory: compares all annotation fields without serializing large reference images", () => {
  const annotation: VisualAnnotation = {
    id: "area-1", kind: "area", x: 0.2, y: 0.3, width: 0.4, height: 0.5,
    intent: "change", text: "Luz suave",
    referenceImage: { id: "ref-1", name: "reference.png", url: "data:image/png;base64," + "A".repeat(1_000_000) },
  };
  const initial = createMarkerHistory([annotation]);
  assert.equal(pushMarkerHistory(initial, cloneAnnotations([annotation])), initial);
  const variants: VisualAnnotation[] = [
    { ...annotation, id: "area-2" }, { ...annotation, x: 0.1 }, { ...annotation, y: 0.1 },
    { ...annotation, width: 0.6 }, { ...annotation, height: 0.6 },
    { ...annotation, intent: "preserve" }, { ...annotation, text: "Luz forte" },
    { ...annotation, kind: "point" }, { ...annotation, referenceImage: undefined },
    { ...annotation, referenceImage: { ...annotation.referenceImage!, id: "ref-2" } },
    { ...annotation, referenceImage: { ...annotation.referenceImage!, name: "other.png" } },
    { ...annotation, referenceImage: { ...annotation.referenceImage!, url: "data:image/png;base64,B" } },
  ];
  for (const changed of variants) {
    const result = pushMarkerHistory(initial, [changed]);
    assert.notEqual(result, initial);
    assert.deepEqual(undoMarkerHistory(result).present, [annotation]);
    assert.deepEqual(redoMarkerHistory(undoMarkerHistory(result)).present, [changed]);
  }
  assert.equal(pushMarkerHistory(initial, []).present.length, 0);
  assert.equal(pushMarkerHistory(initial, [annotation, { ...annotation, id: "other" }]).present.length, 2);
  assert.equal(initial.past.length, 0);
});

test("markerHistory: local Undo/Redo undoes moving pin #1 without deleting pin #2, and restores Cleared markers", () => {
  const pin1: VisualAnnotation = { id: "p1", kind: "point", x: 0.2, y: 0.3, intent: "change", text: "Rosto" };
  const pin2: VisualAnnotation = { id: "p2", kind: "point", x: 0.8, y: 0.7, intent: "preserve", text: "Fundo" };

  let history = createMarkerHistory([]);
  history = pushMarkerHistory(history, [pin1]);
  history = pushMarkerHistory(history, [pin1, pin2]);

  // Move pin #1 (NOT pin #2)
  const movedPin1: VisualAnnotation = { ...pin1, x: 0.45, y: 0.55 };
  history = pushMarkerHistory(history, [movedPin1, pin2]);
  assert.equal(history.present.length, 2);
  assert.equal(history.present[0].x, 0.45);

  // Undo MUST revert pin #1's move while keeping pin #2 intact!
  history = undoMarkerHistory(history);
  assert.equal(history.present.length, 2, "Undo must NOT delete pin #2 when the last action was moving pin #1");
  assert.equal(history.present[0].x, 0.2);
  assert.equal(history.present[0].y, 0.3);
  assert.equal(history.present[1].id, "p2");

  // Redo restores the move
  history = redoMarkerHistory(history);
  assert.equal(history.present[0].x, 0.45);

  // Clearing all markers is also undoable
  history = pushMarkerHistory(history, []);
  assert.equal(history.present.length, 0);
  history = undoMarkerHistory(history);
  assert.equal(history.present.length, 2);
});

test("BeforeAfterSlider: defaults to 95% Depois (position=0.05), resets only on new candidateKey, and enforces separated zoom/pan gestures", () => {
  assert.equal(DEFAULT_COMPARE_POSITION, 0.05);
  assert.equal(clampCompareZoom(0.2), 1);
  assert.equal(clampCompareZoom(9), 6);
  assert.equal(computeOneToOneCompareZoom({ width: 1600, height: 900 }, { width: 800, height: 450 }), 2);
  assert.deepEqual(clampComparePan({ x: 500, y: -500 }, 2, { width: 800, height: 450 }), { x: 400, y: -225 });
  assert.deepEqual(clampComparePan({ x: 50, y: 50 }, 1, { width: 800, height: 450 }), { x: 0, y: 0 });

  const sliderSource = fs.readFileSync(path.resolve("src", "components", "BeforeAfterSlider.tsx"), "utf8");
  // 1. Default position is DEFAULT_COMPARE_POSITION (0.05 => 95% Depois visible via clipPath only, no opacity)
  assert.match(sliderSource, /useState<number>\(DEFAULT_COMPARE_POSITION\)/);
  assert.match(sliderSource, /clipPath:\s*`inset\(0 \$\{\(1 - position\) \* 100\}% 0 0\)`/);
  // 2. Resets position, zoom, and pan ONLY when candidateKey changes
  assert.match(sliderSource, /if \(lastResetKeyRef\.current !== effectiveResetKey\)/);
  assert.match(sliderSource, /setPosition\(DEFAULT_COMPARE_POSITION\)/);
  // 3. Separated gestures: handle uses handleDividerPointerDown (stopPropagation) and image uses handleImagePanPointerDown
  assert.match(sliderSource, /data-compare-handle="true"[\s\S]*?onPointerDown=\{handleDividerPointerDown\}/);
  assert.match(sliderSource, /data-compare-stage="true"[\s\S]*?onPointerDown=\{handleImagePanPointerDown\}/);
  // 4. Shared identical transform across Before, After, and Side-by-Side panels
  const sharedMatches = sliderSource.match(/style=\{sharedTransformStyle\}/g) || [];
  assert.equal(sharedMatches.length, 4, "all 4 image layers (2 side-by-side + 2 slider) must share identical zoom/pan transform");
});

test("interaction: pin drag updates locally (zero parent writes on move), commits once on pointerup without duplicate pin, debounce typing & synchronous lock work", async () => {
  const source = fs.readFileSync(path.resolve("src", "components", "StudioVisualMarker.tsx"), "utf8");
  const stageSlice = source.slice(
    source.indexOf("  // Stage pointer interactions"),
    source.indexOf("  // Real local Undo / Redo for marker actions")
  );
  assert.ok(stageSlice.length > 100, "stage handlers must exist in StudioVisualMarker.tsx");

  let draft: VisualMarkerDraft = createCleanMarkerDraft("/img/base.png", true, 1600, 900);
  let parentCommits = 0;
  let lastDragOverride: any = null;
  let stageRect = { left: 100, top: 50, width: 400, height: 225 };

  const state: any = {
    tool: "point",
    defaultIntent: "change",
    naturalSize: { width: 1600, height: 900 },
    localDraftRef: { get current() { return draft; } },
    stageRef: {
      current: {
        getBoundingClientRect: () => stageRect,
        setPointerCapture() {},
        releasePointerCapture() {},
      },
    },
    dragSessionRef: { current: null },
    isSpaceHeldRef: { current: false },
    spacePanRef: { current: null },
    suppressNextStageClickRef: { current: false },
    setDragAreaPreview() {},
    setDragMoveOverride(val: any) {
      lastDragOverride = val;
    },
    setActiveAnnotationId() {},
    setStatusMessage() {},
    focusAnnotation() {},
    commitStructuralDraft(updater: (d: VisualMarkerDraft) => VisualMarkerDraft) {
      parentCommits++;
      draft = updater(draft);
    },
    clamp01,
    clientPointToNormalized,
    isDragExceedingThreshold,
    normalizeAreaFromDrag,
    setTimeout: () => 0,
  };

  const api = vm.runInNewContext(
    transformSync(
      `(() => {
        ${stageSlice}
        return { handleStagePointerDown, handleStagePointerMove, handleStagePointerUp, handleStageClick, handlePinPointerDown };
      })()`,
      { loader: "ts" }
    ).code,
    state
  );

  // 1. Place pin #1 at exact center (0.5, 0.5)
  api.handleStageClick({ clientX: 300, clientY: 162.5 });
  assert.equal(draft.annotations.length, 1);
  assert.equal(parentCommits, 1);

  // 2. Drag pin #1 across 5 pointermove steps -> ZERO parent commits during drag!
  const pin1 = draft.annotations[0];
  api.handlePinPointerDown({ button: 0, pointerId: 1, clientX: 300, clientY: 162.5, stopPropagation() {} }, pin1);
  api.handleStagePointerMove({ clientX: 320, clientY: 170 });
  api.handleStagePointerMove({ clientX: 340, clientY: 180 });
  api.handleStagePointerMove({ clientX: 360, clientY: 195 });
  api.handleStagePointerMove({ clientX: 380, clientY: 207.5 });
  assert.equal(parentCommits, 1, "dragging a pin must NOT write to parent/project state on every pointermove");
  assert.equal(Number(lastDragOverride.x.toFixed(2)), 0.7);

  // Release + synthetic trailing click -> exactly 1 parent commit and NO duplicate pin!
  api.handleStagePointerUp({ pointerId: 1, clientX: 380, clientY: 207.5, currentTarget: state.stageRef.current });
  api.handleStageClick({ clientX: 380, clientY: 207.5 });
  assert.equal(parentCommits, 2, "final moved position commits exactly once on pointerup");
  assert.equal(draft.annotations.length, 1, "releasing drag must NEVER spawn a duplicate pin");
  assert.equal(Number(draft.annotations[0].x.toFixed(2)), 0.7);
  assert.equal(Number(draft.annotations[0].y.toFixed(2)), 0.7);
  assert.equal(lastDragOverride, null);

  // 3. Zoom to 250%: existing normalized coords stay identical and new center click maps to (0.5, 0.5)
  stageRect = { left: 20, top: 10, width: 1000, height: 562.5 };
  api.handleStageClick({ clientX: 520, clientY: 291.25 });
  assert.equal(draft.annotations.length, 2);
  assert.equal(draft.annotations[1].x, 0.5);
  assert.equal(draft.annotations[1].y, 0.5);

  // 4. Reverse area drag (bottom-right -> top-left)
  state.tool = "area";
  api.handleStagePointerDown({ button: 0, pointerId: 2, clientX: 820, clientY: 460, preventDefault() {}, currentTarget: state.stageRef.current });
  api.handleStagePointerMove({ clientX: 320, clientY: 122.5 });
  api.handleStagePointerUp({ pointerId: 2, clientX: 320, clientY: 122.5, currentTarget: state.stageRef.current });
  assert.equal(draft.annotations.length, 3);
  assert.equal(draft.annotations[2].kind, "area");
  assert.equal(Number(draft.annotations[2].x.toFixed(2)), 0.3);
  assert.equal(Number(draft.annotations[2].y.toFixed(2)), 0.2);

  // 5. Verify synchronous re-entrancy lock (isPreparingRef) blocks rapid double clicks before async map render finishes
  const triggerSlice = source.slice(
    source.indexOf("  const handleTriggerGeneration = async () => {"),
    source.indexOf("  // Shared Ctrl+Enter handler")
  );
  let renderMapCalls = 0;
  let generateCalls = 0;
  let flushCalls = 0;
  let resolveMap!: (v: any) => void;
  const triggerCtx: any = {
    isPreparingRef: { current: false },
    isGenerating: false,
    setIsPreparing() {},
    setStatusMessage() {},
    focusAnnotation() {},
    flushPendingDraft() { flushCalls++; },
    localDraftRef: {
      current: {
        baseImage: { url: "/img/base.png" },
        annotations: [{ id: "p1", kind: "point", x: 0.5, y: 0.5, intent: "change", text: "Trocar cor" }],
        preserveRest: false,
        generalPrompt: "Luz dourada",
        generalReferences: [],
        updatedAt: "",
      },
    },
    activeSceneImageUrl: "/img/base.png",
    resolvedBaseUrl: "/img/base.png",
    modelSupport: { supported: true },
    scenePrompt: "scene",
    selectedImageModel: "nano_banana",
    selectedPromptModel: "direct",
    getIncompleteChangeAnnotations,
    buildVisualDirectionPrompt,
    cloneAnnotations,
    renderAnnotatedImageToDataUrl: () => {
      renderMapCalls++;
      return new Promise((resolve) => { resolveMap = resolve; });
    },
    onGenerateCorrection: async () => {
      generateCalls++;
    },
  };
  const triggerApi = vm.runInNewContext(
    transformSync(`(() => { ${triggerSlice}; return { handleTriggerGeneration }; })()`, { loader: "ts" }).code,
    triggerCtx
  );

  // Fire two clicks back-to-back synchronously before renderAnnotatedImageToDataUrl resolves!
  const pA = triggerApi.handleTriggerGeneration();
  const pB = triggerApi.handleTriggerGeneration();
  assert.equal(renderMapCalls, 1, "synchronous isPreparingRef lock must prevent duplicate concurrent map renders");
  assert.equal(flushCalls, 1);
  resolveMap({ dataUrl: "data:image/png;base64,MAP", width: 1600, height: 900 });
  await Promise.all([pA, pB]);
  assert.equal(generateCalls, 1, "rapid double-click must dispatch exactly ONE generation");
  assert.equal(triggerCtx.isPreparingRef.current, false, "lock must release cleanly in finally");

  // 6. Verify re-editing a past round restores preserveRest=false, generalPrompt, generalReferences, and per-marker refs
  const reeditSlice = source.slice(
    source.indexOf("  const handleReeditHistoryRound ="),
    source.indexOf("  const handleCompareHistoryRound =")
  );
  let restoredDraft: VisualMarkerDraft | null = null;
  const reeditCtx: any = {
    activeSceneImageUrl: "/img/active.png",
    cloneAnnotations,
    commitStructuralDraft(updater: (d: any) => VisualMarkerDraft) {
      restoredDraft = updater({});
    },
    setSubView() {},
    setRightPanelTab() {},
    setStatusMessage() {},
  };
  const reeditApi = vm.runInNewContext(
    transformSync(`(() => { ${reeditSlice}; return { handleReeditHistoryRound }; })()`, { loader: "ts" }).code,
    reeditCtx
  );
  reeditApi.handleReeditHistoryRound({
    id: "m-old",
    role: "assistant",
    text: "ok",
    imageUrl: "/img/cand.png",
    baseImageUrl: "/img/base-old.png",
    preserveRestUsed: false,
    generalPromptUsed: "Transformar tudo em noite",
    generalReferencesUsed: [{ id: "gr1", url: "/img/night-ref.png", name: "night.png" }],
    annotationsUsed: [
      {
        id: "a1",
        kind: "point",
        x: 0.3,
        y: 0.4,
        intent: "preserve",
        text: "Manter rosto",
        referenceImage: { id: "mr1", url: "/img/face-ref.png", name: "face.png" },
      },
    ],
    timestamp: "11:00",
  });
  assert.ok(restoredDraft);
  assert.equal((restoredDraft as VisualMarkerDraft).preserveRest, false, "must restore original preserveRestUsed=false");
  assert.equal((restoredDraft as VisualMarkerDraft).generalPrompt, "Transformar tudo em noite");
  assert.equal((restoredDraft as VisualMarkerDraft).generalReferences?.length, 1);
  assert.equal((restoredDraft as VisualMarkerDraft).annotations[0].referenceImage?.url, "/img/face-ref.png");
});

test("interaction: open Studio compares candidates; closed Studio applies the result while preserving live edits and cancelling project-switch jobs", async () => {
  const appSource = fs.readFileSync(path.resolve("src", "App.tsx"), "utf8");
  const runnerStart = appSource.indexOf("  const markerOpControllersRef =");
  const runnerEnd =
    appSource.indexOf("  useEffect(() => () => {\r\n    renderOpControllerRef", runnerStart) !== -1
      ? appSource.indexOf("  useEffect(() => () => {\r\n    renderOpControllerRef", runnerStart)
      : appSource.indexOf("  useEffect(() => () => {\n    renderOpControllerRef", runnerStart);
  assert.ok(runnerStart > 0 && runnerEnd > runnerStart, "marker runner block must exist in App.tsx");

  const markerCode = appSource.slice(runnerStart, runnerEnd);

  let resolveFetch!: (val: any) => void;
  let fetchCalls: any[] = [];
  let savedHistoryCount = 0;

  const initialAnnotations: VisualAnnotation[] = [
    {
      id: "p1",
      kind: "point",
      x: 0.4,
      y: 0.4,
      intent: "change",
      text: "Trocar expressão",
      referenceImage: { id: "mref1", url: "/api/project-documents/p1/assets/face.png", name: "face.png" },
    },
  ];
  const initialGeneralRefs: VisualReferenceImage[] = [
    { id: "gref1", url: "/api/project-documents/p1/assets/mood.png", name: "mood.png" },
  ];

  const initialScene: any = {
    id: "scene-1",
    sceneNumber: "01",
    text: "Narração",
    description: "Desc",
    prompt: "Original scene prompt",
    generatedImageUrl: "/api/project-documents/p1/assets/base.png",
    imageVersions: [
      {
        id: "v1",
        url: "/api/project-documents/p1/assets/base.png",
        letter: "A",
        prompt: "Original scene prompt",
        timestamp: "10:00",
        chatHistory: [],
      },
    ],
    chatHistory: [],
    visualMarkerDraft: {
      baseImage: { url: "/api/project-documents/p1/assets/base.png" },
      annotations: initialAnnotations,
      preserveRest: false,
      generalPrompt: "Iluminação dourada",
      generalReferences: initialGeneralRefs,
      updatedAt: "2026-12-09T12:00:00.000Z",
    },
  };

  const state: any = {
    React: { useRef: (v: any) => ({ current: v }) },
    useState: (init: any) => {
      let val = init;
      return [val, (next: any) => { val = typeof next === "function" ? next(val) : next; }];
    },
    scenes: [structuredClone(initialScene)],
    connectionGroups: [],
    projectFolder: "p1",
    persistence: { currentLocation: () => ({ id: "p1" }) },
    customApiKey: "",
    openAiKey: "",
    openAiModel: "gpt-4o-mini",
    openAiDalleModel: "gpt-image-2",
    useOpenAiForPrompts: false,
    stylePreference: "auto",
    library: { state: { entries: [] } },
    prepareSceneAssets: async (text: string, refs: any[] = []) => ({ generationGuidelines: text, assetRefs: refs }),
    getCachedImage: async () => null,
    requestAssetRefs: async (refs: any[] = []) => structuredClone(refs),
    resolveGroupInheritedAssetRefs,
    sanitizeAssetRefsForHistory,
    structuredClone,
    appendAssetContinuity: (prompt: string) => prompt,
    unresolvedMentions: () => [],
    activeStudioSceneIdRef: { current: "scene-1" as string | null },
    attemptFromCandidate,
    collectStudioVersions,
    changeStudioBackground,
    beginContinueEditingOnCandidate,
    createQueueOperationController,
    createCleanMarkerDraft,
    dismissStudioDraftWithoutApproval,
    markAttemptApprovedInDraft,
    upsertUnappliedAttempt,
    buildUnifiedReferenceManifest,
    buildVisualDirectionPrompt,
    isSameImage,
    setScenes(fn: any) {
      state.scenes = typeof fn === "function" ? fn(state.scenes) : fn;
    },
    handleUpdateScene(id: string, fields: any, _autosave?: boolean, _meta?: any) {
      if (typeof fields === "function") fields = fields(state.scenes.find((s: any) => s.id === id));
      if (fields.generatedImageUrl) savedHistoryCount++;
      state.scenes = state.scenes.map((s: any) => (s.id === id ? { ...s, ...fields } : s));
    },
    triggerAutosave() {},
    setNotification() {},
    setError(err: string) {
      throw new Error("Unexpected setError: " + err);
    },
    window: { dispatchEvent() {} },
    CustomEvent: class {
      constructor(public type: string, public opts: any) {}
    },
    safeParseResponse: async (res: any) => res.json(),
    setTimeout: (fn: any) => fn(),
    console: { warn() {}, error() {} },
    fetch: (url: string, opts: any) => {
      fetchCalls.push({ url, body: JSON.parse(opts.body) });
      if (url.includes("generate-image")) {
        return new Promise((resolve) => {
          resolveFetch = resolve;
        });
      }
      return Promise.resolve({
        ok: true,
        json: async () => ({ success: true, url: "/api/project-documents/p1/assets/candidate-1.png" }),
      });
    },
  };

  const api = vm.runInNewContext(
    transformSync(
      `(() => {
        ${markerCode}
        return {
          handleRunVisualMarkerGeneration,
          handleApplyMarkerCandidate,
          handleContinueEditingMarkerCandidate,
          handleDismissStudioDraft,
          cancelAllMarkerOps,
        };
      })()`,
      { loader: "ts" }
    ).code,
    state
  );

  // 1. Start generation with base + map + general ref + per-marker ref
  const runPromise = api.handleRunVisualMarkerGeneration("scene-1", {
    baseImageUrl: "/api/project-documents/p1/assets/base.png",
    annotatedMapDataUrl: "data:image/png;base64,MAPDATA",
    prompt: "Edite a IMAGEM ORIGINAL...",
    generalPrompt: "Iluminação dourada",
    generalReferences: initialGeneralRefs,
    model: "nano_banana",
    promptModel: "direct",
    annotations: initialAnnotations,
    preserveRest: false,
  });

  // Wait one microtask for async idb checks to dispatch fetch
  await new Promise((r) => setImmediate(r));

  // Verify 4 strictly distinguished referenceImages: base, annotation_map, general_reference, annotation_reference (#1)
  assert.equal(fetchCalls.length, 1);
  const sentRefs = fetchCalls[0].body.referenceImages;
  assert.equal(sentRefs.length, 4);
  assert.equal(sentRefs[0].role, "base");
  assert.equal(sentRefs[1].role, "annotation_map");
  assert.equal(sentRefs[2].role, "general_reference");
  assert.equal(sentRefs[3].role, "annotation_reference");
  assert.equal(sentRefs[3].markerNumber, 1);

  // 2. While generation is in-flight, user CLEARS ALL ANNOTATIONS (`[]`) in the draft!
  state.scenes[0].visualMarkerDraft.annotations = [];

  // Resolve in-flight response
  resolveFetch({
    ok: true,
    json: async () => ({
      imageUrl: "data:image/png;base64,CANDIDATE_BYTES",
      metadata: { engineName: "gemini-2.5-flash-image" },
    }),
  });
  await runPromise;

  const afterGen = state.scenes[0];
  // Active image MUST NOT have been auto-replaced!
  assert.equal(afterGen.generatedImageUrl, "/api/project-documents/p1/assets/base.png");
  // Cleared annotations (`[]`) MUST STAY EMPTY (NEVER repopulated with old payload.annotations!)
  assert.deepEqual(
    afterGen.visualMarkerDraft.annotations,
    [],
    "cleared annotations must stay empty after in-flight generation finishes"
  );
  // Old annotations, preserveRest=false, generalPrompt, and generalReferences are safely archived in candidate & history!
  assert.equal(afterGen.visualMarkerDraft.candidate.url, "/api/project-documents/p1/assets/candidate-1.png");
  assert.equal(afterGen.visualMarkerDraft.candidate.preserveRest, false);
  assert.equal(afterGen.visualMarkerDraft.candidate.annotationsSnapshot.length, 1);
  assert.equal(afterGen.chatHistory.length, 1);
  assert.equal(afterGen.chatHistory[0].preserveRestUsed, false);
  assert.equal(afterGen.chatHistory[0].generalPromptUsed, "Iluminação dourada");
  assert.equal(afterGen.chatHistory[0].generalReferencesUsed.length, 1);

  // 3. Continue editing candidate WITHOUT applying -> Esc restores original base + markers while keeping attempt recoverable!
  state.scenes[0].visualMarkerDraft.annotations = structuredClone(initialAnnotations);
  api.handleContinueEditingMarkerCandidate("scene-1");
  assert.equal(state.scenes[0].generatedImageUrl, "/api/project-documents/p1/assets/base.png", "continuing on candidate must NOT change approved card image");
  assert.equal(state.scenes[0].visualMarkerDraft.baseImage.url, "/api/project-documents/p1/assets/candidate-1.png");
  assert.ok(state.scenes[0].visualMarkerDraft.originCheckpoint, "originCheckpoint must save original base & markers");
  assert.equal(state.scenes[0].visualMarkerDraft.originCheckpoint.baseImage.url, "/api/project-documents/p1/assets/base.png");
  assert.equal(state.scenes[0].visualMarkerDraft.originCheckpoint.annotations.length, 1);

  // Add experimental marker on top of candidate, then press Esc (dismiss without approving)
  state.scenes[0].visualMarkerDraft.annotations = [
    { id: "exp-1", kind: "point", x: 0.2, y: 0.2, intent: "change", text: "Ajuste experimental" },
  ];
  api.handleDismissStudioDraft("scene-1", state.scenes[0].visualMarkerDraft);
  state.activeStudioSceneIdRef.current = null;

  // Closing returns to the active card image while keeping pending markers from the working image.
  assert.equal(state.scenes[0].generatedImageUrl, "/api/project-documents/p1/assets/base.png");
  assert.equal(state.scenes[0].visualMarkerDraft.baseImage.url, "/api/project-documents/p1/assets/base.png");
  assert.equal(state.scenes[0].visualMarkerDraft.annotations.length, 1);
  assert.equal(state.scenes[0].visualMarkerDraft.annotations[0].id, "exp-1");
  assert.equal(state.scenes[0].visualMarkerDraft.candidate, undefined);
  assert.equal(state.scenes[0].visualMarkerDraft.unappliedAttempts.length, 1);
  assert.equal(state.scenes[0].visualMarkerDraft.unappliedAttempts[0].followUpDraft.annotations[0].id, "exp-1");

  // 4. Closing the Studio while it is working now applies the arriving image to its card.
  let saveCounter = 0;
  const origFetch = state.fetch;
  state.fetch = (url: string, opts: any) => {
    if (url.includes("save-image")) {
      saveCounter++;
      return Promise.resolve({
        ok: true,
        json: async () => ({ success: true, url: `/api/project-documents/p1/assets/candidate-late-${saveCounter}.png` }),
      });
    }
    return origFetch(url, opts);
  };
  state.activeStudioSceneIdRef.current = "scene-1";
  const lateRun = api.handleRunVisualMarkerGeneration("scene-1", {
    baseImageUrl: "/api/project-documents/p1/assets/candidate-1.png",
    prompt: "Rodada iniciada antes do Esc",
    generalPrompt: "Rodada iniciada antes do Esc",
    generalReferences: [],
    model: "nano_banana",
    promptModel: "direct",
    annotations: [],
    preserveRest: true,
  });
  await new Promise((r) => setImmediate(r));
  state.activeStudioSceneIdRef.current = "another-scene";
  state.scenes[0].text = "Narração editada enquanto a imagem era gerada";
  state.scenes[0].prompt = "Prompt editado enquanto a imagem era gerada";
  state.scenes[0].isPromptModified = true;
  state.scenes[0].imageVersions.push({ id: "manual", url: "/manual-image.png", letter: "C" });
  resolveFetch({ ok: true, json: async () => ({ imageUrl: "data:image/png;base64,LATE_AFTER_ESC" }) });
  await lateRun;
  assert.equal(state.scenes[0].generatedImageUrl, "/api/project-documents/p1/assets/candidate-late-1.png", "result after closing must become the active image");
  assert.equal(state.scenes[0].visualMarkerDraft.baseImage.url, "/api/project-documents/p1/assets/candidate-late-1.png");
  assert.equal(state.scenes[0].visualMarkerDraft.unappliedAttempts.length, 1, "already applied result must not remain pending");
  assert.equal(state.scenes[0].text, "Narração editada enquanto a imagem era gerada");
  assert.equal(state.scenes[0].prompt, "Prompt editado enquanto a imagem era gerada");
  assert.equal(state.scenes[0].isPromptModified, true);
  assert.ok(state.scenes[0].imageVersions.some((v: any) => v.id === "manual"), "concurrent image history changes must survive");
  assert.equal(savedHistoryCount, 1);

  // 5. Explicit Apply ("Usar na Cena") from unappliedAttempts approves image and removes it from unappliedAttempts
  api.handleApplyMarkerCandidate("scene-1", state.scenes[0].visualMarkerDraft.unappliedAttempts[0]);
  assert.equal(state.scenes[0].generatedImageUrl, "/api/project-documents/p1/assets/candidate-1.png");
  assert.equal(savedHistoryCount, 2);
  assert.equal(state.scenes[0].visualMarkerDraft.unappliedAttempts.length, 0);

  // 6. Project switch cancels in-flight generation cleanly so late response cannot pollute new project
  const secondRun = api.handleRunVisualMarkerGeneration("scene-1", {
    baseImageUrl: "/api/project-documents/p1/assets/candidate-late-1.png",
    prompt: "Segunda rodada",
    generalPrompt: "Segunda rodada",
    generalReferences: [],
    model: "nano_banana",
    promptModel: "direct",
    annotations: [],
    preserveRest: true,
  });
  await new Promise((r) => setImmediate(r));
  api.cancelAllMarkerOps();
  resolveFetch({ ok: true, json: async () => ({ imageUrl: "data:image/png;base64,LATE" }) });
  await secondRun;
  assert.equal(state.scenes[0].visualMarkerDraft.candidate, undefined, "cancelled project-switch op must be ignored");
  assert.equal(savedHistoryCount, 2, "cancelled jobs must not auto-apply");
});

test("studio refinements: Ctrl+Enter shortcut, editable-text paste/space guard, and Esc checkpoint + unapplied attempt recovery", () => {
  // 1. Ctrl+Enter generates; bare Enter inserts newline; held Ctrl+Enter repeat is ignored
  assert.equal(shouldTriggerStudioGenerateShortcut({ key: "Enter", ctrlKey: true, repeat: false }), true);
  assert.equal(shouldTriggerStudioGenerateShortcut({ key: "Enter", metaKey: true, repeat: false }), true);
  assert.equal(shouldTriggerStudioGenerateShortcut({ key: "Enter", ctrlKey: false, metaKey: false }), false);
  assert.equal(shouldTriggerStudioGenerateShortcut({ key: "Enter", ctrlKey: true, repeat: true }), false);

  // 2. Editable text element detection protects text paste & Space typing
  assert.equal(isEditableTextElement({ tagName: "TEXTAREA" }), true);
  assert.equal(isEditableTextElement({ tagName: "INPUT", type: "text" }), true);
  assert.equal(isEditableTextElement({ tagName: "DIV", isContentEditable: true }), true);
  assert.equal(isEditableTextElement({ tagName: "DIV", isContentEditable: false }), false);
  assert.equal(isEditableTextElement({ tagName: "BUTTON" }), false);

  // 3. Full Esc + recovery state machine
  const originalDraft: VisualMarkerDraft = {
    baseImage: { url: "/img/approved.png", naturalWidth: 1600, naturalHeight: 900 },
    annotations: [{ id: "m1", kind: "point", x: 0.5, y: 0.5, intent: "change", text: "Alterar roupa" }],
    preserveRest: true,
    generalPrompt: "Luz suave",
    generalReferences: [{ id: "gr1", url: "/img/ref-general.png", name: "ref.png" }],
    candidate: {
      id: "att-1",
      url: "/img/attempt-1.png",
      model: "nano_banana",
      timestamp: "14:00",
      annotationsSnapshot: [{ id: "m1", kind: "point", x: 0.5, y: 0.5, intent: "change", text: "Alterar roupa" }],
      preserveRest: true,
      generalPrompt: "Luz suave",
      generalReferencesSnapshot: [{ id: "gr1", url: "/img/ref-general.png", name: "ref.png" }],
    },
    updatedAt: "2026-12-09T14:00:00.000Z",
  };

  const continued = beginContinueEditingOnCandidate(originalDraft);
  assert.equal(continued.baseImage.url, "/img/attempt-1.png");
  assert.equal(continued.annotations.length, 0);
  assert.equal(continued.originCheckpoint?.baseImage.url, "/img/approved.png");
  assert.equal(continued.originCheckpoint?.annotations.length, 1);
  assert.equal(continued.unappliedAttempts?.length, 1);

  // Add experimental edit on attempt-1 and dismiss with Esc
  const withExp: VisualMarkerDraft = {
    ...continued,
    annotations: [{ id: "m2", kind: "point", x: 0.3, y: 0.3, intent: "preserve", text: "Manter olhar" }],
  };
  const afterEsc = dismissStudioDraftWithoutApproval(withExp);
  assert.equal(afterEsc.baseImage.url, "/img/approved.png");
  assert.equal(afterEsc.annotations[0].id, "m1");
  assert.equal(afterEsc.candidate, undefined);
  assert.equal(afterEsc.originCheckpoint, undefined);
  assert.equal(afterEsc.unappliedAttempts?.length, 1);
  assert.equal(afterEsc.unappliedAttempts?.[0].followUpDraft?.annotations[0].id, "m2");

  // Recover attempt-1 to continue -> restores experimental followUpDraft AND saves fresh originCheckpoint!
  const recoveredContinue = recoverUnappliedAttempt(afterEsc, "att-1", "continue");
  assert.equal(recoveredContinue.baseImage.url, "/img/attempt-1.png");
  assert.equal(recoveredContinue.annotations[0].id, "m2");
  assert.equal(recoveredContinue.originCheckpoint?.baseImage.url, "/img/approved.png");

  // Recover attempt-1 to reedit original prompt/refs -> restores original annotations & generalReferences!
  const recoveredReedit = recoverUnappliedAttempt(afterEsc, "att-1", "reedit");
  assert.equal(recoveredReedit.baseImage.url, "/img/approved.png");
  assert.equal(recoveredReedit.annotations[0].text, "Alterar roupa");
  assert.equal(recoveredReedit.generalReferences?.[0].url, "/img/ref-general.png");

  // Approving attempt-1 removes it from unappliedAttempts and clears originCheckpoint
  const approved = markAttemptApprovedInDraft(recoveredContinue, "/img/attempt-1.png");
  assert.equal(approved?.unappliedAttempts?.length, 0);
  assert.equal(approved?.originCheckpoint, undefined);
});
