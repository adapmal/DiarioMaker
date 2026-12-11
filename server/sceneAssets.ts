import type { SceneAssetRef } from "../src/lib/libraryTypes";
import { ImageRequestError } from "./imageGeneration";

export function readSceneAssetRefs(input: unknown): SceneAssetRef[] {
  if (input === undefined) return [];
  if (!Array.isArray(input) || input.length > 24) throw new ImageRequestError("Use até 24 elementos do acervo por cena.");
  const text = (v: any, max = 30000) => { if (typeof v !== "string" || v.length > max) throw new ImageRequestError("Descrição de elemento inválida."); return v; };
  const images = (value: any, limit = 12) => {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.length > limit) throw new ImageRequestError("Referências de elemento inválidas.");
    return value.map(v => {
      const url = text(v?.url, 17 * 1024 * 1024);
      if (!/^data:image\/(png|jpeg|webp);base64,/.test(url) && !/^\/api\/project-documents\/[^/]+\/(assets\/|files\?)/.test(url) && !/^\/projects\//.test(url)) throw new ImageRequestError("A referência do acervo precisa estar disponível no projeto ou incorporada em Base64.");
      return { id: text(v.id, 128), url, name: text(v.name || "Referência", 300), purpose: ["identity", "costume", "environment", "style", "sheet", "general"].includes(v.purpose) ? v.purpose : "general" };
    });
  };
  const refs = input.map(v => {
    if (v?.kind === "style") throw new ImageRequestError("Escolha o estilo no campo Estilo de imagem; chamadas @ são para personagens, objetos e cenários.");
    if (!v || !["character", "object", "location"].includes(v.kind) || !/^[a-zA-Z0-9_-]+$/.test(v.mention)) throw new ImageRequestError("Chamada de acervo inválida.");
    return { id: text(v.id, 128), mention: text(v.mention, 250), kind: v.kind, name: text(v.name, 300), description: text(v.description),
      ...(v.versionId ? { versionId: text(v.versionId, 128) } : {}), ...(v.versionName ? { versionName: text(v.versionName, 300) } : {}),
      ...(v.versionDescription ? { versionDescription: text(v.versionDescription) } : {}),
      referenceImages: images(v.referenceImages, 24), overrides: { instructions: text(v.overrides?.instructions || ""), referenceImages: images(v.overrides?.referenceImages) } };
  });
  if (new Set(refs.map(v => v.id)).size !== refs.length || new Set(refs.map(v => v.mention)).size !== refs.length) throw new ImageRequestError("Existem chamadas duplicadas nesta cena.");
  return refs;
}
