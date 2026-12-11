import React, { useState } from "react";
import { createPortal } from "react-dom";
import type { LibraryKind, SceneAssetRef } from "../lib/libraryTypes";
import { cacheAssetImage, imageDataUrl } from "../lib/assetImages";
import { AssetThumbnail } from "./AssetReferenceImages";

/** Saving an image creates a new entry; it does not alter the scene's active references. */
export default function SaveImageToLibrary({ imageUrl, description, onSave }: {
  imageUrl: string; description: string; onSave: (ref: SceneAssetRef, name: string) => Promise<string>;
}) {
  const [open, setOpen] = useState(false); const [name, setName] = useState("");
  const [kind, setKind] = useState<LibraryKind>("character"); const [text, setText] = useState("");
  const [source, setSource] = useState(""); const [busy, setBusy] = useState(false); const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const save = async () => {
    setBusy(true); setError("");
    try {
      const ref: SceneAssetRef = { id: crypto.randomUUID(), mention: "novo_elemento", kind, name: name.trim(), description: text.trim(),
        referenceImages: [{ id: crypto.randomUUID(), name: name.trim(), purpose: kind === "character" ? "identity" : kind === "location" ? "environment" : "general", url: await cacheAssetImage(await imageDataUrl(source)) }],
        overrides: { instructions: "", referenceImages: [] } };
      setSaved(await onSave(ref, name.trim()));
    } catch (err: any) { setError(err.message); }
    finally { setBusy(false); }
  };
  return <>
    <button type="button" className="px-2 py-1 text-[#D4AF37] border border-[#D4AF37]/40 rounded text-[9px] uppercase" onClick={e => {
      e.stopPropagation(); setSource(imageUrl); setText(description); setName(""); setError(""); setSaved(""); setOpen(true);
    }}>Salvar no acervo</button>
    {open && createPortal(<div role="dialog" aria-modal="true" aria-label="Salvar imagem no acervo" className="fixed inset-0 z-[150] bg-black/80 flex items-center justify-center p-4" onClick={e => e.stopPropagation()} onKeyDown={e => { if (e.key === "Escape" && !busy) { e.stopPropagation(); setOpen(false); } }}>
      <form className="bg-[#181818] border border-[#444] p-5 rounded-xl max-w-lg w-full max-h-[90vh] overflow-y-auto space-y-3 text-stone-200" onSubmit={e => { e.preventDefault(); void save(); }}>
        <div className="flex justify-between"><h3>Salvar imagem como novo verbete</h3><button type="button" aria-label="Fechar" disabled={busy} onClick={() => setOpen(false)}>×</button></div>
        <AssetThumbnail image={{ id: "preview", url: source }} className="w-full h-40 object-contain" />
        <p className="text-xs text-stone-400">A imagem inteira será uma referência. Descreva o elemento que quer preservar. Novos verbetes são criados no Local e publicados no Global quando disponível.</p>
        <fieldset disabled={busy || Boolean(saved)} className="space-y-3">
          <label className="block text-xs">Tipo<select className="block w-full bg-[#222] p-2 rounded mt-1" value={kind} onChange={e => setKind(e.target.value as LibraryKind)}><option value="character">Personagem</option><option value="object">Objeto</option><option value="location">Cenário</option><option value="style">Estilo</option></select></label>
          <label className="block text-xs">Nome<input autoFocus required maxLength={200} className="block w-full bg-[#222] p-2 rounded mt-1" value={name} onChange={e => setName(e.target.value)} /></label>
          <label className="block text-xs">Descrição<textarea required className="block w-full bg-[#222] p-2 rounded mt-1" rows={4} value={text} onChange={e => setText(e.target.value)} /></label>
          <button type="submit" disabled={!name.trim() || !text.trim()} className="border border-[#D4AF37] text-[#D4AF37] rounded p-2 text-xs">{busy ? "Salvando…" : "Criar novo verbete"}</button>
        </fieldset>
        {error && <p role="alert" className="text-xs text-amber-300">{error}</p>}
        {saved && <p role="status" className="text-xs text-emerald-300">{saved}</p>}
      </form>
    </div>, document.body)}
  </>;
}
