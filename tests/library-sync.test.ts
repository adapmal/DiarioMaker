import test from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import { LibraryRepository } from "../server/libraryRepository";
import { libraryStyles, type LibraryEntry } from "../src/lib/libraryTypes";

const style = { id: "caravaggio", name: "Caravaggio", prompt: "Luz dramática", autoDetectKeywords: "bíblia, antigo" };
const character = (id = "jesus", name = "Jesus"): LibraryEntry => ({ id, kind: "character", name,
  description: "Descrição base", keywords: ["Jesus"], versions: [{ id: "adulto", name: "33 anos", description: "Túnica clara", keywords: ["adulto"] }] });
async function fixture(t: any) {
  await fs.mkdir("scratch", { recursive: true });
  const root = await fs.mkdtemp(path.resolve("scratch", "library-test-"));
  const global = path.join(root, "global"); await fs.mkdir(global);
  const a = new LibraryRepository(path.join(root, "a"), global);
  const b = new LibraryRepository(path.join(root, "b"), global);
  await a.initialize([style]); await b.initialize([]);
  await a.configure(global, "Lp / DiarioMaker"); await b.configure(global, "Paulo / outro agente");
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return { root, global, a, b };
}
async function pullAll(repository: LibraryRepository) {
  const preview = await repository.preview("pull");
  if (preview.changes.length) return repository.apply(preview.token, preview.changes.map(v => v.id));
  return repository.read();
}
async function edit(repository: LibraryRepository, id: string, description: string) {
  const record = (await repository.read()).entries.find(v => v.entry.id === id)!;
  return repository.save({ ...record.entry, description }, record.localRevision);
}
async function pushAll(repository: LibraryRepository) {
  const preview = await repository.preview("push");
  return repository.apply(preview.token, preview.changes.map(v => v.id));
}

test("style migration is local, preserves IDs and keywords, and runs only once", async t => {
  const { a, global } = await fixture(t);
  assert.deepEqual(libraryStyles(await a.read()), [style]);
  await edit(a, style.id, "Estilo personalizado");
  assert.equal(libraryStyles(await a.initialize([style]))[0].prompt, "Estilo personalizado");
  assert.deepEqual(await fs.readdir(global), []);
});

test("new entries publish without update confirmation; existing global entries cannot use this path", async t => {
  const { a, b } = await fixture(t);
  await a.save(character(), null);
  await a.publishNew(["jesus"]);
  const first = (await b.preview("pull")).changes[0].global[0];
  assert.equal(first.author, "Lp / DiarioMaker");
  await edit(a, "jesus", "Roupa vermelha");
  await assert.rejects(a.publishNew(["jesus"]), /já existe/);
  assert.equal((await b.preview("pull")).changes[0].global[0].entry.description, "Descrição base");
  await b.save(character("different-id"), null);
  await assert.rejects(b.publishNew(["different-id"]), /com esse nome/);
});

test("checking is read-only, selected pulls apply only approved entries, and styles become available locally", async t => {
  const { a, b } = await fixture(t);
  await a.save(character(), null); await a.publishNew(["jesus", style.id]);
  const preview = await b.preview("pull");
  assert.equal(preview.changes.length, 2);
  assert.equal((await b.read()).entries.length, 0);
  const result = await b.apply(preview.token, [style.id]);
  assert.equal(result.entries.length, 1);
  assert.deepEqual(libraryStyles(result), [style]);
  assert.equal((await b.preview("pull")).changes[0].id, "jesus");
});

test("editing a linked entry stays local until a reviewed push is confirmed", async t => {
  const { a, b } = await fixture(t);
  await a.publishNew([style.id]); await pullAll(b);
  await edit(a, style.id, "Novo estilo");
  const preview = await a.preview("push");
  assert.equal(preview.changes[0].local?.description, "Novo estilo");
  assert.equal(preview.changes[0].global[0].entry.description, style.prompt);
  assert.equal((await b.preview("pull")).changes.length, 0);
  await a.apply(preview.token, [style.id]);
  assert.equal((await b.read()).entries[0].entry.description, style.prompt);
  assert.equal((await b.preview("pull")).changes[0].global[0].entry.description, "Novo estilo");
});

test("approval is rejected when either the local or global verbete changed after preview", async t => {
  const { a, b } = await fixture(t);
  await a.publishNew([style.id]); await pullAll(b);
  await edit(a, style.id, "Edição A");
  const staleGlobal = await a.preview("push");
  await edit(b, style.id, "Edição B"); await pushAll(b);
  await assert.rejects(a.apply(staleGlobal.token, [style.id]), /depois da comparação/);
  const staleLocal = await a.preview("pull");
  await edit(a, style.id, "Edição local posterior");
  await assert.rejects(a.apply(staleLocal.token, [style.id]), /depois da comparação/);
  assert.equal((await a.read()).entries[0].entry.description, "Edição local posterior");
});

test("pull exposes local divergence and overwrites it only with explicit selection", async t => {
  const { a, b } = await fixture(t);
  await a.publishNew([style.id]); await pullAll(b);
  await edit(a, style.id, "A"); await edit(b, style.id, "B"); await pushAll(b);
  const preview = await a.preview("pull");
  assert.equal(preview.changes[0].localChanged, true);
  assert.equal(preview.changes[0].globalChanged, true);
  await assert.rejects(a.apply(preview.token, []), /Selecione/);
  assert.equal((await a.read()).entries[0].entry.description, "A");
  assert.equal((await a.apply(preview.token, [style.id])).entries[0].entry.description, "B");
});

test("concurrent offline branches are both preserved and require an explicit conflict resolution", async t => {
  const { a, b, global, root } = await fixture(t);
  await a.publishNew([style.id]); await pullAll(b);
  const isolated = path.join(root, "isolated"); await fs.cp(global, isolated, { recursive: true });
  await b.configure(isolated, "Paulo");
  await edit(a, style.id, "Mudança computador A"); await edit(b, style.id, "Mudança computador B");
  await pushAll(a); await pushAll(b);
  // Simulate delayed Drive delivery of the immutable revision files.
  const relative = path.join("estilos", style.id, "revisions");
  for (const file of await fs.readdir(path.join(isolated, relative))) {
    await fs.copyFile(path.join(isolated, relative, file), path.join(global, relative, file));
  }
  const conflict = await a.preview("pull");
  assert.equal(conflict.changes[0].global.length, 2);
  assert.match(conflict.changes[0].blocked!, /concorrentes/);
  await assert.rejects(a.apply(conflict.token, [style.id]), /conflito/);
  await edit(a, style.id, "Edição conciliada"); await pushAll(a);
  await b.configure(global, "Paulo");
  const resolved = await b.preview("pull");
  assert.equal(resolved.changes[0].global.length, 1);
  assert.equal(resolved.changes[0].global[0].parentIds.length, 2);
  assert.equal(resolved.changes[0].global[0].entry.description, "Edição conciliada");
  assert.equal((await fs.readdir(path.join(global, relative))).length, 4);
});

test("offline saves survive and failed global reads never change the local acervo", async t => {
  const { a, root } = await fixture(t);
  await a.configure(path.join(root, "unavailable"), "Lp");
  await edit(a, style.id, "Offline");
  await assert.rejects(a.preview("pull"), /indisponível/);
  assert.equal((await a.read()).entries[0].entry.description, "Offline");
});

test("stale local saves, invalid IDs, duplicate names, and broken remote histories are rejected", async t => {
  const { a, global } = await fixture(t);
  const first = (await a.read()).entries[0];
  await edit(a, style.id, "Editado");
  await assert.rejects(a.save(first.entry, first.localRevision), /outra janela/);
  await assert.rejects(a.save(character("../escape"), null), /Identificador/);
  await a.save(character(), null);
  await assert.rejects(a.save(character("another"), null), /com esse nome/);
  await a.publishNew([style.id]);
  const revisionDir = path.join(global, "estilos", style.id, "revisions");
  await fs.writeFile(path.join(revisionDir, "bad.json"), "{");
  await assert.rejects(a.preview("pull"));
  assert.equal((await a.read()).entries.find(v => v.entry.id === style.id)?.entry.description, "Editado");
});
