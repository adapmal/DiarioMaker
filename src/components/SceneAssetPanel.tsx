import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { LocalLibraryEntry, SceneAssetRef, LibraryKind } from "../lib/libraryTypes";
import { LIBRARY_LABELS } from "../lib/libraryTypes";
import { canChooseAssetVersion, findMentionOptions, removeAssetMention, suggestSceneAssets } from "../lib/sceneAssets";
import AssetReferenceImages, { AssetThumbnail } from "./AssetReferenceImages";

const field = "w-full bg-[#080808] border border-[#444] rounded-lg p-2 text-xs text-stone-200 focus:border-[#D4AF37]/50 outline-none";
type Suggestion = ReturnType<typeof suggestSceneAssets>[number];
export default function SceneAssetPanel(props: {
  value: string; refs: SceneAssetRef[]; entries: LocalLibraryEntry[]; suggestions: Suggestion[]; busy: boolean; error: string; notice: string;
  mode: "images" | "text"; hasImage: boolean; onMode: (mode: "images" | "text") => void; onClose: () => void;
  onCommit: (text: string, refs: SceneAssetRef[]) => void; onUpdate: (id: string, patch: Partial<SceneAssetRef>) => void;
  onSelect: (record: LocalLibraryEntry, version?: string) => void; onSuggest: (suggestion: Suggestion, anchor: HTMLElement) => void;
  onVersion: (id: string, anchor: HTMLElement) => void; onTemporary: (kind: LibraryKind) => void;
  onRefresh: (ref: SceneAssetRef) => void; onCapture: (ref: SceneAssetRef) => void; onSave: (ref: SceneAssetRef) => void; onBusy: (busy: boolean) => void;
}) {
  const { value, refs, entries, suggestions, busy, onUpdate } = props;
  const [search, setSearch] = useState(""); const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const dialog = useRef<HTMLDivElement>(null);
  useEffect(() => { const previous = document.activeElement as HTMLElement; dialog.current?.focus(); return () => previous?.focus(); }, []);
  useEffect(() => { if (!busy && document.activeElement === dialog.current) dialog.current?.querySelector<HTMLButtonElement>("button")?.focus(); }, [busy]);
  useEffect(() => { const previous = document.body.style.overflow; document.body.style.overflow = "hidden"; return () => { document.body.style.overflow = previous; }; }, []);
  const toggle = (id: string) => setExpanded(previous => { const next = new Set(previous); next.has(id) ? next.delete(id) : next.add(id); return next; });
  const active = refs.filter(ref => ref.kind !== "style");
  return createPortal(<div ref={dialog} tabIndex={-1} role="dialog" aria-modal="true" aria-label="Elementos da cena" className="fixed inset-0 z-[140] bg-black/80 flex items-center justify-center p-4 overscroll-none outline-none" onWheel={e => e.stopPropagation()} onClick={e => e.stopPropagation()} onKeyDown={e => {
    if (e.key === "Escape") { e.stopPropagation(); props.onClose(); }
    if (e.key === "Tab") {
      const controls = Array.from(dialog.current?.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),textarea:not(:disabled),[tabindex="0"]') || []) as HTMLElement[];
      const visible = controls.filter(el => el.getClientRects().length > 0 && !el.closest("fieldset:disabled"));
      const target = e.shiftKey ? visible[visible.length - 1] : visible[0];
      if (!target || document.activeElement === dialog.current) { e.preventDefault(); target?.focus(); return; }
      if (target && (e.shiftKey ? document.activeElement === visible[0] : document.activeElement === visible[visible.length - 1])) { e.preventDefault(); target.focus(); }
    }
  }}>
    <div className="bg-[#161616] text-stone-200 border border-[#333] rounded-xl max-w-5xl w-full max-h-[90vh] flex flex-col overflow-hidden">
      <div className="p-4 border-b border-[#333] flex justify-between shrink-0"><h3 className="text-[#D4AF37] text-sm">Elementos desta cena</h3><button type="button" aria-label="Fechar elementos" disabled={busy} onClick={props.onClose}>×</button></div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain" data-scene-elements-scroll="true"><fieldset disabled={busy} className="p-4 space-y-4 min-w-0">
        <p className="text-xs text-stone-400">Adaptações e referências guardadas somente nesta cena.</p>
        {props.mode === "images" && <p className="text-xs text-stone-400">Envio automático de até 3 imagens por elemento. A cena e a versão têm prioridade. A Base complementa as finalidades que faltarem.</p>}
        <h4 className="text-[10px] uppercase tracking-wider text-stone-400">Nesta cena ({active.length})</h4>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-start">
          {active.map(ref => { const photo = ref.referenceImages[0]; const isExpanded = expanded.has(ref.id); const selectableVersion = canChooseAssetVersion(ref, entries); return <section key={ref.id} aria-label={`Ficha de ${ref.name}`} className="min-w-0 bg-[#1a1a1a] border border-[#444] rounded-xl overflow-hidden">
            <div className="flex gap-3 p-3 items-stretch">
              <button type="button" onClick={() => toggle(ref.id)} aria-label={`Expandir ficha de ${ref.name}`} aria-expanded={isExpanded} className="w-[72px] min-h-[104px] shrink-0 rounded-lg border border-[#333] hover:border-[#D4AF37] bg-gradient-to-br from-stone-800 to-[#181818] flex items-center justify-center overflow-hidden">{photo ? <AssetThumbnail image={photo} className="w-full h-full object-contain" /> : <span className="text-stone-500 text-2xl" aria-hidden="true">{ref.kind === "character" ? "♙" : ref.kind === "location" ? "⌂" : "◇"}</span>}</button>
              <div className="flex-1 min-w-0 flex flex-col gap-2">
                <div className="flex gap-1.5 items-center flex-wrap">
                  <span className="inline-flex max-w-full items-center rounded-full border border-[#D4AF37]/70 text-xs leading-5"><span className="px-2 truncate text-stone-200 font-semibold">{ref.name}</span>{selectableVersion ? <button type="button" aria-label={`Trocar versão de ${ref.name}`} aria-haspopup="menu" className="shrink-0 px-2 rounded-r-full border-l border-[#D4AF37]/45 bg-[#D4AF37]/15 text-[#D4AF37]" onClick={e => props.onVersion(ref.id, e.currentTarget)}>{ref.versionName || "Base"} ▾</button> : ref.versionName ? <span className="shrink-0 px-2 rounded-r-full border-l border-[#D4AF37]/45 bg-[#D4AF37]/10 text-[#D4AF37]/80">{ref.versionName}</span> : null}</span>
                  <span className={`rounded-full border px-1.5 py-0.5 text-[9px] ${ref.kind === "character" ? "border-[#D4AF37]/50 text-[#D4AF37]" : "border-blue-300/40 text-blue-300"}`}>{LIBRARY_LABELS[ref.kind]}</span>
                  <button type="button" aria-label={`Remover ${ref.name} da cena`} className="ml-auto text-stone-500 hover:text-rose-300" onClick={() => props.onCommit(removeAssetMention(value, ref.mention), refs.filter(v => v.id !== ref.id))}>×</button>
                </div>
                <label className="flex-1 flex flex-col text-[10px] text-stone-400 gap-1">Ajuste rápido<textarea aria-label={`Ajuste rápido de ${ref.name}`} className={`${field} flex-1 min-h-[52px] resize-y`} rows={2} value={ref.overrides.instructions} placeholder="Variação nesta cena: roupa, expressão…" onChange={e => onUpdate(ref.id, { overrides: { ...ref.overrides, instructions: e.target.value } })} /></label>
              </div>
            </div>
            {isExpanded && <div className="p-3 border-t border-[#333] bg-black/25 space-y-3">
              {!ref.sourceId ? <><label className="block text-xs">Nome<input className={field} value={ref.name} onChange={e => onUpdate(ref.id, { name: e.target.value })} /></label><label className="block text-xs">Descrição<textarea className={field} value={ref.description} onChange={e => onUpdate(ref.id, { description: e.target.value })} /></label></> : <p className="text-xs text-stone-400 whitespace-pre-wrap">{ref.description}{ref.versionDescription ? `\n${ref.versionDescription}` : ""}</p>}
              {ref.referenceImages.length > 0 && <div><p className="text-[10px] uppercase text-stone-500 mb-2">Referências do acervo</p><div className="flex gap-2 flex-wrap">{ref.referenceImages.map(image => <div key={image.id} className="w-12 h-12 rounded-lg border border-[#444] bg-black overflow-hidden" title={image.name}><AssetThumbnail image={image} className="w-full h-full object-contain" /></div>)}</div></div>}
              <p className="text-[10px] uppercase text-stone-500">Referências adicionais desta cena</p><AssetReferenceImages images={ref.overrides.referenceImages} storage="scene" onBusy={props.onBusy} onChange={images => onUpdate(ref.id, { overrides: { ...ref.overrides, referenceImages: images } })} />
              <div className="flex flex-wrap gap-3 text-[11px] text-[#D4AF37]">
                {props.hasImage && <button type="button" disabled={ref.overrides.referenceImages.length >= 12} className="underline" onClick={() => props.onCapture(ref)}>Usar imagem atual</button>}
                {entries.some(r => r.entry.id === ref.sourceId) && <button type="button" className="underline" onClick={() => props.onRefresh(ref)}>Atualizar cópia</button>}
                <button type="button" className="underline" onClick={() => props.onSave(ref)}>Salvar como novo verbete</button>
              </div>
            </div>}
            <button type="button" aria-expanded={isExpanded} className="w-full py-1.5 border-t border-[#333] bg-[#D4AF37]/5 hover:bg-[#D4AF37]/10 text-[#D4AF37] text-[11px]" onClick={() => toggle(ref.id)}>Ficha completa {isExpanded ? "▴" : "▾"}</button>
          </section>; })}
        </div>
        {!active.length && <p className="text-xs text-stone-500">Nenhum elemento vinculado. Adicione pelo @ ou pela busca abaixo.</p>}
        <label className="flex gap-2 items-start text-xs text-stone-400"><input type="checkbox" checked={props.mode === "text"} onChange={e => props.onMode(e.target.checked ? "text" : "images")} />Usar apenas as descrições do acervo nesta cena (sem enviar suas imagens de referência).</label>
        <hr className="border-[#333]" />
        <label className="block text-[10px] uppercase text-stone-500">Adicionar à cena — Buscar no acervo<input className={`${field} mt-2 normal-case`} aria-label="Buscar no acervo" placeholder="Buscar personagem, objeto ou cenário" value={search} onChange={e => setSearch(e.target.value)} /></label>
        <div className="flex flex-wrap gap-2">{findMentionOptions(entries, search).map(item => <button type="button" key={`${item.record.entry.id}:${item.versionId}`} className="text-xs border border-dashed border-[#444] text-stone-400 rounded-lg px-3 py-1.5 hover:text-[#D4AF37]" onClick={() => props.onSelect(item.record, item.versionId)}>+ {item.label}</button>)}</div>
        {suggestions.length > 0 && <div className="space-y-2"><p className="text-[10px] text-stone-500 uppercase">Sugerido pelo texto</p><div className="flex flex-wrap gap-2">{suggestions.map(s => <button type="button" key={s.record.entry.id} className="rounded-full border border-[#D4AF37]/55 px-2.5 py-1 text-[11px] text-stone-400 opacity-55 hover:opacity-100" onClick={e => props.onSuggest(s, e.currentTarget)}>+ {s.label}{s.ambiguous ? " · escolher versão" : ""}</button>)}</div></div>}
        <p className="text-[10px] uppercase text-stone-500">Criar temporário (somente neste projeto)</p><div className="flex flex-wrap gap-2">{(["character", "object", "location"] as LibraryKind[]).map(k => <button type="button" key={k} className="text-xs text-[#D4AF37] border border-[#D4AF37]/40 rounded-lg px-3 py-1.5 bg-[#D4AF37]/5" onClick={() => props.onTemporary(k)}>+ {LIBRARY_LABELS[k]}</button>)}</div>
        {busy && <p className="text-xs">Preparando referências…</p>}{props.error && <p role="alert" className="text-xs text-amber-300">{props.error}</p>}{props.notice && <p role="status" className="text-xs text-emerald-300">{props.notice}</p>}
      </fieldset></div>
    </div>
  </div>, document.body);
}
