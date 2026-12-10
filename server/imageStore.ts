import { promises as fs } from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";

const pending = new Map<string, Promise<string>>();
const digest = (data: Buffer) => createHash("sha256").update(data).digest("hex");

const RETRYABLE_FS_CODES = new Set(["EPERM", "EBUSY", "EACCES", "ENOTEMPTY"]);

async function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Safely renames a temp file onto a destination on Windows / Google Drive (DriveFS),
 * retrying transient EPERM/EBUSY/EACCES locks caused by cloud sync or antivirus scanners.
 */
export async function safeRename(src: string, dst: string): Promise<void> {
  const delays = [40, 80, 150, 250, 400, 650];
  let lastErr: any;
  for (let attempt = 0; attempt <= delays.length; attempt++) {
    try {
      await fs.rename(src, dst);
      return;
    } catch (err: any) {
      lastErr = err;
      if (!RETRYABLE_FS_CODES.has(err?.code)) throw err;
      if (attempt < delays.length) {
        await sleep(delays[attempt]);
      }
    }
  }
  // Fallback for stubborn DriveFS locks on existing destination: copy bytes directly and remove temp
  if (RETRYABLE_FS_CODES.has(lastErr?.code)) {
    const bytes = await fs.readFile(src);
    await fs.writeFile(dst, bytes);
    await fs.unlink(src).catch(() => {});
    return;
  }
  throw lastErr;
}

/** Reuse identical bytes within this project, including files created by older versions. */
export async function storeProjectImage(imagesDir: string, buffer: Buffer, ext: string): Promise<string> {
  if (!/^\.(png|jpg|webp|svg)$/.test(ext)) throw new Error("Extensão de imagem inválida.");
  const hash = digest(buffer);
  const key = `${path.resolve(imagesDir)}:${hash}`;
  const existing = pending.get(key);
  if (existing) return existing;
  const operation = (async () => {
    await fs.mkdir(imagesDir, { recursive: true });
    const filename = `imagem_${hash}${ext}`;
    const entries = await fs.readdir(imagesDir, { withFileTypes: true });
    // Check the stable filename first; scan legacy files only when needed.
    entries.sort((a, b) => Number(b.name === filename) - Number(a.name === filename) || a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (!entry.isFile() || !/\.(png|jpe?g|webp|svg)$/i.test(entry.name)) continue;
      const candidate = path.join(imagesDir, entry.name);
      try {
        if ((await fs.stat(candidate)).size === buffer.length && digest(await fs.readFile(candidate)) === hash) {
          return entry.name;
        }
      } catch (err: any) {
        if (err.code !== "ENOENT") throw err;
      }
    }
    const temporary = path.join(imagesDir, `.image-${randomUUID()}.tmp`);
    try {
      await fs.writeFile(temporary, buffer, { flag: "wx" });
      await safeRename(temporary, path.join(imagesDir, filename));
    } finally {
      await fs.unlink(temporary).catch((err: NodeJS.ErrnoException) => {
        if (err.code !== "ENOENT" && !RETRYABLE_FS_CODES.has(err.code || "")) throw err;
      });
    }
    return filename;
  })();
  pending.set(key, operation);
  try { return await operation; } finally { pending.delete(key); }
}
