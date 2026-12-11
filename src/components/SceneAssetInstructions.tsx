import React, { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { LocalLibraryEntry, SceneAssetRef, LibraryKind } from "../lib/libraryTypes";
import { LIBRARY_LABELS } from "../lib/libraryTypes";
import { findMentionOptions, instructionShortcut, mentionTokens, removeAssetMention, suggestSceneAssets, uniqueMention, unresolvedMentions } from "../lib/sceneAssets";
import { instructionSegments, mentionPopupAtCaret } from "../lib/instructionEditor";
import { prepareSceneAssets, snapshotAsset } from "../lib/assetImages";
import AssetReferenceImages from "./AssetReferenceImages";

const field = "w-full bg-[#080808] border border-[#333] rounded p-2 text-xs text-stone-200";
export default function SceneAssetInstructions({ value, sceneText, contextText, refs, entries, mode, onMode, onChange, onCommit, onGenerate, onSaveToLibrary, onCaptureImage, hasImage, openRequest }: {
  value: string; sceneText: string; contextText: string; refs: SceneAssetRef[]; entries: LocalLibraryEntry[];
  mode: "images" | "text"; onMode: (mode: "images" | "text") => void;
  onChange: (text: string) => void; onCommit: (text: string, refs: SceneAssetRef[]) => void; onGenerate: (andGenerateImage: boolean) => void;
  onSaveToLibrary: (ref: SceneAssetRef) => Promise<string>; onCaptureImage: (ref: SceneAssetRef) => Promise<SceneAssetRef>; hasImage: boolean; openRequest?: number;
}) {
  const input = useRef<HTMLTextAreaElement>(null); const [cursor, setCursor] = useState(0); const [open, setOpen] = useState(false);
  const highlights = useRef<HTMLDivElement>(null);
  const [search, setSearch] = useState(""); const [active, setActive] = useState(0); const [focused, setFocused] = useState(false);
  const [busy, setBusy] = useState(false); const [error, setError] = useState(""); const [notice, setNotice] = useState("");
  const [popup, setPopup] = useState({ left: 4, top: 4, width: 240, maxHeight: 108 });
  useEffect(() => {
    if (!openRequest) return;
    setOpen(true);
    void work(async () => { const prepared = await prepareSceneAssets(value, refs, entries); if (prepared.assetRefs !== refs || prepared.generationGuidelines !== value) onCommit(prepared.generationGuidelines, prepared.assetRefs); });
  }, [openRequest]);
  const queryMatch = value.slice(0, cursor).match(/(?:^|[^\p{L}\p{N}_@])@([\p{L}\p{N}_-]*)$/u);
  const sceneEntries = useMemo(() => entries.filter(v => v.entry.kind !== "style"), [entries]);
  const activeRefs = refs.filter(v => v.kind !== "style");
  const options = useMemo(() => queryMatch ? findMentionOptions(sceneEntries, queryMatch[1]) : [], [sceneEntries, value, cursor]);
  const suggestions = useMemo(() => suggestSceneAssets(`${sceneText}\n${contextText}\n${value}`, entries, refs), [sceneText, contextText, value, entries, refs]);
  const unresolved = unresolvedMentions(value, refs);
  const positionPopup = () => {
    if (!input.current) return;
    if (highlights.current) {
      highlights.current.style.width = `${input.current.clientWidth + 2}px`;
      highlights.current.scrollTop = input.current.scrollTop;
      highlights.current.scrollLeft = input.current.scrollLeft;
    }
    setPopup(mentionPopupAtCaret(input.current, options.length));
  };
  useEffect(() => { positionPopup(); }, [value]);
  useEffect(() => {
    if (!open) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = previous; };
  }, [open]);
  useEffect(() => { if (focused && queryMatch) positionPopup(); }, [focused, value, cursor, options.length]);
  useEffect(() => { if (!input.current) return; const observer = new ResizeObserver(positionPopup); observer.observe(input.current); return () => observer.disconnect(); }, [options.length]);
  useEffect(() => { if (focused && queryMatch) input.current?.parentElement?.querySelector(`[data-mention-option="${Math.min(active, options.length - 1)}"]`)?.scrollIntoView({ block: "nearest" }); }, [active]);
  const work = async (fn: () => Promise<void>) => { setBusy(true); setError(""); setNotice(""); try { await fn(); } catch (e: any) { setError(e.message); } finally { setBusy(false); } };
  const select = (record: LocalLibraryEntry, versionId?: string, replaceQuery = false) => work(async () => {
    if (refs.length >= 24) throw new Error("Esta cena já tem 24 elementos. Remova um antes de adicionar outro.");
    const ref = await snapshotAsset(record, versionId, refs);
    let text = `${value}${value && !value.endsWith(" ") ? " " : ""}@${ref.mention} `;
    let nextCursor = text.length;
    if (replaceQuery && queryMatch) {
      const start = cursor - queryMatch[1].length - 1;
      const tailLength = value.slice(cursor).match(/^[\p{L}\p{N}_-]*/u)?.[0].length || 0;
      text = `${value.slice(0, start)}@${ref.mention} ${value.slice(cursor + tailLength)}`; nextCursor = start + ref.mention.length + 2;
    }
    const tokens = mentionTokens(text);
    onCommit(text, [...refs.filter(v => tokens.includes(v.mention)), ref]); setFocused(false);
    if (replaceQuery) requestAnimationFrame(() => { input.current?.focus(); input.current?.setSelectionRange(nextCursor, nextCursor); setCursor(nextCursor); });
  });
  const update = (id: string, patch: Partial<SceneAssetRef>) => onCommit(value, refs.map(v => v.id === id ? { ...v, ...patch } : v));
  const remove = (ref: SceneAssetRef) => onCommit(removeAssetMention(value, ref.mention), refs.filter(v => v.id !== ref.id));
  const changeVersion = (ref: SceneAssetRef, current: LocalLibraryEntry, versionId: string) => work(async () => {
    const snapshot = await snapshotAsset(current, versionId || "__base__", refs);
    update(ref.id, { ...snapshot, id: ref.id, mention: ref.mention, overrides: ref.overrides });
  });
  const temporary = (kind: LibraryKind) => {
    if (refs.length >= 24) { setError("Esta cena já tem 24 elementos."); return; }
    const name = kind === "character" ? "Personagem temporário" : kind === "object" ? "Objeto temporário" : "Cenário temporário";
    const ref: SceneAssetRef = { id: crypto.randomUUID(), mention: uniqueMention(name, refs), kind, name, description: "", referenceImages: [], overrides: { instructions: "", referenceImages: [] } };
    onCommit(`${value} @${ref.mention} `.trimStart(), [...refs, ref]);
  };
  return <div className="flex-1 min-w-0 space-y-2">
    <div className="relative bg-[#080808] rounded" data-instruction-editor="true">
      <div ref={highlights} aria-hidden="true" className="absolute inset-0 pointer-events-none overflow-hidden border border-transparent rounded p-2 text-xs text-transparent whitespace-pre-wrap break-words">
        {instructionSegments(value, refs).map((part, i) => part.linked ? <mark key={i} data-linked-mention="true" className="bg-blue-800 rounded-sm text-transparent">{part.text}</mark> : <React.Fragment key={i}>{part.text}</React.Fragment>)}{"\n"}
      </div>
      <textarea ref={input} aria-label="Instruções para criação" value={value} readOnly={busy} style={{ background: "transparent", color: "white" }} className={`${field} relative block h-[116px] min-h-[116px] resize-y`} placeholder="Descreva a cena. Digite @ para chamar um personagem, objeto ou cenário." title="Chamadas vinculadas têm fundo azul. Ctrl+Enter: Prompt + Imagem. Ctrl+Shift+Enter: Regerar Prompt."
        onFocus={() => setFocused(true)} onClick={e => { setCursor(e.currentTarget.selectionStart); setFocused(true); }} onSelect={e => setCursor(e.currentTarget.selectionStart)}
        onChange={e => { const text = e.target.value; setCursor(e.target.selectionStart); setActive(0); const kept = refs.filter(v => mentionTokens(text).includes(v.mention)); if (kept.length !== refs.length) onCommit(text, kept); else onChange(text); }}
        onBlur={() => { onCommit(value, refs); setFocused(false); }} onScroll={positionPopup}
        onKeyDown={e => {
          const shortcut = instructionShortcut(e.nativeEvent);
          if (shortcut) { e.preventDefault(); e.stopPropagation(); if (!busy) { onCommit(value, refs); onGenerate(shortcut === "prompt-image"); } return; }
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); e.stopPropagation(); return; }
          if (focused && queryMatch && options.length && !busy) {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setActive(i => (i + (e.key === "ArrowDown" ? 1 : options.length - 1)) % options.length); return; }
            if (e.key === "Enter" && !e.ctrlKey && !e.metaKey) { e.preventDefault(); const item = options[Math.min(active, options.length - 1)]; void select(item.record, item.versionId, true); return; }
            if (e.key === "Escape") { e.preventDefault(); setFocused(false); return; }
          }
        }} />
      {focused && queryMatch && <div role="listbox" aria-label="Sugestões do acervo" style={popup} className="absolute z-30 bg-[#181818] border border-[#D4AF37]/50 rounded shadow-xl overflow-y-auto overscroll-contain">
        {options.length ? options.map((item, i) => <button type="button" role="option" data-mention-option={i} aria-selected={active === i} key={`${item.record.entry.id}:${item.versionId}`} disabled={busy} onMouseDown={e => e.preventDefault()} onClick={() => void select(item.record, item.versionId, true)} className={`block w-full text-left px-2 py-1.5 text-xs truncate ${i === active ? "bg-[#D4AF37]/20 text-[#D4AF37]" : "text-stone-300"}`} title={item.label}>{item.label} <span className="text-stone-500">· {LIBRARY_LABELS[item.record.entry.kind]}</span></button>) : <p className="p-2 text-xs text-stone-400">Nenhum elemento encontrado. Use o painel para criar um temporário.</p>}
      </div>}
    </div>
    {error && <p role="alert" className="text-xs text-amber-300">{error}</p>}
    {open && createPortal(<div role="dialog" aria-modal="true" aria-label="Elementos da cena" className="fixed inset-0 z-[140] bg-black/80 flex items-center justify-center p-4 overscroll-none" onWheel={e => e.stopPropagation()} onClick={e => e.stopPropagation()} onKeyDown={e => { if (e.key === "Escape" && !busy) { e.stopPropagation(); setOpen(false); } }}>
      <div className="bg-[#181818] text-stone-200 border border-[#444] rounded-xl max-w-3xl w-full max-h-[90vh] flex flex-col overflow-hidden">
        <div className="p-4 border-b border-[#333] flex justify-between shrink-0"><h3 className="text-[#D4AF37]">Elementos desta cena</h3><button type="button" aria-label="Fechar elementos" disabled={busy} onClick={() => setOpen(false)}>×</button></div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain" data-scene-elements-scroll="true"><fieldset disabled={busy} className="p-4 space-y-4 min-w-0">
          <p className="text-xs text-stone-400">As adaptações abaixo valem apenas para esta cena. As descrições e imagens selecionadas ficam guardadas no projeto.</p>
          <input autoFocus className={field} aria-label="Buscar no acervo" placeholder="Buscar personagem, objeto ou cenário" value={search} onChange={e => setSearch(e.target.value)} />
          <div className="flex flex-wrap gap-2">{findMentionOptions(sceneEntries, search).map(item => <button type="button" key={`${item.record.entry.id}:${item.versionId}`} className="text-xs border border-[#444] rounded p-2" onClick={() => void select(item.record, item.versionId)}>+ {item.label}</button>)}</div>
          {suggestions.length > 0 && <div className="flex flex-wrap gap-2">{suggestions.map(s => <button type="button" key={s.record.entry.id} className="text-xs border border-dashed border-[#555] rounded p-2" onClick={() => void select(s.record, s.versionId)}>Sugerido pelo texto: {s.label}{s.ambiguous ? " · escolha a versão" : ""}</button>)}</div>}
          {unresolved.length > 0 && <p className="text-xs text-stone-400">As chamadas digitadas ou coladas serão reconhecidas automaticamente ao gerar quando corresponderem a um único cadastro.</p>}
          <div className="flex flex-wrap gap-2">{(["character", "object", "location"] as LibraryKind[]).map(k => <button type="button" key={k} className="text-xs text-[#D4AF37] underline" onClick={() => temporary(k)}>Novo temporário · {LIBRARY_LABELS[k]}</button>)}</div>
          {activeRefs.map(ref => { const current = sceneEntries.find(v => v.entry.id === ref.sourceId); return <section key={ref.id} className="border border-[#444] rounded p-3 space-y-3">
            <div className="flex justify-between text-sm"><strong>{ref.name}{ref.versionName ? ` · ${ref.versionName}` : ""}</strong><button type="button" aria-label={`Remover ${ref.name} da cena`} onClick={() => remove(ref)}>×</button></div>
            <label className="block text-xs text-blue-200">Ajuste rápido / variação nesta cena<textarea className={`${field} mt-1`} rows={2} value={ref.overrides.instructions} placeholder="Ex.: roupa vermelha, expressão serena; manter o rosto e os demais detalhes." onChange={e => update(ref.id, { overrides: { ...ref.overrides, instructions: e.target.value } })} /></label>
            <p className="text-[10px] text-stone-400">Vale somente para esta cena; o cadastro do acervo permanece igual.</p>
            <p className="text-[10px] text-stone-500">@{ref.mention} · {ref.sourceId ? "Cópia do acervo" : "Temporário deste projeto"}</p>
            {current && <label className="block text-xs">Versão<select className={`${field} mt-1`} value={ref.versionId || ""} onChange={e => void changeVersion(ref, current, e.target.value)}><option value="">Descrição base</option>{ref.versionId && !current.entry.versions.some(v => v.id === ref.versionId) && <option value={ref.versionId}>{ref.versionName} (salva no projeto)</option>}{current.entry.versions.map(v => <option value={v.id} key={v.id}>{v.name}</option>)}</select></label>}
            {current && current.localRevision !== ref.sourceRevision && <button type="button" className="text-xs text-amber-300 underline" onClick={() => void work(async () => { const snapshot = await snapshotAsset(current, ref.versionId || "__base__", refs); update(ref.id, { ...snapshot, id: ref.id, mention: ref.mention, overrides: ref.overrides }); })}>Atualizar esta cópia com a edição local do acervo</button>}
            {!ref.sourceId ? <><label className="block text-xs">Nome<input className={field} value={ref.name} onChange={e => update(ref.id, { name: e.target.value })} /></label><label className="block text-xs">Descrição<textarea className={field} value={ref.description} onChange={e => update(ref.id, { description: e.target.value })} /></label></> : <p className="text-xs text-stone-400 whitespace-pre-wrap">{ref.description}{ref.versionDescription ? `\n${ref.versionDescription}` : ""}</p>}
            {ref.referenceImages.length > 0 && <><p className="text-xs text-stone-400">Referências copiadas do acervo</p><AssetReferenceImages images={ref.referenceImages} storage="scene" onBusy={setBusy} onChange={images => update(ref.id, { referenceImages: images })} /></>}
            <p className="text-xs text-stone-400">Referências adicionais desta cena</p><AssetReferenceImages images={ref.overrides.referenceImages} storage="scene" onBusy={setBusy} onChange={images => update(ref.id, { overrides: { ...ref.overrides, referenceImages: images } })} />
            {hasImage && <button type="button" disabled={ref.overrides.referenceImages.length >= 12} className="text-xs text-[#D4AF37] underline mr-3" onClick={() => void work(async () => update(ref.id, await onCaptureImage(ref)))}>Usar imagem atual como referência</button>}
            <button type="button" className="text-xs text-[#D4AF37] underline" onClick={() => void work(async () => setNotice(await onSaveToLibrary(ref)))}>Salvar como novo verbete no acervo</button>
          </section>; })}
          <label className="flex gap-2 items-start text-xs text-stone-300"><input type="checkbox" checked={mode === "text"} onChange={e => onMode(e.target.checked ? "text" : "images")} />Usar apenas as descrições do acervo nesta cena (sem enviar suas imagens de referência).</label>
          <p className="text-[10px] text-stone-500">Para manter rostos e detalhes, use um modelo compatível com imagens. O aplicativo não descarta referências automaticamente.</p>
          {busy && <p className="text-xs">Preparando referências…</p>}{error && <p role="alert" className="text-xs text-amber-300">{error}</p>}{notice && <p role="status" className="text-xs text-emerald-300">{notice}</p>}
        </fieldset></div>
      </div>
    </div>, document.body)}
  </div>;
}
