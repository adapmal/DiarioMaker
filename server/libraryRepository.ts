import { promises as fs } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { libraryContract } from "./libraryContract";
import { deliveryImage, prepareDeliveryImages, pruneOrphanDeliveryFolders, removeDeliveryFolder } from "./libraryDelivery";
import { mediaPattern, entryMedia, readLibraryMedia, writeLibraryMedia, copyEntryMedia } from "./libraryMedia";
import type { ArtisticStyle } from "../src/types";
import { sameLibraryEntry, styleToLibraryEntry, type LibraryEntry, type LibraryKind, type LibraryPreview,
  type LibraryRevision, type LibraryState, type LocalLibraryEntry } from "../src/lib/libraryTypes";

const folders: Record<LibraryKind, string> = { style: "estilos", character: "personagens", object: "objetos", location: "cenarios" };
const defaultRoot = "L:\\Drives Compartilhados\\_Ecossistema\\_BibliotecaMB-PersonagensCenáriosObjetos";
export class LibraryError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}
function validId(value: unknown): string {
  if (typeof value !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(value)) throw new LibraryError("Identificador de verbete inválido.");
  return value;
}
function string(value: unknown, label: string, required = false, limit = 30000): string {
  if (typeof value !== "string" || value.length > limit || (required && !value.trim())) throw new LibraryError(`${label} inválido.`);
  return value.trim();
}
function keywords(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > 100) throw new LibraryError("Lista de palavras-chave inválida.");
  return value.map(v => string(v, "Palavra-chave", false, 200)).filter(Boolean);
}
function referenceImages(value: any) {
  if (value === undefined) return {};
  if (!Array.isArray(value) || value.length > 12) throw new LibraryError("Use até 12 referências por cadastro ou versão.");
  return { referenceImages: value.map(v => {
    if (!v || !mediaPattern.test(v.path) || !["identity", "costume", "environment", "style", "sheet", "general"].includes(v.purpose)) throw new LibraryError("Referência de imagem inválida.");
    return { id: validId(v.id), name: string(v.name, "Nome da referência", true, 200), path: v.path, purpose: v.purpose };
  }) };
}
export function validateLibraryEntry(value: any): LibraryEntry {
  if (!value || !Object.hasOwn(folders, value.kind)) throw new LibraryError("Categoria de acervo inválida.");
  if (!Array.isArray(value.versions) || value.versions.length > 100) throw new LibraryError("Versões inválidas.");
  const versions = value.versions.map((v: any) => ({ id: validId(v?.id), name: string(v?.name, "Nome da versão", true, 200),
    description: string(v?.description, "Descrição da versão"), keywords: keywords(v?.keywords), ...referenceImages(v?.referenceImages) }));
  if (new Set(versions.map(v => v.id)).size !== versions.length) throw new LibraryError("Há versões com o mesmo identificador.");
  if (value.defaultVersionId && !versions.some(v => v.id === value.defaultVersionId)) throw new LibraryError("Versão padrão não encontrada.");
  return { id: validId(value.id), kind: value.kind, name: string(value.name, "Nome", true, 200),
    description: string(value.description, "Descrição"), keywords: keywords(value.keywords), versions, ...referenceImages(value.referenceImages),
    ...(value.defaultVersionId ? { defaultVersionId: value.defaultVersionId } : {}) };
}
function validateRevision(value: any): LibraryRevision {
  if (![1, 2].includes(value?.schemaVersion) || !Array.isArray(value.parentIds) || value.parentIds.length > 100) throw new LibraryError("Revisão global incompatível.");
  return { schemaVersion: value.schemaVersion, id: validId(value.id), parentIds: value.parentIds.map(validId), entry: validateLibraryEntry(value.entry),
    author: string(value.author, "Autor", true, 200), createdAt: string(value.createdAt, "Data", true, 100) };
}
async function atomicJson(file: string, value: unknown) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try { await fs.writeFile(temporary, JSON.stringify(value, null, 2), { encoding: "utf8", flag: "wx" }); await fs.rename(temporary, file); }
  finally { await fs.unlink(temporary).catch(err => { if (err.code !== "ENOENT") throw err; }); }
}
async function directories(root: string) {
  try { return await fs.readdir(root, { withFileTypes: true }); }
  catch (err: any) { if (err.code === "ENOENT") return []; throw err; }
}
const normalizeName = (v: LibraryEntry) => `${v.kind}:${v.name.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().replace(/\s+/g, " ").trim()}`;
type PreviewGuard = { preview: LibraryPreview; root: string; local: Map<string, string | undefined>; heads: Map<string, string>; expires: number };

export class LibraryRepository {
  private queue: Promise<unknown> = Promise.resolve();
  private previews = new Map<string, PreviewGuard>();
  constructor(private directory: string, private initialRoot = defaultRoot) {}
  private serialized<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(work, work); this.queue = next.catch(() => {}); return next;
  }
  private get file() { return path.join(this.directory, "library_local", "library.json"); }
  async read(): Promise<LibraryState> {
    try {
      const state = JSON.parse(await fs.readFile(this.file, "utf8"));
      if (![1, 2].includes(state.schemaVersion) || !Array.isArray(state.entries)) throw new LibraryError("Acervo local incompatível; a cópia existente foi preservada.", 409);
      state.schemaVersion = 2;
      state.entries = state.entries.map((v: any) => ({ entry: validateLibraryEntry(v.entry), localRevision: validId(v.localRevision), ...(v.base ? { base: validateRevision(v.base) } : {}) }));
      return state;
    } catch (err: any) {
      if (err.code !== "ENOENT") throw err;
      return { schemaVersion: 2, initialized: false, globalRoot: this.initialRoot, author: "", entries: [] };
    }
  }
  initialize(styles: ArtisticStyle[]) {
    return this.serialized(async () => {
      const state = await this.read();
      if (state.initialized) return state;
      if (!Array.isArray(styles) || styles.length > 1000) throw new LibraryError("Estilos inválidos.");
      const entries = styles.map(v => validateLibraryEntry(styleToLibraryEntry(v)));
      if (new Set(entries.map(v => v.id)).size !== entries.length) throw new LibraryError("Estilos com identificadores repetidos.");
      state.entries = entries.map(entry => ({ entry, localRevision: randomUUID() })); state.initialized = true;
      await atomicJson(this.file, state); return state;
    });
  }
  configure(root: unknown, author: unknown) {
    return this.serialized(async () => {
      const state = await this.read();
      const configured = string(root, "Caminho do Global", true, 2000);
      if (!path.isAbsolute(configured)) throw new LibraryError("Informe um caminho absoluto para a pasta do Global.");
      state.globalRoot = path.resolve(configured); state.author = string(author, "Autor", true, 200);
      await atomicJson(this.file, state); this.previews.clear(); return state;
    });
  }
  save(entryInput: unknown, expectedRevision: unknown) {
    return this.serialized(async () => {
      const entry = validateLibraryEntry(entryInput); const state = await this.read();
      for (const image of entryMedia(entry)) await readLibraryMedia(path.dirname(this.file), image.path);
      const existing = state.entries.find(v => v.entry.id === entry.id);
      if ((existing?.localRevision || null) !== (expectedRevision || null)) throw new LibraryError("O verbete local mudou em outra janela. Recarregue o acervo antes de salvar.", 409);
      if (existing && existing.entry.kind !== entry.kind) throw new LibraryError("A categoria de um verbete existente não pode mudar.");
      if (state.entries.some(v => v.entry.id !== entry.id && normalizeName(v.entry) === normalizeName(entry))) throw new LibraryError("Já existe um verbete local com esse nome nesta categoria.", 409);
      const record: LocalLibraryEntry = { entry, localRevision: randomUUID(), ...(existing?.base ? { base: existing.base } : {}) };
      state.entries = [...state.entries.filter(v => v.entry.id !== entry.id), record];
      await atomicJson(this.file, state);
      await prepareDeliveryImages(path.dirname(this.file), entry);
      return state;
    });
  }
  removeLocal(id: unknown, expectedRevision: unknown) {
    return this.serialized(async () => {
      validId(id); const state = await this.read(); const record = state.entries.find(v => v.entry.id === id);
      if (!record || record.localRevision !== expectedRevision) throw new LibraryError("O verbete mudou. Recarregue antes de remover.", 409);
      if (id === "caravaggio" || id === "urban_realism") throw new LibraryError("Os estilos padrão não podem ser removidos.");
      state.entries = state.entries.filter(v => v.entry.id !== id);
      await atomicJson(this.file, state);
      await removeDeliveryFolder(path.dirname(this.file), String(id));
      return state;
    });
  }
  async uploadImage(dataUrl: unknown) {
    const relative = await writeLibraryMedia(path.dirname(this.file), dataUrl);
    return { path: relative };
  }
  async image(relative: string) {
    const { bytes, mime } = await readLibraryMedia(path.dirname(this.file), relative);
    return { dataUrl: `data:${mime};base64,${bytes.toString("base64")}` };
  }
  async warmDeliveryImages() {
    const state = await this.read();
    const root = path.dirname(this.file);
    for (const { entry } of state.entries) {
      await prepareDeliveryImages(root, entry);
    }
    await pruneOrphanDeliveryFolders(root, new Set(state.entries.map(v => v.entry.id)));
  }
  async delivery(id: string, relative: string) {
    const entryId = validId(id);
    const state = await this.read();
    const record = state.entries.find(v => v.entry.id === entryId);
    if (!record || !entryMedia(record.entry).some(img => img.path === relative)) {
      throw new LibraryError("Referência de envio não encontrada para este verbete.", 404);
    }
    const bytes = await deliveryImage(path.dirname(this.file), entryId, relative);
    return { dataUrl: "data:image/webp;base64," + bytes.toString("base64") };
  }
  private async scan(root: string): Promise<Map<string, LibraryRevision[]>> {
    try { if (!(await fs.stat(root)).isDirectory()) throw new Error(); }
    catch { throw new LibraryError("Acervo Global indisponível. Sua cópia local continua disponível; confira o caminho e o Google Drive.", 503); }
    const global = new Map<string, LibraryRevision[]>();
    for (const [kind, folder] of Object.entries(folders)) {
      for (const dir of await directories(path.join(root, folder))) {
        if (!dir.isDirectory()) continue;
        validId(dir.name);
        const revisionFolder = path.join(root, folder, dir.name, "revisions");
        const revisions: LibraryRevision[] = [];
        for (const file of await directories(revisionFolder)) {
          if (!file.isFile() || !file.name.endsWith(".json")) continue;
          const revision = validateRevision(JSON.parse(await fs.readFile(path.join(revisionFolder, file.name), "utf8")));
          if (revision.entry.id !== dir.name || revision.entry.kind !== kind || file.name !== `${revision.id}.json`) throw new LibraryError(`Revisão inconsistente no Global: ${folder}/${dir.name}/${file.name}.`, 409);
          revisions.push(revision);
        }
        if (!revisions.length) {
          if ((await directories(path.join(root, folder, dir.name))).some(v => v.name === "asset.json")) throw new LibraryError(`O verbete ${dir.name} usa outro formato. Importe-o antes de publicar para evitar duplicação.`, 409);
          continue;
        }
        const ids = new Set(revisions.map(v => v.id));
        if (revisions.some(v => v.parentIds.some(parent => !ids.has(parent)))) throw new LibraryError(`O histórico de ${dir.name} ainda não chegou por completo. Aguarde o Drive e verifique novamente.`, 409);
        const parents = new Set(revisions.flatMap(v => v.parentIds));
        const heads = revisions.filter(v => !parents.has(v.id)).sort((a, b) => a.id.localeCompare(b.id));
        if (!heads.length || global.has(dir.name)) throw new LibraryError(`Histórico global inconsistente: ${dir.name}.`, 409);
        global.set(dir.name, heads);
      }
    }
    return global;
  }
  private headsKey(heads: LibraryRevision[] = []) { return JSON.stringify(heads); }
  preview(direction: "pull" | "push") {
    return this.serialized(async () => {
      if (direction !== "pull" && direction !== "push") throw new LibraryError("Direção de sincronização inválida.");
      const state = await this.read(); const global = await this.scan(state.globalRoot);
      const changes: LibraryPreview["changes"] = [];
      const ids = direction === "pull" ? [...global.keys()] : state.entries.map(v => v.entry.id);
      for (const id of ids) {
        const record = state.entries.find(v => v.entry.id === id); const heads = global.get(id) || [];
        const localChanged = Boolean(record && !sameLibraryEntry(record.entry, record.base?.entry));
        const globalChanged = heads.length !== 1 || heads[0].id !== record?.base?.id;
        if (direction === "push" && (!localChanged || (heads.length === 1 && sameLibraryEntry(record?.entry, heads[0].entry)))) continue;
        if (direction === "pull" && !globalChanged) continue;
        let blocked: string | undefined;
        if (direction === "pull" && heads.length > 1) blocked = "Há edições globais concorrentes. Publique uma edição local revisada para resolver o conflito.";
        const incoming = direction === "pull" ? heads[0]?.entry : record?.entry;
        const candidates = direction === "pull" ? state.entries.map(v => v.entry) : [...global.values()].flatMap(v => v.map(r => r.entry));
        if (incoming && candidates.some(v => v.id !== id && normalizeName(v) === normalizeName(incoming))) blocked = "Já existe outro verbete com esse nome. Renomeie ou revise o cadastro antes de sincronizar.";
        // Cache immutable media for the comparison, without adopting definitions or revisions.
        try { for (const head of heads) await copyEntryMedia(head.entry, state.globalRoot, path.dirname(this.file)); }
        catch { blocked = "As referências globais ainda não estão disponíveis por completo. Aguarde o Drive e verifique novamente."; }
        changes.push({ id, local: record?.entry, global: heads, localChanged, globalChanged, ...(blocked ? { blocked } : {}) });
      }
      const preview: LibraryPreview = { token: randomUUID(), direction, changes, checkedAt: new Date().toISOString() };
      for (const [key, value] of this.previews) if (value.expires < Date.now()) this.previews.delete(key);
      this.previews.set(preview.token, { preview, root: state.globalRoot, local: new Map(changes.map(v => [v.id, state.entries.find(e => e.entry.id === v.id)?.localRevision])),
        heads: new Map(changes.map(v => [v.id, this.headsKey(v.global)])), expires: Date.now() + 600000 });
      return preview;
    });
  }
  private async publish(state: LibraryState, record: LocalLibraryEntry, heads: LibraryRevision[]) {
    if (!state.author.trim()) throw new LibraryError("Informe seu nome nas configurações do acervo antes de publicar.");
    const revision: LibraryRevision = { schemaVersion: 2, id: randomUUID(), parentIds: heads.map(v => v.id), entry: record.entry, author: state.author, createdAt: new Date().toISOString() };
    await copyEntryMedia(record.entry, path.dirname(this.file), state.globalRoot);
    // Introduce the writing contract once; existing shared rules are never overwritten.
    try { await fs.writeFile(path.join(state.globalRoot, "00-LEIA-PRIMEIRO.md"), libraryContract(state.author, revision.createdAt), { encoding: "utf8", flag: "wx" }); }
    catch (err: any) { if (err.code !== "EEXIST") throw err; }
    // Keep a versioned contract beside older introductory rules when adding media support.
    try { await fs.writeFile(path.join(state.globalRoot, "01-FORMATO-ACERVO-V2.md"), libraryContract(state.author, revision.createdAt), { encoding: "utf8", flag: "wx" }); }
    catch (err: any) { if (err.code !== "EEXIST") throw err; }
    await atomicJson(path.join(state.globalRoot, folders[record.entry.kind], record.entry.id, "revisions", `${revision.id}.json`), revision);
    record.base = revision; record.localRevision = randomUUID();
  }
  apply(token: unknown, ids: unknown) {
    return this.serialized(async () => {
      const guard = typeof token === "string" ? this.previews.get(token) : undefined;
      if (!guard || guard.expires < Date.now()) throw new LibraryError("A comparação expirou. Verifique as mudanças novamente.", 409);
      if (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length) throw new LibraryError("Selecione os verbetes da comparação.");
      const changes = ids.map(id => guard.preview.changes.find(v => v.id === id));
      if (changes.some(v => !v || v.blocked)) throw new LibraryError("Há um verbete inválido ou com conflito pendente.", 409);
      const state = await this.read();
      if (state.globalRoot !== guard.root) throw new LibraryError("O caminho do Global mudou. Verifique novamente.", 409);
      const global = await this.scan(state.globalRoot);
      for (const change of changes) {
        const record = state.entries.find(v => v.entry.id === change.id);
        if (record?.localRevision !== guard.local.get(change.id) || this.headsKey(global.get(change.id)) !== guard.heads.get(change.id)) throw new LibraryError("O verbete mudou depois da comparação. Verifique novamente antes de confirmar.", 409);
        const incoming = guard.preview.direction === "pull" ? change.global[0].entry : record!.entry;
        const candidates = guard.preview.direction === "pull" ? state.entries.map(v => v.entry) : [...global.values()].flatMap(v => v.map(r => r.entry));
        if (candidates.some(v => v.id !== change.id && normalizeName(v) === normalizeName(incoming))) throw new LibraryError("Outro verbete com esse nome apareceu depois da comparação. Verifique novamente.", 409);
      }
      // Persist after each verbete: a later I/O failure never loses already accepted changes.
      for (const change of changes) {
        if (guard.preview.direction === "pull") {
          const base = change.global[0];
          await copyEntryMedia(base.entry, state.globalRoot, path.dirname(this.file));
          await prepareDeliveryImages(path.dirname(this.file), base.entry);
          state.entries = [...state.entries.filter(v => v.entry.id !== change.id), { entry: base.entry, base, localRevision: randomUUID() }];
        } else {
          const record = state.entries.find(v => v.entry.id === change.id)!;
          await this.publish(state, record, global.get(change.id) || []);
        }
        await atomicJson(this.file, state);
      }
      this.previews.delete(guard.preview.token); return state;
    });
  }
  publishNew(ids: unknown) {
    return this.serialized(async () => {
      if (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length) throw new LibraryError("Selecione os verbetes inéditos sem repetições.");
      const state = await this.read(); const global = await this.scan(state.globalRoot);
      const records = ids.map(id => state.entries.find(v => v.entry.id === id));
      if (records.some(v => !v)) throw new LibraryError("Verbete não encontrado.", 404);
      for (const record of records) {
        if (global.has(record.entry.id) || record.base) throw new LibraryError("Este verbete já existe no Global. Use Publicar alterações para comparar e confirmar.", 409);
        if ([...global.values()].flat().some(v => normalizeName(v.entry) === normalizeName(record.entry))) throw new LibraryError("Já existe um verbete com esse nome no Global. Verifique o Global antes de continuar.", 409);
      }
      for (const record of records) { await this.publish(state, record, []); await atomicJson(this.file, state); }
      return state;
    });
  }
}
