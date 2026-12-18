import React, { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import type { LocalLibraryEntry } from "../lib/libraryTypes";

export interface VersionMenuDomNode {
  contains: (target: unknown) => boolean;
  focus: () => void;
  querySelector?: <T = unknown>(selector: string) => T | null;
  querySelectorAll?: <T = unknown>(selector: string) => Iterable<T>;
}

export function attachAssetVersionMenuListeners({
  menu,
  anchor,
  onClose,
  doc = document,
  win = window,
}: {
  menu: VersionMenuDomNode | null;
  anchor: VersionMenuDomNode;
  onClose: () => void;
  doc?: Pick<Document, "addEventListener" | "removeEventListener">;
  win?: Pick<Window, "addEventListener" | "removeEventListener">;
}) {
  const firstButton = menu?.querySelector?.<VersionMenuDomNode>("button");
  (firstButton || menu)?.focus();

  const outside = (e: Event) => {
    if (!menu?.contains(e.target) && !anchor.contains(e.target)) onClose();
  };
  const onExternalScroll = (e: Event) => {
    if (menu && e.target != null && menu.contains(e.target)) return;
    onClose();
  };
  const onEscapeCapture = (e: Event) => {
    const keyEvent = e as KeyboardEvent;
    if (keyEvent.key !== "Escape") return;
    keyEvent.preventDefault();
    keyEvent.stopPropagation();
    if (typeof keyEvent.stopImmediatePropagation === "function") keyEvent.stopImmediatePropagation();
    onClose();
    anchor.focus();
  };

  doc.addEventListener("pointerdown", outside);
  doc.addEventListener("keydown", onEscapeCapture, true);
  win.addEventListener("resize", onClose);
  win.addEventListener("scroll", onExternalScroll, true);

  return () => {
    doc.removeEventListener("pointerdown", outside);
    doc.removeEventListener("keydown", onEscapeCapture, true);
    win.removeEventListener("resize", onClose);
    win.removeEventListener("scroll", onExternalScroll, true);
  };
}

export function handleVersionMenuKeyDown(
  e: Pick<KeyboardEvent, "key" | "preventDefault" | "stopPropagation">,
  {
    menu,
    anchor,
    onClose,
    activeElement = typeof document !== "undefined" ? document.activeElement : null,
  }: {
    menu: VersionMenuDomNode | null;
    anchor: VersionMenuDomNode;
    onClose: () => void;
    activeElement?: unknown;
  }
) {
  if (e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    onClose();
    anchor.focus();
    return;
  }
  if (["ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)) {
    e.preventDefault();
    const buttons = Array.from(menu?.querySelectorAll?.<VersionMenuDomNode>("button") || []);
    if (!buttons.length) return;
    const current = buttons.indexOf(activeElement as VersionMenuDomNode);
    buttons[
      e.key === "Home"
        ? 0
        : e.key === "End"
        ? buttons.length - 1
        : (current + (e.key === "ArrowDown" ? 1 : buttons.length - 1)) % buttons.length
    ]?.focus();
  }
}

export default function AssetVersionMenu({
  record,
  selected,
  anchor,
  onSelect,
  onClose,
}: {
  record?: LocalLibraryEntry;
  selected?: string;
  anchor: HTMLElement;
  onSelect: (id: string) => void;
  onClose: () => void;
}) {
  const menu = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const rect = anchor.getBoundingClientRect();
  const width = Math.min(280, window.innerWidth - 16);
  const height = Math.min(250, 40 + (record?.entry.versions.length || 0) * 34);

  useEffect(() => {
    return attachAssetVersionMenuListeners({
      menu: menu.current,
      anchor,
      onClose: () => onCloseRef.current(),
    });
  }, [anchor]);

  return createPortal(
    <div
      ref={menu}
      tabIndex={-1}
      role="menu"
      aria-label={`Versões de ${record?.entry.name || "elemento"}`}
      style={{
        left: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)),
        top: Math.max(8, rect.bottom + height < window.innerHeight - 8 ? rect.bottom + 4 : rect.top - height - 4),
        width,
        maxHeight: height,
      }}
      className="fixed z-[180] bg-[#1c1c1c] border border-[#444] rounded-lg shadow-2xl p-1 overflow-y-auto overscroll-contain text-stone-200 outline-none"
      onWheel={e => e.stopPropagation()}
      onClick={e => e.stopPropagation()}
      onKeyDown={e =>
        handleVersionMenuKeyDown(e, {
          menu: menu.current,
          anchor,
          onClose: () => onCloseRef.current(),
        })
      }
    >
      {record ? (
        [{ id: "__base__", name: "Descrição base" }, ...record.entry.versions].map(v => (
          <button
            key={v.id}
            type="button"
            role="menuitemradio"
            aria-checked={(selected || "__base__") === v.id}
            onClick={() => onSelect(v.id)}
            className={`w-full text-left px-2.5 py-2 rounded text-xs hover:bg-[#D4AF37]/10 focus:bg-[#D4AF37]/10 outline-none ${
              (selected || "__base__") === v.id ? "text-[#D4AF37]" : "text-stone-300"
            }`}
          >
            {v.name}
            {(selected || "__base__") === v.id ? " ✓" : ""}
          </button>
        ))
      ) : (
        <p className="text-xs p-2">Este elemento usa a descrição salva no projeto e não tem versões disponíveis no acervo local.</p>
      )}
    </div>,
    document.body
  );
}
