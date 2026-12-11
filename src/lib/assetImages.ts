import { getCachedImage, setCachedImage } from "./cacheStore";
import { libraryRequest } from "./useLibrary";
import { assetRefFromEntry, libraryImageRefs, resolveSceneMentions } from "./sceneAssets";
import type { LibraryImage, LocalLibraryEntry, SceneAssetRef } from "./libraryTypes";

export async function imageDataUrl(url: string): Promise<string> {
  if (url.startsWith("idb://")) {
    const data = await getCachedImage(url.slice(6));
    if (!data) throw new Error("Uma referência não está mais no cache. Reabra o projeto salvo para recuperá-la.");
    return data;
  }
  if (url.startsWith("data:image/")) return url;
  const response = await fetch(url);
  if (!response.ok) throw new Error("Não foi possível carregar a imagem de referência.");
  return fileDataUrl(await response.blob());
}
export function fileDataUrl(file: Blob): Promise<string> {
  if (file.size > 12 * 1024 * 1024) return Promise.reject(new Error("Use imagens de até 12 MB."));
  if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) return Promise.reject(new Error("Use PNG, JPEG ou WebP."));
  return new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = () => reject(new Error("Falha ao ler imagem.")); reader.readAsDataURL(file); });
}
export async function cacheAssetImage(dataUrl: string) {
  const key = `asset-ref-${crypto.randomUUID()}`;
  await setCachedImage(key, dataUrl); return `idb://${key}`;
}
export async function libraryImageData(image: LibraryImage) {
  return (await libraryRequest<{ dataUrl: string }>(`/images/${encodeURIComponent(image.path.split("/").pop()!)}`)).dataUrl;
}
export async function snapshotAsset(record: LocalLibraryEntry, versionId?: string, refs: SceneAssetRef[] = []) {
  const result = assetRefFromEntry(record, versionId, refs);
  result.referenceImages = await Promise.all(libraryImageRefs(record.entry, result.versionId).map(async image => ({
    id: image.id, name: image.name, purpose: image.purpose, url: await cacheAssetImage(await libraryImageData(image)),
  })));
  return result;
}
export async function requestAssetRefs(refs: SceneAssetRef[] = [], includeImages = true): Promise<SceneAssetRef[]> {
  return Promise.all(refs.filter(ref => ref.kind !== "style").map(async ref => ({ ...ref,
    referenceImages: includeImages ? await Promise.all(ref.referenceImages.map(async image => ({ ...image, url: await imageDataUrl(image.url) }))) : [],
    overrides: { ...ref.overrides, referenceImages: includeImages ? await Promise.all(ref.overrides.referenceImages.map(async image => ({ ...image, url: await imageDataUrl(image.url) }))) : [] },
  })));
}
export const prepareSceneAssets = (text: string, refs: SceneAssetRef[] = [], entries: LocalLibraryEntry[] = []) => resolveSceneMentions(text, refs, entries, snapshotAsset);
