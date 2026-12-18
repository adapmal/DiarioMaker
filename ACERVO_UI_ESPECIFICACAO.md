# Acervo — UI (instrução de implementação)

Visual de referência (CSS exato): abra `acervo-ui-rascunho.html` e copie os estilos de lá.

Arquivo principal: `src/components/SceneAssetInstructions.tsx`.
Reuse: `suggestSceneAssets`, `findMentionOptions`, `snapshotAsset`, `changeVersion` (em `src/lib/sceneAssets.ts` e `src/lib/assetImages.ts`).

⚠️ Não interpretar mal:
- O mockup é só referência visual; NÃO importar o CSS dele. Usar as classes Tailwind do app.
- No `contenteditable`, preservar autocomplete `@`, atalhos (Ctrl+Enter / Ctrl+Shift+Enter) e o destaque das menções vinculadas.
- "Grade 2×2" = 2 colunas (duas fichas por linha), não cartelas quadradas.
- "Quadradinhos" = referências JÁ copiadas do acervo (`ref.referenceImages`); as adicionais da cena (`ref.overrides.referenceImages`) ficam onde já estão.
- "Nome limpo" = nome como texto normal (sem fundo dourado); só o Tipo tem fundo dourado e é clicável.

## A — Caixa de instruções
1. Sugestões voltam como chips "fantasma" na BASE da caixa (contorno amarelo, arredondado, apagado). Clique → `select()` (adiciona @menção + ref). Nunca auto-aplicar.
2. Chip ativo = pill segmentado `[Nome | Tipo ▾]`; o Tipo abre dropdown SÓ das versões daquele nome. Alinhado à linha (sem aumentar altura).
   ⚠ A menção ativa hoje é texto azul (overlay). Para o Tipo ser clicável dentro da caixa, troque o `textarea` por `contenteditable`. Decida a ordem (contenteditable já, ou B primeiro e A depois) — só não deixe meio-feito.

## B — Painel "Elementos da cena"
1. Grade 2×2; ficha expandida cresce SÓ para baixo (não usar `grid-column:1/-1`).
2. Cartela: foto 72px até a base do "Ajuste rápido" · pill `Nome · Tipo▾` (nome limpo, Tipo colorido) · badge do tipo · × · textarea "Ajuste rápido".
3. Ficha expandida (accordion): descrição + quadradinhos das referências do acervo + ações (Usar imagem atual / Atualizar cópia / Salvar como novo verbete). Sem `<select>` de versão.
4. Ordem do painel: "Nesta cena (N)" → checkbox "só descrições" → divisor → (embaixo) Buscar / Sugerido / Criar temporário.

## Regras
- Trocar versão = `snapshotAsset` preservando id/mention/overrides.
- Versão ambígua = nunca escolher a 1ª.
- Busca/sugestão = local, sem IA.
- Manter atalhos (Ctrl+Enter / Ctrl+Shift+Enter) e autocomplete `@`.

## Aceite
`npm run lint` e `npm run build` ok; sem regressão no fluxo de @menção/geração.
