import test from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import { assetContinuityBlock, appendAssetContinuity, assetRefFromEntry, assetReferenceManifest, findMentionOptions, libraryImageRefs, mentionTokens, mergeAssetBindings, removeAssetMention, suggestSceneAssets, unresolvedMentions } from "../src/lib/sceneAssets";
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
