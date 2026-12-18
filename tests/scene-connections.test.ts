import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { ConnectionGroup, StoryboardScene } from "../src/types";
import type { LocalLibraryEntry, SceneAssetRef } from "../src/lib/libraryTypes";
import { mentionTokens, appendAssetContinuity, SceneMentionError } from "../src/lib/sceneAssets";
import { selectReferences } from "../src/lib/referenceSelection";
import { snapshotContentSignature } from "../src/lib/useProjectPersistence";
import {
  applyRangeToggle,
  buildGroupContinuityContext,
  captureConnectionSnapshot,
  cloneConnectionGroupIds,
  CONNECTION_GROUP_PALETTE,
  createDefaultConnectionGroups,
  createGroup,
  deduplicateAssetRefsByMention,
  deleteGroup,
  getConnectedScenesForScene,
  getSceneGroupIds,
  getSharedGroupsForScene,
  groupCharacters,
  hasConnectionDraftChanges,
  inspectGroupInstructionMentions,
  mergeConnectionGroupIds,
  nextGroupColor,
  nextGroupName,
  removeGroupFromScene,
  replaceGroupMentionToken,
  resolveGroupInheritedAssetRefs,
  resolveProjectConnectionGroups,
  restoreConnectionSnapshot,
  sanitizeAssetRefsForHistory,
  toggleSceneInGroup,
  updateGroup,
  withSceneGroupIds,
} from "../src/lib/sceneConnections";

const makeScene = (id: string, num: string, extra: Partial<StoryboardScene> = {}): StoryboardScene => ({
  id,
  sceneNumber: num,
  text: `Narração da cena ${num}`,
  description: `Descrição ${num}`,
  prompt: `Prompt ${num}`,
  ...extra,
});

test("legacy connectionGroupId migrates cleanly to connectionGroupIds, filters orphans/duplicates, and distinguishes omitted vs intentionally empty groups", () => {
  const defaults = createDefaultConnectionGroups();
  assert.equal(defaults.length, 3);
  assert.equal(resolveProjectConnectionGroups(undefined).length, 3, "missing field restores 3 defaults");
  assert.equal(resolveProjectConnectionGroups(null).length, 3, "null field restores 3 defaults");
  assert.deepEqual(resolveProjectConnectionGroups([]), [], "explicitly empty groups array must stay empty after deleting all groups");
  assert.deepEqual(resolveProjectConnectionGroups([], [makeScene("s0", "01")]), [], "empty groups with unlinked scenes must stay empty");

  // Legacy storyboard.json saved by old server.ts had `connectionGroups: []` while scenes referenced `group-1`:
  const legacyStoryboardScene = makeScene("s-old", "01", { connectionGroupId: "group-1" });
  const recovered = resolveProjectConnectionGroups([], [legacyStoryboardScene]);
  assert.equal(recovered.length, 1);
  assert.equal(recovered[0].id, "group-1");
  assert.equal(recovered[0].name, "Grupo Alfa");

  const legacyScene = makeScene("s1", "01", { connectionGroupId: "group-1" });
  assert.deepEqual(getSceneGroupIds(legacyScene, defaults), ["group-1"]);

  const dirtyScene = makeScene("s2", "02", { connectionGroupIds: ["group-1", "group-1", "deleted-group", "group-2"] });
  assert.deepEqual(getSceneGroupIds(dirtyScene, defaults), ["group-1", "group-2"]);

  const written = withSceneGroupIds(makeScene("s3", "03"), ["group-2", "group-3", "group-2"]);
  assert.deepEqual(written.connectionGroupIds, ["group-2", "group-3"]);
  assert.equal(written.connectionGroupId, "group-2", "mirrors first group into legacy connectionGroupId");

  const cleared = withSceneGroupIds(written, []);
  assert.equal(cleared.connectionGroupIds, undefined);
  assert.equal(cleared.connectionGroupId, undefined);
});

test("multiple groups per scene and getConnectedScenesForScene deduplicate shared scenes across groups", () => {
  const groups = createDefaultConnectionGroups();
  let scenes = [
    makeScene("s1", "01"),
    makeScene("s2", "02"),
    makeScene("s3", "03"),
    makeScene("s4", "04"),
  ];
  // s1 & s2 share BOTH group-1 and group-2; s1 & s3 share group-2; s4 is unconnected.
  scenes = toggleSceneInGroup(scenes, "s1", "group-1", groups);
  scenes = toggleSceneInGroup(scenes, "s1", "group-2", groups);
  scenes = toggleSceneInGroup(scenes, "s2", "group-1", groups);
  scenes = toggleSceneInGroup(scenes, "s2", "group-2", groups);
  scenes = toggleSceneInGroup(scenes, "s3", "group-2", groups);

  assert.deepEqual(getSceneGroupIds(scenes[0], groups), ["group-1", "group-2"]);

  const links = getConnectedScenesForScene(scenes[0], scenes, groups);
  assert.deepEqual(links.map(l => l.scene.id), ["s2", "s3"], "s2 must appear ONCE even though it shares 2 groups with s1");
  assert.deepEqual(links[0].sharedGroups.map(g => g.id), ["group-1", "group-2"]);
  assert.deepEqual(links[1].sharedGroups.map(g => g.id), ["group-2"]);
  assert.deepEqual(getSharedGroupsForScene(scenes[0], scenes, groups).map(g => g.id), ["group-1", "group-2"]);

  // Removing a single group preserves all other groups on that scene.
  scenes = removeGroupFromScene(scenes, "s1", "group-1", groups);
  assert.deepEqual(getSceneGroupIds(scenes[0], groups), ["group-2"]);
});

test("group CRUD creates unique colors/names, updates instruction/color, and deleteGroup cleans scenes without touching other groups", () => {
  const initial = createDefaultConnectionGroups();
  assert.equal(nextGroupName(initial.map(g => g.name)), "Grupo Delta");
  assert.equal(nextGroupColor(initial.map(g => g.color)), CONNECTION_GROUP_PALETTE[3]);

  const { groups: withFourth, created } = createGroup(initial);
  assert.equal(created.name, "Grupo Delta");
  assert.equal(created.color, CONNECTION_GROUP_PALETTE[3]);

  const updated = updateGroup(withFourth, created.id, {
    name: "Luz de Vela",
    instruction: "Manter iluminação quente de velas.",
    color: "#F97316",
  });
  const edited = updated.find(g => g.id === created.id)!;
  assert.equal(edited.name, "Luz de Vela");
  assert.equal(edited.instruction, "Manter iluminação quente de velas.");
  assert.equal(edited.color, "#F97316");

  const scenes = [
    withSceneGroupIds(makeScene("s1", "01"), ["group-1", created.id]),
    withSceneGroupIds(makeScene("s2", "02"), [created.id]),
  ];
  const afterDelete = deleteGroup(updated, scenes, created.id);
  assert.equal(afterDelete.groups.some(g => g.id === created.id), false);
  assert.deepEqual(getSceneGroupIds(afterDelete.scenes[0], afterDelete.groups), ["group-1"], "other groups survive deleteGroup");
  assert.deepEqual(getSceneGroupIds(afterDelete.scenes[1], afterDelete.groups), []);
});

test("Shift+Click applyRangeToggle toggles an inclusive range cleanly in both directions without touching other groups", () => {
  const groups = createDefaultConnectionGroups();
  const scenes = [
    withSceneGroupIds(makeScene("s1", "01"), ["group-2"]),
    makeScene("s2", "02"),
    withSceneGroupIds(makeScene("s3", "03"), ["group-3"]),
    makeScene("s4", "04"),
    makeScene("s5", "05"),
  ];

  // Forward Shift+Click (index 1 -> 3) adds group-1 to s2, s3, s4 while preserving s3's group-3.
  const added = applyRangeToggle(scenes, 1, 3, "group-1", true, groups);
  assert.deepEqual(getSceneGroupIds(added[0], groups), ["group-2"]);
  assert.deepEqual(getSceneGroupIds(added[1], groups), ["group-1"]);
  assert.deepEqual(getSceneGroupIds(added[2], groups), ["group-3", "group-1"]);
  assert.deepEqual(getSceneGroupIds(added[3], groups), ["group-1"]);
  assert.deepEqual(getSceneGroupIds(added[4], groups), []);

  // Reverse Shift+Click (index 3 -> 2) removes group-1 from s3 and s4, keeping s2 in group-1 and s3 in group-3.
  const removed = applyRangeToggle(added, 3, 2, "group-1", false, groups);
  assert.deepEqual(getSceneGroupIds(removed[1], groups), ["group-1"]);
  assert.deepEqual(getSceneGroupIds(removed[2], groups), ["group-3"]);
  assert.deepEqual(getSceneGroupIds(removed[3], groups), []);
});

test("split preserves all connection groups on both halves and merge unions groups without duplicates", () => {
  const groups = createDefaultConnectionGroups();
  const sA = withSceneGroupIds(makeScene("s1", "01"), ["group-1", "group-2"]);
  const sB = withSceneGroupIds(makeScene("s2", "02"), ["group-2", "group-3"]);

  const cloned = cloneConnectionGroupIds(sA, groups);
  assert.deepEqual(cloned.connectionGroupIds, ["group-1", "group-2"]);
  assert.equal(cloned.connectionGroupId, "group-1");

  const merged = mergeConnectionGroupIds(sA, sB, groups);
  assert.deepEqual(merged.connectionGroupIds, ["group-1", "group-2", "group-3"]);
  assert.equal(merged.connectionGroupId, "group-1");
});

test("draft session snapshot detects changes for 1-Undo commit and restores baseline on Cancel without clobbering background updates", () => {
  const initialGroups = createDefaultConnectionGroups();
  const initialScenes = [
    withSceneGroupIds(makeScene("s1", "01"), ["group-1"]),
    makeScene("s2", "02"),
  ];
  const baseline = captureConnectionSnapshot(initialGroups, initialScenes);
  assert.equal(hasConnectionDraftChanges(baseline, initialGroups, initialScenes), false);

  // Make multiple edits in the session: create group, edit instruction, connect s2 to 2 groups.
  const { groups: g1, created } = createGroup(initialGroups, "Noturno");
  const g2 = updateGroup(g1, created.id, { instruction: "Luz lunar fria" });
  let sDraft = toggleSceneInGroup(initialScenes, "s2", "group-1", g2);
  sDraft = toggleSceneInGroup(sDraft, "s2", created.id, g2);
  assert.equal(hasConnectionDraftChanges(baseline, g2, sDraft), true);

  // Simulate background render updating s2.generatedImageUrl while user is in Grid Mode, then Cancel.
  const liveScenesWithRender = sDraft.map(s => (s.id === "s2" ? { ...s, generatedImageUrl: "/projects/p/imagens/new.png" } : s));
  const restored = restoreConnectionSnapshot(baseline, liveScenesWithRender);
  assert.equal(restored.groups.length, 3);
  assert.deepEqual(getSceneGroupIds(restored.scenes[0], restored.groups), ["group-1"]);
  assert.deepEqual(getSceneGroupIds(restored.scenes[1], restored.groups), []);
  assert.equal(restored.scenes[1].generatedImageUrl, "/projects/p/imagens/new.png", "Cancel must preserve concurrent background renders");
});

test("group continuity instruction injects once per shared group, falls back to description, and deduplicates @character chips", () => {
  const groups: ConnectionGroup[] = [
    {
      id: "group-1",
      name: "Grupo Alfa",
      color: "#D4AF37",
      instruction: "Manter @sao_jose com túnica marrom e @maria com manto azul.",
      description: "Descrição antiga",
    },
    {
      id: "group-2",
      name: "Grupo Beta",
      color: "#3B82F6",
      instruction: "Usar luz de velas iluminando @maria e @altar.",
    },
    {
      id: "group-3",
      name: "Grupo Gama",
      color: "#10B981",
      instruction: "",
      description: "Fallback legado de cenário",
    },
  ];
  const refs: SceneAssetRef[] = [
    { id: "r1", mention: "sao_jose", kind: "character", name: "São José", description: "Barba curta.", referenceImages: [], overrides: { instructions: "", referenceImages: [] } },
    { id: "r2", mention: "maria", kind: "character", name: "Maria", description: "Manto azul.", referenceImages: [], overrides: { instructions: "", referenceImages: [] } },
  ];

  const individualGuidelines = "@sao_jose ajoelhado em oração";
  const context = buildGroupContinuityContext({
    connectedScenes: [
      { sceneNumber: "02", text: "Cena 2", description: "Desc 2", prompt: "Prompt 2", sharedGroups: [groups[0], groups[1]] },
      { sceneNumber: "05", text: "Cena 5", description: "Desc 5", prompt: "Prompt 5", sharedGroups: [groups[2]] },
    ],
    connectedGroups: groups,
    individualGuidelines,
    assetRefs: refs,
  });

  // Group Alfa instruction included once; legacy Group Gama falls back to description.
  assert.equal((context.match(/GROUP CONTINUITY INSTRUCTION \(applies to this scene's group "Grupo Alfa"\)/g) || []).length, 1);
  assert.match(context, /GROUP CONTINUITY INSTRUCTION \(applies to this scene's group "Grupo Gama"\):\n"Fallback legado de cenário"/);

  // Combined individual + group context MUST NOT duplicate @sao_jose (already in individual) OR @maria (already in Group Alfa).
  const allTokens = mentionTokens(`${individualGuidelines}\n${context}`);
  assert.equal(allTokens.filter(t => t === "sao_jose").length, 1, "@sao_jose must not be repeated when already in individual guidelines");
  assert.equal(allTokens.filter(t => t === "maria").length, 1, "@maria must not be repeated across multiple groups");
  assert.equal(allTokens.filter(t => t === "altar").length, 1);
  assert.match(context, /Manter São José com túnica marrom e @maria com manto azul\./);
  assert.match(context, /Usar luz de velas iluminando Maria e @altar\./);

  // Deduplicating assetRefs prevents duplicate definitions in appendAssetContinuity.
  const deduped = deduplicateAssetRefsByMention([...refs, { ...refs[0], id: "r1-dup" }]);
  assert.equal(deduped.length, 2);
  const finalPrompt = appendAssetContinuity("Cena", deduped);
  assert.equal((finalPrompt.match(/@sao_jose \[character\]/g) || []).length, 1);

  // groupCharacters gathers characters from bound refs, @tokens and matched library entries in group scenes.
  const libEntries: LocalLibraryEntry[] = [
    { localRevision: "rev-1", entry: { id: "joao", kind: "character", name: "São João", description: "Jovem.", keywords: ["João"], versions: [] } },
  ];
  const groupScenes = [
    withSceneGroupIds(makeScene("s1", "01", { text: "João caminha pela praça", generationGuidelines: "@sao_jose observa @cajado", assetRefs: [refs[0]] }), ["group-1"]),
  ];
  const chips = groupCharacters("group-1", groupScenes, groups, libEntries);
  assert.deepEqual(chips.map(c => c.mention), ["sao_jose", "cajado", "sao_joao"]);
});

test("snapshotContentSignature detects per-scene connection changes (1st group, 2nd group, removal, empty groups) without legacy false positives", () => {
  const defaults = createDefaultConnectionGroups();
  const baseState = {
    projectName: "Diario",
    connectionGroups: defaults,
    scenes: [makeScene("s1", "01"), makeScene("s2", "02")],
  };
  const sigUnconnected = snapshotContentSignature(baseState);

  // Associating scene 1 to its first group MUST change the signature so autosave triggers.
  const oneGroupState = {
    ...baseState,
    scenes: [withSceneGroupIds(makeScene("s1", "01"), ["group-1"]), makeScene("s2", "02")],
  };
  const sigOneGroup = snapshotContentSignature(oneGroupState);
  assert.notEqual(sigOneGroup, sigUnconnected, "associating a scene to its first group must trigger autosave");

  // Adding a second group to the same scene MUST also change the signature.
  const twoGroupState = {
    ...baseState,
    scenes: [withSceneGroupIds(makeScene("s1", "01"), ["group-1", "group-2"]), makeScene("s2", "02")],
  };
  const sigTwoGroups = snapshotContentSignature(twoGroupState);
  assert.notEqual(sigTwoGroups, sigOneGroup, "adding a second group to a scene must trigger autosave");

  // Legacy connectionGroupId on disk vs migrated connectionGroupIds + connectionGroupId in memory must match (no false recovery popup).
  const legacyDisk = snapshotContentSignature({
    projectName: "Diario",
    scenes: [makeScene("s1", "01", { connectionGroupId: "group-1" }), makeScene("s2", "02")],
  });
  assert.equal(legacyDisk, sigOneGroup, "legacy connectionGroupId and migrated connectionGroupIds must share the same semantic signature");

  // Deleting all groups must produce a distinct signature from default groups so autosave persists `[]`.
  const allDeletedState = {
    ...baseState,
    connectionGroups: [],
  };
  assert.notEqual(snapshotContentSignature(allDeletedState), sigUnconnected, "deleting all groups must change signature");
});

test("Ollama prompt generation path builds connected scenes/groups before branching and injects buildGroupContinuityContext", () => {
  const appSource = fs.readFileSync(path.join(process.cwd(), "src", "App.tsx"), "utf8");
  const regenIdx = appSource.indexOf("const regenLinks = getConnectedScenesForScene(nextToGenerate, scenes, connectionGroups);");
  const ollamaIdx = appSource.indexOf('const isOllama = promptRouting.provider === "ollama";');
  const ollamaCtxIdx = appSource.indexOf("const ollamaConnectedContext = buildGroupContinuityContext(", ollamaIdx);
  const serverBranchIdx = appSource.indexOf('fetch("/api/storyboard/regenerate-scene"', ollamaIdx);

  assert.ok(regenIdx > 0 && ollamaIdx > 0, "both regenLinks and isOllama must exist in App.tsx");
  assert.ok(regenIdx < ollamaIdx, "connected scenes and groups must be resolved BEFORE the Ollama branch");
  assert.ok(ollamaCtxIdx > ollamaIdx && ollamaCtxIdx < serverBranchIdx, "Ollama branch must build and inject group continuity context");

  // Ensure server.ts preserves undefined when connectionGroups is omitted (never falsely coercing to `[]`).
  const serverSource = fs.readFileSync(path.join(process.cwd(), "server.ts"), "utf8");
  assert.doesNotMatch(serverSource, /connectionGroups:\s*Array\.isArray\(connectionGroups\)\s*\?\s*connectionGroups\s*:\s*\[\]/);
});

test("smart inheritance of @characters from group instructions shares descriptions/photos, lets card version prevail, deduplicates across groups, and feeds selectReferences", () => {
  const libraryEntries: LocalLibraryEntry[] = [
    {
      localRevision: "rev-jose",
      entry: {
        id: "entry-jose",
        kind: "character",
        name: "São José",
        description: "Carpinteiro de Nazaré, olhar sereno.",
        keywords: ["José"],
        referenceImages: [
          { id: "jose-base-face", name: "jose-base.jpg", path: "images/jose-base.jpg", purpose: "identity" },
        ],
        versions: [
          {
            id: "v28",
            name: "28 anos",
            description: "Jovem carpinteiro de barba escura curta.",
            keywords: ["28 anos"],
            referenceImages: [
              { id: "jose-28-face", name: "jose-28.jpg", path: "images/jose-28.jpg", purpose: "identity" },
            ],
          },
          {
            id: "v42",
            name: "42 anos",
            description: "Homem maduro com fios grisalhos na barba.",
            keywords: ["42 anos"],
            referenceImages: [
              { id: "jose-42-face", name: "jose-42.jpg", path: "images/jose-42.jpg", purpose: "identity" },
            ],
          },
        ],
      },
    },
    {
      localRevision: "rev-maria",
      entry: {
        id: "entry-maria",
        kind: "character",
        name: "Maria",
        description: "Manto azul celeste, rosto acolhedor.",
        keywords: ["Nossa Senhora"],
        referenceImages: [
          { id: "maria-face", name: "maria-face.jpg", path: "images/maria-face.jpg", purpose: "identity" },
          { id: "maria-robe", name: "maria-robe.jpg", path: "images/maria-robe.jpg", purpose: "costume" },
        ],
        versions: [],
      },
    },
    {
      localRevision: "rev-cajado",
      entry: {
        id: "entry-cajado",
        kind: "object",
        name: "Cajado",
        description: "Madeira entalhada rústica.",
        keywords: [],
        referenceImages: [
          { id: "cajado-img", name: "cajado.jpg", path: "images/cajado.jpg", purpose: "general" },
        ],
        versions: [],
      },
    },
  ];

  const groups: ConnectionGroup[] = [
    {
      id: "group-1",
      name: "Oficina",
      color: "#D4AF37",
      instruction: "Manter @sao_jose_42_anos e @maria iluminados por luz de velas.",
    },
    {
      id: "group-2",
      name: "Jornada",
      color: "#3B82F6",
      instruction: "Mostrar @maria carregando @cajado ao amanhecer.",
    },
  ];

  // Scenario 0 (1-scene group): a group with only 1 scene does NOT share textual continuity OR inherit visual references.
  const scene1 = withSceneGroupIds(makeScene("s1", "01", { assetRefs: [] }), ["group-1"]);
  const resSolo = resolveGroupInheritedAssetRefs({ scene: scene1, allScenes: [scene1], groups, libraryEntries, strict: true });
  assert.deepEqual(resSolo.effectiveAssetRefs, [], "single-scene group must NOT inherit character references");
  assert.deepEqual(resSolo.inheritedAssetRefs, []);
  assert.deepEqual(resSolo.issues, []);

  // Scenario A (>=2 scenes in Group 1): Scene 1 has NO individual refs -> inherits both São José (42 anos) and Maria from Group 1.
  const scene1Partner = withSceneGroupIds(makeScene("s1-b", "01b", { assetRefs: [] }), ["group-1"]);
  const res1 = resolveGroupInheritedAssetRefs({ scene: scene1, allScenes: [scene1, scene1Partner], groups, libraryEntries, strict: true });
  assert.equal(scene1.assetRefs?.length, 0, "inheritance must NOT mutate scene.assetRefs");
  assert.deepEqual(res1.effectiveAssetRefs.map(r => `${r.name}${r.versionName ? `:${r.versionName}` : ""}`), ["São José:42 anos", "Maria"]);
  assert.equal(res1.inheritedAssetRefs.length, 2);

  // Selected images respect strict Version > Base hierarchy: 42-year identity replaces Base identity!
  const selected1 = selectReferences(res1.effectiveAssetRefs, libraryEntries, 0);
  const joseImgs1 = selected1[0].referenceImages.map(i => i.originalPath);
  assert.deepEqual(joseImgs1, ["images/jose-42.jpg"], "inherited 42-year version must replace Base identity without leaking adult/base photo");
  assert.deepEqual(selected1[1].referenceImages.map(i => i.originalPath), ["images/maria-face.jpg", "images/maria-robe.jpg"]);

  // Scenario B: Scene 2 binds São José (28 anos) individually -> card version PREVAILS over Group 1's @sao_jose_42_anos, while still inheriting @maria!
  const cardJose28: SceneAssetRef = {
    id: "card-jose-28",
    mention: "sao_jose_28_anos",
    kind: "character",
    name: "São José",
    description: "Carpinteiro de Nazaré, olhar sereno.",
    versionId: "v28",
    versionName: "28 anos",
    versionDescription: "Jovem carpinteiro de barba escura curta.",
    sourceId: "entry-jose",
    sourceRevision: "rev-jose",
    referenceImages: [
      { id: "jose-base-face", name: "jose-base.jpg", originalPath: "images/jose-base.jpg", url: "idb://jose-base", purpose: "identity", origin: "base" },
      { id: "jose-28-face", name: "jose-28.jpg", originalPath: "images/jose-28.jpg", url: "idb://jose-28", purpose: "identity", origin: "version" },
    ],
    overrides: { instructions: "", referenceImages: [] },
  };
  const scene2 = withSceneGroupIds(
    makeScene("s2", "02", { generationGuidelines: "@sao_jose_28_anos trabalhando na madeira", assetRefs: [cardJose28] }),
    ["group-1"]
  );
  const res2 = resolveGroupInheritedAssetRefs({ scene: scene2, allScenes: [scene1, scene2], groups, libraryEntries });
  assert.deepEqual(res2.effectiveAssetRefs.map(r => `${r.name}:${r.versionName || "base"}`), ["São José:28 anos", "Maria:base"]);
  assert.equal(res2.supersededGroupMentions.get("sao_jose_42_anos"), "São José");

  // Selection sends ONLY 28-year São José + Maria (never 42-year!).
  const selected2 = selectReferences(res2.effectiveAssetRefs, libraryEntries, 0);
  assert.deepEqual(selected2[0].referenceImages.map(i => i.originalPath), ["images/jose-28.jpg"]);
  assert.equal(selected2.some(r => r.referenceImages.some(i => i.originalPath === "images/jose-42.jpg")), false);

  // Prompt continuity strips superseded @sao_jose_42_anos so the prompt has zero conflicting @ version tags!
  const ctx2 = buildGroupContinuityContext({
    connectedScenes: [{ sceneNumber: "01", text: "Cena 1", description: "D1", prompt: "P1", sharedGroups: [groups[0]] }],
    connectedGroups: [groups[0]],
    individualGuidelines: scene2.generationGuidelines,
    assetRefs: res2.effectiveAssetRefs,
    supersededMentions: res2.supersededGroupMentions,
  });
  assert.doesNotMatch(ctx2, /@sao_jose_42_anos/, "superseded group version tag must be replaced with plain name");
  assert.match(ctx2, /Manter São José e @maria iluminados por luz de velas\./);

  // Defense-in-depth: pre-appended [ACERVO_CONTINUITY_START] in individualGuidelines must NOT falsely strip inherited @maria!
  const ctxWithBlock = buildGroupContinuityContext({
    connectedScenes: [{ sceneNumber: "02", text: "Cena 2", description: "D2", prompt: "P2", sharedGroups: [groups[0]] }],
    connectedGroups: [groups[0]],
    individualGuidelines: appendAssetContinuity("", res1.effectiveAssetRefs),
    assetRefs: res1.effectiveAssetRefs,
  });
  assert.match(ctxWithBlock, /@maria/, "continuity block inside individualGuidelines must not cause false deduplication");

  // Scenario C: Scene 3 shares BOTH Group 1 and Group 2 (>= 2 scenes in each; both mention @maria) -> Maria appears ONCE!
  const scene3 = withSceneGroupIds(makeScene("s3", "03", { assetRefs: [] }), ["group-1", "group-2"]);
  const scene3Group2Partner = withSceneGroupIds(makeScene("s3-b", "03b", { assetRefs: [] }), ["group-2"]);
  const res3 = resolveGroupInheritedAssetRefs({
    scene: scene3,
    allScenes: [scene1, scene2, scene3, scene3Group2Partner],
    groups,
    libraryEntries,
    strict: true,
  });
  assert.deepEqual(res3.effectiveAssetRefs.map(r => r.name), ["São José", "Maria", "Cajado"]);
  assert.equal(res3.effectiveAssetRefs.filter(r => r.name === "Maria").length, 1, "Maria must be sent once across multiple groups");

  // Scenario D: Portable/temporary fallback from sibling scene strips sibling private overrides.
  const tempSiblingRef: SceneAssetRef = {
    id: "temp-1",
    mention: "mensageiro",
    kind: "character",
    name: "Mensageiro",
    description: "Capa cinza gasta.",
    referenceImages: [{ id: "m1", name: "m1.png", url: "idb://temp-mensageiro", purpose: "identity" }],
    overrides: {
      instructions: "Apenas na cena 1: segurando carta selada",
      referenceImages: [{ id: "m-extra", name: "carta.png", url: "idb://temp-carta", purpose: "general" }],
    },
  };
  const portableGroups: ConnectionGroup[] = [{ id: "g-port", name: "Estrada", color: "#10B981", instruction: "Seguir @mensageiro pela colina." }];
  const siblingScene = withSceneGroupIds(makeScene("s-sib", "01", { assetRefs: [tempSiblingRef] }), ["g-port"]);
  const targetScene = withSceneGroupIds(makeScene("s-tgt", "02", { assetRefs: [] }), ["g-port"]);
  const resPortable = resolveGroupInheritedAssetRefs({
    scene: targetScene,
    allScenes: [siblingScene, targetScene],
    groups: portableGroups,
    libraryEntries: [],
  });
  assert.equal(resPortable.effectiveAssetRefs.length, 1);
  assert.equal(resPortable.effectiveAssetRefs[0].name, "Mensageiro");
  assert.equal(resPortable.effectiveAssetRefs[0].referenceImages[0].url, "idb://temp-mensageiro");
  assert.equal(resPortable.effectiveAssetRefs[0].overrides.instructions, "", "sibling scene overrides must NOT leak");
  assert.equal(resPortable.effectiveAssetRefs[0].overrides.referenceImages.length, 0);

  // Scenario E: sanitizeAssetRefsForHistory keeps card refs intact and strips raw library paths ("images/...") from inherited refs.
  const historySafe = sanitizeAssetRefsForHistory(res2.effectiveAssetRefs, scene2.assetRefs || []);
  assert.equal(historySafe.length, 2);
  assert.equal(historySafe[0].referenceImages.length, 2, "card-owned ref keeps its embedded idb:// URLs");
  assert.equal(historySafe[1].name, "Maria", "inherited ref keeps its metadata");
  assert.equal(historySafe[1].referenceImages.length, 0, "raw library-relative paths must be stripped before persisting history");
});

test("group mention diagnostics flag missing, ambiguous, and style @mentions; strict mode blocks paid generation and Copy Prompt uses group inheritance", () => {
  const libraryEntries: LocalLibraryEntry[] = [
    {
      localRevision: "rev-1",
      entry: {
        id: "pedro-apostolo",
        kind: "character",
        name: "São Pedro",
        description: "Pescador da Galileia.",
        keywords: ["discipulo"],
        referenceImages: [{ id: "p1", name: "p1.jpg", path: "images/p1.jpg", purpose: "identity" }],
        versions: [],
      },
    },
    {
      localRevision: "rev-2",
      entry: {
        id: "joao-apostolo",
        kind: "character",
        name: "São João",
        description: "Discípulo jovem.",
        keywords: ["discipulo"],
        referenceImages: [{ id: "j1", name: "j1.jpg", path: "images/j1.jpg", purpose: "identity" }],
        versions: [],
      },
    },
    {
      localRevision: "rev-3",
      entry: {
        id: "caravaggio",
        kind: "style",
        name: "Caravaggio",
        description: "Chiaroscuro dramático.",
        keywords: [],
        referenceImages: [],
        versions: [],
      },
    },
  ];

  const badGroup: ConnectionGroup = {
    id: "g-bad",
    name: "Cenáculo",
    color: "#D4AF37",
    instruction: "Mostrar @sao_pedro com @discipulo, @desconhecido e @caravaggio.",
  };
  const s1 = withSceneGroupIds(makeScene("s1", "01", { assetRefs: [] }), ["g-bad"]);
  const s2 = withSceneGroupIds(makeScene("s2", "02", { assetRefs: [] }), ["g-bad"]);

  // Live diagnostics for the Group Editor UI identify every status cleanly.
  const diagnoses = inspectGroupInstructionMentions(badGroup, [s1, s2], [badGroup], libraryEntries);
  assert.deepEqual(
    diagnoses.map(d => `${d.token}:${d.status}`),
    ["sao_pedro:resolved", "discipulo:ambiguous", "desconhecido:missing", "caravaggio:style"]
  );
  const ambig = diagnoses.find(d => d.token === "discipulo")!;
  assert.deepEqual(ambig.options?.map(o => o.mention), ["sao_pedro", "sao_joao"]);

  // One-click replacement fixes the ambiguous token cleanly.
  const fixedInstruction = replaceGroupMentionToken(badGroup.instruction!, "discipulo", "sao_joao");
  assert.equal(fixedInstruction, "Mostrar @sao_pedro com @sao_joao, @desconhecido e @caravaggio.");

  // Strict mode blocks generation on shared groups with missing / ambiguous / style @mentions.
  assert.throws(
    () => resolveGroupInheritedAssetRefs({ scene: s1, allScenes: [s1, s2], groups: [badGroup], libraryEntries, strict: true }),
    (err: unknown) => {
      assert.ok(err instanceof SceneMentionError);
      assert.match(err.message, /Cenáculo/);
      assert.match(err.message, /@caravaggio/);
      assert.match(err.message, /@discipulo/);
      assert.match(err.message, /@desconhecido/);
      return true;
    }
  );

  // Non-strict mode (e.g., clipboard copy) never throws, resolves valid refs, and surfaces issues explicitly.
  const nonStrict = resolveGroupInheritedAssetRefs({ scene: s1, allScenes: [s1, s2], groups: [badGroup], libraryEntries, strict: false });
  assert.deepEqual(nonStrict.effectiveAssetRefs.map(r => r.name), ["São Pedro"]);
  assert.deepEqual(nonStrict.issues.map(i => `${i.token}:${i.status}`), ["discipulo:ambiguous", "desconhecido:missing", "caravaggio:style"]);

  // Single-scene group does NOT throw during generation (since group is not yet shared with another scene).
  const solo = resolveGroupInheritedAssetRefs({ scene: s1, allScenes: [s1], groups: [badGroup], libraryEntries, strict: true });
  assert.deepEqual(solo.effectiveAssetRefs, []);
  assert.deepEqual(solo.issues, []);

  // Verify BOTH StoryboardCard copy handlers (`handleCopyPrompt` and `handleCopyPromptInfo`) use group inheritance
  // and paid generation call sites enforce `strict: true`.
  const cardSource = fs.readFileSync(path.join(process.cwd(), "src", "components", "StoryboardCard.tsx"), "utf8");
  const copyPromptStart = cardSource.indexOf("const handleCopyPrompt =");
  const copyInfoStart = cardSource.indexOf("const handleCopyPromptInfo =");
  assert.ok(copyPromptStart > 0 && copyInfoStart > copyPromptStart);
  const copyPromptBody = cardSource.slice(copyPromptStart, copyInfoStart);
  assert.match(copyPromptBody, /resolveGroupInheritedAssetRefs\(/, "handleCopyPrompt must resolve shared-group inherited assets");
  assert.match(copyPromptBody, /appendAssetContinuity\(rawPrompt,\s*inherited\.effectiveAssetRefs\)/);

  const appSource = fs.readFileSync(path.join(process.cwd(), "src", "App.tsx"), "utf8");
  assert.equal((appSource.match(/resolveGroupInheritedAssetRefs\(\{[\s\S]*?strict:\s*true/g) || []).length, 3, "App.tsx prompt, render, and Studio paths must use strict: true");
  assert.equal((cardSource.match(/resolveGroupInheritedAssetRefs\(\{[\s\S]*?strict:\s*true/g) || []).length, 2, "StoryboardCard direct render and chat paths must use strict: true");
});

test("unified group mention resolver keeps Grid UI and generation in sync, disambiguates duplicate temporary @mentions, and rejects silent drops past 24 elements", () => {
  // Case 1: Temporary character "Pedro" is bound as @guia on Scene 1 while Group mentions @pedro.
  // Grid UI shows green, Scene 1 (origin) MUST NOT block or duplicate Pedro, and Scene 2 inherits Pedro cleanly.
  const pedroOnS1: SceneAssetRef = {
    id: "tmp-pedro-1",
    mention: "guia",
    kind: "character",
    name: "Pedro",
    description: "Guia experiente com cajado.",
    referenceImages: [{ id: "p-img", name: "pedro.png", url: "idb://pedro-img", purpose: "identity" }],
    overrides: { instructions: "Apenas na cena 1", referenceImages: [] },
  };
  const groupPedro: ConnectionGroup = {
    id: "g-pedro",
    name: "Trilha",
    color: "#10B981",
    instruction: "Manter @pedro conduzindo o caminho.",
  };
  const s1Origin = withSceneGroupIds(makeScene("s1", "01", { assetRefs: [pedroOnS1] }), ["g-pedro"]);
  const s2Follower = withSceneGroupIds(makeScene("s2", "02", { assetRefs: [] }), ["g-pedro"]);

  const diag1 = inspectGroupInstructionMentions(groupPedro, [s1Origin, s2Follower], [groupPedro], []);
  assert.deepEqual(diag1.map(d => `${d.token}:${d.status}:${d.resolvedLabel}`), ["pedro:resolved:Pedro"]);

  // Origin scene succeeds BOTH when passed full scenes array (App.tsx) AND when passed sibling-only array (StoryboardCard.tsx).
  for (const passedScenes of [[s1Origin, s2Follower], [s2Follower]]) {
    const resOrigin = resolveGroupInheritedAssetRefs({
      scene: s1Origin,
      allScenes: passedScenes,
      groups: [groupPedro],
      libraryEntries: [],
      strict: true,
    });
    assert.equal(resOrigin.effectiveAssetRefs.length, 1, "origin scene must keep Pedro once without duplicating");
    assert.equal(resOrigin.inheritedAssetRefs.length, 0);
    assert.equal(resOrigin.supersededGroupMentions.get("pedro"), "Pedro");
    assert.deepEqual(resOrigin.issues, []);
  }

  // Follower scene cleanly inherits Pedro without Scene 1's overrides.
  const resFollower = resolveGroupInheritedAssetRefs({
    scene: s2Follower,
    allScenes: [s1Origin, s2Follower],
    groups: [groupPedro],
    libraryEntries: [],
    strict: true,
  });
  assert.equal(resFollower.effectiveAssetRefs.length, 1);
  assert.equal(resFollower.effectiveAssetRefs[0].name, "Pedro");
  assert.equal(resFollower.effectiveAssetRefs[0].overrides.instructions, "");

  // Case 2a: Two different temporary characters bound with the SAME mention (@guia) -> options MUST be distinct & unambiguous (@pedro, @joao), NEVER duplicate @guia!
  const joaoOnS2: SceneAssetRef = {
    id: "tmp-joao-2",
    mention: "guia",
    kind: "character",
    name: "João",
    description: "Guia jovem de capa azul.",
    referenceImages: [],
    overrides: { instructions: "", referenceImages: [] },
  };
  const groupAmbigGuia: ConnectionGroup = {
    id: "g-guia",
    name: "Dois Guias",
    color: "#3B82F6",
    instruction: "Acompanhar @guia na estrada.",
  };
  const sA = withSceneGroupIds(makeScene("sA", "01", { assetRefs: [pedroOnS1] }), ["g-guia"]);
  const sB = withSceneGroupIds(makeScene("sB", "02", { assetRefs: [joaoOnS2] }), ["g-guia"]);

  const diagAmbig = inspectGroupInstructionMentions(groupAmbigGuia, [sA, sB], [groupAmbigGuia], []);
  assert.equal(diagAmbig.length, 1);
  assert.equal(diagAmbig[0].status, "ambiguous");
  assert.deepEqual(
    diagAmbig[0].options,
    [
      { mention: "pedro", label: "Pedro" },
      { mention: "joao", label: "João" },
    ],
    "disambiguation options must offer distinct verified mentions instead of repeating @guia"
  );

  // Applying the suggested option immediately resolves ambiguity in BOTH Grid UI and strict generation!
  const fixedGroup: ConnectionGroup = {
    ...groupAmbigGuia,
    instruction: replaceGroupMentionToken(groupAmbigGuia.instruction!, "guia", diagAmbig[0].options![0].mention),
  };
  assert.equal(fixedGroup.instruction, "Acompanhar @pedro na estrada.");
  const diagFixed = inspectGroupInstructionMentions(fixedGroup, [sA, sB], [fixedGroup], []);
  assert.deepEqual(diagFixed.map(d => `${d.token}:${d.status}:${d.resolvedLabel}`), ["pedro:resolved:Pedro"]);
  const resB = resolveGroupInheritedAssetRefs({ scene: sB, allScenes: [sA, sB], groups: [fixedGroup], libraryEntries: [], strict: true });
  assert.deepEqual(resB.effectiveAssetRefs.map(r => r.name), ["João", "Pedro"]);

  // Case 2b: Two different temporary characters with IDENTICAL name AND IDENTICAL mention -> zero useless duplicate options, clear rename hint!
  const guiaDup1: SceneAssetRef = { id: "gd1", mention: "guia", kind: "character", name: "Guia", description: "Homem alto.", referenceImages: [], overrides: { instructions: "", referenceImages: [] } };
  const guiaDup2: SceneAssetRef = { id: "gd2", mention: "guia", kind: "character", name: "Guia", description: "Mulher idosa.", referenceImages: [], overrides: { instructions: "", referenceImages: [] } };
  const sDup1 = withSceneGroupIds(makeScene("sd1", "01", { assetRefs: [guiaDup1] }), ["g-guia"]);
  const sDup2 = withSceneGroupIds(makeScene("sd2", "02", { assetRefs: [guiaDup2] }), ["g-guia"]);
  const diagIdentical = inspectGroupInstructionMentions(groupAmbigGuia, [sDup1, sDup2], [groupAmbigGuia], []);
  assert.equal(diagIdentical[0].status, "ambiguous");
  assert.deepEqual(diagIdentical[0].options, [], "must not emit identical no-op options when names and mentions collide");
  assert.match(diagIdentical[0].message || "", /mesmo nome e menção/);

  // Case 3: Scene already at 24-element cap MUST NOT silently drop an inherited group element (blocks in strict mode, reports limit issue in non-strict mode).
  const fullCardRefs: SceneAssetRef[] = Array.from({ length: 24 }, (_, idx) => ({
    id: `card-ref-${idx}`,
    mention: `elem_${idx}`,
    kind: "object",
    name: `Elemento ${idx}`,
    description: `Desc ${idx}`,
    referenceImages: [],
    overrides: { instructions: "", referenceImages: [] },
  }));
  const extraLibEntry: LocalLibraryEntry = {
    localRevision: "rev-extra",
    entry: {
      id: "entry-maria-25",
      kind: "character",
      name: "Maria",
      description: "Manto azul.",
      keywords: [],
      referenceImages: [{ id: "m25", name: "m25.jpg", path: "images/m25.jpg", purpose: "identity" }],
      versions: [],
    },
  };
  const limitGroup: ConnectionGroup = {
    id: "g-limit",
    name: "Lotado",
    color: "#F43F5E",
    instruction: "Incluir @maria no fundo.",
  };
  const sFull = withSceneGroupIds(makeScene("s-full", "01", { assetRefs: fullCardRefs }), ["g-limit"]);
  const sFullPartner = withSceneGroupIds(makeScene("s-full-2", "02", { assetRefs: [] }), ["g-limit"]);

  assert.throws(
    () =>
      resolveGroupInheritedAssetRefs({
        scene: sFull,
        allScenes: [sFull, sFullPartner],
        groups: [limitGroup],
        libraryEntries: [extraLibEntry],
        strict: true,
      }),
    (err: unknown) => {
      assert.ok(err instanceof SceneMentionError);
      assert.match(err.message, /Lotado/);
      assert.match(err.message, /24 elementos/);
      assert.match(err.message, /@maria/);
      return true;
    },
    "strict mode must block instead of silently discarding an inherited reference beyond 24 elements"
  );

  const nonStrictLimit = resolveGroupInheritedAssetRefs({
    scene: sFull,
    allScenes: [sFull, sFullPartner],
    groups: [limitGroup],
    libraryEntries: [extraLibEntry],
    strict: false,
  });
  assert.equal(nonStrictLimit.effectiveAssetRefs.length, 24);
  assert.deepEqual(nonStrictLimit.issues.map(i => `${i.token}:${i.status}`), ["maria:limit"]);
});

test("Grid Mode applies and persists every selection immediately; Concluir, Esc, and top toggle only return to large cards", () => {
  const appSource = fs.readFileSync(path.join(process.cwd(), "src", "App.tsx"), "utf8");
  const gridSource = fs.readFileSync(path.join(process.cwd(), "src", "components", "SceneConnectionGrid.tsx"), "utf8");

  // 1. Live state (scenes + connectionGroups) is passed directly to SceneConnectionGrid (no separate unpersisted draft shadow).
  assert.match(appSource, /<SceneConnectionGrid[\s\S]*?scenes=\{scenes\}[\s\S]*?groups=\{connectionGroups\}/);
  assert.doesNotMatch(appSource, /connectionDraftScenes|connectionDraftGroups|connectionDraftMap/);

  // 2. handleChangeConnections immediately writes to live connectionGroups + scenes (which triggers autosave via snapshotContentSignature)
  // and pushes a single Undo baseline on the first change in the session.
  const changeStart = appSource.indexOf("const handleChangeConnections =");
  const closeStart = appSource.indexOf("const handleCloseConnectionMode =");
  assert.ok(changeStart > 0 && closeStart > changeStart);
  const changeBody = appSource.slice(changeStart, closeStart);
  assert.match(changeBody, /setConnectionGroups\(/);
  assert.match(changeBody, /setScenes\(prev =>/);
  assert.match(changeBody, /connectionSessionHistoryPushedRef\.current/);

  // 3. Concluir (`handleCloseConnectionMode`) and the top toolbar toggle only exit Grid Mode without discarding saved edits.
  const revertStart = appSource.indexOf("const handleRevertConnectionSession =");
  assert.ok(revertStart > closeStart);
  const closeBody = appSource.slice(closeStart, revertStart);
  assert.match(closeBody, /setIsConnectionMode\(false\)/);
  assert.doesNotMatch(closeBody, /restoreConnectionSnapshot/);
  assert.match(appSource, /if \(isConnectionMode\)\s*\{\s*handleCloseConnectionMode\(\);/);

  // 4. In SceneConnectionGrid, Escape (when no inline panel is open) and "Concluir" both call onClose (preserving saved changes).
  assert.match(gridSource, /else\s*\{\s*onClose\(\);\s*\}/);
  assert.match(gridSource, /onClick=\{onClose\}[\s\S]*?>\s*Concluir\s*<\/button>/);
});
