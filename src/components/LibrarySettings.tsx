import React, { useEffect, useState } from "react";
import { BookOpen, Check, Download, Loader2, Plus, RefreshCw, Save, Upload, X } from "lucide-react";
import { LIBRARY_LABELS, sameLibraryEntry, styleToLibraryEntry, type LibraryEntry, type LibraryKind, type LibraryPreview, type LibraryState, type LibrarySettingsDraft } from "../lib/libraryTypes";
import { libraryRequest } from "../lib/useLibrary";
import type { ArtisticStyle } from "../types";
import AssetReferenceImages, { AssetThumbnail } from "./AssetReferenceImages";
import { requestAssetRefs } from "../lib/assetImages";
import { libraryCandidates } from "../lib/referenceSelection";
import { assetReferenceManifest } from "../lib/sceneAssets";

const inputClass = "w-full bg-[#0a0a0a] border border-[#333] rounded px-3 py-2 text-xs text-stone-200 focus:border-[#D4AF37] focus:outline-none";
const buttonClass = "inline-flex items-center justify-center gap-1.5 rounded border border-[#444] px-3 py-2 text-xs text-stone-200 hover:border-[#D4AF37] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer";
const primaryClass = `${buttonClass} bg-[#D4AF37] !text-black font-semibold`;
const splitKeywords = (value: string) => value.split(",").map(v => v.trim()).filter(Boolean);
function EntryContent({ entry }: { entry?: LibraryEntry }) {
  if (!entry) return <p className="text-xs text-stone-500">Este verbete ainda não existe aqui.</p>;
  return <div className="text-xs space-y-3 break-words">
    <p className="font-semibold text-stone-100">{entry.name}</p>
    <p className="whitespace-pre-wrap">{entry.description || "Sem descrição."}</p>
    <p className="text-stone-400">Palavras-chave: {entry.keywords.join(", ") || "nenhuma"}</p>
    <div className="flex flex-wrap gap-2">{(entry.referenceImages || []).map(image => <AssetThumbnail key={image.id} image={image} />)}</div>
    {entry.versions.map(v => <div key={v.id} className="border-t border-[#333] pt-2"><p className="font-semibold">{v.name}</p><p className="whitespace-pre-wrap">{v.description}</p><p className="text-stone-400">{v.keywords.join(", ")}</p><div className="flex flex-wrap gap-2">{(v.referenceImages || []).map(image => <AssetThumbnail key={image.id} image={image} />)}</div></div>)}
  </div>;
}
export default function LibrarySettings({ state, loadError, adopt, reload, defaultStyles, draftStore, legacyStyles, resolveLegacyStyle, imageModels, geminiKey, openAiKey, defaultOpenAiModel }: {
  state: LibraryState | null; loadError: string; adopt: (state: LibraryState) => void; reload: () => Promise<void>;
  defaultStyles: ArtisticStyle[];
  draftStore: React.MutableRefObject<LibrarySettingsDraft | null>;
  legacyStyles: ArtisticStyle[];
  resolveLegacyStyle: (id: string) => void;
  imageModels: string[]; geminiKey?: string; openAiKey?: string; defaultOpenAiModel?: string;
}) {
  const [kind, setKind] = useState<LibraryKind>(draftStore.current?.kind || "style");
  const [selectedId, setSelectedId] = useState(draftStore.current?.entry?.id || "");
  const [draft, setDraft] = useState<LibraryEntry | null>(draftStore.current?.entry || null);
  const [draftRevision, setDraftRevision] = useState<string | null>(draftStore.current?.localRevision || null);
  const [globalRoot, setGlobalRoot] = useState(draftStore.current?.globalRoot ?? state?.globalRoot ?? "");
  const [author, setAuthor] = useState(draftStore.current?.author ?? state?.author ?? "");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [mediaBusy, setMediaBusy] = useState(false);
  const [sheetModel, setSheetModel] = useState(imageModels[0] || "nano_banana");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [preview, setPreview] = useState<LibraryPreview | null>(null);
  const [checked, setChecked] = useState<string[]>([]);
  const [keywordText, setKeywordText] = useState(draft?.keywords.join(", ") || "");
  const [versionKeywordTexts, setVersionKeywordTexts] = useState<Record<string, string>>(Object.fromEntries((draft?.versions || []).map(v => [v.id, v.keywords.join(", ")])));
  const selected = state?.entries.find(v => v.entry.id === selectedId);
  const dirty = Boolean(draft && (!selected || !sameLibraryEntry(draft, selected.entry)));
  const settingsDirty = Boolean(state && (globalRoot !== state.globalRoot || author !== state.author));
  const entries = state?.entries.filter(v => v.entry.kind === kind) || [];
  const unpublishedStyles = state?.entries.filter(v => v.entry.kind === "style" && !v.base) || [];
  const syncDisabled = busy || mediaBusy || dirty || settingsDirty;
  useEffect(() => { if (state && !draftStore.current?.settingsDirty) { setGlobalRoot(state.globalRoot); setAuthor(state.author); } }, [state?.globalRoot, state?.author]);
  useEffect(() => {
    draftStore.current = dirty || settingsDirty ? { kind, entry: draft, localRevision: draftRevision, globalRoot, author, settingsDirty } : null;
  }, [kind, draft, draftRevision, globalRoot, author, dirty, settingsDirty]);
  const edit = (entry: LibraryEntry | null, revision: string | null = null) => {
    setDraft(entry ? structuredClone(entry) : null); setDraftRevision(revision); setKeywordText(entry?.keywords.join(", ") || "");
    setVersionKeywordTexts(Object.fromEntries((entry?.versions || []).map(v => [v.id, v.keywords.join(", ")])));
  };
  // Adopt server changes without overwriting a draft being edited in this window.
  useEffect(() => {
    if (dirty) return;
    const first = state?.entries.find(v => v.entry.id === selectedId && v.entry.kind === kind) || state?.entries.find(v => v.entry.kind === kind);
    setSelectedId(first?.entry.id || ""); edit(first?.entry || null, first?.localRevision || null);
  }, [state, kind]);
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => { if (dirty || settingsDirty) { event.preventDefault(); event.returnValue = ""; } };
    window.addEventListener("beforeunload", warn); return () => window.removeEventListener("beforeunload", warn);
  }, [dirty, settingsDirty]);
  const work = async (run: () => Promise<void>) => {
    setBusy(true); setError(""); setNotice("");
    try { await run(); } catch (err: any) { setError(err.message); } finally { setBusy(false); }
  };
  const acceptState = (value: LibraryState, id = selectedId) => {
    adopt(value); const record = value.entries.find(v => v.entry.id === id);
    if (record) { setKind(record.entry.kind); setSelectedId(id); edit(record.entry, record.localRevision); }
  };
  const check = (direction: "pull" | "push") => work(async () => {
    const result = await libraryRequest<LibraryPreview>("/preview", { direction });
    setPreview(result); setChecked([]);
    if (!result.changes.length) setNotice(direction === "pull" ? "Nenhuma mudança global para importar." : "Nenhuma edição local para publicar.");
  });
  const create = () => {
    const entry: LibraryEntry = { id: crypto.randomUUID(), kind, name: "", description: "", keywords: [], versions: [] };
    setSelectedId(entry.id); edit(entry); setNotice(""); setError("");
  };
  const save = () => work(async () => {
    if (!draft) return;
    const isNew = !selected;
    const value = await libraryRequest<LibraryState>("/entries", { entry: draft, expectedRevision: draftRevision });
    resolveLegacyStyle(draft.id);
    acceptState(value, draft.id); setNotice(draft.kind === "style" ? "Estilo salvo no Local e disponível nas cenas." : "Verbete salvo no acervo local.");
    if (isNew) {
      try {
        const published = await libraryRequest<LibraryState>("/publish-new", { ids: [draft.id] });
        acceptState(published, draft.id); setNotice("Novo verbete salvo no Local e criado no Global.");
      } catch (err: any) { setNotice("O verbete foi salvo no Local. A criação no Global ficou pendente."); setError(err.message); }
    }
  });
  const generateSheet = (versionId?: string) => work(async () => {
    if (!draft) return;
    const version = draft.versions.find(v => v.id === versionId);
    const references = assetReferenceManifest(await requestAssetRefs([{
      id: draft.id, sourceId: draft.id, mention: draft.id, kind: draft.kind, name: draft.name,
      description: draft.description, versionId, versionName: version?.name,
      referenceImages: libraryCandidates(draft, versionId), overrides: { instructions: "", referenceImages: [] },
    }], true, state?.entries || [], 0, { maxPerAsset: 4, fillSamePurpose: true }));
    const views = draft.kind === "character" ? "Show the SAME character in three complete full-body views: front, three-quarter, and profile. Identical face, age, anatomy and outfit in all views. Neutral uncluttered background, even light, equal scale, feet and head fully visible."
      : draft.kind === "object" ? "Show the SAME object from front, side and three-quarter angles, consistent proportions and materials, neutral background, all edges fully visible."
      : "Create a location reference study: one wide establishing view and two architectural/detail views of the SAME place, consistent layout, materials and geography.";
    const response = await fetch("/api/storyboard/generate-image", { method: "POST", headers: { "Content-Type": "application/json", ...(geminiKey ? { "x-gemini-key": geminiKey } : {}), ...(openAiKey ? { "x-openai-key": openAiKey } : {}), ...(defaultOpenAiModel ? { "x-openai-dalle-model": defaultOpenAiModel } : {}) }, body: JSON.stringify({
      model: sheetModel, referenceImages: references,
      prompt: `Create a professional visual reference sheet for ${draft.name}${version ? ` — ${version.name}` : ""}. ${views}\nBase: ${draft.description}\nVersion: ${version?.description || ""}\nUse the supplied images only for their labeled purpose. No text, lettering, captions, decorative frames or unrelated subjects.`,
    }) });
    const result = await response.json(); if (!response.ok) throw new Error(result.error || "Não foi possível gerar a ficha visual.");
    const stored = await libraryRequest<{ path: string }>("/images", { dataUrl: result.imageUrl });
    const image = { id: crypto.randomUUID(), name: `Ficha visual — ${version?.name || draft.name}`, purpose: "sheet" as const, path: stored.path };
    setDraft(version ? { ...draft, versions: draft.versions.map(v => v.id === version.id ? { ...v, referenceImages: [...(v.referenceImages || []), image] } : v) }
      : { ...draft, referenceImages: [...(draft.referenceImages || []), image] });
    setNotice("Ficha visual adicionada ao rascunho. Confira a imagem e salve o verbete para mantê-la.");
  });
  return <section aria-label="Acervo" className="bg-[#161616] border border-[#333] rounded-lg p-5 space-y-4">
    <div className="flex items-center justify-between gap-3 border-b border-[#333] pb-3">
      <h3 className="text-xs font-mono font-bold tracking-widest uppercase text-[#D4AF37] flex items-center gap-2"><BookOpen size={15} /> Acervo</h3>
      <button type="button" className="text-xs text-stone-400 underline" onClick={() => setSettingsOpen(v => !v)}>Configurar Global</button>
    </div>
    <p className="text-xs text-stone-400 leading-relaxed">Seu acervo local é usado pelo aplicativo. Verbetes novos são criados no Global ao salvar. Edições existentes só são importadas ou publicadas após sua confirmação.</p>
    {(!state || loadError) && <div role="alert" className="text-xs text-amber-300">{loadError || "Carregando acervo local…"}<button type="button" className={`${buttonClass} ml-2`} onClick={() => void reload()}>Recarregar</button></div>}
    {state && <>
      {(settingsOpen || !state.author) && <fieldset disabled={busy} className="space-y-3 border border-[#333] rounded p-3">
        <label className="block text-xs text-stone-400">Pasta do Acervo Global<input className={`${inputClass} mt-1`} value={globalRoot} onChange={e => setGlobalRoot(e.target.value)} placeholder="L:\Drives Compartilhados\…" /></label>
        <label className="block text-xs text-stone-400">Seu nome para identificar publicações<input className={`${inputClass} mt-1`} value={author} onChange={e => setAuthor(e.target.value)} placeholder="Ex.: Lp / DiarioMaker" /></label>
        <button type="button" disabled={!globalRoot.trim() || !author.trim() || dirty} className={buttonClass} onClick={() => void work(async () => {
          acceptState(await libraryRequest<LibraryState>("/settings", { globalRoot, author })); setNotice("Configuração do acervo salva neste computador."); setSettingsOpen(false);
        })}>Salvar configuração</button>
      </fieldset>}
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={syncDisabled} className={buttonClass} onClick={() => void check("pull")}><Download size={13} /> Verificar Global</button>
        <button type="button" disabled={syncDisabled || !state.author} className={buttonClass} onClick={() => void check("push")}><Upload size={13} /> Publicar alterações</button>
      </div>
      {legacyStyles.length > 0 && <div className="border border-amber-500/30 rounded p-3 space-y-2 text-xs text-amber-100">
        <p>Estilos anteriores deste navegador diferem do acervo local. Revise antes de substituir. A cópia anterior foi preservada neste navegador.</p>
        {legacyStyles.map(style => <div key={style.id} className="flex flex-wrap items-center gap-2"><span>{style.name}</span>
          <button type="button" disabled={busy || dirty} className={buttonClass} onClick={() => {
            setKind("style"); setSelectedId(style.id); edit(styleToLibraryEntry(style), state.entries.find(v => v.entry.id === style.id)?.localRevision || null);
          }}>Revisar estilo anterior</button>
          <button type="button" disabled={busy || dirty} className={buttonClass} onClick={() => resolveLegacyStyle(style.id)}>Manter acervo local</button>
        </div>)}
      </div>}
      {unpublishedStyles.length > 0 && <div className="text-xs bg-[#D4AF37]/5 border border-[#D4AF37]/25 rounded p-3 space-y-2">
        <p>{unpublishedStyles.length} estilo(s) local(is) ainda sem vínculo com o Global. Seus identificadores e as escolhas nas cenas foram preservados.</p>
        <button type="button" disabled={syncDisabled || !state.author} className={buttonClass} onClick={() => void work(async () => {
          acceptState(await libraryRequest<LibraryState>("/publish-new", { ids: unpublishedStyles.map(v => v.entry.id) })); setNotice("Estilos inéditos publicados no Global.");
        })}>Publicar estilos inéditos</button>
      </div>}
      <div role="tablist" aria-label="Categorias do acervo" className="grid grid-cols-2 sm:grid-cols-4 gap-1">
        {(Object.keys(LIBRARY_LABELS) as LibraryKind[]).map(value => <button type="button" role="tab" aria-selected={kind === value} key={value} disabled={busy || dirty} onClick={() => { setKind(value); setSelectedId(""); edit(null); }}
          className={`text-xs px-2 py-2 rounded disabled:opacity-50 ${kind === value ? "bg-[#D4AF37] text-black font-semibold" : "bg-black/40 text-stone-400"}`}>{LIBRARY_LABELS[value]}</button>)}
      </div>
      <div className="flex gap-2">
        <select aria-label="Verbete do acervo" className={inputClass} value={selectedId} disabled={busy || dirty} onChange={e => {
          const record = state.entries.find(v => v.entry.id === e.target.value); setSelectedId(e.target.value); edit(record?.entry || null, record?.localRevision || null);
        }}><option value="">{entries.length ? "Escolha um verbete" : "Nenhum verbete cadastrado"}</option>{entries.map(v => <option key={v.entry.id} value={v.entry.id}>{v.entry.name}{!v.base ? " · só Local" : !sameLibraryEntry(v.entry, v.base.entry) ? " · edição local" : ""}</option>)}</select>
        <button type="button" disabled={busy || dirty || settingsDirty} className={buttonClass} onClick={create}><Plus size={13} /> Novo</button>
      </div>
      {draft && <fieldset disabled={busy || mediaBusy} className="space-y-3">
        <label className="block text-xs text-stone-400">Nome<input className={`${inputClass} mt-1`} value={draft.name} onChange={e => setDraft({ ...draft, name: e.target.value })} /></label>
        <label className="block text-xs text-stone-400">{kind === "style" ? "Diretrizes do estilo" : "Descrição base"}<textarea rows={5} className={`${inputClass} mt-1 resize-y`} value={draft.description} onChange={e => setDraft({ ...draft, description: e.target.value })} /></label>
        <label className="block text-xs text-stone-400">{kind === "style" ? "Palavras-chave para detecção" : "Nomes alternativos e palavras-chave"}<input className={`${inputClass} mt-1`} value={keywordText} onChange={e => { setKeywordText(e.target.value); setDraft({ ...draft, keywords: splitKeywords(e.target.value) }); }} placeholder="Separe por vírgulas" /></label>
        <p className="text-xs text-stone-400">Referências comuns a todas as versões</p>
        <AssetReferenceImages images={draft.referenceImages || []} storage="library" onBusy={setMediaBusy} onChange={images => setDraft({ ...draft, referenceImages: images })} />
        {kind !== "style" && <div className="space-y-3">
          <label className="block text-xs text-stone-400">Modelo para gerar fichas visuais<select className={`${inputClass} mt-1`} value={sheetModel} onChange={e => setSheetModel(e.target.value)}>{[...new Set([sheetModel, ...imageModels])].map(model => <option key={model}>{model}</option>)}</select></label>
          <p className="text-[10px] text-stone-500">Gerar ficha usa a API do modelo selecionado. Usa as referências completas, sem recortar a imagem.</p>
          <button type="button" className={buttonClass} disabled={!draft.description.trim() || (draft.referenceImages?.length || 0) >= 12} onClick={() => void generateSheet()}>Gerar ficha visual da base</button>
          {draft.versions.length > 0 && <label className="block text-xs text-stone-400">Versão padrão<select className={inputClass} value={draft.defaultVersionId || ""} onChange={e => setDraft({ ...draft, defaultVersionId: e.target.value || undefined })}><option value="">Escolher ao chamar</option>{draft.versions.map(v => <option value={v.id} key={v.id}>{v.name || "Sem nome"}</option>)}</select></label>}
          <p className="text-xs text-stone-400">Versões / fases</p>
          {draft.versions.map(version => <div key={version.id} className="space-y-2 border border-[#333] rounded p-3">
            <label className="block text-xs text-stone-400">Nome da versão<input className={`${inputClass} mt-1`} value={version.name} onChange={e => setDraft({ ...draft, versions: draft.versions.map(v => v.id === version.id ? { ...v, name: e.target.value } : v) })} placeholder="Ex.: 33 anos" /></label>
            <label className="block text-xs text-stone-400">Aparência desta versão<textarea className={`${inputClass} mt-1`} rows={3} value={version.description} onChange={e => setDraft({ ...draft, versions: draft.versions.map(v => v.id === version.id ? { ...v, description: e.target.value } : v) })} /></label>
            <label className="block text-xs text-stone-400">Palavras-chave da versão<input className={`${inputClass} mt-1`} value={versionKeywordTexts[version.id] ?? version.keywords.join(", ")} onChange={e => { setVersionKeywordTexts({ ...versionKeywordTexts, [version.id]: e.target.value }); setDraft({ ...draft, versions: draft.versions.map(v => v.id === version.id ? { ...v, keywords: splitKeywords(e.target.value) } : v) }); }} /></label>
            <AssetReferenceImages images={version.referenceImages || []} storage="library" onBusy={setMediaBusy} onChange={images => setDraft({ ...draft, versions: draft.versions.map(v => v.id === version.id ? { ...v, referenceImages: images } : v) })} />
            <button type="button" disabled={!version.name.trim() || !(version.description || draft.description).trim() || (version.referenceImages?.length || 0) >= 12} className={buttonClass} onClick={() => void generateSheet(version.id)}>Gerar ficha visual desta versão</button>
            <button type="button" className="text-xs text-stone-400 underline ml-2" onClick={() => setDraft({ ...draft, defaultVersionId: draft.defaultVersionId === version.id ? undefined : draft.defaultVersionId, versions: draft.versions.filter(v => v.id !== version.id) })}>Remover versão deste rascunho</button>
          </div>)}
          <button type="button" className={buttonClass} onClick={() => setDraft({ ...draft, versions: [...draft.versions, { id: crypto.randomUUID(), name: "", description: "", keywords: [] }] })}><Plus size={12} /> Nova versão</button>
        </div>}
        <div className="flex flex-wrap items-center gap-2 border-t border-[#333] pt-3">
          <button type="button" disabled={!dirty || settingsDirty || !draft.name.trim() || draft.versions.some(v => !v.name.trim())} className={primaryClass} onClick={() => void save()}><Save size={13} /> {selected ? "Salvar no Local" : "Salvar e criar no Global"}</button>
          {dirty && <button type="button" className={buttonClass} onClick={() => { edit(selected?.entry || null, selected?.localRevision || null); if (!selected) setSelectedId(""); }}>Descartar rascunho</button>}
          {!dirty && selected && !selected.base && kind !== "style" && <button type="button" disabled={settingsDirty || !state.author} className={buttonClass} onClick={() => void work(async () => { acceptState(await libraryRequest<LibraryState>("/publish-new", { ids: [selected.entry.id] })); setNotice("Verbete criado no Global."); })}><Upload size={13} /> Criar no Global</button>}
          {!dirty && selected && !defaultStyles.some(v => v.id === selected.entry.id) && <button type="button" className={buttonClass} onClick={() => {
            if (!window.confirm(`Remover “${selected.entry.name}” apenas do Local? O Global será preservado e poderá ser importado novamente.`)) return;
            void work(async () => { const next = await libraryRequest<LibraryState>("/remove-local", { id: selected.entry.id, expectedRevision: selected.localRevision }); edit(null); setSelectedId(""); adopt(next); setNotice("Verbete removido apenas do Local."); });
          }}>Remover do Local</button>}
          {!dirty && selected && kind === "style" && defaultStyles.some(v => v.id === selected.entry.id) && <button type="button" className={buttonClass} onClick={() => {
            const original = defaultStyles.find(v => v.id === selected.entry.id)!;
            edit({ ...selected.entry, name: original.name, description: original.prompt, keywords: splitKeywords(original.autoDetectKeywords) }, selected.localRevision);
          }}>Restaurar padrão neste rascunho</button>}
        </div>
        {dirty && <p className="text-xs text-amber-200">Salve ou descarte o rascunho antes de trocar de verbete ou sincronizar.</p>}
      </fieldset>}
      <p className="text-xs text-stone-500">Personagens, objetos e cenários são chamados com @ nas instruções. Estilos são escolhidos no campo Estilo de imagem. Cada cena guarda uma cópia dos elementos utilizados.</p>
    </>}
    {busy && <p role="status" className="text-xs text-stone-400 flex items-center gap-2"><Loader2 size={13} className="animate-spin" /> Processando acervo…</p>}
    {notice && <p role="status" className="text-xs text-emerald-300">{notice}</p>}
    {error && <div role="alert" className="text-xs text-amber-300 whitespace-pre-wrap">{error}<button type="button" className={`${buttonClass} mt-2`} disabled={busy || dirty} onClick={() => void work(async () => { await reload(); setPreview(null); })}><RefreshCw size={12} /> Recarregar Local</button></div>}
    {preview && preview.changes.length > 0 && <div className="fixed inset-0 z-[150] bg-black/80 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label={preview.direction === "pull" ? "Importar do Global" : "Publicar no Global"}>
      <div className="bg-[#161616] border border-[#444] rounded-xl w-full max-w-4xl max-h-[90vh] flex flex-col shadow-2xl">
        <div className="p-5 border-b border-[#333] flex justify-between gap-4"><div><h4 className="font-semibold text-[#D4AF37]">{preview.direction === "pull" ? "Importar do Global para o Local" : "Publicar do Local para o Global"}</h4><p className="text-xs text-stone-400 mt-2">Compare o conteúdo e selecione os verbetes. Nada será alterado até você confirmar.</p></div><button type="button" aria-label="Fechar comparação" disabled={busy} onClick={() => setPreview(null)}><X size={18} /></button></div>
        <div className="overflow-y-auto p-5 space-y-5">
          {preview.changes.map(change => <article key={change.id} className="rounded border border-[#333] p-4 space-y-3">
            <label className="flex gap-2 items-center text-sm text-stone-100"><input type="checkbox" disabled={busy || Boolean(change.blocked)} checked={checked.includes(change.id)} onChange={e => setChecked(e.target.checked ? [...checked, change.id] : checked.filter(v => v !== change.id))} /><strong>{change.local?.name || change.global[0]?.entry.name}</strong></label>
            {change.blocked && <p className="text-xs text-amber-300">{change.blocked}</p>}
            {preview.direction === "pull" && change.localChanged && <p className="text-xs text-amber-300">Você tem uma edição local. Importar substituirá essa edição pelo conteúdo global abaixo.</p>}
            {preview.direction === "push" && change.globalChanged && change.global.length > 0 && <p className="text-xs text-amber-300">O Global tem mudanças que não foram importadas. Publicar tornará sua edição local a nova versão global; o histórico anterior será preservado.</p>}
            <div className="grid sm:grid-cols-2 gap-4 text-stone-300">
              <div className="bg-black/30 rounded p-3"><p className="text-[10px] uppercase tracking-wider text-[#D4AF37] mb-3">Local {preview.direction === "push" ? "· conteúdo a publicar" : "· conteúdo atual"}</p><EntryContent entry={change.local} /></div>
              <div className="bg-black/30 rounded p-3"><p className="text-[10px] uppercase tracking-wider text-[#D4AF37] mb-3">Global {preview.direction === "pull" ? "· conteúdo a importar" : "· conteúdo atual"}</p>{change.global.length ? change.global.map(revision => <div key={revision.id} className="space-y-2 mb-4"><p className="text-[10px] text-stone-500">{revision.author} · {new Date(revision.createdAt).toLocaleString("pt-BR")}</p><EntryContent entry={revision.entry} /></div>) : <EntryContent />}</div>
            </div>
          </article>)}
        </div>
        <div className="p-4 border-t border-[#333] space-y-3">
          {error && <p role="alert" className="text-xs text-amber-300">{error}</p>}
          <div className="flex justify-end gap-2"><button type="button" className={buttonClass} disabled={busy} onClick={() => setPreview(null)}>Cancelar</button><button type="button" disabled={busy || !checked.length} className={primaryClass} onClick={() => void work(async () => {
            const result = await libraryRequest<LibraryState>("/apply", { token: preview.token, ids: checked }); acceptState(result); setPreview(null);
            setNotice(preview.direction === "pull" ? "Verbetes selecionados importados para o Local." : "Verbetes selecionados publicados no Global.");
          })}>{busy ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />} Confirmar {preview.direction === "pull" ? "importação" : "publicação"} ({checked.length})</button></div>
        </div>
      </div>
    </div>}
  </section>;
}
