import React, { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, Check, Image as ImageIcon, Link as LinkIcon, Pencil, Plus, Trash2 } from "lucide-react";
import type { ConnectionGroup, StoryboardScene } from "../types";
import type { LocalLibraryEntry } from "../lib/libraryTypes";
import { getCachedImage } from "../lib/cacheStore";
import { sceneDisplayNumber } from "../lib/sceneNumber";
import { removeAssetMention } from "../lib/sceneAssets";
import {
  applyRangeToggle,
  CONNECTION_GROUP_PALETTE,
  createGroup,
  deleteGroup,
  getSceneGroupIds,
  groupCharacters,
  inspectGroupInstructionMentions,
  nextGroupColor,
  nextGroupName,
  removeGroupFromScene,
  replaceGroupMentionToken,
  setSceneGroupMembership,
  updateGroup,
} from "../lib/sceneConnections";

type GridFilter = "todas" | "ativo" | "conectadas" | "sem";
type GridDensity = "p" | "m" | "g";

const DENSITY_MIN_WIDTH: Record<GridDensity, string> = {
  p: "150px",
  m: "200px",
  g: "280px",
};

interface TooltipData {
  kind: "group" | "narration";
  title: string;
  color?: string;
  body: string;
  x: number;
  y: number;
}

const GridSceneThumb = React.memo(function GridSceneThumb({
  url,
  sceneNum,
}: {
  url?: string;
  sceneNum: string;
}) {
  const [resolvedUrl, setResolvedUrl] = useState<string | undefined>(() =>
    url && !url.startsWith("idb://") ? url : undefined
  );

  useEffect(() => {
    let active = true;
    if (!url) {
      setResolvedUrl(undefined);
      return;
    }
    if (!url.startsWith("idb://")) {
      setResolvedUrl(url);
      return;
    }
    const key = url.slice(6);
    getCachedImage(key)
      .then(data => {
        if (active) setResolvedUrl(data || undefined);
      })
      .catch(() => {
        if (active) setResolvedUrl(undefined);
      });
    return () => {
      active = false;
    };
  }, [url]);

  return (
    <div className="relative aspect-video mx-2.5 rounded-[7px] overflow-hidden bg-[#121212] ring-1 ring-inset ring-white/5 flex items-center justify-center">
      {resolvedUrl ? (
        <img
          src={resolvedUrl}
          alt={`Cena ${sceneNum}`}
          loading="lazy"
          draggable={false}
          className="w-full h-full object-cover object-center select-none"
        />
      ) : (
        <div className="flex flex-col items-center justify-center gap-1 text-stone-600 select-none">
          <ImageIcon size={20} />
          <span className="text-[10px] font-mono uppercase tracking-wider">Sem imagem</span>
        </div>
      )}
      <div
        className="pointer-events-none absolute inset-0"
        style={{ background: "linear-gradient(180deg, transparent 55%, rgba(0,0,0,0.55))" }}
      />
      <span className="pointer-events-none absolute top-1.5 left-2 font-mono text-[11px] font-semibold text-white/90 bg-black/50 px-1.5 py-0.5 rounded">
        {sceneNum}
      </span>
    </div>
  );
});

export interface SceneConnectionGridProps {
  scenes: StoryboardScene[];
  groups: ConnectionGroup[];
  initialActiveGroupId?: string;
  focusedSceneId?: string | null;
  consecutiveNumbering?: boolean;
  libraryEntries?: LocalLibraryEntry[];
  hasSessionChanges?: boolean;
  onChange: (nextGroups: ConnectionGroup[], nextScenes: StoryboardScene[]) => void;
  onClose: () => void;
  onRevertSession?: () => void;
}

export default function SceneConnectionGrid({
  scenes,
  groups,
  initialActiveGroupId,
  focusedSceneId,
  consecutiveNumbering = true,
  libraryEntries = [],
  hasSessionChanges = false,
  onChange,
  onClose,
  onRevertSession,
}: SceneConnectionGridProps) {
  const [activeGroupId, setActiveGroupId] = useState<string | null>(() => {
    if (initialActiveGroupId && groups.some(g => g.id === initialActiveGroupId)) {
      return initialActiveGroupId;
    }
    return groups[0]?.id || null;
  });
  const [filter, setFilter] = useState<GridFilter>("todas");
  const [density, setDensity] = useState<GridDensity>("m");
  const [editingGroupId, setEditingGroupId] = useState<string | null>(null);
  const [creatingGroup, setCreatingGroup] = useState(false);
  const [newGroupName, setNewGroupName] = useState("");
  const [newGroupColor, setNewGroupColor] = useState<string>(CONNECTION_GROUP_PALETTE[0]);
  const [deletingGroupId, setDeletingGroupId] = useState<string | null>(null);
  const [lastClickedSceneId, setLastClickedSceneId] = useState<string | null>(null);
  const [tooltip, setTooltip] = useState<TooltipData | null>(null);
  const instructionTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const newNameInputRef = useRef<HTMLInputElement | null>(null);

  // Keep activeGroupId valid if groups change
  useEffect(() => {
    if (activeGroupId && groups.some(g => g.id === activeGroupId)) return;
    setActiveGroupId(groups[0]?.id || null);
  }, [groups, activeGroupId]);

  // Sync if caller opens Grid Mode targeting a specific group pill
  useEffect(() => {
    if (initialActiveGroupId && groups.some(g => g.id === initialActiveGroupId)) {
      setActiveGroupId(initialActiveGroupId);
    }
  }, [initialActiveGroupId]);

  useEffect(() => {
    if (creatingGroup) {
      requestAnimationFrame(() => {
        newNameInputRef.current?.focus();
        newNameInputRef.current?.select();
      });
    }
  }, [creatingGroup]);

  // Escape hierarchy: close open inline sub-panel first; otherwise exit Grid Mode (changes are already saved).
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      if (editingGroupId) {
        setEditingGroupId(null);
      } else if (creatingGroup) {
        setCreatingGroup(false);
      } else if (deletingGroupId) {
        setDeletingGroupId(null);
      } else {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [editingGroupId, creatingGroup, deletingGroupId, onClose]);

  const groupById = useMemo(() => new Map(groups.map(g => [g.id, g])), [groups]);
  const activeGroup = activeGroupId ? groupById.get(activeGroupId) || null : null;
  const editingGroup = editingGroupId ? groupById.get(editingGroupId) || null : null;
  const deletingGroup = deletingGroupId ? groupById.get(deletingGroupId) || null : null;

  const sceneGroupIdsMap = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const s of scenes) map.set(s.id, getSceneGroupIds(s, groups));
    return map;
  }, [scenes, groups]);

  const groupCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const g of groups) counts.set(g.id, 0);
    for (const ids of sceneGroupIdsMap.values()) {
      for (const id of ids) counts.set(id, (counts.get(id) || 0) + 1);
    }
    return counts;
  }, [groups, sceneGroupIdsMap]);

  const displayNumbers = useMemo(() => {
    const map = new Map<string, string>();
    scenes.forEach((s, idx) => map.set(s.id, sceneDisplayNumber(s, idx, consecutiveNumbering)));
    return map;
  }, [scenes, consecutiveNumbering]);

  const connectedNumbersFor = (sceneId: string, groupId: string): string[] =>
    scenes
      .filter(s => s.id !== sceneId && (sceneGroupIdsMap.get(s.id) || []).includes(groupId))
      .map(s => displayNumbers.get(s.id) || "");

  const visibleScenes = useMemo(() => {
    return scenes.filter(s => {
      const ids = sceneGroupIdsMap.get(s.id) || [];
      if (filter === "todas") return true;
      if (filter === "ativo") return Boolean(activeGroupId && ids.includes(activeGroupId));
      if (filter === "conectadas") return ids.length > 0;
      if (filter === "sem") return ids.length === 0;
      return true;
    });
  }, [scenes, sceneGroupIdsMap, filter, activeGroupId]);

  const editorCharChips = useMemo(
    () => (editingGroupId ? groupCharacters(editingGroupId, scenes, groups, libraryEntries) : []),
    [editingGroupId, scenes, groups, libraryEntries]
  );

  const groupMentionDiagnosesById = useMemo(() => {
    const map = new Map<string, ReturnType<typeof inspectGroupInstructionMentions>>();
    for (const group of groups) {
      map.set(group.id, inspectGroupInstructionMentions(group, scenes, groups, libraryEntries));
    }
    return map;
  }, [groups, scenes, libraryEntries]);

  const editingGroupDiagnoses = editingGroup ? groupMentionDiagnosesById.get(editingGroup.id) || [] : [];
  const editingGroupIssues = editingGroupDiagnoses.filter(d => d.status !== "resolved");

  // Chip click cycle: 1st activates -> 2nd opens inline editor -> 3rd closes editor (group stays active).
  const handleSelectGroupChip = (gid: string) => {
    if (gid === activeGroupId) {
      setCreatingGroup(false);
      setDeletingGroupId(null);
      setEditingGroupId(prev => (prev === gid ? null : gid));
    } else {
      setActiveGroupId(gid);
      setEditingGroupId(null);
      setCreatingGroup(false);
      setDeletingGroupId(null);
    }
  };

  const handleOpenCreateGroup = () => {
    setNewGroupName(nextGroupName(groups.map(g => g.name)));
    setNewGroupColor(nextGroupColor(groups.map(g => g.color)));
    setCreatingGroup(true);
    setEditingGroupId(null);
    setDeletingGroupId(null);
  };

  const handleConfirmCreateGroup = (e?: React.FormEvent) => {
    e?.preventDefault();
    const { groups: nextGroups, created } = createGroup(groups, newGroupName, newGroupColor);
    onChange(nextGroups, scenes);
    setActiveGroupId(created.id);
    setCreatingGroup(false);
  };

  const handleConfirmDeleteGroup = () => {
    if (!deletingGroupId) return;
    const { groups: nextGroups, scenes: nextScenes } = deleteGroup(groups, scenes, deletingGroupId);
    onChange(nextGroups, nextScenes);
    if (activeGroupId === deletingGroupId) {
      setActiveGroupId(nextGroups[0]?.id || null);
    }
    setDeletingGroupId(null);
  };

  const handleInsertCharChip = (mention: string) => {
    if (!editingGroup) return;
    const ta = instructionTextareaRef.current;
    const currentText = editingGroup.instruction || "";
    const token = `@${mention} `;
    const start = ta?.selectionStart ?? currentText.length;
    const end = ta?.selectionEnd ?? start;
    const nextInstruction = currentText.slice(0, start) + token + currentText.slice(end);
    onChange(updateGroup(groups, editingGroup.id, { instruction: nextInstruction }), scenes);
    const nextPos = start + token.length;
    requestAnimationFrame(() => {
      if (instructionTextareaRef.current) {
        instructionTextareaRef.current.focus();
        instructionTextareaRef.current.setSelectionRange(nextPos, nextPos);
      }
    });
  };

  const handleCardClick = (e: React.MouseEvent, scene: StoryboardScene) => {
    if (!activeGroupId) return;
    setTooltip(null);
    const currentIds = sceneGroupIdsMap.get(scene.id) || [];
    const targetState = !currentIds.includes(activeGroupId);

    if (e.shiftKey && lastClickedSceneId) {
      const fromVisIdx = visibleScenes.findIndex(s => s.id === lastClickedSceneId);
      const toVisIdx = visibleScenes.findIndex(s => s.id === scene.id);
      if (fromVisIdx >= 0 && toVisIdx >= 0) {
        const updatedVisible: StoryboardScene[] = applyRangeToggle(visibleScenes, fromVisIdx, toVisIdx, activeGroupId, targetState, groups);
        const byId = new Map<string, StoryboardScene>(updatedVisible.map(s => [s.id, s]));
        const nextScenes = scenes.map(s => byId.get(s.id) || s);
        onChange(groups, nextScenes);
        setLastClickedSceneId(scene.id);
        return;
      }
    }

    const nextScenes = setSceneGroupMembership(scenes, scene.id, activeGroupId, targetState, groups);
    onChange(groups, nextScenes);
    setLastClickedSceneId(scene.id);
  };

  const handleRemoveChip = (e: React.MouseEvent, sceneId: string, groupId: string) => {
    e.stopPropagation();
    setTooltip(null);
    onChange(groups, removeGroupFromScene(scenes, sceneId, groupId, groups));
  };

  const positionTooltip = (clientX: number, clientY: number) => {
    const pad = 12;
    const maxW = 340;
    const approxH = 110;
    const x = clientX + pad + maxW > window.innerWidth - 8 ? Math.max(8, clientX - maxW - pad) : clientX + pad;
    const y = clientY + pad + approxH > window.innerHeight - 8 ? Math.max(8, clientY - approxH - pad) : clientY + pad;
    return { x, y };
  };

  const showGroupTooltip = (e: React.MouseEvent, sceneId: string, group: ConnectionGroup) => {
    const nums = connectedNumbersFor(sceneId, group.id);
    const pos = positionTooltip(e.clientX, e.clientY);
    setTooltip({
      kind: "group",
      title: group.name,
      color: group.color,
      body: nums.length ? `Conectada às cenas ${nums.join(", ")}` : "Apenas esta cena por enquanto",
      ...pos,
    });
  };

  const showNarrationTooltip = (e: React.MouseEvent, text: string) => {
    if (!text.trim()) return;
    const pos = positionTooltip(e.clientX, e.clientY);
    setTooltip({
      kind: "narration",
      title: "Narração completa",
      body: text,
      ...pos,
    });
  };

  const moveTooltip = (e: React.MouseEvent) => {
    setTooltip(prev => (prev ? { ...prev, ...positionTooltip(e.clientX, e.clientY) } : null));
  };

  const activeGroupCount = activeGroupId ? groupCounts.get(activeGroupId) || 0 : 0;

  return (
    <div className="w-full max-w-[1440px] mx-auto pb-20 space-y-4" data-connection-grid="true">
      {/* Sticky Control Panel */}
      <div className="sticky top-2 z-20 bg-[#1a1a1a]/95 backdrop-blur-md border border-[#2d2d2d] rounded-[14px] p-4 shadow-2xl space-y-3">
        {/* Row 1: Group Chips + CRUD Controls */}
        <div className="flex items-center gap-2.5 flex-wrap">
          <div className="flex items-center gap-1.5 text-[11px] uppercase tracking-[0.12em] text-stone-500 font-mono">
            <LinkIcon size={13} className="text-[#D4AF37]" />
            <span>Grupo ativo</span>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {groups.length === 0 && (
              <span className="text-xs text-stone-500 italic">
                Nenhum grupo criado — clique em Novo grupo para começar.
              </span>
            )}
            {groups.map(group => {
              const count = groupCounts.get(group.id) || 0;
              const isActive = group.id === activeGroupId;
              const isEditing = group.id === editingGroupId;
              const groupIssues = (groupMentionDiagnosesById.get(group.id) || []).filter(d => d.status !== "resolved");
              const chipTitle = groupIssues.length > 0
                ? `Atenção: menção sem vínculo ou ambígua (${groupIssues.map(i => `@${i.token}`).join(", ")}). 1º clique ativa · 2º clique edita.`
                : "1º clique ativa · 2º clique edita · 3º clique fecha edição";
              return (
                <button
                  key={group.id}
                  type="button"
                  data-group-chip={group.id}
                  onClick={() => handleSelectGroupChip(group.id)}
                  title={chipTitle}
                  className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-full border text-[12.5px] transition-all cursor-pointer ${
                    isActive
                      ? "bg-[#232323] text-stone-100 font-medium"
                      : "bg-[#1f1f1f] border-[#2d2d2d] text-stone-300 hover:bg-[#242424]"
                  }`}
                  style={
                    isActive
                      ? { borderColor: group.color, boxShadow: `0 0 0 1px ${group.color}` }
                      : undefined
                  }
                >
                  <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: group.color }} />
                  <span>{group.name}</span>
                  <span className="text-[11px] text-stone-400 font-mono">{count}</span>
                  {groupIssues.length > 0 && (
                    <span
                      className="inline-flex items-center text-amber-400"
                      data-group-mention-warning={group.id}
                      aria-label={`${groupIssues.length} menção(ões) com pendência`}
                    >
                      <AlertTriangle size={12} />
                    </span>
                  )}
                  {isEditing && <span className="text-[10px] text-[#D4AF37] font-mono">✎</span>}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={handleOpenCreateGroup}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-[#2d2d2d] bg-[#1f1f1f] hover:bg-[#242424] hover:border-[#3a3a3a] text-stone-200 text-xs transition-colors cursor-pointer"
          >
            <Plus size={13} />
            <span>Novo grupo</span>
          </button>

          <div className="inline-flex items-center gap-1.5">
            <button
              type="button"
              disabled={!activeGroup}
              onClick={() => {
                if (!activeGroup) return;
                setCreatingGroup(false);
                setDeletingGroupId(null);
                setEditingGroupId(prev => (prev === activeGroup.id ? null : activeGroup.id));
              }}
              title="Renomear grupo, trocar cor e editar instrução geral"
              className="inline-flex items-center gap-1.5 h-[30px] px-2.5 rounded-lg border border-[#2d2d2d] bg-[#1f1f1f] hover:bg-[#242424] text-stone-400 hover:text-stone-100 text-xs transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <Pencil size={12} />
              <span>Editar grupo</span>
            </button>
            <button
              type="button"
              disabled={!activeGroup}
              onClick={() => {
                if (!activeGroup) return;
                setEditingGroupId(null);
                setCreatingGroup(false);
                setDeletingGroupId(activeGroup.id);
              }}
              title="Excluir grupo ativo"
              className="inline-flex items-center gap-1.5 h-[30px] px-2.5 rounded-lg border border-[#2d2d2d] bg-[#1f1f1f] hover:bg-[#242424] text-stone-400 hover:text-rose-400 text-xs transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <Trash2 size={12} />
              <span>Excluir</span>
            </button>
          </div>
        </div>

        {/* Inline Sub-panel: Group Editor (auto-saves per character, no Save button) */}
        {editingGroup && (
          <div className="bg-[#111] border border-[#2d2d2d] rounded-xl p-3.5 space-y-3" data-group-editor="true">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-[11px] uppercase tracking-[0.12em] text-stone-500 font-mono">Editando grupo</span>
                <span className="text-[11px] text-stone-500 italic">
                  Salvo automaticamente — clique no chip do grupo (ou Esc) para fechar.
                </span>
              </div>
              <button
                type="button"
                onClick={() => setEditingGroupId(null)}
                className="text-xs text-stone-400 hover:text-stone-200 px-2 py-0.5 rounded hover:bg-[#1f1f1f] cursor-pointer"
              >
                Fechar editor
              </button>
            </div>

            <label className="block space-y-1">
              <span className="text-[11px] uppercase tracking-[0.1em] text-stone-500 font-mono block">Nome do grupo</span>
              <input
                type="text"
                value={editingGroup.name}
                onChange={e => onChange(updateGroup(groups, editingGroup.id, { name: e.target.value }), scenes)}
                className="w-full bg-[#0c0c0c] text-stone-100 border border-[#3a3a3a] focus:border-[#D4AF37] rounded-lg px-2.5 py-2 text-[13px] outline-none"
                placeholder="Nome do grupo"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-[11px] uppercase tracking-[0.1em] text-stone-500 font-mono block">
                Instrução geral de continuidade (enviada à IA uma vez, para todas as cenas do grupo)
              </span>
              <textarea
                ref={instructionTextareaRef}
                value={editingGroup.instruction || ""}
                onChange={e => onChange(updateGroup(groups, editingGroup.id, { instruction: e.target.value }), scenes)}
                placeholder="Ex.: Manter a mesma roupa de São José e a luz de velas. Digite @ ou clique nos chips para chamar personagens."
                className={`w-full min-h-[72px] resize-y bg-[#0c0c0c] text-stone-100 border rounded-lg px-2.5 py-2 text-[13px] leading-relaxed outline-none ${
                  editingGroupIssues.length > 0
                    ? "border-amber-500/70 focus:border-amber-400"
                    : "border-[#3a3a3a] focus:border-[#D4AF37]"
                }`}
              />
            </label>

            {/* Live @mention validation status (matches individual editor principle: never silently ignore broken/ambiguous mentions) */}
            {editingGroupDiagnoses.length > 0 && (
              <div className="space-y-1.5" data-group-mention-diagnostics="true">
                <div className="flex items-center gap-1.5 flex-wrap">
                  {editingGroupDiagnoses.map(diag => {
                    if (diag.status === "resolved") {
                      return (
                        <span
                          key={diag.token}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] bg-emerald-950/50 border border-emerald-700/50 text-emerald-300"
                          title={`Vinculado via ${diag.source === "library" ? "Acervo" : "cenas do grupo"}: ${diag.resolvedLabel}`}
                        >
                          <Check size={11} />
                          <span className="font-mono">@{diag.token}</span>
                          {diag.resolvedLabel && <span className="text-emerald-200/80">· {diag.resolvedLabel}</span>}
                        </span>
                      );
                    }
                    const isMissing = diag.status === "missing";
                    return (
                      <span
                        key={diag.token}
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] border ${
                          isMissing
                            ? "bg-rose-950/60 border-rose-500/60 text-rose-200"
                            : "bg-amber-950/60 border-amber-500/60 text-amber-200"
                        }`}
                        title={diag.message}
                      >
                        <AlertTriangle size={11} />
                        <span className="font-mono">@{diag.token}</span>
                        <span className="opacity-85">
                          {diag.status === "missing" ? "(sem vínculo)" : diag.status === "ambiguous" ? "(ambígua)" : "(estilo)"}
                        </span>
                      </span>
                    );
                  })}
                </div>

                {editingGroupIssues.length > 0 && (
                  <div className="rounded-lg bg-amber-950/35 border border-amber-500/40 px-2.5 py-2 space-y-1.5 text-[11.5px] text-amber-100/90">
                    {editingGroupIssues.map(issue => (
                      <div key={issue.token} className="space-y-1">
                        <div className="flex items-start justify-between gap-2">
                          <span className="leading-snug">{issue.message}</span>
                          <button
                            type="button"
                            onClick={() => {
                              const cleaned = removeAssetMention(editingGroup.instruction || "", issue.token);
                              onChange(updateGroup(groups, editingGroup.id, { instruction: cleaned }), scenes);
                            }}
                            className="shrink-0 text-[10.5px] px-1.5 py-0.5 rounded border border-amber-500/40 hover:bg-amber-500/20 text-amber-200 cursor-pointer"
                          >
                            Remover
                          </button>
                        </div>
                        {issue.status === "ambiguous" && issue.options && issue.options.length > 0 && (
                          <div className="flex items-center gap-1.5 flex-wrap pt-0.5">
                            <span className="text-[10.5px] text-amber-300/80">Substituir por:</span>
                            {issue.options.map(opt => (
                              <button
                                key={opt.mention}
                                type="button"
                                onClick={() => {
                                  const replaced = replaceGroupMentionToken(editingGroup.instruction || "", issue.token, opt.mention);
                                  onChange(updateGroup(groups, editingGroup.id, { instruction: replaced }), scenes);
                                }}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] bg-[#1a1a1a] border border-amber-400/60 hover:border-[#D4AF37] text-amber-100 hover:text-[#D4AF37] transition-colors cursor-pointer"
                              >
                                <span className="font-mono text-[#D4AF37]">@{opt.mention}</span>
                                <span className="text-stone-300">({opt.label})</span>
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    ))}
                    <p className="text-[10.5px] text-amber-200/75 italic pt-0.5">
                      Corrija menções sem vínculo ou ambíguas antes de gerar cenas conectadas a este grupo para evitar referências faltantes.
                    </p>
                  </div>
                )}
              </div>
            )}

            <div className="flex items-center gap-2.5 flex-wrap">
              <span className="text-[11px] uppercase tracking-[0.12em] text-stone-500 font-mono">Personagens do grupo</span>
              <div className="flex items-center gap-1.5 flex-wrap">
                {editorCharChips.length > 0 ? (
                  editorCharChips.map(chip => (
                    <button
                      key={chip.mention}
                      type="button"
                      onClick={() => handleInsertCharChip(chip.mention)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs bg-[#1c1c1c] border border-[#3a3a3a] hover:border-[#D4AF37] text-stone-200 hover:text-[#D4AF37] transition-colors cursor-pointer"
                      title={`Inserir @${chip.mention} na instrução do grupo`}
                    >
                      <span className="text-[#D4AF37]">@</span>
                      <span>{chip.label}</span>
                    </button>
                  ))
                ) : (
                  <span className="text-[11.5px] text-stone-500 italic">
                    Nenhum personagem identificado nas cenas deste grupo.
                  </span>
                )}
              </div>
            </div>

            <div className="flex items-center gap-2.5 flex-wrap">
              <span className="text-[11px] uppercase tracking-[0.12em] text-stone-500 font-mono">Cor</span>
              <div className="inline-flex items-center gap-1.5 px-2 py-1.5 bg-[#0c0c0c] border border-[#2d2d2d] rounded-[10px]">
                {CONNECTION_GROUP_PALETTE.map(color => (
                  <button
                    key={color}
                    type="button"
                    aria-label={`Cor ${color}`}
                    onClick={() => onChange(updateGroup(groups, editingGroup.id, { color }), scenes)}
                    className={`w-[22px] h-[22px] rounded-full border-2 transition-transform hover:scale-110 cursor-pointer ${
                      editingGroup.color.toUpperCase() === color.toUpperCase() ? "border-white scale-110" : "border-transparent hover:border-white/70"
                    }`}
                    style={{ backgroundColor: color }}
                  />
                ))}
              </div>
            </div>

            <p className="text-[11px] text-stone-500 italic">
              A instrução do grupo é enviada à IA uma única vez junto às cenas conectadas. Personagens citados com @ aqui disponibilizam automaticamente sua ficha e suas referências visuais (com seleção automática e compactação) para as cenas do grupo — a versão individual da cartela sempre prevalece e nada é enviado em duplicidade.
            </p>
          </div>
        )}

        {/* Inline Sub-panel: Create New Group */}
        {creatingGroup && (
          <form onSubmit={handleConfirmCreateGroup} className="bg-[#111] border border-[#2d2d2d] rounded-xl p-3.5 space-y-3" data-group-create="true">
            <span className="text-[11px] uppercase tracking-[0.12em] text-stone-500 font-mono block">Novo grupo</span>
            <label className="block space-y-1">
              <span className="text-[11px] uppercase tracking-[0.1em] text-stone-500 font-mono block">Nome do grupo</span>
              <input
                ref={newNameInputRef}
                type="text"
                value={newGroupName}
                onChange={e => setNewGroupName(e.target.value)}
                className="w-full bg-[#0c0c0c] text-stone-100 border border-[#3a3a3a] focus:border-[#D4AF37] rounded-lg px-2.5 py-2 text-[13px] outline-none"
              />
            </label>
            <div className="flex items-center gap-2.5 flex-wrap">
              <span className="text-[11px] uppercase tracking-[0.12em] text-stone-500 font-mono">Cor</span>
              <div className="inline-flex items-center gap-1.5 px-2 py-1.5 bg-[#0c0c0c] border border-[#2d2d2d] rounded-[10px]">
                {CONNECTION_GROUP_PALETTE.map(color => (
                  <button
                    key={color}
                    type="button"
                    aria-label={`Cor ${color}`}
                    onClick={() => setNewGroupColor(color)}
                    className={`w-[22px] h-[22px] rounded-full border-2 transition-transform hover:scale-110 cursor-pointer ${
                      newGroupColor.toUpperCase() === color.toUpperCase() ? "border-white scale-110" : "border-transparent hover:border-white/70"
                    }`}
                    style={{ backgroundColor: color }}
                  />
                ))}
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="submit"
                className="px-3 py-1.5 rounded-lg bg-[#D4AF37] text-[#161616] font-semibold text-xs hover:brightness-110 cursor-pointer"
              >
                Criar grupo
              </button>
              <button
                type="button"
                onClick={() => setCreatingGroup(false)}
                className="px-3 py-1.5 rounded-lg border border-[#2d2d2d] text-stone-300 hover:bg-[#1f1f1f] text-xs cursor-pointer"
              >
                Cancelar
              </button>
            </div>
          </form>
        )}

        {/* Inline Sub-panel: Delete Group Confirmation */}
        {deletingGroup && (
          <div className="bg-[#111] border border-rose-900/50 rounded-xl p-3.5 space-y-3" data-group-delete="true">
            <div className="flex items-center gap-2 flex-wrap text-xs text-stone-200">
              <span className="text-[11px] uppercase tracking-[0.12em] text-rose-400 font-mono font-bold">Excluir grupo</span>
              <span>
                Excluir &ldquo;{deletingGroup.name}&rdquo;?{" "}
                {(groupCounts.get(deletingGroup.id) || 0) > 0
                  ? `${groupCounts.get(deletingGroup.id)} cena(s) deixarão este grupo (os demais grupos de cada cena são preservados).`
                  : "Nenhuma cena conectada."}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleConfirmDeleteGroup}
                className="px-3 py-1.5 rounded-lg bg-rose-500 text-white font-semibold text-xs hover:brightness-110 cursor-pointer"
              >
                Excluir
              </button>
              <button
                type="button"
                onClick={() => setDeletingGroupId(null)}
                className="px-3 py-1.5 rounded-lg border border-[#2d2d2d] text-stone-300 hover:bg-[#1f1f1f] text-xs cursor-pointer"
              >
                Cancelar
              </button>
            </div>
          </div>
        )}

        {/* Row 2: Filters + Density + Cancel/Commit */}
        <div className="flex items-center gap-2 flex-wrap pt-1 border-t border-[#262626]">
          <span className="text-[11px] uppercase tracking-[0.12em] text-stone-500 font-mono">Filtro</span>
          {(
            [
              ["todas", "Todas"],
              ["ativo", "No grupo ativo"],
              ["conectadas", "Conectadas"],
              ["sem", "Sem grupo"],
            ] as [GridFilter, string][]
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setFilter(key)}
              className={`px-2.5 py-1 rounded-full border text-xs transition-colors cursor-pointer ${
                filter === key
                  ? "bg-[#2c2c2c] text-stone-100 border-[#4a4a4a]"
                  : "bg-[#1f1f1f] text-stone-400 border-[#2d2d2d] hover:text-stone-100"
              }`}
            >
              {label}
            </button>
          ))}

          <div className="flex-1" />

          <div className="flex items-center gap-1.5">
            <span className="text-[11px] uppercase tracking-[0.12em] text-stone-500 font-mono mr-0.5">Densidade</span>
            {(
              [
                ["p", "P"],
                ["m", "M"],
                ["g", "G"],
              ] as [GridDensity, string][]
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setDensity(key)}
                className={`min-w-[30px] px-2.5 py-1 rounded-lg border text-xs font-mono transition-colors cursor-pointer ${
                  density === key
                    ? "bg-[#2c2c2c] text-stone-100 border-[#4a4a4a]"
                    : "bg-[#1f1f1f] text-stone-400 border-[#2d2d2d] hover:text-stone-100"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <span className="text-[11px] text-stone-500 hidden sm:inline">
            Alterações salvas automaticamente
          </span>

          {hasSessionChanges && onRevertSession && (
            <button
              type="button"
              onClick={onRevertSession}
              title="Reverter apenas as alterações de conexão feitas nesta abertura da grade"
              className="px-3 py-1.5 rounded-lg border border-[#2d2d2d] text-stone-400 hover:bg-[#242424] hover:text-stone-100 text-xs font-medium cursor-pointer transition-colors"
            >
              Desfazer sessão
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            title="Voltar às cartelas maiores (seleções já salvas automaticamente)"
            className="px-4 py-1.5 rounded-lg bg-[#D4AF37] text-[#161616] font-bold text-xs hover:brightness-110 cursor-pointer transition-all shadow-[0_0_15px_rgba(212,175,55,0.2)]"
          >
            Concluir
          </button>
        </div>

        {/* Non-blocking warning for groups with <= 1 scene */}
        {activeGroup && activeGroupCount <= 1 && (
          <div className="text-[11.5px] text-orange-400 font-sans">
            {activeGroupCount === 0
              ? `0 cenas em "${activeGroup.name}" — marque ao menos 2 para compartilhar continuidade.`
              : `1 cena em "${activeGroup.name}" — marque ao menos mais 1 para compartilhar continuidade.`}
          </div>
        )}
      </div>

      {/* Hint bar */}
      <p className="text-[11.5px] text-stone-500 px-1">
        <strong className="text-stone-400">Clique</strong> alterna no grupo ativo ·{" "}
        <strong className="text-stone-400">Shift+Clique</strong> aplica ao intervalo ·{" "}
        <strong className="text-stone-400">Clique num chip</strong> remove a cena daquele grupo ·{" "}
        <strong className="text-stone-400">Hover na narração</strong> mostra o texto completo ·{" "}
        <strong className="text-stone-400">Esc</strong> sai da grade ·{" "}
        <strong className="text-stone-400">Concluir</strong> volta às cartelas maiores
      </p>

      {/* Responsive Scene Grid */}
      {visibleScenes.length > 0 ? (
        <div
          className="grid gap-3.5"
          style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${DENSITY_MIN_WIDTH[density]}, 1fr))` }}
        >
          {visibleScenes.map(scene => {
            const ids = sceneGroupIdsMap.get(scene.id) || [];
            const sceneGroups = ids
              .map(id => groupById.get(id))
              .filter((g): g is ConnectionGroup => Boolean(g));
            const inActive = Boolean(activeGroupId && ids.includes(activeGroupId));
            const sceneNum = displayNumbers.get(scene.id) || "";
            const isFocused = focusedSceneId === scene.id;
            const shortActiveName = activeGroup ? activeGroup.name.replace(/^Grupo\s+/i, "") : "";

            return (
              <div
                key={scene.id}
                data-grid-scene={scene.id}
                onClick={e => handleCardClick(e, scene)}
                className={`bg-[#1f1f1f] border rounded-xl overflow-hidden cursor-pointer transition-all duration-150 flex flex-col hover:-translate-y-0.5 select-none ${
                  isFocused
                    ? "border-[#D4AF37] shadow-[0_0_0_2px_rgba(212,175,55,0.35)]"
                    : "border-[#2d2d2d] hover:border-[#3d3d3d]"
                }`}
              >
                {/* Top Multi-Color Bar */}
                <div className="flex h-[6px] w-full shrink-0" data-grid-strip={scene.id}>
                  {sceneGroups.length > 0 ? (
                    sceneGroups.map(g => (
                      <div key={g.id} className="flex-1" style={{ backgroundColor: g.color }} />
                    ))
                  ) : (
                    <div className="flex-1 bg-[#2d2d2d]" />
                  )}
                </div>

                {/* Card Header */}
                <div className="flex items-center justify-between px-2.5 pt-2 pb-1 gap-1.5">
                  <span className="font-mono text-xs font-semibold text-stone-400">{sceneNum}</span>
                  {inActive ? (
                    <span className="text-[11px] font-medium text-emerald-400 inline-flex items-center gap-1 truncate">
                      <span>✔</span>
                      <span className="truncate">{shortActiveName}</span>
                    </span>
                  ) : (
                    <span className="text-[11px] text-stone-500">—</span>
                  )}
                </div>

                {/* 16:9 Thumbnail */}
                <GridSceneThumb url={scene.generatedImageUrl} sceneNum={sceneNum} />

                {/* Narration snippet (3 lines + hover tooltip) */}
                <div
                  className="px-2.5 pt-2 pb-1 text-[12.5px] leading-snug text-stone-200 line-clamp-3 flex-1"
                  onMouseEnter={e => showNarrationTooltip(e, scene.text || "")}
                  onMouseMove={moveTooltip}
                  onMouseLeave={() => setTooltip(null)}
                >
                  {scene.text || <span className="text-stone-500 italic">Sem narração</span>}
                </div>

                {/* Footer group chips (clicking whole pill removes scene from that group) */}
                <div className="px-2.5 pt-1.5 pb-2.5 flex flex-wrap gap-1.5 min-h-[28px] items-center">
                  {sceneGroups.length > 0 ? (
                    sceneGroups.map(g => (
                      <button
                        key={g.id}
                        type="button"
                        data-remove-chip={`${scene.id}:${g.id}`}
                        onClick={e => handleRemoveChip(e, scene.id, g.id)}
                        onMouseEnter={e => showGroupTooltip(e, scene.id, g)}
                        onMouseMove={moveTooltip}
                        onMouseLeave={() => setTooltip(null)}
                        className="group/pill inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] bg-[#141414] border text-stone-200 hover:bg-[#2a1518] hover:border-rose-500/60 transition-colors cursor-pointer"
                        style={{ borderColor: `${g.color}55` }}
                        title="Clique para remover deste grupo"
                      >
                        <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: g.color }} />
                        <span className="truncate max-w-[110px]">{g.name}</span>
                        <span className="text-stone-500 group-hover/pill:text-rose-400">×</span>
                      </button>
                    ))
                  ) : (
                    <span className="text-[11px] text-stone-500 italic py-0.5">Sem grupo</span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="bg-[#1a1a1a] border border-dashed border-[#333] rounded-xl p-10 text-center text-sm text-stone-400">
          Nenhuma cena encontrada para o filtro selecionado.
        </div>
      )}

      {/* Floating Tooltip Portal */}
      {tooltip &&
        createPortal(
          <div
            className="fixed z-[200] pointer-events-none max-w-[340px] bg-[#101010] border border-[#3a3a3a] rounded-[9px] px-3 py-2 text-xs text-stone-100 shadow-2xl"
            style={{ left: tooltip.x, top: tooltip.y }}
          >
            <div className="font-semibold flex items-center gap-1.5">
              {tooltip.color && <span style={{ color: tooltip.color }}>●</span>}
              <span>{tooltip.title}</span>
            </div>
            <div className={tooltip.kind === "narration" ? "text-stone-200 mt-1 leading-relaxed whitespace-pre-wrap" : "text-stone-400 mt-1"}>
              {tooltip.body}
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}
