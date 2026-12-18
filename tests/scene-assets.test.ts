import test from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import { applySelectedAsset, assetContinuityBlock, appendAssetContinuity, assetRefFromEntry, assetReferenceManifest, canChooseAssetVersion, findMentionOptions, libraryImageRefs, mentionTokens, mergeAssetBindings, removeAssetMention, suggestSceneAssets, unresolvedMentions } from "../src/lib/sceneAssets";
import { createGuidelinesSyncSession, createMentionHistory, decideGuidelinesSyncCommit, recordMentionHistory, redoMentionHistory, setGuidelinesSessionFocus, undoMentionHistory } from "../src/lib/mentionHistory";
import { attachAssetVersionMenuListeners, handleVersionMenuKeyDown, type VersionMenuDomNode } from "../src/components/AssetVersionMenu";
import type { LocalLibraryEntry, SceneAssetRef } from "../src/lib/libraryTypes";
import { readSceneAssetRefs } from "../server/sceneAssets";
import { LibraryRepository } from "../server/libraryRepository";
import { readLibraryMedia, writeLibraryMedia } from "../server/libraryMedia";
import { ProjectRepository } from "../server/projectRepository";
import { snapshotContentSignature } from "../src/lib/useProjectPersistence";
import { exactMentionOptions, resolveSceneMentions, instructionShortcut } from "../src/lib/sceneAssets";
import { placeMentionPopup } from "../src/lib/instructionEditor";

const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aU1cAAAAASUVORK5CYII=";
const record = (): LocalLibraryEntry => ({ localRevision: "revision-1", entry: { id: "jose", kind: "character", name: "São José", description: "Rosto alongado; olhos castanhos.", keywords: ["José", "carpinteiro"], defaultVersionId: "adulto", versions: [
  { id: "jovem", name: "28 anos", description: "Barba curta, túnica marrom.", keywords: ["noivado"] },
  { id: "adulto", name: "42 anos", description: "Cabelos grisalhos, túnica clara.", keywords: ["adulto"] },
] } });
const ref = () => assetRefFromEntry(record(), "jovem");

test("scene mentions exclude styles and match pasted complete names, IDs, aliases and phases", async () => {
  const mother = record(); mother.entry = { ...mother.entry, id: "mother", name: "Teresinha - Mãe (Santa Zélia Martin)", keywords: [], versions: [], defaultVersionId: undefined };
  const father = record(); father.entry = { ...father.entry, id: "father", name: "Teresinha - Pai (São Luís Martin)", keywords: ["Luís Martin"], versions: [], defaultVersionId: undefined };
  const style = record(); style.entry = { ...style.entry, id: "style", name: "Pintura", kind: "style", keywords: ["pintura"], versions: [] };
  const entries = [mother, father, style];
  assert.equal(findMentionOptions(entries, "pintura").length, 0);
  assert.equal(suggestSceneAssets("pintura", entries).length, 0);
  assert.equal(findMentionOptions(entries, "teresinha_mae_santa_zelia_martin")[0].record.entry.id, "mother");
  const calls: string[] = [];
  const snapshot = async (r: LocalLibraryEntry, version?: string, refs?: SceneAssetRef[]) => { calls.push(r.entry.id); return assetRefFromEntry(r, version, refs); };
  const result = await resolveSceneMentions("@teresinha_mae_santa_zelia_martin com @teresinha_pai_sao_luis_martin e @teresinha_mae_santa_zelia_martin", [], entries, snapshot);
  assert.deepEqual(calls, ["mother", "father"]);
  assert.equal(result.assetRefs.length, 2);
  assert.deepEqual(unresolvedMentions(result.generationGuidelines, result.assetRefs), []);
  assert.equal(exactMentionOptions(entries, "Luís_Martin")[0].record.entry.id, "father");
  assert.equal(exactMentionOptions([record()], "sao_jose_28_anos")[0].versionId, "jovem");
  const repeated = await resolveSceneMentions(result.generationGuidelines, result.assetRefs, [], snapshot);
  assert.equal(repeated.assetRefs, result.assetRefs, "already saved snapshots survive an unavailable/renamed library");
  await assert.rejects(resolveSceneMentions("@pintura", [], entries, snapshot), /campo Estilo de imagem/);
});

test("ambiguous or unknown mentions request a precise choice before loading images", async () => {
  const a = record(); const b = record(); b.entry = { ...b.entry, id: "outro", name: "José do Egito" };
  let snapshots = 0;
  const snapshot = async (r: LocalLibraryEntry) => { snapshots++; return assetRefFromEntry(r); };
  await assert.rejects(resolveSceneMentions("@carpinteiro", [], [a, b], snapshot), /mais de um cadastro/);
  await assert.rejects(resolveSceneMentions("@desconhecido", [], [a], snapshot), /Não encontrei/);
  assert.equal(snapshots, 0);
  const literal = await resolveSceneMentions("nome@dominio.com @@cliente", [], [a], snapshot);
  assert.equal(literal.assetRefs.length, 0);
});

test("instruction shortcuts distinguish Prompt+Image from Prompt and ignore held keys and IME", () => {
  assert.equal(instructionShortcut({ key: "Enter", ctrlKey: true }), "prompt-image");
  assert.equal(instructionShortcut({ key: "Enter", ctrlKey: true, shiftKey: true }), "prompt");
  assert.equal(instructionShortcut({ key: "Enter", metaKey: true }), "prompt-image");
  for (const event of [{ key: "Enter" }, { key: "Enter", shiftKey: true }, { key: "Enter", ctrlKey: true, repeat: true }, { key: "Enter", ctrlKey: true, isComposing: true }]) assert.equal(instructionShortcut(event), null);
});

test("mention popup stays within the text box even at the bottom, right edge, or after scroll", () => {
  for (const [width, height, x, y] of [[320, 116, 300, 100], [180, 116, 0, 0], [600, 250, 200, 100], [320, 116, -50, -200]]) {
    const placement = placeMentionPopup(width, height, x, y, 18, 12);
    assert.ok(placement.left >= 0 && placement.top >= 0);
    assert.ok(placement.left + placement.width <= width);
    assert.ok(placement.top + placement.maxHeight <= height);
  }
});

test("@ completion handles accents and versions; unresolved mentions never become silent references", () => {
  assert.deepEqual(mentionTokens("@sao_jose encontra (@cajado). teste@dominio.com josé@dominio.com @@ignore"), ["sao_jose", "cajado"]);
  assert.equal(findMentionOptions([record()], "sao jose").length, 3);
  assert.equal(findMentionOptions([record()], "noivado")[0].versionId, "jovem");
  const a = ref();
  assert.deepEqual(unresolvedMentions(`@${a.mention} @desconhecido`, [a]), ["desconhecido"]);
  assert.equal(removeAssetMention(`@${a.mention} e @${a.mention}_2`, a.mention), `e @${a.mention}_2`);
});

test("scene snapshots select default or explicit base, isolate changes, and label every visual reference", () => {
  const source = record(); const a = assetRefFromEntry(source);
  assert.equal(a.versionId, "adulto");
  assert.equal(assetRefFromEntry(source, "__base__").versionId, undefined);
  source.entry.description = "Nova edição"; source.entry.versions[1].description = "Outra roupa";
  assert.equal(a.description, "Rosto alongado; olhos castanhos.");
  assert.match(a.versionDescription!, /gris/);
  a.referenceImages = [{ id: "face", name: "Rosto", url: png, purpose: "identity" }];
  a.overrides = { instructions: "Roupa vermelha", referenceImages: [{ id: "outfit", name: "Figurino", url: png, purpose: "costume" }] };
  const manifest = assetReferenceManifest([a]);
  assert.equal(manifest.length, 2);
  assert.ok(manifest.every(v => v.role === "asset_reference" && v.label.includes(`@${a.mention}`)));
  assert.match(manifest[0].label, /identity/); assert.match(manifest[1].label, /costume/);
  source.entry.referenceImages = [{ id: "base", name: "Base", path: "media/base.png", purpose: "identity" }];
  source.entry.versions[0].referenceImages = [{ id: "version", name: "Sheet", path: "media/version.png", purpose: "sheet" }];
  assert.deepEqual(libraryImageRefs(source.entry, "jovem").map(v => v.id), ["base", "version"]);
});

test("local suggestions respect whole words, explicit phases, active entries and ambiguity", () => {
  const a = record();
  assert.equal(suggestSceneAssets("José no noivado", [a])[0].versionId, "jovem");
  assert.equal(suggestSceneAssets("O noivado", [a])[0].versionId, "jovem");
  assert.equal(suggestSceneAssets("Josefina usa uma túnica", [a]).length, 0);
  assert.equal(suggestSceneAssets("São José", [a], [ref()]).length, 0);
  const ambiguous = suggestSceneAssets("José: noivado ou adulto", [a])[0];
  assert.equal(ambiguous.ambiguous, true); assert.equal(ambiguous.versionId, "__base__");
  const other = record(); other.entry.id = "outro-jose"; other.entry.name = "José do Egito";
  assert.ok(suggestSceneAssets("José chega", [a, other]).every(v => v.ambiguous));
  other.entry.kind = "style";
  assert.equal(suggestSceneAssets("José chega", [a, other])[0].ambiguous, false, "styles do not compete with scene elements for aliases");
});

test("continuity block is idempotent, replaces stale definitions, and gives scene adaptations priority", () => {
  const a = ref(); a.overrides.instructions = "Roupa vermelha e coroa";
  const first = appendAssetContinuity("Atravessa a sala.", [a]);
  assert.equal(appendAssetContinuity(first, [a]), first);
  assert.match(first, /SCENE ADAPTATION \(priority\): Roupa vermelha e coroa/);
  assert.match(first, /Never draw the @ labels/);
  assert.equal(appendAssetContinuity(first, []), "Atravessa a sala.");
  assert.equal(assetContinuityBlock([]), "");
});

test("merging scenes retains divergent instances and remaps only the matching @ tokens", () => {
  const a = ref(); const b = structuredClone(a); b.overrides.instructions = "Túnica vermelha";
  const second = assetRefFromEntry(record(), "jovem", [a]);
  const merged = mergeAssetBindings({ assetRefs: [a], generationGuidelines: `@${a.mention} à esquerda` }, {
    assetRefs: [b, second], generationGuidelines: `@${b.mention} à direita e @${second.mention} ao fundo`,
  });
  assert.equal(merged.assetRefs.length, 3);
  assert.equal(new Set(merged.assetRefs.map(v => v.id)).size, 3);
  assert.equal(new Set(merged.assetRefs.map(v => v.mention)).size, 3);
  assert.match(merged.generationGuidelines, new RegExp(`@${merged.assetRefs[1].mention} à direita e @${merged.assetRefs[2].mention} ao fundo`));
  assert.deepEqual(unresolvedMentions(merged.generationGuidelines, merged.assetRefs), []);
  assert.equal(mergeAssetBindings({ assetRefs: [a] }, { assetRefs: [structuredClone(a)] }).assetRefs.length, 1);
});

test("API validates snapshots and prevents unresolved cache or remote URLs from reaching generation", () => {
  const a = ref(); a.referenceImages = [{ id: "photo", url: png, purpose: "identity" }];
  assert.equal(readSceneAssetRefs([a])[0].referenceImages[0].url, png);
  assert.throws(() => readSceneAssetRefs([a, a]), /duplicadas/);
  assert.throws(() => readSceneAssetRefs(Array.from({ length: 25 }, () => a)), /24/);
  for (const url of ["idb://missing", "https://example.com/face.png", "C:\\private\\photo.png"]) {
    assert.throws(() => readSceneAssetRefs([{ ...a, referenceImages: [{ id: "x", url }] }]), /Base64/);
  }
  assert.throws(() => readSceneAssetRefs([{ ...a, mention: "jose.*" }]), /inválida/);
  assert.throws(() => readSceneAssetRefs([{ ...a, kind: "style" }]), /campo Estilo de imagem/);
});

async function fixture(t: any) {
  const scratch = path.resolve("scratch"); await fs.mkdir(scratch, { recursive: true });
  const root = await fs.mkdtemp(path.join(scratch, "scene-assets-test-"));
  t.after(async () => { assert.equal(path.dirname(path.resolve(root)), scratch); assert.ok(path.basename(root).startsWith("scene-assets-test-")); await fs.rm(root, { recursive: true, force: true }); });
  const global = path.join(root, "global"); await fs.mkdir(global);
  const a = new LibraryRepository(path.join(root, "a"), global); const b = new LibraryRepository(path.join(root, "b"), global);
  await a.initialize([]); await b.initialize([]); await a.configure(global, "Autor A"); await b.configure(global, "Autor B");
  return { root, global, a, b };
}

test("immutable media verifies signatures, deduplicates bytes and rejects corrupt files or traversal", async t => {
  const { root } = await fixture(t);
  const relative = await writeLibraryMedia(root, png);
  assert.equal(await writeLibraryMedia(root, png), relative);
  assert.match(relative, /^media\/[a-f0-9]{64}\.png$/);
  assert.deepEqual((await readLibraryMedia(root, relative)).bytes, Buffer.from(png.split(",")[1], "base64"));
  await assert.rejects(readLibraryMedia(root, "../private.png"), /inválido/);
  await assert.rejects(writeLibraryMedia(root, "data:image/png;base64,YmFk"), /inválida/);
  await fs.writeFile(path.join(root, relative), "corrupt");
  await assert.rejects(readLibraryMedia(root, relative), /corrompida/);
});

test("publish/pull transfers base and version photos before definitions; preview never replaces entries", async t => {
  const { global, a, b } = await fixture(t); const entry = record().entry;
  const { path: mediaPath } = await a.uploadImage(png);
  entry.referenceImages = [{ id: "face", name: "Rosto", path: mediaPath, purpose: "identity" }];
  entry.versions[0].referenceImages = [{ id: "sheet", name: "Ficha", path: mediaPath, purpose: "sheet" }];
  await a.save(entry, null); await a.publishNew([entry.id]);
  const files = await fs.readdir(path.join(global, "personagens", entry.id, "revisions"));
  const revision = await fs.readFile(path.join(global, "personagens", entry.id, "revisions", files[0]), "utf8");
  assert.equal(JSON.parse(revision).schemaVersion, 2); assert.ok(!revision.includes("base64,"));
  const preview = await b.preview("pull"); assert.equal(preview.changes[0].blocked, undefined);
  assert.equal((await b.read()).entries.length, 0);
  assert.equal((await b.image(mediaPath)).dataUrl, png);
  await b.apply(preview.token, [entry.id]);
  assert.deepEqual((await b.read()).entries[0].entry, entry);
  // Drive loss after pulling does not affect the local photo.
  await fs.unlink(path.join(global, mediaPath));
  assert.equal((await b.image(mediaPath)).dataUrl, png);
});

test("incomplete Drive photo sync blocks pulling without changing the existing local entry", async t => {
  const { global, a, b } = await fixture(t); const entry = record().entry;
  const image = await a.uploadImage(png);
  entry.referenceImages = [{ id: "face", name: "Rosto", path: image.path, purpose: "identity" }];
  await a.save(entry, null); await a.publishNew([entry.id]);
  await fs.unlink(path.join(global, image.path));
  const preview = await b.preview("pull");
  assert.match(preview.changes[0].blocked!, /referências globais/);
  await assert.rejects(b.apply(preview.token, [entry.id]), /conflito/);
  assert.equal((await b.read()).entries.length, 0);
});

test("project documents keep nested reference snapshots, overrides and image-history media independently of the library", async t => {
  const { root } = await fixture(t); const repository = new ProjectRepository(root);
  const a = ref(); a.referenceImages = [{ id: "face", url: png, purpose: "identity" }];
  a.overrides = { instructions: "Túnica vermelha", referenceImages: [{ id: "outfit", url: png, purpose: "costume" }] };
  const created = await repository.create({ projectName: "Continuidade", scenes: [{ id: "scene", assetRefs: [a], generationGuidelines: `@${a.mention}`, imageVersions: [{ id: "v1", url: png, assetRefsUsed: [a] }] }] });
  const loaded = await repository.load(created.location.id); const scene = loaded.data.scenes[0];
  assert.match(scene.assetRefs[0].referenceImages[0].url, /^\/api\/project-documents\//);
  assert.equal(scene.assetRefs[0].overrides.instructions, "Túnica vermelha");
  assert.equal(scene.imageVersions[0].assetRefsUsed[0].referenceImages[0].url, scene.assetRefs[0].referenceImages[0].url);
  const key = scene.assetRefs[0].overrides.referenceImages[0].url.split("/").pop();
  assert.deepEqual(await fs.readFile((await repository.asset(created.location.id, key)).file), Buffer.from(png.split(",")[1], "base64"));
  const savedJson = await fs.readFile(path.join(created.location.root, created.location.fileName), "utf8");
  assert.ok(!savedJson.includes("base64,")); assert.ok(!savedJson.includes("idb://"));
  const copy = await repository.saveAs(created.location.id, "Cópia", loaded.data);
  assert.equal(copy.data.scenes[0].assetRefs[0].versionName, "28 anos");
  const signature = snapshotContentSignature(loaded.data);
  scene.assetRefs[0].overrides.instructions = "Outra roupa";
  assert.notEqual(snapshotContentSignature(loaded.data), signature);
});

test("mentionHistory groups continuous typing, preserves cursor/selection on undo/redo and keeps mentions discrete", () => {
  const initial = createMentionHistory("Cena final", [], { start: 4, end: 4 });
  let state = initial;
  const typed = " noturna";
  let text = "Cena final";
  let pos = 4;
  for (let i = 0; i < typed.length; i++) {
    const ch = typed[i];
    const nextText = text.slice(0, pos) + ch + text.slice(pos);
    state = recordMentionHistory(state, {
      value: nextText,
      refs: [],
      beforeSelection: { start: pos, end: pos },
      afterSelection: { start: pos + 1, end: pos + 1 },
      now: 1000 + i * 60,
    });
    text = nextText;
    pos += 1;
  }
  assert.equal(state.past.length, 2, "rapid contiguous typing collapses into one undo step");
  assert.equal(state.past[1].value, "Cena noturna final");

  // Long typing (> 100 chars) in one burst still keeps initial state intact.
  const longStart = state;
  for (let i = 0; i < 110; i++) {
    const nextText = text.slice(0, pos) + "a" + text.slice(pos);
    state = recordMentionHistory(state, {
      value: nextText,
      refs: [],
      beforeSelection: { start: pos, end: pos },
      afterSelection: { start: pos + 1, end: pos + 1 },
      now: 1500 + i * 20,
    });
    text = nextText;
    pos += 1;
  }
  assert.equal(state.past.length, longStart.past.length);
  const undoneLong = undoMentionHistory(state)!;
  assert.equal(undoneLong.entry.value, "Cena final");
  assert.deepEqual(undoneLong.entry.selection, { start: 4, end: 4 }, "cursor returns to edit site, not end of text");

  // Redo restores the typed burst and exact caret position after the edit.
  const redone = redoMentionHistory(undoneLong.state)!;
  assert.equal(redone.entry.value, text);
  assert.deepEqual(redone.entry.selection, { start: pos, end: pos });

  // Pause >= 750ms or adding a ref creates a separate discrete step.
  const addedRef = ref();
  const withMention = recordMentionHistory(undoneLong.state, {
    value: `Cena @${addedRef.mention} final`,
    refs: [addedRef],
    beforeSelection: { start: 4, end: 4 },
    afterSelection: { start: 4 + addedRef.mention.length + 2, end: 4 + addedRef.mention.length + 2 },
    kind: "discrete",
    now: 5000,
  });
  assert.equal(withMention.past.length, 2);
  const undoMention = undoMentionHistory(withMention)!;
  assert.equal(undoMention.entry.value, "Cena final");
  assert.deepEqual(undoMention.entry.refs, []);
  assert.deepEqual(undoMention.entry.selection, { start: 4, end: 4 });
});

test("applySelectedAsset re-validates @query bounds, mention uniqueness and 24-item cap against live scene state", () => {
  const source = record();
  const snap = assetRefFromEntry(source, "jovem");

  // Normal in-place replacement avoids double spaces and places cursor right after the space.
  const normal = applySelectedAsset("Olhar @jos no campo", [], snap, {
    replaceQuery: true, queryStart: 6, queryEnd: 10, expectedToken: "@jos",
  });
  assert.equal(normal.text, `Olhar @${snap.mention} no campo`);
  assert.equal(normal.cursor, 6 + snap.mention.length + 2);
  assert.equal(normal.refs.length, 1);

  // If external update modified text while snapshotAsset awaited, never slice mid-word: append safely instead.
  const concurrentText = applySelectedAsset("Texto alterado externamente", [], snap, {
    replaceQuery: true, queryStart: 6, queryEnd: 10, expectedToken: "@jos",
  });
  assert.equal(concurrentText.text, `Texto alterado externamente @${snap.mention} `);
  assert.equal(concurrentText.refs.length, 1);

  // Boundary check: if external update extended "@jos" into "@jose" or "@jos_2", never slice prefix leaving stray suffix ("e" / "_2").
  const extendedRight = applySelectedAsset("Olhar @jose", [], snap, {
    replaceQuery: true, queryStart: 6, queryEnd: 10, expectedToken: "@jos",
  });
  assert.equal(extendedRight.text, `Olhar @jose @${snap.mention} `);
  assert.ok(!extendedRight.text.includes(`@${snap.mention} e`), "must not leave trailing 'e' from @jose");

  const extendedUnderscore = applySelectedAsset("Olhar @jos_2", [], snap, {
    replaceQuery: true, queryStart: 6, queryEnd: 10, expectedToken: "@jos",
  });
  assert.equal(extendedUnderscore.text, `Olhar @jos_2 @${snap.mention} `);

  // Boundary check on the left: "a@jos" or "@@jos" must not be replaced in place.
  const gluedLeft = applySelectedAsset("email a@jos fim", [], snap, {
    replaceQuery: true, queryStart: 7, queryEnd: 11, expectedToken: "@jos",
  });
  assert.equal(gluedLeft.text, `email a@jos fim @${snap.mention} `);

  const escapedLeft = applySelectedAsset("@@jos fim", [], snap, {
    replaceQuery: true, queryStart: 1, queryEnd: 5, expectedToken: "@jos",
  });
  assert.equal(escapedLeft.text, `@@jos fim @${snap.mention} `);

  // Valid non-word punctuation boundaries still replace cleanly in place.
  const punctuated = applySelectedAsset("Olhar (@jos), fim", [], snap, {
    replaceQuery: true, queryStart: 7, queryEnd: 11, expectedToken: "@jos",
  });
  assert.equal(punctuated.text, `Olhar (@${snap.mention} ), fim`);

  // If concurrent update added the same mention slug, deduplicate against live refs.
  const existing = assetRefFromEntry(source, "jovem");
  const concurrentMention = applySelectedAsset(`@${existing.mention} caminha`, [existing], snap);
  assert.equal(concurrentMention.refs.length, 2);
  assert.notEqual(concurrentMention.refs[1].mention, existing.mention);
  assert.equal(concurrentMention.refs[1].mention, `${existing.mention}_2`);

  // If concurrent update already reached 24 elements, reject cleanly after await.
  const fullRefs = Array.from({ length: 24 }, (_, idx) => ({ ...assetRefFromEntry(source, "jovem"), id: `r-${idx}`, mention: `item_${idx}` }));
  const fullText = fullRefs.map(r => `@${r.mention}`).join(" ");
  assert.throws(() => applySelectedAsset(fullText, fullRefs, snap), /24 elementos/);
});

test("mentionHistory does not merge typing immediately after Undo or Redo into the restored operation", () => {
  let state = createMentionHistory("", [], { start: 0, end: 0 });
  // Reproduce: type 'a' -> delete -> undo -> rapidly type 'b' -> undo => MUST return to 'a', NOT ''!
  state = recordMentionHistory(state, { value: "a", refs: [], beforeSelection: { start: 0, end: 0 }, afterSelection: { start: 1, end: 1 }, now: 1000 });
  state = recordMentionHistory(state, { value: "", refs: [], beforeSelection: { start: 1, end: 1 }, afterSelection: { start: 0, end: 0 }, now: 1100 });
  const afterUndo = undoMentionHistory(state)!;
  assert.equal(afterUndo.entry.value, "a");

  state = recordMentionHistory(afterUndo.state, { value: "ab", refs: [], beforeSelection: { start: 1, end: 1 }, afterSelection: { start: 2, end: 2 }, now: 1200 });
  // Continuing to type 'c' rapidly after 'b' still coalesces into the new 'bc' operation.
  state = recordMentionHistory(state, { value: "abc", refs: [], beforeSelection: { start: 2, end: 2 }, afterSelection: { start: 3, end: 3 }, now: 1260 });
  const undoAfterType = undoMentionHistory(state)!;
  assert.equal(undoAfterType.entry.value, "a", "Undo after typing post-Undo must stop at 'a', not wipe it to ''");
  assert.deepEqual(undoAfterType.entry.selection, { start: 1, end: 1 });

  // Typing immediately after Redo also starts a separate operation instead of mutating the redone step.
  const redone = redoMentionHistory(undoAfterType.state)!;
  assert.equal(redone.entry.value, "abc");
  const afterRedoType = recordMentionHistory(redone.state, { value: "abcd", refs: [], beforeSelection: { start: 3, end: 3 }, afterSelection: { start: 4, end: 4 }, now: 1320 });
  const undoPostRedo = undoMentionHistory(afterRedoType)!;
  assert.equal(undoPostRedo.entry.value, "abc");
  assert.deepEqual(undoPostRedo.entry.selection, { start: 3, end: 3 });
});

test("integration: local MentionEditor Undo/Redo and 12-slot global history stay coordinated across fast and multi-pause edits", () => {
  // Faithful harness of App.tsx global history (cap 12) + StoryboardCard GuidelinesSyncSession + MentionHistory.
  const createHarness = (initialText: string, initialGlobalUndo: string[] = [], initialGlobalRedo: string[] = []) => {
    let appText = initialText;
    let appRefs: SceneAssetRef[] = [];
    let globalUndo = [...initialGlobalUndo];
    let globalRedo = [...initialGlobalRedo];
    let updateCalls = 0;

    const session = createGuidelinesSyncSession(appText, appRefs);
    let local = createMentionHistory(appText, appRefs, { start: appText.length, end: appText.length });
    let draftText = appText;
    let draftRefs = appRefs;

    const appUpdate = (nextText: string, nextRefs: SceneAssetRef[], options?: { skipHistory?: boolean }) => {
      updateCalls++;
      if (!options?.skipHistory) {
        globalUndo = [...globalUndo.slice(-11), appText];
        globalRedo = [];
      }
      appText = nextText;
      appRefs = nextRefs;
    };

    const commit = (text: string, refs: SceneAssetRef[], options?: { skipHistory?: boolean }) => {
      draftText = text;
      draftRefs = refs;
      const decision = decideGuidelinesSyncCommit(session, text, refs, options?.skipHistory);
      if (decision.shouldUpdate) {
        appUpdate(text, refs, decision.skipHistory ? { skipHistory: true } : undefined);
      }
    };

    return {
      focus: () => setGuidelinesSessionFocus(session, true),
      blur: () => { commit(draftText, draftRefs); setGuidelinesSessionFocus(session, false); },
      typeLocal: (append: string, now: number) => {
        const start = draftText.length;
        draftText += append;
        local = recordMentionHistory(local, {
          value: draftText,
          refs: draftRefs,
          beforeSelection: { start, end: start },
          afterSelection: { start: draftText.length, end: draftText.length },
          now,
        });
      },
      fireDebounce500ms: () => commit(draftText, draftRefs),
      localUndo: () => {
        const step = undoMentionHistory(local);
        if (!step) return;
        local = step.state;
        commit(step.entry.value, step.entry.refs, { skipHistory: true });
      },
      localRedo: () => {
        const step = redoMentionHistory(local);
        if (!step) return;
        local = step.state;
        commit(step.entry.value, step.entry.refs, { skipHistory: true });
      },
      globalUndo: () => {
        if (!globalUndo.length) return;
        const previous = globalUndo[globalUndo.length - 1];
        globalRedo = [...globalRedo.slice(-11), appText];
        globalUndo = globalUndo.slice(0, -1);
        appText = previous;
        session.lastSyncedText = previous;
        draftText = previous;
        local = createMentionHistory(previous, appRefs);
      },
      state: () => ({ appText, draftText, globalUndo: [...globalUndo], globalRedo: [...globalRedo], updateCalls }),
    };
  };

  // Case 1 (Bug #1 regression): Start 'A' -> type 'B' (<500ms) -> local Undo -> local Redo -> blur.
  // Result 'AB' MUST have a global Undo entry so Global Undo can revert it back to 'A'.
  const fastRedo = createHarness("A", ["S0"], ["R0"]);
  fastRedo.focus();
  fastRedo.typeLocal("B", 1000);
  fastRedo.localUndo();
  assert.equal(fastRedo.state().updateCalls, 0, "undoing before 500ms debounce touches neither App nor global Redo");
  assert.deepEqual(fastRedo.state().globalRedo, ["R0"]);
  fastRedo.localRedo();
  fastRedo.blur();
  assert.equal(fastRedo.state().appText, "AB");
  assert.deepEqual(fastRedo.state().globalUndo, ["S0", "A"]);
  fastRedo.globalUndo();
  assert.equal(fastRedo.state().appText, "A", "Global Undo must revert fast Undo->Redo edit back to 'A'");

  // Case 2: Fast type (<500ms) -> local Undo -> blur (no Redo) must leave global Undo & Redo untouched.
  const fastCancel = createHarness("A", ["S0"], ["R0"]);
  fastCancel.focus();
  fastCancel.typeLocal("B", 1000);
  fastCancel.localUndo();
  fastCancel.blur();
  assert.equal(fastCancel.state().appText, "A");
  assert.equal(fastCancel.state().updateCalls, 0);
  assert.deepEqual(fastCancel.state().globalUndo, ["S0"]);
  assert.deepEqual(fastCancel.state().globalRedo, ["R0"]);

  // Case 3: Multiple pauses (>500ms) and 15 repeated local Undo/Redos consume at most ONE global Undo slot.
  const longSession = createHarness("A", ["S0"]);
  longSession.focus();
  longSession.typeLocal("B", 1000);
  longSession.fireDebounce500ms();
  longSession.typeLocal("C", 2500);
  longSession.fireDebounce500ms();
  for (let i = 0; i < 15; i++) {
    longSession.localUndo();
    longSession.localRedo();
  }
  longSession.blur();
  assert.equal(longSession.state().appText, "ABC");
  assert.deepEqual(longSession.state().globalUndo, ["S0", "A"], "focus session must consume only 1 of the 12 global Undo slots");
});

test("AssetVersionMenu real listeners: external scroll closes, internal scroll keeps open, Esc closes before parent modal and works on empty menus", () => {
  type ListenerRecord = { type: string; fn: (e: Event) => void; capture: boolean };
  const makeDomTarget = () => {
    const listeners: ListenerRecord[] = [];
    return {
      listeners,
      addEventListener(type: string, fn: any, options?: boolean | AddEventListenerOptions) {
        const capture = typeof options === "boolean" ? options : Boolean(options?.capture);
        listeners.push({ type, fn, capture });
      },
      removeEventListener(type: string, fn: any, options?: boolean | AddEventListenerOptions) {
        const capture = typeof options === "boolean" ? options : Boolean(options?.capture);
        const idx = listeners.findIndex(l => l.type === type && l.fn === fn && l.capture === capture);
        if (idx >= 0) listeners.splice(idx, 1);
      },
    };
  };

  // Enforces real DOM phase order: capture on ancestor -> target/modal -> bubble on ancestor.
  const dispatchTree = (
    ancestor: ReturnType<typeof makeDomTarget>,
    event: { type: string; target?: unknown; key?: string; prevented?: boolean; stopped?: boolean; stoppedImmediate?: boolean; preventDefault(): void; stopPropagation(): void; stopImmediatePropagation(): void },
    modalHandler?: (e: any) => void
  ) => {
    for (const l of [...ancestor.listeners].filter(item => item.type === event.type && item.capture)) {
      if (event.stoppedImmediate) break;
      l.fn(event as unknown as Event);
    }
    if (!event.stopped && modalHandler) modalHandler(event);
    if (!event.stopped) {
      for (const l of [...ancestor.listeners].filter(item => item.type === event.type && !item.capture)) {
        if (event.stoppedImmediate) break;
        l.fn(event as unknown as Event);
      }
    }
  };
  const makeEvent = <T extends Record<string, unknown> = {}>(type: string, extra?: T) => ({
    type,
    ...(extra as T),
    prevented: false,
    stopped: false,
    stoppedImmediate: false,
    preventDefault() { this.prevented = true; },
    stopPropagation() { this.stopped = true; },
    stopImmediatePropagation() { this.stopped = true; this.stoppedImmediate = true; },
  });

  const doc = makeDomTarget();
  const win = makeDomTarget();
  let focusedNode: unknown = null;
  let closeCount = 0;

  const anchorNode: VersionMenuDomNode = {
    contains: target => target === anchorNode,
    focus: () => { focusedNode = anchorNode; },
  };
  const btn1: VersionMenuDomNode = { contains: t => t === btn1, focus: () => { focusedNode = btn1; } };
  const btn2: VersionMenuDomNode = { contains: t => t === btn2, focus: () => { focusedNode = btn2; } };
  const btn3: VersionMenuDomNode = { contains: t => t === btn3, focus: () => { focusedNode = btn3; } };
  const externalScrollBox = {};
  const outsideElement = {};

  const menuWithButtons: VersionMenuDomNode = {
    contains: target => target === menuWithButtons || target === btn1 || target === btn2 || target === btn3,
    focus: () => { focusedNode = menuWithButtons; },
    querySelector: (<T = unknown>(selector: string) => (selector === "button" ? (btn1 as unknown as T) : null)),
    querySelectorAll: (<T = unknown>(selector: string) => (selector === "button" ? ([btn1, btn2, btn3] as unknown as T[]) : [])),
  };

  let parentModalReceivedEscape = false;
  const modalOnKeyDown = (e: any) => {
    if (e.key === "Escape") parentModalReceivedEscape = true;
  };

  const detach = attachAssetVersionMenuListeners({
    menu: menuWithButtons,
    anchor: anchorNode,
    onClose: () => { closeCount++; },
    doc: doc as any,
    win: win as any,
  });
  assert.equal(focusedNode, btn1, "initial focus moves to first version button");
  assert.ok(win.listeners.some(l => l.type === "scroll" && l.capture), "scroll listener must use capture phase to detect modal container scroll");
  assert.ok(doc.listeners.some(l => l.type === "keydown" && l.capture), "Escape listener must use capture phase to intercept before parent modals");

  // Keyboard navigation across version items.
  handleVersionMenuKeyDown(makeEvent("keydown", { key: "ArrowDown" }), { menu: menuWithButtons, anchor: anchorNode, onClose: () => closeCount++, activeElement: focusedNode });
  assert.equal(focusedNode, btn2);
  handleVersionMenuKeyDown(makeEvent("keydown", { key: "End" }), { menu: menuWithButtons, anchor: anchorNode, onClose: () => closeCount++, activeElement: focusedNode });
  assert.equal(focusedNode, btn3);
  handleVersionMenuKeyDown(makeEvent("keydown", { key: "Home" }), { menu: menuWithButtons, anchor: anchorNode, onClose: () => closeCount++, activeElement: focusedNode });
  assert.equal(focusedNode, btn1);

  // Scroll originating inside menu itself MUST NOT close the menu.
  dispatchTree(win, makeEvent("scroll", { target: menuWithButtons }));
  assert.equal(closeCount, 0, "scrolling inside the version list must keep the menu open");

  // Scroll on page or modal scroll container MUST close the menu.
  dispatchTree(win, makeEvent("scroll", { target: externalScrollBox }));
  assert.equal(closeCount, 1, "scrolling an external container must close the menu");

  // Pointerdown inside menu or anchor keeps menu open; outside closes it.
  dispatchTree(doc, makeEvent("pointerdown", { target: btn2 }));
  assert.equal(closeCount, 1);
  dispatchTree(doc, makeEvent("pointerdown", { target: outsideElement }));
  assert.equal(closeCount, 2);

  detach();

  // Empty/temporary menu (no buttons): focuses container, handles Arrow keys safely, and Esc closes without leaking to parent modal.
  const emptyMenu: VersionMenuDomNode = {
    contains: target => target === emptyMenu,
    focus: () => { focusedNode = emptyMenu; },
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  const detachEmpty = attachAssetVersionMenuListeners({
    menu: emptyMenu,
    anchor: anchorNode,
    onClose: () => { closeCount++; },
    doc: doc as any,
    win: win as any,
  });
  assert.equal(focusedNode, emptyMenu, "empty menu focuses its container when no buttons exist");
  handleVersionMenuKeyDown(makeEvent("keydown", { key: "ArrowDown" }), { menu: emptyMenu, anchor: anchorNode, onClose: () => closeCount++, activeElement: focusedNode });
  assert.equal(focusedNode, emptyMenu);

  const escEvent = makeEvent("keydown", { key: "Escape" });
  dispatchTree(doc, escEvent, modalOnKeyDown);
  assert.equal(closeCount, 3, "Escape closes even an empty/temporary version menu");
  assert.equal(escEvent.prevented, true);
  assert.equal(escEvent.stopped, true);
  assert.equal(focusedNode, anchorNode, "Escape restores focus back to the anchor element");
  assert.equal(parentModalReceivedEscape, false, "Escape capture stops before closing a parent modal");

  detachEmpty();
  assert.equal(doc.listeners.length, 0);
  assert.equal(win.listeners.length, 0);
  dispatchTree(win, makeEvent("scroll", { target: externalScrollBox }));
  assert.equal(closeCount, 3);
});

test("canChooseAssetVersion hides version menu trigger for temporary entries and library entries without versions", () => {
  const withVersions = record();
  const noVersions: LocalLibraryEntry = { localRevision: "r1", entry: { id: "cajado", kind: "object", name: "Cajado", description: "Madeira.", keywords: [], versions: [] } };
  const tempRef: SceneAssetRef = { id: "t1", mention: "cajado_temp", kind: "object", name: "Cajado", description: "", referenceImages: [], overrides: { instructions: "", referenceImages: [] } };
  const noVerRef = assetRefFromEntry(noVersions);
  const withVerRef = assetRefFromEntry(withVersions, "jovem");
  const missingSourceRef = { ...withVerRef, sourceId: "removido" };

  assert.equal(canChooseAssetVersion(tempRef, [withVersions, noVersions]), false);
  assert.equal(canChooseAssetVersion(noVerRef, [withVersions, noVersions]), false);
  assert.equal(canChooseAssetVersion(missingSourceRef, [withVersions, noVersions]), false);
  assert.equal(canChooseAssetVersion(withVerRef, [withVersions, noVersions]), true);
});
