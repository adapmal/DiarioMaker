export type ModelProvider = "gemini" | "openai";
export interface ModelLists { text: string[]; image: string[]; audio: string[] }
export interface ModelPrice { label: string; checkedAt: string; source: string }
export interface PriceCatalog {
  status: "ok" | "stale" | "error"; entries: Record<string, ModelPrice>; checkedAt?: string; source: string; message: string;
}
export interface ProviderCatalog {
  status: "ok" | "error" | "missing-key"; models?: ModelLists; checkedAt: string; message: string; pricing: PriceCatalog;
}
export const IMAGE_MODEL_ALIASES: Record<string, string> = {
  nano_banana: "gemini-2.5-flash-image", nano_banana_pro: "gemini-3-pro-image", nano_banana_2: "gemini-3.1-flash-image",
};
export const PRICE_SOURCES = {
  openai: "https://developers.openai.com/api/docs/pricing",
  gemini: "https://aistudio.google.com/docs/pricing",
};
export function modelPriceInfo(model: string, prices: Record<string, ModelPrice>) {
  const clean = model.replace(/^openai:/, "");
  const price = prices[IMAGE_MODEL_ALIASES[clean] || clean];
  return price ? { priceLabel: price.label, updatedAt: new Date(price.checkedAt).toLocaleString("pt-BR"), source: price.source }
    : { priceLabel: "Preço não verificado — consulte a tabela oficial", updatedAt: "Não consultado", source: PRICE_SOURCES[/^(gpt-|o\d|chatgpt|dall-e-|whisper-|tts-)/.test(clean) || model.startsWith("openai:") ? "openai" : "gemini"] };
}
export function retainPreviousPrices(result: ProviderCatalog, previous?: ProviderCatalog): ProviderCatalog {
  if (result.pricing.status !== "error" || !Object.keys(previous?.pricing.entries || {}).length) return result;
  return { ...result, pricing: { ...previous!.pricing, status: "stale", message: "Não foi possível renovar os preços; exibindo a consulta anterior, com sua data." } };
}
// Token, image and minute prices are not comparable; keep a stable alphabetical order.
export const sortModels = (models: string[]) => [...new Set(models)].sort((a, b) => a.localeCompare(b));

export interface ImageModelChoice {
  id: string;
  canonicalId: string;
  name: string;
}

const GEMINI_IMAGE_ALIAS_LABELS: Array<{ id: string; name: string }> = [
  { id: "nano_banana", name: "NB2 Lite" },
  { id: "nano_banana_pro", name: "NB Pro" },
  { id: "nano_banana_2", name: "NB2" },
];

/** Builds a deduplicated Gemini image model list where each canonical model appears once. */
export function buildGeminiImageModelChoices(
  availableImageModels: string[],
  catalogStatus?: ProviderCatalog["status"]
): ImageModelChoice[] {
  const uniqueAvailable = sortModels(availableImageModels);
  const items: ImageModelChoice[] = [];
  const representedCanonicals = new Set<string>();

  for (const alias of GEMINI_IMAGE_ALIAS_LABELS) {
    const canonicalId = IMAGE_MODEL_ALIASES[alias.id];
    const includeAlias = catalogStatus !== "ok" || uniqueAvailable.includes(canonicalId);
    if (includeAlias) {
      items.push({ id: alias.id, canonicalId, name: alias.name });
      representedCanonicals.add(canonicalId);
    }
  }

  for (const modelId of uniqueAvailable) {
    if (IMAGE_MODEL_ALIASES[modelId] || representedCanonicals.has(modelId)) continue;
    representedCanonicals.add(modelId);
    items.push({ id: modelId, canonicalId: modelId, name: modelId });
  }

  return items;
}

export function isImageModelChoiceEnabled(
  enabledImageModels: string[],
  choice: Pick<ImageModelChoice, "id" | "canonicalId">
): boolean {
  return enabledImageModels.includes(choice.id) || enabledImageModels.includes(choice.canonicalId);
}

export function toggleImageModelSelection(
  previous: string[],
  modelId: string,
  canonicalId?: string
): string[] {
  const equivalents = canonicalId && canonicalId !== modelId ? [modelId, canonicalId] : [modelId];
  if (equivalents.some(id => previous.includes(id))) {
    const remaining = previous.filter(id => !equivalents.includes(id));
    return remaining.length === 0 ? previous : remaining;
  }
  return [...previous, modelId];
}
