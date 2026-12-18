import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { transformSync } from "esbuild";

test("selecting a version restores its metadata, saves, and preserves Undo/Redo; edits still add history", () => {
  const source = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
  const start = source.indexOf("  const handleUpdateScene =");
  const end = source.indexOf("  // State and Ref for sequential image rendering queue", start);
  const helpers = source.slice(source.indexOf("export const getCanonicalImageKey"), source.indexOf("export default function App")).replace(/^export /gm, "");
  const versions = [
    { id: "a", url: "/projects/demo/imagens/a.png", prompt: "prompt A", description: "A", letter: "A" },
    { id: "b", url: "/projects/demo/imagens/b.png", prompt: "prompt B", description: "B", letter: "B" },
  ];
  const state: any = {
    structuredClone,
    scenes: [{ id: "scene", generatedImageUrl: versions[0].url, prompt: "prompt A", description: "A", imageVersions: versions, imageCount: 2, renderStatus: "completed" }],
    history: ["previous edit"], redo: ["undone edit"], saves: 0, archive: [],
    activeStudioSceneIdRef: { current: "scene" },
    getLetterFromIndex: (i: number) => String.fromCharCode(65 + i),
    addFloatingNotification() {}, setTimeout: (fn: any) => fn(),
  };
  state.pushToHistory = () => { state.history.push("edit"); state.redo = []; };
  state.setScenes = (fn: any) => state.scenes = fn(state.scenes);
  state.setSessionImageArchive = (fn: any) => state.archive = fn(state.archive);
  state.triggerAutosave = () => state.saves++;
  const context = vm.createContext(state);
  vm.runInContext(transformSync(helpers + source.slice(start, end), { loader: "ts" }).code, context);
  vm.runInContext('handleSelectSceneImage("scene", { generatedImageUrl: "/projects/demo/imagens/b.png", prompt: "prompt B", description: "B" })', context);
  assert.equal(state.history.length, 1);
  assert.equal(state.redo.length, 1);
  assert.equal(state.scenes[0].prompt, "prompt B");
  assert.equal(state.scenes[0].generatedImageUrl, versions[1].url);
  assert.equal(state.scenes[0].isPromptModified, false);
  assert.equal(state.scenes[0].imageVersions.length, 2);
  assert.equal(state.saves, 1);
  vm.runInContext('handleUpdateScene("scene", { prompt: "edited manually" })', context);
  assert.equal(state.history.length, 2);
  assert.equal(state.redo.length, 0);
  assert.equal(state.scenes[0].isPromptModified, true);

  // Re-submitting unchanged guidelines (e.g. debounce followed by onBlur) must NOT push duplicate Undo entries
  vm.runInContext('handleUpdateScene("scene", { generationGuidelines: "mostrar lanterna" })', context);
  assert.equal(state.history.length, 3);
  vm.runInContext('handleUpdateScene("scene", { generationGuidelines: "mostrar lanterna" })', context);
  assert.equal(state.history.length, 3);

  // Applying and then explicitly removing globalGenerationGuidelines via undefined (✕ button) MUST record Undo levels
  vm.runInContext('handleUpdateScene("scene", { globalGenerationGuidelines: "Sem letreiros" })', context);
  assert.equal(state.history.length, 4);
  assert.equal(state.scenes[0].globalGenerationGuidelines, "Sem letreiros");
  vm.runInContext('handleUpdateScene("scene", { globalGenerationGuidelines: undefined })', context);
  assert.equal(state.history.length, 5, "clearing globalGenerationGuidelines via undefined must record an Undo entry");
  assert.equal(state.scenes[0].globalGenerationGuidelines, undefined);
  // Repeating undefined removal when already cleared must NOT add a redundant Undo entry
  vm.runInContext('handleUpdateScene("scene", { globalGenerationGuidelines: undefined })', context);
  assert.equal(state.history.length, 5);

  // Batch-rendered image version & archive store the exact effectiveImagePrompt sent to generation
  vm.runInContext(
    'handleUpdateScene("scene", { generatedImageUrl: "/projects/demo/imagens/c.png", renderStatus: "completed" }, true, { prompt: "MANDATORY VISUAL STYLE: Urban Realism. BASE SCENE DESCRIPTION: edited manually. 16:9 aspect ratio" })',
    context
  );
  assert.equal(
    state.scenes[0].imageVersions[0].prompt,
    "MANDATORY VISUAL STYLE: Urban Realism. BASE SCENE DESCRIPTION: edited manually. 16:9 aspect ratio"
  );
  assert.equal(
    state.archive.find((a: any) => a.url === "/projects/demo/imagens/c.png")?.prompt,
    "MANDATORY VISUAL STYLE: Urban Realism. BASE SCENE DESCRIPTION: edited manually. 16:9 aspect ratio"
  );
  assert.equal(state.scenes[0].prompt, "edited manually");

  // Background Studio application builds its patch from the current scene and archives both images.
  state.scenes[0].text = "Narração editada durante a geração";
  const beforeHistory = state.history.length;
  const beforeSaves = state.saves;
  vm.runInContext(
    'handleUpdateScene("scene", current => ({ generatedImageUrl: "/projects/demo/imagens/studio.png", imageVersions: current.imageVersions, chatHistory: [...(current.chatHistory || []), { id: "studio-result", role: "assistant", text: "Imagem aplicada" }] }), true, { prompt: "Pedido original do Estúdio" })',
    context
  );
  assert.equal(state.scenes[0].generatedImageUrl, "/projects/demo/imagens/studio.png");
  assert.equal(state.scenes[0].text, "Narração editada durante a geração");
  assert.equal(state.scenes[0].prompt, "edited manually");
  assert.ok(state.scenes[0].imageVersions.some((v: any) => v.url === "/projects/demo/imagens/c.png"));
  assert.equal(state.scenes[0].imageVersions[0].prompt, "Pedido original do Estúdio");
  assert.equal(state.scenes[0].chatHistory[0].id, "studio-result");
  assert.equal(state.history.length, beforeHistory + 1, "background application remains undoable");
  assert.equal(state.saves, beforeSaves + 1);
  for (let i = 0; i < 12; i++) vm.runInContext(`handleUpdateScene("scene", { generatedImageUrl: "/projects/demo/imagens/extra-${i}.png" })`, context);
  assert.equal(state.scenes[0].imageVersions.length, 16, "the complete image history survives more than six generations");
  assert.ok(state.scenes[0].imageVersions.some((v: any) => v.url === versions[0].url), "the original remains available");
});
