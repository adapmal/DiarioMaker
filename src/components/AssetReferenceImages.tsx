import React, { useEffect, useRef, useState } from "react";
import type { AssetImagePurpose, LibraryImage, SceneReferenceImage } from "../lib/libraryTypes";
import { cacheAssetImage, fileDataUrl, imageDataUrl, libraryImageData } from "../lib/assetImages";
import { libraryRequest } from "../lib/useLibrary";

export const IMAGE_PURPOSES: Record<AssetImagePurpose, string> = { identity: "Rosto / identidade", costume: "Roupa / aparência", environment: "Ambiente", style: "Estilo", sheet: "Ficha visual / sheet", general: "Referência geral" };
export function AssetThumbnail({ image, className = "h-16 w-20 object-contain" }: { key?: string; image: LibraryImage | SceneReferenceImage; className?: string }) {
  const [url, setUrl] = useState(""); const [error, setError] = useState(false);
  useEffect(() => { let active = true; setError(false); setUrl("");
    ("path" in image ? libraryImageData(image) : imageDataUrl(image.url)).then(v => { if (active) setUrl(v); }).catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, ["path" in image ? image.path : image.url]);
  return error ? <span className="text-amber-300 text-[10px]">Referência indisponível</span> : url ? <img alt={image.name || "Referência"} src={url} className={className} loading="lazy" decoding="async" /> : <span className="text-[10px]">Carregando…</span>;
}
export default function AssetReferenceImages({ images, storage, onChange, onBusy, disabled = false }: {
  images: (LibraryImage | SceneReferenceImage)[]; storage: "library" | "scene";
  onChange: (images: any[]) => void; onBusy?: (busy: boolean) => void; disabled?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null); const [busy, setBusy] = useState(false); const [error, setError] = useState("");
  const add = async (files: File[]) => {
    if (busy || disabled || !files.length) return;
    if (images.length + files.length > 12) { setError("Use até 12 referências por elemento."); return; }
    setBusy(true); onBusy?.(true); setError("");
    try {
      const added = [];
      for (const file of files) {
        const dataUrl = await fileDataUrl(file);
        const ref = { id: crypto.randomUUID(), name: file.name || "Imagem colada", purpose: "general" as const };
        added.push(storage === "library" ? { ...ref, ...(await libraryRequest<{ path: string }>("/images", { dataUrl })) } : { ...ref, url: await cacheAssetImage(dataUrl) });
      }
      onChange([...images, ...added]);
    } catch (err: any) { setError(err.message); } finally { setBusy(false); onBusy?.(false); }
  };
  return <fieldset disabled={disabled || busy} className="space-y-2">
    <div tabIndex={0} role="group" aria-label="Adicionar referências de imagem" className="border border-dashed border-[#555] rounded p-3 text-xs text-stone-400 focus:border-[#D4AF37] outline-none"
      onDragOver={e => { e.preventDefault(); e.stopPropagation(); }} onDrop={e => { e.preventDefault(); e.stopPropagation(); if (!e.currentTarget.closest("fieldset:disabled")) void add(Array.from(e.dataTransfer.files)); }}
      onPaste={(e: React.ClipboardEvent<HTMLDivElement>) => { const files = Array.from(e.clipboardData.files as FileList); if (files.length) { e.preventDefault(); e.stopPropagation(); if (!e.currentTarget.closest("fieldset:disabled")) void add(files); } }}>
      <button type="button" className="text-[#D4AF37] underline" onClick={() => input.current?.click()}>{busy ? "Carregando…" : "Adicionar imagens"}</button>
      <p className="mt-1">Arraste PNG, JPEG ou WebP, ou clique nesta área e cole com Ctrl+V. Até 12 MB por imagem.</p>
      <input ref={input} type="file" hidden multiple accept="image/png,image/jpeg,image/webp" onChange={e => { void add(Array.from(e.target.files || [])); e.target.value = ""; }} />
    </div>
    {images.map(image => <div key={image.id} className="flex gap-2 items-center rounded bg-black/30 p-2">
      <AssetThumbnail image={image} />
      <div className="min-w-0 flex-1"><p className="truncate text-xs">{image.name}</p><select aria-label={`Finalidade de ${image.name}`} className="bg-[#222] text-xs w-full p-1" value={image.purpose || "general"} onChange={e => onChange(images.map(v => v.id === image.id ? { ...v, purpose: e.target.value } : v))}>{Object.entries(IMAGE_PURPOSES).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></div>
      <button type="button" aria-label={`Remover referência ${image.name}`} onClick={() => onChange(images.filter(v => v.id !== image.id))}>×</button>
    </div>)}
    {error && <p role="alert" className="text-xs text-amber-300">{error}</p>}
  </fieldset>;
}
