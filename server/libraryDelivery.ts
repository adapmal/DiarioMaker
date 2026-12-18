import { promises as fs } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { entryMedia, mediaPattern, readLibraryMedia } from "./libraryMedia";
import type { LibraryEntry } from "../src/lib/libraryTypes";

// Disposable local derivatives. The original hash and profile identify immutable bytes.
const profile = "v1-1024-q86";
const pending = new Map<string, Promise<Buffer>>();
const validEntryId = (id: string) => /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(id);

async function ensureDeliverySubdir(root: string, parts: string[], create: boolean): Promise<string | null> {
  let dir = await fs.realpath(root);
  for (const part of parts) {
    const next = path.join(dir, part);
    if (create) {
      await fs.mkdir(next).catch(err => { if (err.code !== "EEXIST") throw err; });
    }
    let stat;
    try {
      stat = await fs.lstat(next);
    } catch (err: any) {
      if (!create && err?.code === "ENOENT") return null;
      throw err;
    }
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("Pasta de envio inválida.");
    dir = next;
  }
  return dir;
}

function deliveryFilename(relative: string) {
  return path.parse(relative).name + "-" + profile + ".webp";
}

async function deliveryFile(root: string, id: string, relative: string) {
  if (!validEntryId(id) || !mediaPattern.test(relative))
    throw new Error("Referência de envio inválida.");
  const dir = (await ensureDeliverySubdir(root, ["generation", "entry-" + id], true))!;
  return path.join(dir, deliveryFilename(relative));
}

async function readValidCachedWebp(file: string): Promise<Buffer | null> {
  let stat;
  try {
    stat = await fs.lstat(file);
  } catch (err: any) {
    if (err?.code === "ENOENT") return null;
    throw err;
  }
  if (stat.isSymbolicLink()) throw new Error("Cópia de envio inválida.");
  if (!stat.isFile() || stat.size < 12 || stat.size > 12 * 1024 * 1024) return null;
  const cached = await fs.readFile(file);
  if (
    cached.length < 12 ||
    cached.toString("ascii", 0, 4) !== "RIFF" ||
    cached.toString("ascii", 8, 12) !== "WEBP" ||
    cached.readUInt32LE(4) + 8 !== cached.length
  ) {
    return null;
  }
  try {
    const decoder = sharp(cached, { limitInputPixels: 100_000_000 });
    const meta = await decoder.metadata();
    if (meta.format !== "webp" || !meta.width || !meta.height) return null;
    await decoder.stats();
    return cached;
  } catch {
    return null;
  }
}

async function loadOrCreate(root: string, file: string, relative: string) {
  const valid = await readValidCachedWebp(file);
  if (valid) return valid;
  const { bytes } = await readLibraryMedia(root, relative);
  const compact = await sharp(bytes, { limitInputPixels: 100_000_000 }).rotate()
    .resize(1024, 1024, { fit: "inside", withoutEnlargement: true })
    .webp({ quality: 86, alphaQuality: 100, effort: 4 }).toBuffer();
  const temp = file + "." + randomUUID() + ".tmp";
  try {
    await fs.writeFile(temp, compact, { flag: "wx" });
    await fs.rename(temp, file);
  } finally { await fs.unlink(temp).catch(err => { if (err.code !== "ENOENT") throw err; }); }
  return compact;
}

export async function deliveryImage(root: string, id: string, relative: string) {
  const file = await deliveryFile(root, id, relative);
  let task = pending.get(file);
  if (!task) {
    task = loadOrCreate(root, file, relative).finally(() => pending.delete(file));
    pending.set(file, task);
  }
  return task;
}

export async function removeDeliveryFolder(root: string, id: string) {
  if (!validEntryId(id)) return;
  try {
    const dir = await ensureDeliverySubdir(root, ["generation", "entry-" + id], false);
    if (dir) await fs.rm(dir, { recursive: true, force: true });
  } catch (err) {
    console.warn("Acervo: falha ao remover pasta de envio", id, err);
  }
}

export async function pruneOrphanDeliveryFolders(root: string, activeEntryIds: Set<string>) {
  try {
    const genDir = await ensureDeliverySubdir(root, ["generation"], false);
    if (!genDir) return;
    for (const item of await fs.readdir(genDir, { withFileTypes: true })) {
      if (!item.name.startsWith("entry-") || item.isSymbolicLink() || !item.isDirectory()) continue;
      const id = item.name.slice("entry-".length);
      if (!activeEntryIds.has(id)) {
        await fs.rm(path.join(genDir, item.name), { recursive: true, force: true });
      }
    }
  } catch (err) {
    console.warn("Acervo: falha ao limpar pastas órfãs de envio", err);
  }
}

export async function prepareDeliveryImages(root: string, entry: LibraryEntry) {
  const paths = [...new Set(entryMedia(entry).map(image => image.path))];
  if (!paths.length) {
    await removeDeliveryFolder(root, entry.id);
    return;
  }
  for (const relative of paths) {
    try {
      const file = await deliveryFile(root, entry.id, relative);
      if (await readValidCachedWebp(file)) continue;
      await deliveryImage(root, entry.id, relative);
    }
    catch (err) { console.warn("Acervo: falha na cópia de envio", entry.id, relative, err); }
  }
  // Remove stale cached files for images that were deleted from this entry.
  try {
    const dir = await ensureDeliverySubdir(root, ["generation", "entry-" + entry.id], false);
    if (!dir) return;
    const expected = new Set(paths.map(deliveryFilename));
    for (const item of await fs.readdir(dir, { withFileTypes: true })) {
      if (item.isFile() && item.name.endsWith(".webp") && !expected.has(item.name)) {
        await fs.unlink(path.join(dir, item.name)).catch(err => { if (err.code !== "ENOENT") throw err; });
      }
    }
  } catch (err) {
    console.warn("Acervo: falha ao limpar cópias antigas de envio", entry.id, err);
  }
}
