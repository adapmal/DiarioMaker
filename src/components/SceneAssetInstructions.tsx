import React, { useEffect, useMemo, useRef, useState } from "react";
import type { LocalLibraryEntry, SceneAssetRef, LibraryKind } from "../lib/libraryTypes";
import { applySelectedAsset, canChooseAssetVersion, findMentionOptions, instructionShortcut, mentionTokens, suggestSceneAssets, uniqueMention } from "../lib/sceneAssets";
import { placeMentionPopup } from "../lib/instructionEditor";
import { prepareSceneAssets, snapshotAsset } from "../lib/assetImages";
import MentionEditor, { type MentionEditorHandle } from "./MentionEditor";
import AssetVersionMenu from "./AssetVersionMenu";
import SceneAssetPanel from "./SceneAssetPanel";

export const suggestionClass = "rounded-full border border-[#D4AF37]/55 px-2.5 py-1 text-[11px] text-stone-400 opacity-55 hover:opacity-100 hover:bg-[#D4AF37]/10 hover:text-[#D4AF37] transition-colors";
export default function SceneAssetInstructions({ sceneId, value, sceneText, contextText, refs, entries, mode, onMode, onFocusChange, onChange, onCommit, onGenerate, onSaveToLibrary, onCaptureImage, hasImage, openRequest }: {
  sceneId?: string; value: string; sceneText: string; contextText: string; refs: SceneAssetRef[]; entries: LocalLibraryEntry[];
  mode: "images" | "text"; onMode: (mode: "images" | "text") => void; onFocusChange?: (focused: boolean) => void;
  onChange: (text: string) => void; onCommit: (text: string, refs: SceneAssetRef[], options?: { skipHistory?: boolean }) => void; onGenerate: (andGenerateImage: boolean) => void;
  onSaveToLibrary: (ref: SceneAssetRef) => Promise<string>; onCaptureImage: (ref: SceneAssetRef) => Promise<SceneAssetRef>; hasImage: boolean; openRequest?: number;
}) {
  const editor = useRef<MentionEditorHandle | null>(null); const [cursor, setCursor] = useState(0);
  const listbox = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false); const [active, setActive] = useState(0); const [focused, setFocused] = useState(false);
  const [busy, setBusy] = useState(false); const busyRef = useRef(false); const mounted = useRef(true);
  const [error, setError] = useState(""); const [notice, setNotice] = useState("");
  const [popup, setPopup] = useState({ left: 4, top: 4, width: 240, maxHeight: 108 });
  const [versionMenu, setVersionMenu] = useState<{ refId?: string; recordId?: string; anchor: HTMLElement } | null>(null);
  const latest = useRef({ value, refs }); latest.current = { value, refs };
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const work = async (fn: () => Promise<void>) => {
    if (busyRef.current) return; busyRef.current = true; setBusy(true); setError(""); setNotice("");
    try { await fn(); } catch (e: any) { if (mounted.current) setError(e.message); }
    finally { busyRef.current = false; if (mounted.current) setBusy(false); }
  };
  useEffect(() => {
    if (!openRequest) return; setOpen(true);
    void work(async () => {
      const startedValue = latest.current.value; const startedRefs = latest.current.refs;
      const prepared = await prepareSceneAssets(startedValue, startedRefs, entries);
      if (!mounted.current || latest.current.value !== startedValue || latest.current.refs !== startedRefs) return;
      if (prepared.assetRefs !== startedRefs || prepared.generationGuidelines !== startedValue) {
        editor.current?.markDiscreteEdit();
        onCommit(prepared.generationGuidelines, prepared.assetRefs);
      }
    });
  }, [openRequest]);
  const sceneEntries = useMemo(() => entries.filter(v => v.entry.kind !== "style"), [entries]);
  const canChooseVersion = (ref: SceneAssetRef) => canChooseAssetVersion(ref, sceneEntries);
  const rawQuery = value.slice(0, cursor).match(/(?:^|[^\p{L}\p{N}_@])@([\p{L}\p{N}_-]*)$/u);
  const queryMatch = rawQuery && !refs.some(ref => ref.mention === rawQuery[1]) ? rawQuery : null;
  const options = useMemo(() => queryMatch ? findMentionOptions(sceneEntries, queryMatch[1]) : [], [sceneEntries, value, cursor]);
  const suggestions = useMemo(() => suggestSceneAssets([sceneText, contextText, value].join("\n"), sceneEntries, refs), [sceneText, contextText, value, sceneEntries, refs]);
  const positionPopup = () => {
    const node = editor.current?.element(); const selection = window.getSelection();
    if (!node || !selection?.rangeCount || !node.contains(selection.anchorNode)) return;
    const range = selection.getRangeAt(0).cloneRange(); range.collapse(true);
    const caret = range.getBoundingClientRect(); const box = node.getBoundingClientRect();
    setPopup(placeMentionPopup(node.clientWidth, node.clientHeight, caret.left - box.left, caret.top - box.top, 24, options.length));
  };
  useEffect(() => { if (focused && queryMatch) positionPopup(); }, [focused, value, cursor, options.length]);
  useEffect(() => { listbox.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" }); }, [active]);
  useEffect(() => { const node = editor.current?.element(); if (!node) return; const observer = new ResizeObserver(positionPopup); observer.observe(node); return () => observer.disconnect(); }, [options.length]);
  const onTextChange = (text: string) => {
    const liveRefs = latest.current.refs;
    const tokens = mentionTokens(text); const kept = liveRefs.filter(v => tokens.includes(v.mention)); setActive(0);
    if (kept.length !== liveRefs.length) onCommit(text, kept); else onChange(text);
  };
  const select = (record: LocalLibraryEntry, versionId?: string, replaceQuery = false) => work(async () => {
    const liveBefore = latest.current;
    if (liveBefore.refs.length >= 24) throw new Error("Esta cena já tem 24 elementos. Remova um antes de adicionar outro.");
    const queryStart = replaceQuery && queryMatch ? cursor - queryMatch[1].length - 1 : undefined;
    const tailLength = replaceQuery && queryMatch ? (liveBefore.value.slice(cursor).match(/^[\p{L}\p{N}_-]*/u)?.[0].length || 0) : 0;
    const queryEnd = queryStart !== undefined ? cursor + tailLength : undefined;
    const expectedToken = queryStart !== undefined && queryEnd !== undefined ? liveBefore.value.slice(queryStart, queryEnd) : undefined;
    const snapshot = await snapshotAsset(record, versionId, liveBefore.refs); if (!mounted.current) return;
    const applied = applySelectedAsset(latest.current.value, latest.current.refs, snapshot, {
      replaceQuery, queryStart, queryEnd, expectedToken,
    });
    editor.current?.markDiscreteEdit(applied.cursor);
    onCommit(applied.text, applied.refs); setFocused(false);
    if (!open) editor.current?.focusAt(applied.cursor);
  });
  const update = (id: string, patch: Partial<SceneAssetRef>) => {
    editor.current?.markDiscreteEdit();
    onCommit(latest.current.value, latest.current.refs.map(v => v.id === id ? { ...v, ...patch } : v));
  };
  const changeVersion = (ref: SceneAssetRef, current: LocalLibraryEntry, versionId: string) => work(async () => {
    const snapshot = await snapshotAsset(current, versionId || "__base__", latest.current.refs); if (!mounted.current) return;
    const live = latest.current.refs.find(v => v.id === ref.id); if (!live) return;
    update(ref.id, { ...snapshot, id: ref.id, mention: ref.mention, overrides: live.overrides });
  });
  const suggest = (item: typeof suggestions[number], anchor: HTMLElement) => {
    if (item.ambiguous) setVersionMenu({ recordId: item.record.entry.id, anchor });
    else void select(item.record, item.versionId);
  };
  const temporary = (kind: LibraryKind) => {
    const live = latest.current;
    if (live.refs.length >= 24) { setError("Esta cena já tem 24 elementos."); return; }
    const name = kind === "character" ? "Personagem temporário" : kind === "object" ? "Objeto temporário" : "Cenário temporário";
    const ref: SceneAssetRef = { id: crypto.randomUUID(), mention: uniqueMention(name, live.refs), kind, name, description: "", referenceImages: [], overrides: { instructions: "", referenceImages: [] } };
    const nextText = (live.value + " @" + ref.mention + " ").trimStart();
    editor.current?.markDiscreteEdit(nextText.length);
    onCommit(nextText, [...live.refs, ref]);
  };
  const selectedRef = refs.find(r => r.id === versionMenu?.refId);
  const selectedRecord = sceneEntries.find(r => r.entry.id === (selectedRef?.sourceId || versionMenu?.recordId));
  return <div className="flex-1 min-w-0 space-y-2">
    <div className="relative bg-[#080808] border border-[#444] rounded-xl overflow-hidden" data-instruction-editor="true">
      {!value && <span className="absolute top-2 left-3 right-3 text-[13px] leading-6 text-stone-500 pointer-events-none" aria-hidden="true">Descreva a cena. Digite @ para chamar um personagem, objeto ou cenário.</span>}
      <MentionEditor resetKey={sceneId} handle={editor} value={value} refs={refs} busy={busy} canChooseVersion={canChooseVersion} onChange={onTextChange} onCommit={onCommit} onCursor={setCursor}
        onFocus={() => { setFocused(true); onFocusChange?.(true); }} onBlur={() => { onCommit(latest.current.value, latest.current.refs); setFocused(false); onFocusChange?.(false); }}
        onVersion={(refId, anchor) => { if (!busy) setVersionMenu({ refId, anchor }); }}
        onKeyDown={e => {
          const shortcut = instructionShortcut(e.nativeEvent);
          if (shortcut) { e.preventDefault(); e.stopPropagation(); if (!busy) { onCommit(latest.current.value, latest.current.refs); onGenerate(shortcut === "prompt-image"); } return; }
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); e.stopPropagation(); return; }
          if (focused && queryMatch && options.length && !busy) {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setActive(i => (i + (e.key === "ArrowDown" ? 1 : options.length - 1)) % options.length); return; }
            if (e.key === "Enter") { e.preventDefault(); const item = options[Math.min(active, options.length - 1)]; void select(item.record, item.versionId, true); }
            if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setFocused(false); }
          }
        }} />
      {focused && queryMatch && <div ref={listbox} role="listbox" aria-label="Sugestões do acervo" style={popup} className="absolute z-30 bg-[#181818] border border-[#D4AF37]/50 rounded shadow-xl overflow-y-auto overscroll-contain">
        {options.length ? options.map((item, i) => <button type="button" role="option" aria-selected={active === i} key={item.record.entry.id + ":" + item.versionId} disabled={busy} onMouseDown={e => e.preventDefault()} onClick={() => void select(item.record, item.versionId, true)} className={"block w-full text-left px-2 py-1.5 text-xs truncate " + (i === active ? "bg-[#D4AF37]/20 text-[#D4AF37]" : "text-stone-300")}>{item.label}</button>) : <p className="p-2 text-xs text-stone-400">Nenhum elemento encontrado.</p>}
      </div>}
      {suggestions.length > 0 && <div aria-label="Sugestões pelo texto" className="flex flex-wrap items-center gap-1.5 px-2.5 pb-2 pt-1"><span className="text-[9px] text-stone-500 uppercase">Sugerido</span>{suggestions.map(s => <button type="button" disabled={busy} key={s.record.entry.id} className={suggestionClass} onClick={e => suggest(s, e.currentTarget)}>+ {s.label}{s.ambiguous ? " · escolher versão" : ""}</button>)}</div>}
    </div>
    {error && !open && <p role="alert" className="text-xs text-amber-300">{error}</p>}
    {open && <SceneAssetPanel value={value} refs={refs} entries={sceneEntries} suggestions={suggestions} busy={busy} error={error} notice={notice} mode={mode} hasImage={hasImage}
      onClose={() => { if (!busy && !versionMenu) setOpen(false); }} onMode={onMode} onCommit={(nextText, nextRefs) => { editor.current?.markDiscreteEdit(); onCommit(nextText, nextRefs); }} onUpdate={update} onSelect={select} onSuggest={suggest}
      onVersion={(refId, anchor) => setVersionMenu({ refId, anchor })} onTemporary={temporary}
      onRefresh={ref => { const current = sceneEntries.find(v => v.entry.id === ref.sourceId); if (current) void changeVersion(ref, current, ref.versionId || "__base__"); }}
      onCapture={ref => void work(async () => update(ref.id, await onCaptureImage(ref)))} onSave={ref => void work(async () => setNotice(await onSaveToLibrary(ref)))} onBusy={next => { busyRef.current = next; setBusy(next); }} />}
    {versionMenu && <AssetVersionMenu anchor={versionMenu.anchor} record={selectedRecord} selected={selectedRef?.versionId} onClose={() => setVersionMenu(null)} onSelect={versionId => { setVersionMenu(null); if (selectedRecord) { if (selectedRef) void changeVersion(selectedRef, selectedRecord, versionId).then(() => { if (!open) editor.current?.focusAt(cursor); }); else void select(selectedRecord, versionId); } }} />}
  </div>;
}
