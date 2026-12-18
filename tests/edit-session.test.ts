import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { transformSync } from "esbuild";
import { mergeAssetBindings } from "../src/lib/sceneAssets";
import { cloneConnectionGroupIds, mergeConnectionGroupIds } from "../src/lib/sceneConnections";
import {
  buildManualEditPatch,
  reconcileManualEditSession,
  resolveEditSessionConflicts,
  computeSplitNarrationParts,
  resolveSplitDraftFields,
  resolveMergeDraftFields,
  hasOpenTopModal,
  isTargetInsideEditControl,
  shouldCommitOnOutsidePointerDown,
  shouldCancelEditOnEscape,
} from "../src/lib/editSessionUtils";

test("editSessionUtils: 3-way reconciliation preserves background AI updates and detects same-field conflicts", () => {
  const baseline = { text: "Original", description: "Desc original", prompt: "Prompt original" };
  const liveSceneWithAiUpdate = {
    text: "Original",
    description: "Nova descrição gerada pela IA",
    prompt: "Fresh AI generated prompt 16:9",
    disablePromptStatus: false,
  };

  // Scenario: User edited ONLY narration while AI updated description and prompt
  const res1 = reconcileManualEditSession(baseline, liveSceneWithAiUpdate, {
    text: "Narração editada pelo usuário",
    description: "Desc original", // stale draft untouched by user
    prompt: "Prompt original",    // stale draft untouched by user
  });
  assert.deepEqual(res1.patch, { text: "Narração editada pelo usuário" });
  assert.deepEqual(res1.conflicts, []);
  assert.deepEqual(res1.preservedExternalFields, ["description", "prompt"]);

  // Scenario: User AND AI both modified `prompt`, while user also modified `text`
  const res2 = reconcileManualEditSession(baseline, liveSceneWithAiUpdate, {
    text: "Narração editada",
    description: "Desc original",
    prompt: "Prompt editado manualmente",
  });
  assert.deepEqual(res2.patch, { text: "Narração editada" });
  assert.equal(res2.conflicts.length, 1);
  assert.equal(res2.conflicts[0].field, "prompt");
  assert.equal(res2.conflicts[0].userValue, "Prompt editado manualmente");
  assert.equal(res2.conflicts[0].incomingValue, "Fresh AI generated prompt 16:9");

  // Resolve conflict: keep incoming AI
  assert.deepEqual(
    resolveEditSessionConflicts(res2.patch, res2.conflicts, { prompt: "incoming" }, liveSceneWithAiUpdate),
    { text: "Narração editada" }
  );
  // Resolve conflict: keep user
  assert.deepEqual(
    resolveEditSessionConflicts(res2.patch, res2.conflicts, { prompt: "user" }, liveSceneWithAiUpdate),
    { text: "Narração editada", prompt: "Prompt editado manualmente" }
  );
  // Resolve conflict: combine both (preserving both texts)
  const combined = resolveEditSessionConflicts(res2.patch, res2.conflicts, { prompt: "combine" }, liveSceneWithAiUpdate);
  assert.equal(combined?.text, "Narração editada");
  assert.match(combined?.prompt || "", /Prompt editado manualmente/);
  assert.match(combined?.prompt || "", /Fresh AI generated prompt 16:9/);

  // No-op returns null (0 Undo)
  assert.equal(
    buildManualEditPatch(
      { text: "Original", description: "Desc original", prompt: "Prompt original", disablePromptStatus: false },
      baseline
    ),
    null
  );

  // Split at exact cursor & preserve drafts
  assert.deepEqual(
    computeSplitNarrationParts("Primeira frase. Segunda frase.", 15),
    { part1: "Primeira frase.", part2: "Segunda frase." }
  );
  assert.deepEqual(
    resolveSplitDraftFields({ description: "Antiga", prompt: "Old" }, { description: "Nova", prompt: "New" }),
    { description: "Nova", prompt: "New" }
  );
  const merged = resolveMergeDraftFields(
    { text: "Antigo A", description: "Desc A", prompt: "Prompt A" },
    { text: "Texto B", description: "Desc B", prompt: "Prompt B" },
    { text: "Rascunho A", description: "Desc Rascunho", prompt: "Prompt Rascunho" }
  );
  assert.equal(merged.mergedText, "Rascunho A Texto B");
  assert.match(merged.mergedDescription, /Desc Rascunho/);
  assert.equal(merged.mergedPrompt, "Prompt Rascunho");
});

/**
 * Interactive DOM & React hook harness executing the REAL StoryboardCard edit session code
 * wired directly to the REAL App.tsx handleUpdateScene / handleSplitScene / handleMergeScene.
 */
function createEditSessionHarness(initialScenes: any[]) {
  const cardSource = fs.readFileSync(path.resolve("src", "components", "StoryboardCard.tsx"), "utf8");
  const appSource = fs.readFileSync(path.resolve("src", "App.tsx"), "utf8");

  const appHelpers = appSource
    .slice(appSource.indexOf("export const getCanonicalImageKey"), appSource.indexOf("export default function App"))
    .replace(/^export /gm, "");
  const getNextSceneNumberCode = appSource.slice(
    appSource.indexOf("  const getNextSceneNumber ="),
    appSource.indexOf("  // Split scene at index")
  );
  const handleUpdateCode = appSource.slice(
    appSource.indexOf("  const handleUpdateScene ="),
    appSource.indexOf("  const handleSelectSceneImage =")
  );
  const handleSplitAndMergeCode = appSource.slice(
    appSource.indexOf("  // Split scene at index"),
    appSource.indexOf("  // Delete scene")
  );

  const appState: any = {
    structuredClone, mergeAssetBindings, cloneConnectionGroupIds, mergeConnectionGroupIds, connectionGroups: [],
    scenes: structuredClone(initialScenes),
    history: [] as any[],
    redo: [] as any[],
    saves: 0,
    archive: [] as any[],
    updateCalls: [] as Array<{ id: string; fields: any }>,
    focusedSceneId: initialScenes[0]?.id ?? null,
    activeStudioSceneIdRef: { current: null },
    getLetterFromIndex: (i: number) => String.fromCharCode(65 + i),
    addFloatingNotification() {},
    setNotification() {},
    setFocusedSceneId(id: string) {
      appState.focusedSceneId = id;
    },
    setTimeout: (fn: any) => fn(),
    resolveSplitDraftFields,
    resolveMergeDraftFields,
  };
  appState.pushToHistory = () => {
    appState.history.push(structuredClone(appState.scenes));
    appState.redo = [];
  };
  appState.undo = () => {
    const prev = appState.history.pop();
    if (prev) appState.scenes = prev;
  };
  appState.setScenes = (next: any) => {
    appState.scenes = typeof next === "function" ? next(appState.scenes) : next;
  };
  appState.setSessionImageArchive = (fn: any) => {
    appState.archive = fn(appState.archive);
  };
  appState.triggerAutosave = () => {
    appState.saves++;
  };

  const appCtx = vm.createContext(appState);
  vm.runInContext(
    transformSync(
      appHelpers +
        "\n" +
        getNextSceneNumberCode +
        "\n" +
        handleUpdateCode +
        "\n" +
        handleSplitAndMergeCode +
        "\nglobalThis.handleUpdateScene = handleUpdateScene; globalThis.handleSplitScene = handleSplitScene; globalThis.handleMergeScene = handleMergeScene;",
      { loader: "ts" }
    ).code,
    appCtx
  );

  const studioEscapeSlice = cardSource.slice(
    cardSource.indexOf("  // Scroll locking mechanism when the Studio is open"),
    cardSource.indexOf("  const [selectedModel, setSelectedModel]")
  );
  const zoomEscapeSlice = cardSource.slice(
    cardSource.indexOf("  useEffect(() => {\r\n    if (zoomedImageUrl)") !== -1
      ? cardSource.indexOf("  useEffect(() => {\r\n    if (zoomedImageUrl)")
      : cardSource.indexOf("  useEffect(() => {\n    if (zoomedImageUrl)"),
    cardSource.indexOf("  // Drag and Drop \"droplet\"")
  );
  const editHandlersSlice = cardSource.slice(
    cardSource.indexOf("  const handleOpenManualEdit ="),
    cardSource.indexOf("  // Determine what style cue to display visually")
  );

  type Listener = { fn: (e: any) => void; capture: boolean };
  const docListeners: Record<string, Listener[]> = {};
  const winListeners: Record<string, Listener[]> = {};

  const addListener = (map: Record<string, Listener[]>, type: string, fn: any, capture = false) => {
    (map[type] ||= []).push({ fn, capture: Boolean(capture) });
  };
  const removeListener = (map: Record<string, Listener[]>, type: string, fn: any, capture = false) => {
    map[type] = (map[type] || []).filter((l) => !(l.fn === fn && l.capture === Boolean(capture)));
  };

  const dispatch = (map: Record<string, Listener[]>, type: string, rawEvent: any) => {
    const event = {
      defaultPrevented: false,
      stoppedImmediate: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {},
      stopImmediatePropagation() {
        this.stoppedImmediate = true;
      },
      ...rawEvent,
    };
    const all = [...(map[type] || [])];
    const ordered = [...all.filter((l) => l.capture), ...all.filter((l) => !l.capture)];
    for (const l of ordered) {
      l.fn(event);
      if (event.stoppedImmediate) break;
    }
    return event;
  };

  const makeKeepNode = (id: string, extra: Record<string, any> = {}): any => ({
    id,
    dataset: { editSessionKeep: "true" },
    closest(sel: string) {
      return sel.includes("data-edit-session-keep") ? this : null;
    },
    ...extra,
  });

  const makePlainNode = (id: string): any => ({
    id,
    dataset: {},
    closest(_sel?: string) {
      return null;
    },
  });

  const cancelBtn = makeKeepNode("cancel-btn");
  const concludeBtn = makeKeepNode("conclude-btn");
  const splitBtn = makeKeepNode("split-btn");
  const mergeBtn = makeKeepNode("merge-btn");
  const narrationNode = makeKeepNode("narration-textarea", {
    selectionStart: 0,
    focused: false,
    focus() {
      this.focused = true;
    },
  });
  const descriptionNode = makeKeepNode("description-textarea");
  const promptNode = makeKeepNode("prompt-textarea");
  // Non-control spaces INSIDE editSessionRef (label, empty gap/margin between textareas) — MUST count as clicking outside!
  const emptyGapInsideCard = makePlainNode("empty-gap-inside-session");
  const labelInsideCard = makePlainNode("label-narration");
  const outsideNode = makePlainNode("outside-card-area");
  const guidelinesNode = makePlainNode("guidelines-textarea");

  const nodesInsideWrapper = new Set<any>([
    cancelBtn,
    concludeBtn,
    splitBtn,
    mergeBtn,
    narrationNode,
    descriptionNode,
    promptNode,
    emptyGapInsideCard,
    labelInsideCard,
  ]);

  let domHasDialog = false;
  let cleanups: Array<() => void> = [];

  const cardState: any = {
    index: 0,
    isManualEditing: false,
    isStudioOpen: false,
    studioClosedCount: 0,
    zoomedImageUrl: null as string | null,
    localText: appState.scenes[0].text,
    localDescription: appState.scenes[0].description,
    localPrompt: appState.scenes[0].prompt,
    localGuidelines: appState.scenes[0].generationGuidelines || "",
    localSceneStyle: appState.scenes[0].sceneStylePreference || "auto",
    localAiModel: appState.scenes[0].promptAiModel || "gemini-3.5-flash",
    localTargetTool: appState.scenes[0].promptTargetTool || "Nano Banana",
    isManualEditingRef: { current: false },
    editBaselineRef: { current: { text: appState.scenes[0].text, description: appState.scenes[0].description, prompt: appState.scenes[0].prompt } },
    editConflicts: [] as any[],
    editConflictChoices: {} as any,
    localTextRef: { current: appState.scenes[0].text },
    localDescriptionRef: { current: appState.scenes[0].description },
    localPromptRef: { current: appState.scenes[0].prompt },
    lastNarrationCursorRef: { current: null as number | null },
    narrationRef: { current: narrationNode },
    editSessionRef: { current: { contains: (node: any) => nodesInsideWrapper.has(node) } },
    studioFlushRef: { current: () => undefined },
    onDismissStudioDraft() {},
    setIsManualEditing(v: boolean) {
      cardState.isManualEditing = v;
    },
    setEditConflicts(v: any[]) {
      cardState.editConflicts = v;
    },
    setEditConflictChoices(v: any) {
      cardState.editConflictChoices = typeof v === "function" ? v(cardState.editConflictChoices) : v;
    },
    setLocalText(v: string) {
      cardState.localText = v;
    },
    setLocalDescription(v: string) {
      cardState.localDescription = v;
    },
    setLocalPrompt(v: string) {
      cardState.localPrompt = v;
    },
    setZoomedImageUrl(v: string | null) {
      cardState.zoomedImageUrl = v;
    },
    onCloseStudio() {
      cardState.studioClosedCount++;
      cardState.isStudioOpen = false;
    },
    onUpdate(id: string, fields: any) {
      appState.updateCalls.push({ id, fields });
      appCtx.handleUpdateScene(id, fields);
    },
    onSplit(idx: number, p1: string, p2: string, draftEdits?: any) {
      appCtx.handleSplitScene(idx, p1, p2, draftEdits);
    },
    onMerge(idx: number, draftEdits?: any) {
      appCtx.handleMergeScene(idx, draftEdits);
    },
    reconcileManualEditSession,
    resolveEditSessionConflicts,
    computeSplitNarrationParts,
    hasOpenTopModal,
    isTargetInsideEditControl,
    shouldCommitOnOutsidePointerDown,
    shouldCancelEditOnEscape,
    setTimeout: (fn: any) => fn(),
    document: {
      body: { style: { overflow: "" } },
      addEventListener: (t: string, fn: any, c?: boolean) => addListener(docListeners, t, fn, c),
      removeEventListener: (t: string, fn: any, c?: boolean) => removeListener(docListeners, t, fn, c),
      querySelector: (sel: string) => (domHasDialog && sel.includes("dialog") ? { role: "dialog" } : null),
    },
    window: {
      addEventListener: (t: string, fn: any, c?: boolean) => addListener(winListeners, t, fn, c),
      removeEventListener: (t: string, fn: any, c?: boolean) => removeListener(winListeners, t, fn, c),
    },
  };

  const registerEffect = (fn: () => any) => {
    const cleanup = fn();
    if (typeof cleanup === "function") cleanups.push(cleanup);
  };
  cardState.useEffect = registerEffect;
  cardState.React = { useEffect: registerEffect };

  const compiledCard = transformSync(
    `(() => {
      ${studioEscapeSlice}
      ${zoomEscapeSlice}
      ${editHandlersSlice}
      return {
        handleOpenManualEdit,
        handleSaveManualEdit,
        handleApplyConflictResolution,
        handleCancelManualEdit,
        handleSplitClick,
        handleMergeClick
      };
    })()`,
    { loader: "ts" }
  ).code;

  let api: any;
  const rerender = () => {
    cleanups.forEach((fn) => fn());
    cleanups = [];
    cardState.scene = appState.scenes[0];
    api = vm.runInNewContext(compiledCard, cardState);
  };

  rerender();

  return {
    appState,
    cardState,
    nodes: {
      cancelBtn,
      concludeBtn,
      splitBtn,
      mergeBtn,
      narrationNode,
      descriptionNode,
      promptNode,
      emptyGapInsideCard,
      labelInsideCard,
      outsideNode,
      guidelinesNode,
    },
    setDomDialog(open: boolean) {
      domHasDialog = open;
    },
    rerender,
    openEdit() {
      api.handleOpenManualEdit();
      rerender();
    },
    typeNarration(text: string, cursor?: number) {
      cardState.localTextRef.current = text;
      cardState.localText = text;
      if (cursor !== undefined) {
        narrationNode.selectionStart = cursor;
        cardState.lastNarrationCursorRef.current = cursor;
      }
    },
    typeDescription(desc: string) {
      cardState.localDescriptionRef.current = desc;
      cardState.localDescription = desc;
    },
    typePrompt(prompt: string) {
      cardState.localPromptRef.current = prompt;
      cardState.localPrompt = prompt;
    },
    simulateBackgroundAiUpdate(fields: Partial<{ text: string; description: string; prompt: string }>) {
      appState.scenes[0] = { ...appState.scenes[0], ...fields };
      rerender();
    },
    resolveConflict(choices: Record<string, string>) {
      cardState.editConflictChoices = { ...cardState.editConflictChoices, ...choices };
      rerender();
      api.handleApplyConflictResolution();
      rerender();
    },
    clickCancel() {
      dispatch(docListeners, "pointerdown", { target: cancelBtn });
      api.handleCancelManualEdit();
      rerender();
    },
    clickOutside(target: any = outsideNode) {
      dispatch(docListeners, "pointerdown", { target });
      rerender();
    },
    clickSplit() {
      dispatch(docListeners, "pointerdown", { target: splitBtn });
      const wasStillEditingBeforeAction = cardState.isManualEditing;
      api.handleSplitClick();
      rerender();
      return { wasStillEditingBeforeAction };
    },
    clickMerge() {
      dispatch(docListeners, "pointerdown", { target: mergeBtn });
      const wasStillEditingBeforeAction = cardState.isManualEditing;
      api.handleMergeClick();
      rerender();
      return { wasStillEditingBeforeAction };
    },
    pressEscape() {
      const ev = dispatch(winListeners, "keydown", { key: "Escape" });
      rerender();
      return ev;
    },
  };
}

test("interaction: clicking ANY non-textarea space (even empty gap/label inside card) commits once; switching between textareas stays open", () => {
  const h = createEditSessionHarness([
    { id: "s1", sceneNumber: "01", text: "Narração inicial", description: "Desc inicial", prompt: "Prompt inicial" },
  ]);

  h.openEdit();
  h.typeNarration("Narração alterada");
  // Clicking directly on another editable textarea stays open
  h.clickOutside(h.nodes.descriptionNode);
  assert.equal(h.cardState.isManualEditing, true);
  assert.equal(h.appState.updateCalls.length, 0);

  // Clicking on empty gap/label INSIDE the card commits & closes immediately!
  h.clickOutside(h.nodes.emptyGapInsideCard);
  assert.equal(h.cardState.isManualEditing, false);
  assert.equal(h.appState.updateCalls.length, 1);
  assert.deepEqual(h.appState.updateCalls[0].fields, { text: "Narração alterada" });
  assert.equal(h.appState.history.length, 1);

  // Opening and clicking on a label with no changes commits 0 Undo
  h.openEdit();
  h.clickOutside(h.nodes.labelInsideCard);
  assert.equal(h.cardState.isManualEditing, false);
  assert.equal(h.appState.updateCalls.length, 1);
  assert.equal(h.appState.history.length, 1);
});

test("interaction: background AI update during narration edit is NEVER overwritten; same-field conflict preserves both texts for resolution", () => {
  const h = createEditSessionHarness([
    { id: "s1", sceneNumber: "01", text: "Narração inicial", description: "Desc antiga", prompt: "Old prompt" },
  ]);

  // 1. User opens Editar and edits ONLY narration
  h.openEdit();
  h.typeNarration("Narração revisada");

  // 2. Background AI prompt generation updates description & prompt while user is still editing
  h.simulateBackgroundAiUpdate({
    description: "Descrição nova da IA",
    prompt: "Brand new AI prompt 16:9",
  });

  // 3. User clicks outside -> commits ONLY narration, preserving AI's description & prompt!
  h.clickOutside();
  assert.equal(h.cardState.isManualEditing, false);
  assert.equal(h.appState.updateCalls.length, 1);
  assert.deepEqual(h.appState.updateCalls[0].fields, { text: "Narração revisada" });
  assert.equal(h.appState.scenes[0].description, "Descrição nova da IA");
  assert.equal(h.appState.scenes[0].prompt, "Brand new AI prompt 16:9");

  // 4. Now BOTH user and background AI edit the SAME field (`prompt`) -> conflict panel preserves BOTH texts
  h.openEdit();
  h.typePrompt("Prompt manual do diretor");
  h.simulateBackgroundAiUpdate({ prompt: "Prompt gerado pela IA concorrente" });
  h.clickOutside();

  assert.equal(h.cardState.isManualEditing, true, "must stay open to resolve conflict instead of overwriting silently");
  assert.equal(h.cardState.editConflicts.length, 1);
  assert.equal(h.cardState.editConflicts[0].field, "prompt");
  assert.equal(h.cardState.editConflicts[0].userValue, "Prompt manual do diretor");
  assert.equal(h.cardState.editConflicts[0].incomingValue, "Prompt gerado pela IA concorrente");

  // Choose "combine" to keep both texts
  h.resolveConflict({ prompt: "combine" });
  assert.equal(h.cardState.isManualEditing, false);
  assert.match(h.appState.scenes[0].prompt, /Prompt manual do diretor/);
  assert.match(h.appState.scenes[0].prompt, /Prompt gerado pela IA concorrente/);
});

test("interaction: clicking Cancel never saves before cancelling and preserves independent guidelines/style/models", () => {
  const h = createEditSessionHarness([
    {
      id: "s1",
      sceneNumber: "01",
      text: "Texto original",
      description: "Desc original",
      prompt: "Prompt original",
      generationGuidelines: "Instrução individual",
      sceneStylePreference: "urban_realism",
      promptAiModel: "gpt-4o",
      promptTargetTool: "Flux.2",
    },
  ]);

  h.cardState.localGuidelines = "Instrução individual editada";
  h.cardState.localSceneStyle = "caravaggio";
  h.cardState.localAiModel = "gemini-2.5-flash";

  h.openEdit();
  h.typeNarration("Texto que deve ser descartado");
  h.typeDescription("Desc descartada");
  h.typePrompt("Prompt descartado");

  h.clickCancel();
  assert.equal(h.cardState.isManualEditing, false);
  assert.equal(h.appState.updateCalls.length, 0);
  assert.equal(h.appState.history.length, 0);
  assert.equal(h.cardState.localText, "Texto original");
  assert.equal(h.cardState.localGuidelines, "Instrução individual editada");
  assert.equal(h.cardState.localSceneStyle, "caravaggio");
  assert.equal(h.cardState.localAiModel, "gemini-2.5-flash");
});

test("interaction: Escape closes ONLY the topmost modal (Zoom > Studio AI > DOM dialog > Edit Session)", () => {
  const h = createEditSessionHarness([
    { id: "s1", sceneNumber: "01", text: "Original", description: "Desc", prompt: "Prompt" },
  ]);

  h.openEdit();
  h.typeNarration("Em edição");
  h.cardState.isStudioOpen = true;
  h.cardState.zoomedImageUrl = "/img/zoom.png";
  h.rerender();

  h.pressEscape();
  assert.equal(h.cardState.zoomedImageUrl, null);
  assert.equal(h.cardState.isStudioOpen, true);
  assert.equal(h.cardState.isManualEditing, true);

  h.pressEscape();
  assert.equal(h.cardState.isStudioOpen, false);
  assert.equal(h.cardState.studioClosedCount, 1);
  assert.equal(h.cardState.isManualEditing, true);

  h.setDomDialog(true);
  h.pressEscape();
  assert.equal(h.cardState.isManualEditing, true);

  h.setDomDialog(false);
  h.pressEscape();
  assert.equal(h.cardState.isManualEditing, false);
  assert.equal(h.cardState.localText, "Original");
  assert.equal(h.appState.updateCalls.length, 0);
  assert.equal(h.appState.history.length, 0);
});

test("interaction: Dividir and Mesclar preserve cursor, drafts, background AI updates, and use 1 atomic Undo", () => {
  const h = createEditSessionHarness([
    {
      id: "s1",
      sceneNumber: "01",
      text: "Frase antiga.",
      description: "Desc antiga",
      prompt: "Old prompt",
      globalGenerationGuidelines: "Sem texto",
    },
  ]);

  h.openEdit();
  h.typeNarration("Primeira parte nova. Segunda parte nova.", 20);
  h.typeDescription("Descrição editada na sessão");
  // AI updates prompt in background while user only edited narration & description
  h.simulateBackgroundAiUpdate({ prompt: "Fresh AI prompt kept during split" });

  const { wasStillEditingBeforeAction } = h.clickSplit();
  assert.equal(wasStillEditingBeforeAction, true);
  assert.equal(h.cardState.isManualEditing, false);
  assert.equal(h.appState.history.length, 1);
  assert.equal(h.appState.scenes.length, 2);
  assert.equal(h.appState.scenes[0].text, "Primeira parte nova.");
  assert.equal(h.appState.scenes[1].text, "Segunda parte nova.");
  assert.match(h.appState.scenes[0].description, /Descrição editada na sessão/);
  assert.equal(h.appState.scenes[0].prompt, "Fresh AI prompt kept during split");

  h.appState.undo();
  assert.equal(h.appState.scenes.length, 1);
  assert.equal(h.appState.scenes[0].text, "Frase antiga.");

  // Merge check
  const h2 = createEditSessionHarness([
    { id: "s1", sceneNumber: "01", text: "Cena 1.", description: "Desc 1", prompt: "P1", globalGenerationGuidelines: "Global" },
    { id: "s2", sceneNumber: "02", text: "Cena 2.", description: "Desc 2", prompt: "P2" },
  ]);
  h2.openEdit();
  h2.typeNarration("Cena 1 atualizada.");
  h2.typePrompt("P1 atualizado");
  const mergeRes = h2.clickMerge();
  assert.equal(mergeRes.wasStillEditingBeforeAction, true);
  assert.equal(h2.appState.history.length, 1);
  assert.equal(h2.appState.scenes.length, 1);
  assert.equal(h2.appState.scenes[0].text, "Cena 1 atualizada. Cena 2.");
  assert.equal(h2.appState.scenes[0].prompt, "P1 atualizado");
  assert.equal(h2.appState.scenes[0].globalGenerationGuidelines, "Global");

  h2.appState.undo();
  assert.equal(h2.appState.scenes.length, 2);
  assert.equal(h2.appState.scenes[0].text, "Cena 1.");
});
