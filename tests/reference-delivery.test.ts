import test from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { LibraryRepository } from "../server/libraryRepository";
import { selectReferences } from "../src/lib/referenceSelection";
import { requestAssetRefs } from "../src/lib/assetImages";
import type { SceneAssetRef, SceneReferenceImage, LocalLibraryEntry } from "../src/lib/libraryTypes";

const photo = (id: string, purpose: SceneReferenceImage["purpose"] = "general", origin: SceneReferenceImage["origin"] = "base"): SceneReferenceImage =>
  ({ id, purpose, origin, url: "idb://" + id });
const actor = (id: string): SceneAssetRef => ({
  id, name: id, mention: id, kind: "character", description: "", versionId: "young",
  referenceImages: [photo("base"), photo("face", "identity"), photo("older", "costume"),
    photo("young", "identity", "version"), photo("tunic", "costume", "version"), photo("view", "general", "version")],
  overrides: { instructions: "blue", referenceImages: [] },
});

test("scene and version override matching purposes without altering the project", async () => {
  const ref = actor("one");
  ref.overrides.referenceImages.push(photo("blue", "costume"));
  const before = structuredClone(ref);
  const [selected] = selectReferences([ref]);
  assert.deepEqual(selected.referenceImages.map(i => i.id), ["young", "view"]);
  assert.deepEqual(selected.overrides.referenceImages.map(i => i.id), ["blue"]);
  const [text] = await requestAssetRefs([ref], false);
  assert.equal(text.referenceImages.length + text.overrides.referenceImages.length, 0);
  assert.equal(text.overrides.instructions, "blue");
  assert.deepEqual(ref, before);
});

test("legacy snapshots inherit provenance only from their own revision", () => {
  const ref = actor("one");
  ref.sourceId = "actor"; ref.sourceRevision = "old";
  ref.referenceImages = [photo("a"), photo("b"), photo("c"), photo("d")].map(({origin, ...rest}) => rest);
  const images = ref.referenceImages.map(i => ({ id: i.id, path: "media/" + i.id, name: i.id, purpose: "general" as const }));
  const record: LocalLibraryEntry = { localRevision: "old", entry: { id: "actor", kind: "character", name: "A", description: "", keywords: [],
    referenceImages: images.slice(0, 2), versions: [{ id: "young", name: "Y", description: "", keywords: [], referenceImages: images.slice(2) }] } };
  assert.deepEqual(selectReferences([ref], [record])[0].referenceImages.map(i => i.id), ["c","d"]);
  record.localRevision = "new";
  assert.ok(selectReferences([ref], [record])[0].referenceImages.every(i => !i.originalPath));
});

test("reserved Studio slots leave each actor a primary reference before extra views", () => {
  const refs = [actor("a"), actor("b"), actor("c")];
  assert.deepEqual(selectReferences(refs, [], 12).map(r => r.referenceImages.length), [2,1,1]);
  assert.throws(() => selectReferences(refs, [], 14), /uma referência por elemento/);
  refs[0].referenceImages = [photo("same"), photo("same"), photo("other"), photo("last")];
  assert.deepEqual(selectReferences(refs)[0].referenceImages.map(i => i.id), ["same", "other"]);
});

test("saved originals remain byte-identical, alpha and ratio survive, cache rebuilds for existing entries", async t => {
  const root = await fs.mkdtemp(path.resolve("scratch", "delivery-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const repo = new LibraryRepository(root);
  const data = await sharp({ create: { width: 2400, height: 1200, channels: 4, background: "#eecc8880" } }).png().toBuffer();
  const original = "data:image/png;base64," + data.toString("base64");
  const image = await repo.uploadImage(original);
  await repo.save({ id: "actor", name: "A", kind: "character", description: "", keywords: [], versions: [],
    referenceImages: [{ ...image, id: "one", name: "one", purpose: "identity" }] }, null);
  const folder = path.join(root, "library_local", "generation", "entry-actor");
  const [name] = await fs.readdir(folder);
  const file = path.join(folder, name);
  const meta = await sharp(await fs.readFile(file)).metadata();
  assert.deepEqual([meta.width, meta.height, meta.hasAlpha], [1024,512,true]);
  const time = (await fs.stat(file)).mtimeMs;
  await repo.warmDeliveryImages();
  assert.equal((await fs.stat(file)).mtimeMs, time);
  await fs.unlink(file);
  await repo.warmDeliveryImages();
  assert.equal((await repo.delivery("actor", image.path)).dataUrl, "data:image/webp;base64," + (await fs.readFile(file)).toString("base64"));
  assert.equal((await repo.image(image.path)).dataUrl, original);
  await assert.rejects(repo.delivery("../escape", image.path));
});

test("version/base selection keeps Base face for costume-only versions, blocks adult leaks into holistic versions, and honors secondary angles", () => {
  // 1. Version has ONLY costume; Base has general face -> keeps Base face at Rank 0 (survives 1-slot pressure!) alongside version costume.
  const costumeOnly: SceneAssetRef = {
    id: "c1", name: "José", mention: "jose", kind: "character", description: "", versionId: "festa",
    referenceImages: [photo("base-face", "general", "base"), photo("festa-tunic", "costume", "version")],
    overrides: { instructions: "", referenceImages: [] },
  };
  assert.deepEqual(selectReferences([costumeOnly])[0].referenceImages.map(i => i.id), ["base-face", "festa-tunic"]);
  assert.deepEqual(
    selectReferences([costumeOnly], [], 15)[0].referenceImages.map(i => i.id),
    ["base-face"],
    "with only 1 slot available, character face/identity MUST take priority over costume"
  );

  // 2. Base has adult identity & Version has child identity -> Version identity completely replaces Base identity (NEVER sends both faces!).
  const childIdentityVersion: SceneAssetRef = {
    id: "c1b", name: "Teresinha", mention: "teresinha_id", kind: "character", description: "", versionId: "infantil",
    referenceImages: [photo("adult-face", "identity", "base"), photo("child-face", "identity", "version")],
    overrides: { instructions: "", referenceImages: [] },
  };
  assert.deepEqual(selectReferences([childIdentityVersion])[0].referenceImages.map(i => i.id), ["child-face"]);
  assert.deepEqual(
    selectReferences([childIdentityVersion], [], 0, { maxPerAsset: 4, fillSamePurpose: true })[0].referenceImages.map(i => i.id),
    ["child-face"],
    "sheet generation for child version MUST NEVER pull superseded adult Base identity"
  );

  // 3. Version has holistic general views (e.g. child phase); Base has adult identity & costume -> must NOT leak Base adult photos.
  const childVersion: SceneAssetRef = {
    id: "c2", name: "Teresinha", mention: "teresinha", kind: "character", description: "", versionId: "10anos",
    referenceImages: [
      photo("adult-face", "identity", "base"),
      photo("adult-habit", "costume", "base"),
      photo("child-1", "general", "version"),
      photo("child-2", "general", "version"),
    ],
    overrides: { instructions: "", referenceImages: [] },
  };
  assert.deepEqual(selectReferences([childVersion])[0].referenceImages.map(i => i.id), ["child-1", "child-2"]);

  // 4. Two identity angles (front + profile) from the SAME winning tier -> keeps both, never pulling superseded Base identity.
  const twoFaces: SceneAssetRef = {
    id: "c3", name: "Maria", mention: "maria", kind: "character", description: "", versionId: "v1",
    referenceImages: [photo("old-base", "identity", "base"), photo("front", "identity", "version"), photo("profile", "identity", "version")],
    overrides: { instructions: "", referenceImages: [] },
  };
  assert.deepEqual(selectReferences([twoFaces])[0].referenceImages.map(i => i.id), ["front", "profile"]);

  // 5. Two explicit scene overrides + TWO Acervo purposes (identity + sheet) -> keeps primary identity AND BOTH scene overrides.
  const withSceneExtras: SceneAssetRef = {
    id: "c4", name: "Pedro", mention: "pedro", kind: "character", description: "",
    referenceImages: [photo("face", "identity", "base"), photo("sheet", "sheet", "base")],
    overrides: { instructions: "", referenceImages: [photo("scene-1", "costume"), photo("scene-2", "costume")] },
  };
  const [pickedExtras] = selectReferences([withSceneExtras]);
  assert.deepEqual(pickedExtras.overrides.referenceImages.map(i => i.id), ["scene-1", "scene-2"]);
  assert.deepEqual(pickedExtras.referenceImages.map(i => i.id), ["face"]);

  // 6. Sheet generation mode can use up to 4 uploaded general angles from the winning tier.
  const sheetCandidate: SceneAssetRef = {
    id: "c5", name: "Anjo", mention: "anjo", kind: "character", description: "",
    referenceImages: [photo("g1"), photo("g2"), photo("g3"), photo("g4"), photo("g5")],
    overrides: { instructions: "", referenceImages: [] },
  };
  assert.deepEqual(
    selectReferences([sheetCandidate], [], 0, { maxPerAsset: 4, fillSamePurpose: true })[0].referenceImages.map(i => i.id),
    ["g1", "g2", "g3", "g4"]
  );
});

test("truncated WebP cache recovers automatically, removed entries/images prune orphans, and unsaved drafts never spawn folders", async t => {
  const root = await fs.mkdtemp(path.resolve("scratch", "delivery-prune-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const repo = new LibraryRepository(root);

  const imgBuf1 = await sharp({ create: { width: 1200, height: 800, channels: 3, background: "#cc8844" } }).png().toBuffer();
  const imgBuf2 = await sharp({ create: { width: 1200, height: 800, channels: 3, background: "#4488cc" } }).png().toBuffer();
  const img1 = await repo.uploadImage("data:image/png;base64," + imgBuf1.toString("base64"));
  const img2 = await repo.uploadImage("data:image/png;base64," + imgBuf2.toString("base64"));

  // Unsaved draft ID must be rejected with 404 without creating an orphan entry folder.
  await assert.rejects(repo.delivery("unsaved-draft", img1.path), /não encontrada/);
  const unsavedFolder = path.join(root, "library_local", "generation", "entry-unsaved-draft");
  await assert.rejects(fs.stat(unsavedFolder));

  const saved1 = await repo.save({
    id: "actor", name: "Ator", kind: "character", description: "", keywords: [], versions: [],
    referenceImages: [
      { ...img1, id: "i1", name: "Foto 1", purpose: "identity" },
      { ...img2, id: "i2", name: "Foto 2", purpose: "costume" },
    ],
  }, null);
  const rev1 = saved1.entries.find(e => e.entry.id === "actor")!.localRevision;
  const folder = path.join(root, "library_local", "generation", "entry-actor");
  const filesBefore = await fs.readdir(folder);
  assert.equal(filesBefore.length, 2);

  // Corrupt cached WebP to 0 bytes -> delivery() MUST regenerate cleanly instead of throwing RangeError.
  const firstFile = path.join(folder, filesBefore[0]);
  await fs.writeFile(firstFile, Buffer.alloc(0));
  const recovered = await repo.delivery("actor", img1.path);
  assert.match(recovered.dataUrl, /^data:image\/webp;base64,/);
  assert.ok((await fs.stat(firstFile)).size > 12);

  // Also test 4-byte truncated file repaired during warmDeliveryImages().
  await fs.writeFile(firstFile, Buffer.from("RIFF"));
  await repo.warmDeliveryImages();
  assert.ok((await fs.stat(firstFile)).size > 12);

  // Valid 12-byte RIFF/WEBP header with corrupted payload bytes MUST also be rejected and regenerated.
  const fakeValidHeader = Buffer.alloc(64, 0xff);
  fakeValidHeader.write("RIFF", 0, "ascii");
  fakeValidHeader.writeUInt32LE(fakeValidHeader.length - 8, 4);
  fakeValidHeader.write("WEBP", 8, "ascii");
  await fs.writeFile(firstFile, fakeValidHeader);
  const repaired = await repo.delivery("actor", img1.path);
  const repairedBytes = Buffer.from(repaired.dataUrl.split(",")[1], "base64");
  const repairedMeta = await sharp(repairedBytes).metadata();
  assert.equal(repairedMeta.format, "webp");
  assert.equal(repairedMeta.width, 1024);

  // Removing img2 from the entry prunes its obsolete WebP copy on save.
  const saved2 = await repo.save({
    id: "actor", name: "Ator", kind: "character", description: "", keywords: [], versions: [],
    referenceImages: [{ ...img1, id: "i1", name: "Foto 1", purpose: "identity" }],
  }, rev1);
  const rev2 = saved2.entries.find(e => e.entry.id === "actor")!.localRevision;
  assert.equal((await fs.readdir(folder)).length, 1);
  await assert.rejects(repo.delivery("actor", img2.path), /não encontrada/);

  // Orphan folder from an unknown entry is cleaned up by warmDeliveryImages().
  const ghostFolder = path.join(root, "library_local", "generation", "entry-ghost");
  await fs.mkdir(ghostFolder, { recursive: true });
  await repo.warmDeliveryImages();
  await assert.rejects(fs.stat(ghostFolder));

  // Deleting local entry removes its entire generation folder.
  await repo.removeLocal("actor", rev2);
  await assert.rejects(fs.stat(folder));
});
