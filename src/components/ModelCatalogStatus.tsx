import React from "react";
import { PRICE_SOURCES, type ModelProvider, type ProviderCatalog } from "../lib/modelCatalog";
export default function ModelCatalogStatus({ provider, result, message }: { provider: ModelProvider; result?: ProviderCatalog; message: string }) {
  return <div className="text-[10px] text-stone-400 space-y-1" role="status">
    <p>{message}</p>
    {result && <p>Modelos: {result.status === "ok" ? "consultados" : "não atualizados"} · Preços: {result.pricing.status === "ok" ? "consultados" : result.pricing.status === "stale" ? "consulta anterior" : "não verificados"}{result.pricing.checkedAt ? ` · ${new Date(result.pricing.checkedAt).toLocaleString("pt-BR")}` : ""}.</p>}
    <p>Preços de referência em USD; plano, contexto e resolução alteram o custo. <a className="text-[#D4AF37] underline" href={PRICE_SOURCES[provider]} target="_blank" rel="noreferrer">Tabela oficial</a></p>
  </div>;
}
