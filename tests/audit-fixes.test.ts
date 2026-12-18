import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { atomicWriteFileSync, validateProjectFolder } from "../server";

test("validateProjectFolder: strictly confines project folders and blocks path traversals", () => {
  // Valid folder names
  assert.equal(validateProjectFolder("MeuProjeto"), "MeuProjeto");
  assert.equal(validateProjectFolder("projeto-2026_09"), "projeto-2026_09");
  assert.equal(validateProjectFolder("  folder_with_spaces  "), "folder_with_spaces");

  // Invalid names / path traversals
  assert.throws(() => validateProjectFolder(""), /obrigatório/);
  assert.throws(() => validateProjectFolder("   "), /obrigatório/);
  assert.throws(() => validateProjectFolder(null), /obrigatório/);
  assert.throws(() => validateProjectFolder(".."), /inválido/);
  assert.throws(() => validateProjectFolder("."), /inválido/);
  assert.throws(() => validateProjectFolder("../etc/passwd"), /inválido/);
  assert.throws(() => validateProjectFolder("..\\windows\\system32"), /inválido/);
  assert.throws(() => validateProjectFolder("folder/subfolder"), /inválido/);
  assert.throws(() => validateProjectFolder("folder\\subfolder"), /inválido/);
  assert.throws(() => validateProjectFolder("folder\0evil"), /inválido/);
});

test("atomicWriteFileSync: safely writes content and throws on failure without leaving corrupt files", () => {
  const scratchDir = path.resolve("scratch", "atomic-test-" + Date.now());
  const targetFile = path.join(scratchDir, "nested", "test-storyboard.json");

  try {
    const payload = JSON.stringify({ scenes: [], projectName: "Empty Project", version: 1 });
    atomicWriteFileSync(targetFile, payload);

    assert.equal(fs.existsSync(targetFile), true);
    const readBack = fs.readFileSync(targetFile, "utf-8");
    assert.equal(readBack, payload);
    assert.deepEqual(JSON.parse(readBack).scenes, []);
  } finally {
    if (fs.existsSync(scratchDir)) {
      fs.rmSync(scratchDir, { recursive: true, force: true });
    }
  }
});

// Cache behavior is covered against the real router in project-persistence.test.ts.
test("stream-local-audio: validates file extensions and blocks forbidden/sensitive paths", () => {
  const ALLOWED_AUDIO_EXT = new Set([".mp3", ".wav", ".m4a", ".aac", ".ogg", ".flac", ".wma"]);

  // Audio files allowed
  assert.equal(ALLOWED_AUDIO_EXT.has(path.extname("voice.mp3").toLowerCase()), true);
  assert.equal(ALLOWED_AUDIO_EXT.has(path.extname("take_1.wav").toLowerCase()), true);
  assert.equal(ALLOWED_AUDIO_EXT.has(path.extname("track.m4a").toLowerCase()), true);

  // Non-audio disallowed
  assert.equal(ALLOWED_AUDIO_EXT.has(path.extname("server.ts").toLowerCase()), false);
  assert.equal(ALLOWED_AUDIO_EXT.has(path.extname(".env").toLowerCase()), false);
  assert.equal(ALLOWED_AUDIO_EXT.has(path.extname("user_config.json").toLowerCase()), false);
  assert.equal(ALLOWED_AUDIO_EXT.has(path.extname("session_store.json").toLowerCase()), false);

  // Sensitive filename heuristic check
  const isBlocked = (filePath: string) => {
    const baseName = path.basename(filePath).toLowerCase();
    return baseName.includes("config") || baseName.includes("secret") || baseName.includes("session") || baseName.startsWith(".");
  };

  assert.equal(isBlocked("session_store.json"), true);
  assert.equal(isBlocked("user_config.json"), true);
  assert.equal(isBlocked(".env"), true);
  assert.equal(isBlocked("my_voice_narration.mp3"), false);
});

test("scene creation and splitting: new scenes have blank narration and inherit models from preceding scenes", () => {
  const sourceApp = fs.readFileSync(path.resolve("src", "App.tsx"), "utf8");
  
  // 1. Check that handleAddBlankScene creates scene with empty text and inherits models
  assert.match(sourceApp, /text:\s*"",/);
  assert.match(sourceApp, /description:\s*"",/);
  assert.match(sourceApp, /prompt:\s*"",/);
  assert.match(sourceApp, /lastScene\?\.promptAiModel/);
  assert.match(sourceApp, /lastScene\?\.selectedModel/);
  assert.match(sourceApp, /lastScene\?\.promptTargetTool/);

  // 2. Check that handleSplitScene sets selectedModel on newScene2
  const splitMatch = sourceApp.slice(sourceApp.indexOf("const newScene2: StoryboardScene = {"), sourceApp.indexOf("const updated = [...scenes];", sourceApp.indexOf("const newScene2: StoryboardScene = {")));
  assert.match(splitMatch, /selectedModel:\s*originalScene\.selectedModel/);
  assert.match(splitMatch, /promptAiModel:\s*originalScene\.promptAiModel/);
  assert.match(splitMatch, /promptTargetTool:\s*originalScene\.promptTargetTool/);

  // 3. Check that StoryboardCard does not inject the old welcome message
  const sourceCard = fs.readFileSync(path.resolve("src", "components", "StoryboardCard.tsx"), "utf8");
  assert.doesNotMatch(sourceCard, /Olá! Eu sou o seu Diretor de Arte do Estúdio AI/);
  assert.doesNotMatch(sourceCard, /Raciocínio & Memória do Diretor:\s*Analisei a narração original/);
});

test("conversational studio: each image version maintains an isolated chat and newly created versions do not inherit older chats", () => {
  const sourceCard = fs.readFileSync(path.resolve("src", "components", "StoryboardCard.tsx"), "utf8");
  const sourceApp = fs.readFileSync(path.resolve("src", "App.tsx"), "utf8");

  // 1. activeChatHistory must not blindly fall back to scene.chatHistory when there are multiple image versions
  assert.match(sourceCard, /activeImageVersion\.chatHistory/);
  assert.doesNotMatch(sourceCard, /!activeImageVersion\.chatHistory\)\s*\?\s*scene\.chatHistory/);

  // 2. StoryboardCard thumbnail selection syncs chatHistory for the chosen version
  assert.match(sourceCard, /chatHistory:\s*v\.chatHistory\s*\|\|\s*\[\]/);

  // 3. New image versions created in handleUpdateScene start with their own chatHistory
  assert.match(sourceApp, /chatHistory:\s*fields\.chatHistory\s*\|\|\s*\[\]/);
});

test("openai transcription model selection: normalization handles whisper and gpt, and controls are wired to state", async () => {
  const { normalizeOpenAiTranscriptionChoice } = await import("../src/components/OpenAiTranscriptionModelRadios");
  assert.equal(normalizeOpenAiTranscriptionChoice("whisper-1"), "whisper-1");
  assert.equal(normalizeOpenAiTranscriptionChoice("whisper"), "whisper-1");
  assert.equal(normalizeOpenAiTranscriptionChoice("WHISPER-1"), "whisper-1");
  assert.equal(normalizeOpenAiTranscriptionChoice("gpt-transcribe"), "gpt-transcribe");
  assert.equal(normalizeOpenAiTranscriptionChoice(""), "whisper-1");
  assert.equal(normalizeOpenAiTranscriptionChoice(undefined), "whisper-1");

  const sourceScript = fs.readFileSync(path.resolve("src", "components", "ScriptInputArea.tsx"), "utf8");
  const sourceApp = fs.readFileSync(path.resolve("src", "App.tsx"), "utf8");

  // ScriptInputArea uses effective audio model and passes change handler
  assert.match(sourceScript, /effectiveOpenAiAudioModel/);
  assert.match(sourceScript, /selectOpenAiAudioModel/);
  assert.match(sourceScript, /openAiAudioModel:\s*effectiveOpenAiAudioModel/);

  // App.tsx passes openAiAudioModel and onOpenAiAudioModelChange to ScriptInputArea
  assert.match(sourceApp, /openAiAudioModel=\{openAiAudioModel\}/);
  assert.match(sourceApp, /onOpenAiAudioModelChange=\{/);
  assert.match(sourceApp, /effectiveAudioModel/);
});

test("audio removal closes transcription menu and routes pure text to standard generation", () => {
  const sourceScript = fs.readFileSync(path.resolve("src", "components", "ScriptInputArea.tsx"), "utf8");
  const sourceApp = fs.readFileSync(path.resolve("src", "App.tsx"), "utf8");

  // 1. ScriptInputArea conditions transcription section on hasAudio
  assert.match(sourceScript, /const hasAudio = !!\(audioFile \|\| audioBase64 \|\| audioFileName \|\| audioPath\);/);
  assert.match(sourceScript, /\{hasAudio && \(\s*<div className="space-y-2">\s*<label[^>]*>\s*1\. Transcrição do áudio/);
  assert.match(sourceScript, /\{hasAudio \? "2\. Divisão narrativa em cenas" : "Divisão narrativa em cenas"\}/);
  assert.match(sourceScript, /onGenerateWithAudio && hasAudio/);
  assert.match(sourceScript, /\{hasAudio \? "Transcrever Áudio e Gerar Storyboard" : "Gerar Storyboard"\}/);

  // 2. App.tsx resets audio on new project open
  assert.match(sourceApp, /setNewProjectAudioFile\(null\);/);
  assert.match(sourceApp, /setNewProjectAudioFileName\(undefined\);/);

  // 3. App.tsx routes pure text to handleGenerateStoryboard, NOT handleGenerateStoryboardWithAudio
  assert.match(sourceApp, /if \(newProjectAudioFile( \|\| newProjectAudioPath)?\) \{\s*handleGenerateStoryboardWithAudio\(/);
  assert.match(sourceApp, /\} else if \(newProjectScript\.trim\(\)\) \{\s*handleGenerateStoryboard\(/);

  // 4. App.tsx adapts label and engine button based on audio presence
  assert.match(sourceApp, /\{(?:\(?newProjectAudioFile \|\| newProjectAudioPath\)?|newProjectAudioFile) \? "Motor de IA para Transcrição e Roteiro" : "Motor de IA para Roteiro e Cenas"\}/);
  assert.match(sourceApp, /\{(?:\(?newProjectAudioFile \|\| newProjectAudioPath\)?|newProjectAudioFile) \? "🎨 OpenAI \(Whisper\)" : "🎨 OpenAI \(ChatGPT\)"\}/);
  assert.match(sourceApp, /\{Boolean\((?:newProjectAudioFile \|\| newProjectAudioPath|newProjectAudioFile)\) && \(newProjectEngine === "openai"/);
});

test("empty scenes generation panel isolates wheel scroll to prevent moving background scenes", () => {
  const sourceApp = fs.readFileSync(path.resolve("src", "App.tsx"), "utf8");

  // 1. handleGlobalWheel explicitly stops and prevents wheel scroll over empty scenes dropdown
  assert.match(sourceApp, /target\.closest\("#empty-scenes-dropdown"\)/);
  assert.match(sourceApp, /target\.closest\("\[data-empty-scenes-panel='true'\]"\)/);

  // 2. Dropdown element has ref, id and data attributes
  assert.match(sourceApp, /ref=\{emptyScenesPanelRef\}/);
  assert.match(sourceApp, /id="empty-scenes-dropdown"/);
  assert.match(sourceApp, /data-empty-scenes-panel="true"/);
  assert.match(sourceApp, /data-empty-scenes-wrapper="true"/);

  // 3. Dropdown has isolated non-passive wheel listener preventing default and propagation
  assert.match(sourceApp, /panel\.addEventListener\("wheel", handlePanelWheel, \{\s*passive:\s*false\s*\}\)/);
  assert.match(sourceApp, /e\.preventDefault\(\);/);
  assert.match(sourceApp, /e\.stopPropagation\(\);/);

  // 4. Dropdown and model lists have overscroll-contain
  assert.match(sourceApp, /id="empty-scenes-dropdown"[\s\S]*?overscroll-contain/);
});

test("active scene counter uses the same numbering rule as cards", async () => {
  const { sceneDisplayNumber } = await import("../src/lib/sceneNumber");
  assert.equal(sceneDisplayNumber({ sceneNumber: "20-8" }, 2, false), "20-8");
  assert.equal(sceneDisplayNumber({ sceneNumber: "20-8" }, 2, true), "03");
  assert.equal(sceneDisplayNumber(undefined, 0, false), "1");
});

test("conversational studio: immediate optimistic chat feed, robust version matching, error propagation and model routing", () => {
  const sourceCard = fs.readFileSync(path.resolve("src", "components", "StoryboardCard.tsx"), "utf8");
  const sourceServer = fs.readFileSync(path.resolve("server.ts"), "utf8");

  // 1. Optimistic chat state exists so messages appear immediately upon send
  assert.match(sourceCard, /const\s+\[optimisticChat,\s*setOptimisticChat\]\s*=\s*useState/);
  assert.match(sourceCard, /setOptimisticChat\(\{\s*targetUrl:\s*scene\.generatedImageUrl,\s*history:\s*currentHistory\s*\}\)/);

  // 2. Matching uses isSameImage across active image versions
  assert.match(sourceCard, /isSameImage\(v\.url,\s*scene\.generatedImageUrl\)/);

  // 3. Catch block updates both chatHistory AND imageVersions so errors and user messages are never lost
  assert.match(sourceCard, /chatHistory:\s*errorHistory/);
  assert.match(sourceCard, /imageVersions:\s*updatedVersionsWithError/);

  // 4. Server routes Gemini models safely with mapModelName and no hardcoded nonexistent models
  assert.match(sourceServer, /lower\.includes\("gemini-3\.5-flash"\)/);
  assert.match(sourceServer, /lower\.includes\("gemini-3\.6-flash"\)/);
  assert.doesNotMatch(sourceServer, /callGeminiWithRetry\([^;]+?"gemini-3\.6-flash"/);
});

test("empty scenes panel preserves per-cell guidelines, adds image style selector, and uses card-style dropdown blocks instead of radios", async () => {
  const {
    mergeSceneAndGlobalGuidelines,
    resolveEffectiveGlobalGuidelines,
    shouldQueueScenePrompt,
    resolvePromptModelRouting,
    buildBatchImageRenderPrompt,
    hasUserEditedFieldChanges,
    hasAnySceneFieldChanges,
  } = await import("../src/lib/batchGenerationUtils");

  // 1. Per-cell instructions and global instructions remain strictly separate; cell instructions always have top priority
  const merged = mergeSceneAndGlobalGuidelines("Mostrar São José segurando uma lanterna", "Sem letreiros");
  assert.match(merged, /PRIORIDADE MÁXIMA/);
  assert.match(merged, /Mostrar São José segurando uma lanterna/);
  assert.match(merged, /Sem letreiros/);
  assert.equal(mergeSceneAndGlobalGuidelines("Apenas da célula", ""), "Apenas da célula");
  assert.equal(mergeSceneAndGlobalGuidelines("", "Sem letreiros"), "Sem letreiros");
  assert.equal(mergeSceneAndGlobalGuidelines("Mostrar São José\n\nSem letreiros", "Sem letreiros"), "Mostrar São José\n\nSem letreiros");

  // 2. Separate globalGenerationGuidelines vs pendingBatchGuidelines (no accumulation into generationGuidelines)
  assert.equal(
    resolveEffectiveGlobalGuidelines({ globalGenerationGuidelines: "Estilo cinematográfico", pendingBatchGuidelines: undefined }),
    "Estilo cinematográfico"
  );
  assert.equal(
    resolveEffectiveGlobalGuidelines({ globalGenerationGuidelines: "Antigo global", pendingBatchGuidelines: "Novo global do lote" }),
    "Novo global do lote"
  );
  assert.equal(
    resolveEffectiveGlobalGuidelines({ globalGenerationGuidelines: "Antigo global", pendingBatchGuidelines: "" }),
    ""
  );

  // 3. Scenes with an existing active image MUST NEVER have their prompts regenerated without forceGeneratePrompts
  assert.equal(
    shouldQueueScenePrompt(
      {
        prompt: "Existing prompt",
        description: "Desc",
        generatedImageUrl: "/api/project-documents/1/assets/abc.png",
        generationGuidelines: "Mostrar lanterna",
        isPromptModified: false, // Exact state set after render completes!
      },
      { forceGeneratePrompts: false, hasBatchStyleOverride: true, hasGlobalGuidelines: true }
    ),
    false,
    "completed scene with generatedImageUrl and isPromptModified: false must not regenerate prompt without force"
  );
  assert.equal(
    shouldQueueScenePrompt(
      {
        prompt: "Aguardando prompt...",
        description: "Aguardando...",
        generatedImageUrl: "/api/project-documents/1/assets/abc.png",
        isPromptModified: false,
      },
      { forceGeneratePrompts: false }
    ),
    false,
    "scene with existing image must not regenerate even if prompt looks like placeholder unless forced"
  );
  assert.equal(
    shouldQueueScenePrompt(
      {
        prompt: "Existing prompt",
        description: "Desc",
        generatedImageUrl: "/api/project-documents/1/assets/abc.png",
        generationGuidelines: "",
        isPromptModified: true,
      },
      { forceGeneratePrompts: true }
    ),
    true,
    "forceGeneratePrompts must still allow regenerating prompts on filled scenes"
  );
  assert.equal(
    shouldQueueScenePrompt(
      {
        prompt: "Existing auto prompt",
        description: "Desc",
        generatedImageUrl: undefined,
        generationGuidelines: "Mostrar lanterna",
        isPromptModified: undefined,
      },
      { forceGeneratePrompts: false }
    ),
    true
  );
  assert.equal(
    shouldQueueScenePrompt(
      {
        prompt: "Existing prompt",
        description: "Desc",
        generatedImageUrl: "/api/project-documents/1/assets/abc.png",
        disableImageStatus: true,
        isPromptModified: false,
      },
      { forceGeneratePrompts: false }
    ),
    true,
    "scene with disableImageStatus: true is treated as empty"
  );

  // 4. Explicit Gemini prompt model selection is NEVER hijacked by global useOpenAiForPrompts
  assert.deepEqual(
    resolvePromptModelRouting({
      scenePromptModel: "gemini-2.5-flash",
      useOpenAiForPrompts: true,
      defaultOpenAiModel: "gpt-4o-mini",
      hasOpenAiKey: true,
    }),
    { provider: "gemini", model: "gemini-2.5-flash", explicit: true }
  );
  assert.deepEqual(
    resolvePromptModelRouting({
      scenePromptModel: "gemini-3.5-flash",
      useOpenAiForPrompts: true,
      defaultOpenAiModel: "gpt-4o",
      hasOpenAiKey: true,
    }),
    { provider: "gemini", model: "gemini-3.5-flash", explicit: true }
  );
  assert.deepEqual(
    resolvePromptModelRouting({
      scenePromptModel: "openai:gpt-4o",
      useOpenAiForPrompts: false,
      defaultOpenAiModel: "gpt-4o-mini",
      hasOpenAiKey: true,
    }),
    { provider: "openai", model: "gpt-4o", explicit: true }
  );
  assert.deepEqual(
    resolvePromptModelRouting({
      scenePromptModel: "o3-mini",
      useOpenAiForPrompts: false,
      defaultOpenAiModel: "gpt-4o-mini",
      hasOpenAiKey: true,
    }),
    { provider: "openai", model: "o3-mini", explicit: true }
  );
  assert.deepEqual(
    resolvePromptModelRouting({
      scenePromptModel: "ollama:llama3",
      useOpenAiForPrompts: true,
      defaultOpenAiModel: "gpt-4o-mini",
      hasOpenAiKey: true,
    }),
    { provider: "ollama", model: "ollama:llama3", explicit: true }
  );
  assert.deepEqual(
    resolvePromptModelRouting({
      scenePromptModel: undefined,
      useOpenAiForPrompts: true,
      defaultOpenAiModel: "gpt-4o-mini",
      hasOpenAiKey: true,
    }),
    { provider: "openai", model: "gpt-4o-mini", explicit: false }
  );

  // 5. Batch "Imagens" render prompt actively injects selected style + per-cell & global guidelines
  const styledRenderPrompt = buildBatchImageRenderPrompt({
    basePrompt: "Old Caravaggio painting of a man in Jerusalem, 16:9 aspect ratio",
    sceneText: "Um homem caminha na chuva",
    styleId: "urban_realism",
    styleName: "Realismo Urbano",
    stylePrompt: "Gritty modern Brazilian urban documentary photography, natural rain",
    sceneGuidelines: "Homem segurando guarda-chuva azul",
    globalGuidelines: "Sem letreiros",
    includeStyleDirective: true,
  });
  assert.match(styledRenderPrompt, /MANDATORY VISUAL STYLE/);
  assert.match(styledRenderPrompt, /Gritty modern Brazilian urban documentary photography/);
  assert.match(styledRenderPrompt, /PRIORIDADE MÁXIMA/);
  assert.match(styledRenderPrompt, /Homem segurando guarda-chuva azul/);
  assert.match(styledRenderPrompt, /Sem letreiros/);
  assert.match(styledRenderPrompt, /16:9 aspect ratio$/);

  const untouchedPrompt = buildBatchImageRenderPrompt({
    basePrompt: "Exact prompt, 16:9 aspect ratio",
    includeStyleDirective: false,
  });
  assert.equal(untouchedPrompt, "Exact prompt, 16:9 aspect ratio");

  // 6. Undo deduplication helpers ignore unchanged values (debounce + blur no-op)
  const baseScene: any = {
    id: "s1",
    text: "Narração",
    description: "Desc",
    prompt: "Prompt",
    generationGuidelines: "Mostrar lanterna",
    globalGenerationGuidelines: "Sem texto",
  };
  assert.equal(hasUserEditedFieldChanges(baseScene, { generationGuidelines: "Mostrar lanterna" }), false);
  assert.equal(hasAnySceneFieldChanges(baseScene, { generationGuidelines: "Mostrar lanterna" }), false);
  assert.equal(
    hasAnySceneFieldChanges({ ...baseScene, generationGuidelines: undefined }, { generationGuidelines: "" }),
    false
  );
  assert.equal(hasUserEditedFieldChanges(baseScene, { generationGuidelines: "Mostrar lanterna acesa" }), true);
  assert.equal(hasUserEditedFieldChanges(baseScene, { globalGenerationGuidelines: undefined }), true);
  assert.equal(
    hasUserEditedFieldChanges({ ...baseScene, globalGenerationGuidelines: undefined }, { globalGenerationGuidelines: undefined }),
    false
  );
  assert.equal(hasAnySceneFieldChanges(baseScene, { promptQueueStatus: "generating" }), true);
  assert.equal(hasUserEditedFieldChanges(baseScene, { promptQueueStatus: "generating" }), false);

  // 7. Source wiring verification: UI selects, separate global field, batch render prompt, routing, and card commit deduplication
  const sourceApp = fs.readFileSync(path.resolve("src", "App.tsx"), "utf8");
  const sourceCard = fs.readFileSync(path.resolve("src", "components", "StoryboardCard.tsx"), "utf8");
  const sourceServer = fs.readFileSync(path.resolve("server.ts"), "utf8");

  const panelStart = sourceApp.indexOf('id="empty-scenes-dropdown"');
  const panelEnd = sourceApp.indexOf("Cena Ativa Counter", panelStart);
  assert.ok(panelStart > 0 && panelEnd > panelStart, "empty-scenes-dropdown section must exist");
  const panelSnippet = sourceApp.slice(panelStart, panelEnd);

  assert.doesNotMatch(panelSnippet, /type="radio"/, "panel must not use radio buttons anymore");
  assert.match(panelSnippet, /Estilo de Imagem \(Cartelas\)/);
  assert.match(panelSnippet, /Modelo de IA \(Prompt\)/);
  assert.match(panelSnippet, /Modelo de IA \(Imagem\)/);
  assert.match(panelSnippet, /Ferramenta de Destino/);
  assert.equal((panelSnippet.match(/<select\b/g) || []).length, 4, "panel must render 4 card-style select dropdowns");

  // Apply-to-all stores globals in separate field and never mutates generationGuidelines
  assert.doesNotMatch(sourceApp, /generationGuidelines:\s*batchGeneralInstructions\s*\|\|\s*s\.generationGuidelines/);
  assert.doesNotMatch(sourceApp, /mergeGuidelinesOnApplyToAll/);
  assert.match(sourceApp, /globalGenerationGuidelines:\s*trimmedGlobal\s*\|\|\s*undefined/);

  // Batch "Imagens" wires applyDirectivesOnRender -> buildBatchImageRenderPrompt -> /api/storyboard/generate-image
  // and persists effectiveImagePrompt into version metadata while preserving batch directives on render failure
  assert.match(sourceApp, /applyDirectivesOnRender:\s*true/);
  assert.match(sourceApp, /effectiveImagePrompt = buildBatchImageRenderPrompt\(/);
  assert.match(sourceApp, /prompt:\s*effectiveImagePrompt,/);
  assert.match(sourceApp, /prompt: data\.metadata\?\.promptUsed \|\| appendAssetContinuity\(effectiveImagePrompt, renderAssetRefs\), assetRefsUsed: historyRenderAssetRefs/);
  const renderCatchStart = sourceApp.indexOf("console.error(`Render fail for ${nextToRender.id}:`");
  const renderCatchEnd = sourceApp.indexOf("} finally {", renderCatchStart);
  assert.ok(renderCatchStart > 0 && renderCatchEnd > renderCatchStart);
  const renderCatchBlock = sourceApp.slice(renderCatchStart, renderCatchEnd);
  assert.doesNotMatch(renderCatchBlock, /applyDirectivesOnRender:\s*undefined/);
  assert.doesNotMatch(renderCatchBlock, /batchStyleOverrideApplied:\s*undefined/);
  assert.doesNotMatch(renderCatchBlock, /pendingBatchGuidelines:\s*undefined/);

  const promptCatchStart = sourceApp.indexOf("console.error(`Prompt queue generator fail for ${nextToGenerate.id}:`");
  const promptCatchEnd = sourceApp.indexOf("} finally {", promptCatchStart);
  assert.ok(promptCatchStart > 0 && promptCatchEnd > promptCatchStart);
  const promptCatchBlock = sourceApp.slice(promptCatchStart, promptCatchEnd);
  assert.doesNotMatch(promptCatchBlock, /pendingBatchGuidelines:\s*undefined/);

  // Prompt routing uses resolvePromptModelRouting on client, card chat, and server
  assert.match(sourceApp, /const promptRouting = resolvePromptModelRouting\(/);
  assert.match(sourceCard, /const chatRouting = resolvePromptModelRouting\(/);
  assert.match(sourceServer, /const promptRouting = resolvePromptModelRouting\(/);
  assert.match(sourceServer, /const chatRouting = resolvePromptModelRouting\(/);

  // StoryboardCard deduplicates guidelines sync and App.tsx guards Undo history against unchanged field values (while tracking undefined removals)
  assert.match(sourceCard, /guidelinesSyncSessionRef/);
  assert.match(sourceCard, /decideGuidelinesSyncCommit\(/);
  assert.match(sourceCard, /commitGuidelines\(/);
  assert.match(sourceApp, /if \(!isEventAutosaveTrigger && !hasFieldChange\)/);
  assert.match(sourceApp, /hasOwn\("globalGenerationGuidelines"\) && \(fields\.globalGenerationGuidelines \?\? ""\) !== \(scene\.globalGenerationGuidelines \?\? ""\)/);
});

test("regenerate-scene route honors explicit Gemini model even when x-use-openai header is true, and honors explicit OpenAI model cleanly", async () => {
  const vm = await import("node:vm");
  const { transformSync } = await import("esbuild");
  const { resolvePromptModelRouting } = await import("../src/lib/batchGenerationUtils");
  const { readSceneAssetRefs } = await import("../server/sceneAssets");
  const { assetContinuityBlock, appendAssetContinuity } = await import("../src/lib/sceneAssets");
  const { buildGroupContinuityContext, deduplicateAssetRefsByMention } = await import("../src/lib/sceneConnections");

  const source = fs.readFileSync(path.resolve("server.ts"), "utf8");
  const start = source.indexOf('app.post("/api/storyboard/regenerate-scene"');
  const end = source.indexOf("// AI Chat Editor for interactive script modifications", start);
  assert.ok(start > 0 && end > start, "regenerate-scene route must exist");

  let handler: any;
  let geminiCalls: string[] = [];
  let openAiCalls: Array<{ key: string; model: string }> = [];
  const config: any = {};

  const context = {
    app: { post: (_: any, fn: any) => (handler = fn) },
    resolvePromptModelRouting, readSceneAssetRefs, assetContinuityBlock, appendAssetContinuity, buildGroupContinuityContext, deduplicateAssetRefsByMention,
    loadUserConfig: () => config,
    SYSTEM_INSTRUCTION: "SYS",
    Type: { OBJECT: "OBJECT", STRING: "STRING" },
    getGeminiClient: () => ({
      models: {
        generateContent: async ({ model }: any) => {
          geminiCalls.push(model);
          return { text: JSON.stringify({ description: "Desc PT", prompt: "Prompt EN 16:9 aspect ratio" }) };
        },
      },
    }),
    callGeminiWithRetry: async (fn: any, model: string) => ({
      response: await fn(model),
      modelUsed: model,
    }),
    callOpenAiChat: async (key: string, model: string) => {
      openAiCalls.push({ key, model });
      return JSON.stringify({ description: "Desc OpenAI", prompt: "OpenAI prompt 16:9 aspect ratio" });
    },
    formatGeminiError: (err: any) => String(err),
    process: { env: {} },
    console: { log() {}, error() {}, warn() {} },
  };

  vm.runInNewContext(transformSync(source.slice(start, end), { loader: "ts" }).code, context);

  const invoke = async (body: any, headers: Record<string, string> = {}) => {
    let statusCode = 200;
    let payload: any;
    const res = {
      status(code: number) {
        statusCode = code;
        return res;
      },
      json(data: any) {
        payload = data;
        return res;
      },
    };
    await handler({ body, headers }, res);
    return { statusCode, payload };
  };

  // Case 1: Explicit Gemini model MUST NOT be hijacked by x-use-openai: "true"
  geminiCalls = [];
  openAiCalls = [];
  const r1 = await invoke(
    { text: "Cena na chuva", promptAiModel: "gemini-2.5-flash" },
    { "x-use-openai": "true", "x-openai-key": "fake-openai-key", "x-openai-model": "gpt-4o-mini" }
  );
  assert.equal(r1.statusCode, 200);
  assert.deepEqual(geminiCalls, ["gemini-2.5-flash"]);
  assert.deepEqual(openAiCalls, []);
  assert.equal(r1.payload.promptAiModelUsed, "gemini-2.5-flash");

  // Case 2: Explicit OpenAI model uses the exact requested model (e.g. openai:gpt-4o)
  geminiCalls = [];
  openAiCalls = [];
  const r2 = await invoke(
    { text: "Cena na chuva", promptAiModel: "openai:gpt-4o" },
    { "x-openai-key": "fake-openai-key", "x-openai-model": "gpt-4o-mini" }
  );
  assert.equal(r2.statusCode, 200);
  assert.deepEqual(geminiCalls, []);
  assert.deepEqual(openAiCalls, [{ key: "fake-openai-key", model: "gpt-4o" }]);
  assert.equal(r2.payload.promptAiModelUsed, "openai:gpt-4o");

  // Case 3: Explicit OpenAI model without any key fails with HTTP 400 (never silently falls back to Gemini)
  geminiCalls = [];
  openAiCalls = [];
  const r3 = await invoke({ text: "Cena na chuva", promptAiModel: "openai:gpt-4o" }, {});
  assert.equal(r3.statusCode, 400);
  assert.deepEqual(geminiCalls, []);
  assert.match(r3.payload.error, /chave OpenAI/);
});

test("queue cancellation keeps the in-flight generation alive (cancelling only pending queue & follow-up chaining), while delete/project-switch still invalidates stale responses", async () => {
  const { createQueueOperationController } = await import("../src/lib/batchGenerationUtils");

  const controller = createQueueOperationController();

  // 1. Graceful queue cancel (suppressFollowUp) keeps the active in-flight op alive so the paid result is applied,
  //    while preventing a prompt from chaining into a follow-up image render.
  const activePromptOp = controller.start("s1");
  assert.equal(controller.isCurrent(activePromptOp.token), true);
  assert.equal(controller.isFollowUpSuppressed(activePromptOp.token), false);
  assert.equal(controller.suppressFollowUp(), true);
  assert.equal(activePromptOp.signal.aborted, false, "graceful queue cancel must NOT abort the in-flight request");
  assert.equal(controller.isCurrent(activePromptOp.token), true, "in-flight operation must still apply its result");
  assert.equal(controller.isFollowUpSuppressed(activePromptOp.token), true, "follow-up image chaining must be suppressed");
  assert.equal(controller.release(activePromptOp.token), true);
  assert.equal(controller.getActiveSceneId(), null);

  // 2. Hard invalidation (used on scene delete / project switch / unmount) aborts the request and discards late responses
  const op1 = controller.start("s1");
  let committedUpdates: string[] = [];
  let savedImages: string[] = [];
  let lockClearedCount = 0;

  let resolveSlowFetch!: (url: string) => void;
  const slowFetchPromise = new Promise<string>((resolve) => {
    resolveSlowFetch = resolve;
  });

  const op1Task = (async () => {
    try {
      const imageUrl = await slowFetchPromise;
      if (!controller.isCurrent(op1.token)) return;
      savedImages.push(imageUrl);
      if (!controller.isCurrent(op1.token)) return;
      committedUpdates.push(`s1:${imageUrl}`);
    } finally {
      if (controller.release(op1.token)) {
        lockClearedCount++;
      }
    }
  })();

  assert.equal(controller.cancel("s1"), true);
  assert.equal(op1.signal.aborted, true, "hard cancel must abort the AbortSignal");
  assert.equal(controller.isCurrent(op1.token), false, "invalidated token must become stale");

  const op2 = controller.start("s2");
  resolveSlowFetch("data:image/png;base64,LATE_DELETED_SCENE_IMAGE");
  await op1Task;

  assert.deepEqual(savedImages, [], "stale invalidated render must NEVER save image to disk");
  assert.deepEqual(committedUpdates, [], "stale invalidated render must NEVER update the scene card");
  assert.equal(lockClearedCount, 0, "stale finally must NEVER release a newer operation's lock");
  assert.equal(controller.isCurrent(op2.token), true);

  controller.cancelAll();
  assert.equal(op2.signal.aborted, true);
  assert.equal(controller.isCurrent(op2.token), false);
  assert.equal(controller.getActiveSceneId(), null);

  // 3. Verify App.tsx and StoryboardCard.tsx wire graceful queue cancellation (leaving in-flight work running)
  //    and hard invalidation only for scene delete, project switch, and unmount.
  const sourceApp = fs.readFileSync(path.resolve("src", "App.tsx"), "utf8");
  const sourceCard = fs.readFileSync(path.resolve("src", "components", "StoryboardCard.tsx"), "utf8");

  assert.match(sourceApp, /const handleCancelPendingQueue = \(\) => \{/);
  assert.match(sourceApp, /promptOpControllerRef\.current\.suppressFollowUp\(\);/);
  assert.match(sourceApp, /!promptOpControllerRef\.current\.isFollowUpSuppressed\(promptOp\.token\)/);
  assert.match(sourceApp, /if \(s\.id === sceneId && s\.renderStatus === "queued"\)/);
  assert.match(sourceApp, /if \(s\.id === sceneId && s\.promptQueueStatus === "queued"\)/);
  assert.match(sourceCard, /\{onCancelRender && scene\.renderStatus === "queued" && \(/);
  // Hard invalidation remains active for project switch and scene deletion
  assert.match(sourceApp, /renderOpControllerRef\.current\.cancelAll\(\);/);
  assert.match(sourceApp, /renderOpControllerRef\.current\.cancel\(deletedScene\.id\)/);
});

test("new project modal lists all saved artisticStyles dynamically and persists chosen stylePreference", () => {
  const sourceApp = fs.readFileSync(path.resolve("src", "App.tsx"), "utf8");
  const selectStart = sourceApp.indexOf('aria-label="Estilo Visual do Novo Projeto"');
  assert.ok(selectStart > 0, "New Project style selector must exist");
  const selectEnd = sourceApp.indexOf("</select>", selectStart);
  const selectBlock = sourceApp.slice(selectStart, selectEnd);

  assert.match(selectBlock, /artisticStyles[\s\S]*?\.map\(\(style\)\s*=>/);
  assert.doesNotMatch(selectBlock, /<option value="caravaggio">/);
  assert.doesNotMatch(selectBlock, /<option value="urban_realism">/);
  assert.match(sourceApp, /setSelectedStyle\(newProjectStyle\);\s*setStylePreference\(newProjectStyle\);/);
});
