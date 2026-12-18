import { useEffect, useRef, useState } from "react";
import { modelPriceInfo, retainPreviousPrices, type ModelLists, type ModelPrice, type ModelProvider, type ProviderCatalog } from "./modelCatalog";

export function useModelCatalog(keys: { gemini: string; openai: string }, initial: Record<ModelProvider, ModelLists>) {
  const [availableModels, setAvailableModels] = useState(initial);
  const [catalog, setCatalog] = useState<Partial<Record<ModelProvider, ProviderCatalog>>>({});
  const [status, setStatus] = useState<Record<ModelProvider, "idle" | "searching" | "success" | "error">>({ gemini: "idle", openai: "idle" });
  const [messages, setMessages] = useState<Record<ModelProvider, string>>({ gemini: "Lista inicial, ainda não verificada nesta conta.", openai: "Lista inicial, ainda não verificada nesta conta." });
  const requests = useRef<Partial<Record<ModelProvider, AbortController>>>({});
  const latestCatalog = useRef<Partial<Record<ModelProvider, ProviderCatalog>>>({});
  const automaticRefresh = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const fetchAvailableModels = async (provider: ModelProvider | "all" = "all", refreshPrices = true) => {
    if (refreshPrices) clearTimeout(automaticRefresh.current);
    await Promise.all((provider === "all" ? ["gemini", "openai"] as ModelProvider[] : [provider]).map(async current => {
      requests.current[current]?.abort(); const controller = new AbortController(); requests.current[current] = controller;
      setStatus(previous => ({ ...previous, [current]: "searching" }));
      const timer = setTimeout(() => controller.abort("timeout"), 20_000);
      try {
        const headers: Record<string, string> = keys[current].trim() ? { [current === "gemini" ? "x-gemini-key" : "x-openai-key"]: keys[current].trim() } : {};
        const response = await fetch(`/api/storyboard/available-models?provider=${current}&refreshPrices=${refreshPrices ? "1" : "0"}`, { headers, signal: controller.signal });
        if (!response.ok) throw new Error("catalog-http");
        let result: ProviderCatalog = (await response.json())[current];
        const validModels = result?.models && [result.models.text, result.models.image, result.models.audio].every(items => Array.isArray(items) && items.every(id => typeof id === "string"));
        if (!result?.pricing?.entries || !["ok", "stale", "error"].includes(result.pricing.status) || !["ok", "error", "missing-key"].includes(result.status) || (result.status === "ok" && !validModels)) throw new Error("catalog-format");
        if (requests.current[current] !== controller || controller.signal.aborted) return;
        result = retainPreviousPrices(result, latestCatalog.current[current]);
        latestCatalog.current = { ...latestCatalog.current, [current]: result };
        setCatalog(previous => ({ ...previous, [current]: result }));
        if (result.status === "ok" && result.models) setAvailableModels(previous => ({ ...previous, [current]: result.models! }));
        setMessages(previous => ({ ...previous, [current]: `${result.message} ${result.pricing.message}` }));
        setStatus(previous => ({ ...previous, [current]: result.status === "ok" && result.pricing.status === "ok" ? "success" : "error" }));
      } catch {
        if (requests.current[current] !== controller || (controller.signal.aborted && controller.signal.reason !== "timeout")) return;
        const previous = latestCatalog.current[current];
        if (previous) {
          const failed: ProviderCatalog = { ...previous, status: "error", pricing: { ...previous.pricing, status: Object.keys(previous.pricing.entries).length ? "stale" : "error" } };
          latestCatalog.current = { ...latestCatalog.current, [current]: failed };
          setCatalog(last => ({ ...last, [current]: failed }));
        }
        setStatus(previous => ({ ...previous, [current]: "error" }));
        setMessages(previous => ({ ...previous, [current]: "A consulta não foi concluída. Os dados anteriores foram mantidos; seus preços não foram renovados." }));
      } finally { clearTimeout(timer); }
    }));
  };
  useEffect(() => {
    // Do not send a request for every keystroke while a key is being edited.
    automaticRefresh.current = setTimeout(() => void fetchAvailableModels("all", false), 800);
    return () => { clearTimeout(automaticRefresh.current); Object.values(requests.current).forEach((request: AbortController) => request.abort()); };
  }, [keys.gemini, keys.openai]);
  const prices: Record<string, ModelPrice> = { ...catalog.gemini?.pricing.entries, ...catalog.openai?.pricing.entries };
  return { availableModels, catalog, status, messages, fetchAvailableModels, getModelPriceInfo: (id: string) => modelPriceInfo(id, prices) };
}
