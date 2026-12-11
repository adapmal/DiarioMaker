import { promises as fs } from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import type { LibraryEntry, LibraryImage } from "../src/lib/libraryTypes";

export const mediaPattern = /^media\/[a-f0-9]{64}\.(png|jpg|webp)$/;
const mimeByExt: Record<string, string> = { png: "image/png", jpg: "image/jpeg", webp: "image/webp" };
export function entryMedia(entry: LibraryEntry): LibraryImage[] {
  return [...(entry.referenceImages || []), ...entry.versions.flatMap(v => v.referenceImages || [])];
}
async function checkedPath(root: string, relative: string, create = false) {
  if (!mediaPattern.test(relative)) throw new Error("Caminho de referência inválido.");
  const dir = path.join(root, "media");
  if (create) await fs.mkdir(dir, { recursive: true });
  const realRoot = await fs.realpath(root); const realDir = await fs.realpath(dir);
  const diff = path.relative(realRoot, realDir);
  if (diff.startsWith("..") || path.isAbsolute(diff)) throw new Error("Pasta de referências fora do acervo.");
  const file = path.join(realDir, path.basename(relative));
  try { if ((await fs.lstat(file)).isSymbolicLink()) throw new Error("Referências não podem ser atalhos."); }
  catch (err: any) { if (err.code !== "ENOENT") throw err; }
  return file;
}
export async function readLibraryMedia(root: string, relative: string) {
  const file = await checkedPath(root, relative);
  const stat = await fs.stat(file);
  if (stat.size > 12 * 1024 * 1024) throw new Error("Referência excede 12 MB.");
  const bytes = await fs.readFile(file);
  if (createHash("sha256").update(bytes).digest("hex") !== path.basename(relative).split(".")[0]) throw new Error("Referência corrompida; o conteúdo não corresponde ao arquivo.");
  return { bytes, mime: mimeByExt[path.extname(relative).slice(1)] };
}
export async function writeLibraryMedia(root: string, dataUrl: unknown): Promise<string> {
  if (typeof dataUrl !== "string" || dataUrl.length > 17 * 1024 * 1024) throw new Error("Envie uma imagem PNG, JPEG ou WebP de até 12 MB.");
  const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=\r\n]+)$/.exec(dataUrl);
  if (!match) throw new Error("Formato de referência inválido.");
  const bytes = Buffer.from(match[2], "base64");
  const valid = match[1] === "png" ? bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))
    : match[1] === "jpeg" ? bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
    : bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP";
  if (!valid || bytes.length > 12 * 1024 * 1024) throw new Error("A imagem é inválida ou excede 12 MB.");
  const relative = `media/${createHash("sha256").update(bytes).digest("hex")}.${match[1] === "jpeg" ? "jpg" : match[1]}`;
  const target = await checkedPath(root, relative, true);
  try { await fs.access(target); await readLibraryMedia(root, relative); }
  catch (err: any) {
    if (err.code !== "ENOENT") throw err;
    const temp = `${target}.${randomUUID()}.tmp`;
    try { await fs.writeFile(temp, bytes, { flag: "wx" }); await fs.rename(temp, target); }
    finally { await fs.unlink(temp).catch(e => { if (e.code !== "ENOENT") throw e; }); }
  }
  return relative;
}
export async function copyEntryMedia(entry: LibraryEntry, from: string, to: string) {
  for (const image of entryMedia(entry)) {
    const { bytes, mime } = await readLibraryMedia(from, image.path);
    await writeLibraryMedia(to, `data:${mime};base64,${bytes.toString("base64")}`);
  }
}
