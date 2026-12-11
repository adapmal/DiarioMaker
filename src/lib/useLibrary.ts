import { useCallback, useEffect, useRef, useState } from "react";
import type { ArtisticStyle } from "../types";
import { libraryStyles, sameLibraryEntry, styleToLibraryEntry, type LibrarySettingsDraft, type LibraryState } from "./libraryTypes";

export async function libraryRequest<T>(route = "", body?: unknown): Promise<T> {
  const response = await fetch(`/api/library${route}`, {
    method: body === undefined ? "GET" : "POST", cache: "no-store",
    ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Não foi possível acessar o acervo.");
  return data;
}
export function useLibrary(initialStyles: ArtisticStyle[], onStyles: (styles: ArtisticStyle[]) => void) {
  const initial = useRef(initialStyles);
  const hadSavedStyles = useRef(Boolean(localStorage.getItem("ethos_artistic_styles") || localStorage.getItem("ethos_storyboard_artistic_styles")));
  const settingsDraft = useRef<LibrarySettingsDraft | null>(null);
  const [legacyStyles, setLegacyStyles] = useState<ArtisticStyle[]>(() => {
    try { return JSON.parse(localStorage.getItem("ethos_library_style_import_pending") || "[]"); } catch { return []; }
  });
  const [state, setState] = useState<LibraryState | null>(null);
  const [error, setError] = useState("");
  const adopt = useCallback((value: LibraryState) => {
    setState(value); onStyles(libraryStyles(value)); setError("");
  }, [onStyles]);
  const reload = useCallback(async () => {
    try {
      let value = await libraryRequest<LibraryState>();
      if (!value.initialized) value = await libraryRequest<LibraryState>("/initialize", { styles: initial.current });
      // Keep the previous browser copy before the shared local repository replaces its cache.
      // A second browser can contain custom styles absent from the first browser's migration.
      if (!localStorage.getItem("ethos_library_styles_migrated")) {
        localStorage.setItem("ethos_artistic_styles_before_library", JSON.stringify(initial.current));
        const pending = hadSavedStyles.current ? initial.current.filter(style => !sameLibraryEntry(styleToLibraryEntry(style), value.entries.find(v => v.entry.id === style.id)?.entry)) : [];
        localStorage.setItem("ethos_library_style_import_pending", JSON.stringify(pending));
        setLegacyStyles(pending); localStorage.setItem("ethos_library_styles_migrated", "1");
      }
      adopt(value);
    } catch (err: any) { setError(err.message); }
  }, [adopt]);
  useEffect(() => {
    void reload();
    window.addEventListener("diariomaker-server-reconnected", reload);
    return () => window.removeEventListener("diariomaker-server-reconnected", reload);
  }, [reload]);
  const resolveLegacyStyle = useCallback((id: string) => {
    setLegacyStyles(current => {
      const next = current.filter(v => v.id !== id);
      try { localStorage.setItem("ethos_library_style_import_pending", JSON.stringify(next)); } catch {}
      return next;
    });
  }, []);
  return { state, error, adopt, reload, settingsDraft, legacyStyles, resolveLegacyStyle };
}
