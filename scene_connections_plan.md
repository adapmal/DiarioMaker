# Plano de Implementação — Conexão entre Cenas (Modo Grade, Múltiplos Grupos e Instrução Geral)

> **Documento de transferência para a IA implementadora.** Leia integralmente antes de codar. Ele é autossuficiente e **não** depende do histórico da conversa.
>
> **Artefatos de referência (leia também):**
> - `scene_connections_proposal.md` — proposta aprovada em nível de produto (decisões fechadas).
> - `scene_connections_mockup.html` — **fonte primária da especificação visual/UX**. Abra no navegador para ver o comportamento desejado (grade, marcação multi-cor, editor de grupo, ciclo de clique no chip).
> - `PROJECT_HANDOVER.md` — guia geral da arquitetura do projeto.

---

## 1. Objetivo

Evoluir o recurso **Conectar Cenas** de (a) uma lista vertical, (b) 1 grupo por cena e (c) continuidade genérica, para:

- **Modo grade compacto** ao clicar em *Conectar Cenas*: as cartelas diminuem e se reorganizam em grade, destacando a **imagem 16:9** e um **trecho da narração**.
- **Múltiplos grupos simultâneos por cena** (`connectionGroupIds: string[]`).
- **Marcação multi-cor** na grade e nas cartelas normais.
- **Gestão completa de grupos** (criar, renomear, trocar cor, descrever/instruir, excluir).
- **Instrução geral por grupo** (com chips `@personagem`), enviada à IA **uma única vez**, com regra de deduplicação de `@chips`.

---

## 2. Decisões de produto já APROVADAS (não reabrir)

1. **Fluxo de conexão e salvamento:** grupo ativo na barra superior + **clique direto** nas cartelas para marcar/desmarcar naquele grupo; `Shift+Clique` aplica ao intervalo. **Salvamento imediato** (a cada marcação/desmarcação/edição de grupo); **`Concluir`** e **`Esc`** apenas saem da grade; reversão opcional via **`Desfazer sessão`** (só aparece se houve mudança nesta abertura).
2. **Marcação multi-cor:** faixa **lateral segmentada** na cartela normal (cores empilhadas) e faixa **superior dividida** na grade; **pílulas coloridas** por grupo; **tooltip** listando as cenas conectadas.
3. **Grupos customizáveis por projeto:** criar, renomear, trocar cor, descrever e excluir grupos direto no modo grade (além de 3 padrões), salvando **junto ao projeto** (não globalmente no navegador).
4. **Ciclo de clique no chip do grupo ativo:** 1º clique **ativa** o grupo; 2º clique (no chip já ativo) **abre a edição**; 3º clique **fecha a edição** (o grupo continua ativo). Clique em outro chip ativa aquele grupo e fecha qualquer edição aberta.
5. **Salvamento automático da edição do grupo:** nome e instrução são gravados **a cada caractere** (sem botão "Salvar"); cor aplica imediatamente. Tudo é salvo ao vivo (não há confirmação em `Concluir` nem descarte em `Cancelar`).
6. **Clique no chip da cartela (grade)** remove a cena daquele grupo — não só o `×`.
7. **Hover na narração (grade)** mostra o texto completo (a narração fica limitada a 3 linhas na grade).
8. **Instrução geral por grupo** (`ConnectionGroup.instruction`), aceita chips `@personagem`, enviada à IA **uma vez** para o grupo; **não duplicar** um `@chip` que já existe na instrução individual da cartela.

---

## 3. Estado atual do código (pontos de partida)

| Assunto | Local |
| :--- | :--- |
| Campo legado `connectionGroupId` por cena | `src/types.ts#L172` |
| `connectionGroups?: ConnectionGroup[]` no projeto | `src/types.ts#L192` |
| Interface `ConnectionGroup { id, name, color, description? }` | `src/types.ts#L206` |
| Instrução individual da cena (`generationGuidelines`) | `src/types.ts#L151` |
| `assetRefs?: SceneAssetRef[]` (personagens/objetos/cenários) | `src/types.ts#L152` |
| Instrução global (`globalGenerationGuidelines`) | `src/types.ts#L154` |
| Estado `connectionGroups` + defaults (Alfa/Beta/Gama) | `src/App.tsx#L782-L793` |
| Persistência em `localStorage` (hoje global — mudará p/ projeto) | `src/App.tsx#L795-L801` |
| `selectedConnectionGroupId` | `src/App.tsx#L815` |
| `handleSplitScene` / `handleMergeScene` | `src/App.tsx#L4140` / `#L4269` |
| Botão "Conectar Cenas" | `src/App.tsx#L6306-L6321` |
| Painel atual de conectar cenas (lista vertical) | `src/App.tsx#L6863` |
| Filtros atuais `connectionGroupId === ...` (contexto IA) | `src/App.tsx#L3049`, `#L3537`, `#L8235` |
| `activeGroup` na cartela | `src/components/StoryboardCard.tsx#L1585` |
| Bloco `connectedContext` (cliente, copiar prompt) | `src/components/StoryboardCard.tsx#L1045-L1057` |
| Bloco `connectedContext` (servidor, regenerate-scene) | `server.ts#L2153-L2164` |
| Bloco `connectedContext` (servidor, chat-edit) | `server.ts#L2338-L2366` |
| `assetContinuityBlock` / `appendAssetContinuity` | `src/lib/sceneAssets.ts#L99-L107` |
| Resolução de imagens `idb://` | `src/lib/cacheStore.ts#L54` (`getCachedImage`) |

**Conclusão importante:** hoje o bloco `connectedContext` **não** envia a `description` do grupo — ele só lista narração/descrição/prompt das cenas conectadas. A "instrução geral por grupo" é um **campo novo** e precisa ser injetado nesse ponto.

---

## 4. Modelo de dados

### `src/types.ts`

```ts
export interface StoryboardScene {
  // ... campos existentes ...
  connectionGroupId?: string;        // MANTER — legado (compatibilidade)
  connectionGroupIds?: string[];     // NOVO — múltiplos grupos por cena
}

export interface ConnectionGroup {
  id: string;
  name: string;
  color: string;
  description?: string;   // MANTER — legado (rótulo curto, ex.: "Consistência de personagens")
  instruction?: string;   // NOVO — instrução geral de continuidade (aceita @chips)
}
```

**Regra de leitura (helper único):** `getSceneGroupIds(scene, groups)` lê `connectionGroupIds` se existir; senão usa `[scene.connectionGroupId]`; remove duplicatas e IDs órfãos de grupos inexistentes. **Regra de escrita:** ao salvar, gravar em `connectionGroupIds` e manter `connectionGroupId = connectionGroupIds[0]` (espelho para retrocompatibilidade).

**Paleta curada (`CONNECTION_GROUP_PALETTE`)** — 8 cores de alto contraste sobre `#161616`:
`#D4AF37` (ouro), `#3B82F6` (azul), `#10B981` (esmeralda), `#F43F5E` (rosa/coral), `#A855F7` (violeta), `#06B6D4` (ciano), `#F97316` (laranja), `#84CC16` (lima).
Novo grupo recebe a **próxima cor não usada** (ou cicla se houver > 8 grupos).

**Grupos padrão (novos projetos):** `group-1` "Grupo Alfa" `#D4AF37`, `group-2` "Grupo Beta" `#3B82F6`, `group-3` "Grupo Gama" `#10B981`.

---

## 5. Novo módulo puro `src/lib/sceneConnections.ts` (100% testável, sem DOM)

Funções a implementar (todas puras, recebem estado e retornam novo estado):

- `getSceneGroupIds(scene, groups): string[]` — leitura retrocompatível (ver §4).
- `setSceneGroupMembership(sceneId, groupId, inGroup)` / `toggleSceneInGroup(...)` — adiciona/remove **apenas** aquele grupo, preservando os demais.
- `applyRangeToggle(scenes, fromIndex, toIndex, groupId, targetState)` — `Shift+Clique` (mesma ação no intervalo).
- `removeGroupFromScene(sceneId, groupId)`.
- `getConnectedScenesForScene(scene, allScenes, groups): { scene, sharedGroups: ConnectionGroup[] }[]` — reúne as outras cenas que compartilham **≥1 grupo** com a cena atual, **deduplicadas por `scene.id`** (se a Cena 05 compartilha Alfa e Beta com a Cena 02, entra **uma única vez**), anexando os grupos compartilhados.
- `groupCharacters(scenes): string[]` — união dos `@mentions`/personagens presentes nas cenas do grupo (para popular os chips de personagem no editor).
- `nextGroupColor(existingColors): string` e `nextGroupName(existingNames): string`.
- `createGroup(name, color)` / `updateGroup(groups, id, patch)` / `deleteGroup(groups, scenes, id)` — excluir remove o `id` do `connectionGroupIds` de todas as cenas (sem afetar os demais grupos de cada cena).
- `mergeConnectionGroupIds(a: string[], b: string[]): string[]` — união deduplicada (usada em `handleMergeScene`).
- `cloneConnectionGroupIds(ids: string[]): string[]` — cópia (usada em `handleSplitScene`).
- `buildGroupContinuityContext(group, connectedScenes, scene): string` — monta o bloco de instrução geral (ver §7).

---

## 6. UI — componentes e fluxo

### 6.1 `src/components/SceneConnectionGrid.tsx` (NOVO)
Substitui o painel vertical atual ao entrar em *Conectar Cenas*.

- **Transição:** `App.tsx` alterna entre lista e `<SceneConnectionGrid>` (sem sair do estado). A cena em foco recebe destaque suave (`focused`).
- **Barra superior (`control-panel`):**
  - **Chips de grupo** (bolinha de cor + nome + contador `(N)`). Comportamento de **ciclo de clique** (§2.4): 1º ativa, 2º abre edição, 3º fecha.
  - **`＋ Novo grupo`** — formulário inline (nome + cor automática + criar/cancelar). **Sem `prompt()` nativo.**
  - **`✎ Editar grupo`** — abre o editor do grupo ativo (idem ao 2º clique no chip). **`🗑 Excluir`** — abre confirmação inline (sem `confirm()` nativo).
  - **Filtros:** `Todas` | `No grupo ativo` | `Conectadas` | `Sem grupo`.
  - **Densidade:** `P` (≈150px) / `M` (≈200px) / `G` (≈280px) — ajusta `grid-template-columns: repeat(auto-fill, minmax(var(--col-min), 1fr))`.
  - **Ações finais:** **`Desfazer sessão`** (opcional, só se houve mudança) e **`Concluir`** (volta às cartelas).
- **Editor de grupo (painel inline)** — contém:
  - **Nome do grupo** (input).
  - **Instrução geral de continuidade** (textarea) — enviada à IA **uma vez** para todas as cenas do grupo.
  - **Chips de personagem** — derivados de `groupCharacters(...)`; clicar insere `@nome` no cursor.
  - **Cor** (paleta de 8 swatches).
  - **Salvamento automático** (§2.5): nome/instrução por caractere, cor imediata; **sem botão "Salvar"**. Fecha ao 3º clique no chip ou `Esc`.
- **Grade (`scene-grid`)** — célula compacta com:
  1. **Faixa superior multi-cor** (`height 6px`, flex): barras lado a lado, uma por grupo; neutra se sem grupo.
  2. **Cabeçalho:** número da cena + estado no grupo ativo (`✔ Alfa` / `—`).
  3. **Miniatura 16:9** (`aspect-ratio: 16/9`, `object-cover`): resolve `idb://` via `getCachedImage`; **corte central sem distorção** (regra `AGENTS.md` §B); placeholder se sem imagem.
  4. **Narração** com `line-clamp-3` + **tooltip de hover** com o texto completo (§2.7).
  5. **Rodapé de chips:** pílula por grupo; **clicar na pílula remove a cena daquele grupo** (§2.6), com tooltip listando as cenas conectadas.
- **Interações da célula:** clique alterna no grupo ativo; `Shift+Clique` aplica ao intervalo; `×`/clique no chip remove só daquele grupo.

### 6.2 `src/components/StoryboardCard.tsx` (modificar)
- Substituir a borda/cor única por **faixa lateral segmentada** (`w-[6px]`, coluna flex, segmentos iguais por grupo).
- Renderizar **múltiplas pílulas de grupo** no topo (lado a lado), cada uma com tooltip (`Grupo X · Conectada às cenas …` ou `Apenas esta cena por enquanto`). Clicar na pílula abre o modo grade já naquele grupo.
- Remover a coluna antiga "Ligar" (entrar em *Conectar Cenas* já abre a grade).

### 6.3 `src/App.tsx` (modificar)
- Alternância lista ↔ `SceneConnectionGrid`.
- **Salvamento imediato (sem rascunho intermediário):** `handleChangeConnections` aplica `connectionGroups` e `connectionGroupIds` direto no estado ao vivo a cada mudança; na **primeira** mudança da sessão faz `pushToHistory()` (1 Undo). **`Concluir`** e **`Esc`** apenas saem da grade. Mantém um **snapshot de baseline** apenas para o botão **`Desfazer sessão`** (reverte as mudanças desta abertura).
- Trocar os filtros `connectionGroupId === ...` por `getConnectedScenesForScene(...)` nos pontos de prompt/imagem/Estúdio (§3, linhas 3049/3537/8235).
- Preservar conexões em `handleSplitScene` (copia `connectionGroupIds` nas duas cenas) e `handleMergeScene` (união deduplicada).
- Carregar `connectionGroups` **do projeto** (não do `localStorage` global); migrar projetos antigos sem `connectionGroups` para os 3 padrões **sem vazar** grupos de outro projeto.

---

## 7. Instrução geral do grupo + integração com IA (deduplicação)

### Onde injetar
O bloco `connectedContext` existe em 3 lugares e **todos** devem ser atualizados:
1. `src/components/StoryboardCard.tsx#L1045-L1057` (cópia do prompt para clipboard).
2. `server.ts#L2153-L2164` (rota regenerate-scene).
3. `server.ts#L2338-L2366` (rota chat-edit).

### O que muda
- As cenas conectadas passam a ser calculadas por `getConnectedScenesForScene` (**deduplicadas por id**).
- Adicionar, junto ao `connectedContext`, um bloco de **instrução geral do grupo** (uma vez por grupo compartilhado):

```
GROUP CONTINUITY INSTRUCTION (applies to this scene's group "{name}"):
"{group.instruction}"
```

- Se `group.instruction` estiver vazio, usar `group.description` como fallback (projetos antigos).
- Se a cena pertence a **vários grupos**, listar a instrução de **cada** grupo compartilhado (uma seção por grupo).

### Regra de deduplicação de `@chips` (obrigatória)
O mesmo `@personagem` **não pode ser enviado duas vezes** no mesmo prompt. Concretamente:
1. A instrução do grupo é injetada **uma única vez**.
2. Antes de passar `scene.assetRefs` para `appendAssetContinuity` (`src/lib/sceneAssets.ts#L104`), remover qualquer `assetRef` cujo `mention` **já apareça** como `@mention` na `generationGuidelines` individual da cena **e** na `instruction` do grupo — para que o personagem não seja descrito duas vezes.
   - Alternativa equivalente aceita: deduplicar por `mention` na montagem final do texto (o essencial é: **nenhum `@personagem` duplicado**).
3. A instrução **individual** da cena (`generationGuidelines`) continua com **prioridade máxima** (comportamento atual, não alterar).

---

## 8. Especificação exata dos comportamentos (resumo executável)

| Ação | Comportamento esperado |
| :--- | :--- |
| Entrar em *Conectar Cenas* | Lista → grade responsiva; cena focada destacada. |
| Clique na cartela | Alterna no **grupo ativo** (adiciona se não pertence; remove **só do grupo ativo** se pertence). |
| `Shift+Clique` | Mesma ação no intervalo entre a última cartela clicada e a atual. |
| Clique no chip de grupo (rodapé da cartela) | Remove a cena daquele grupo específico (independente do grupo ativo). |
| Hover na narração | Tooltip com o texto completo. |
| Chip do grupo ativo (barra) | 1º ativa · 2º abre edição · 3º fecha. |
| Editor de grupo | Nome + instrução (salvam por caractere) + cor (imediata) + chips `@personagem`; sem botão Salvar. |
| `＋ Novo grupo` | Formulário inline; cor automática da paleta. |
| `🗑 Excluir` | Confirmação inline; remove o grupo de todas as cenas (demais grupos preservados). |
| Filtros | `Todas` / `No grupo ativo` / `Conectadas` / `Sem grupo`. |
| Densidade P/M/G | Ajusta nº de colunas da grade. |
| `Concluir` | Apenas volta às cartelas maiores (nada a aplicar — já salvo). |
| `Esc` (sem subpainel) | Apenas sai da grade (não descarta). |
| `Desfazer sessão` | Reverte as mudanças de conexão desta abertura (opcional). |
| Aviso grupo com ≤1 cena | Nota não-bloqueante ("marque ao menos mais 1 para compartilhar continuidade"). |

---

## 9. Persistência, Undo e compatibilidade

- `connectionGroups` e `scene.connectionGroupIds` salvam em `storyboard.json` / `.dmproj` e participam do `snapshotContentSignature` em `src/lib/useProjectPersistence.ts`.
- A **primeira** mudança da sessão registra **um único** `pushToHistory()` (estado anterior); `Concluir`/`Esc` apenas saem da grade.
- Projeto antigo (só `connectionGroupId`, sem `connectionGroups`) carrega e converte via `getSceneGroupIds`; os 3 grupos padrão são restaurados **sem vazar** grupos customizados de outro projeto.
- `connectionGroups` deixa de ser salvo em `localStorage` global (`ethos_connection_groups`) e passa a viver no projeto.

---

## 10. Arquivos a criar / modificar

| Arquivo | Alteração |
| :--- | :--- |
| `src/lib/sceneConnections.ts` *(novo)* | Helpers puros (§5). |
| `src/components/SceneConnectionGrid.tsx` *(novo)* | Grade + barra de grupos + editor inline (§6.1). |
| `src/types.ts` | `connectionGroupIds` + `ConnectionGroup.instruction` (§4). |
| `src/components/StoryboardCard.tsx` | Faixa segmentada, múltiplas pílulas, tooltip, remover coluna "Ligar" (§6.2). |
| `src/App.tsx` | Alternância grade, salvamento imediato (1 Undo na primeira mudança) + `Desfazer sessão`, `getConnectedScenesForScene`, split/merge, grupos por projeto (§6.3). |
| `server.ts` | Bloco de instrução geral + deduplicação em regenerate-scene e chat-edit (§7). |
| `tests/scene-connections.test.ts` *(novo)* | Testes unitários/integração (§11). |
| `PROJECT_HANDOVER.md` | Documentar o novo modo grade e o modelo multi-grupo + instrução geral. |

---

## 11. Validação / testes

- `npm.cmd run lint` (`tsc --noEmit`).
- `npm.cmd test` — todos os testes existentes + nova suíte `tests/scene-connections.test.ts` cobrindo:
  1. Leitura retrocompatível (`connectionGroupId` → `connectionGroupIds`).
  2. Múltiplos grupos por cena e deduplicação em `getConnectedScenesForScene`.
  3. Exclusão de grupo limpando `connectionGroupIds` de todas as cenas (demais preservados).
  4. `Shift+Clique` (intervalo).
  5. Split/merge preservando/unindo conexões.
  6. Salvamento imediato (1 Undo na primeira mudança) + `Desfazer sessão` revertendo a abertura.
  7. Deduplicação de `@chips` entre instrução do grupo e instrução individual.
- `npm.cmd run build` (frontend + `dist/server.cjs`).
- Verificação manual no navegador, **comparando com `scene_connections_mockup.html`**:
  - Entrar/sair da grade sem perder rolagem/foco.
  - Miniaturas 16:9 sem distorção (incluindo `idb://`).
  - Cena em 2 e 3 grupos exibindo faixas multi-cor (grade e cartela).
  - Ciclo de clique no chip (ativar/editar/fechar) e salvamento automático.
  - Criar/renomear/colorir/excluir grupo + salvamento imediato, `Concluir`/`Esc` saindo e `Desfazer sessão`.

---

## 12. Salvaguardas obrigatórias (AGENTS.md)

- **A.** Rotas de imagem devem devolver `data:image/...;base64` (zero black frames).
- **B.** Miniatura 16:9 com **corte central** (`center-crop cover`), nunca `drawImage` com dimensões fixas sem calcular `aspectRatio`.
- **C.** Persistência dupla (disco + IndexedDB `idb://`).
- **D.** `dev` via `tsx server.ts`; `build` com `esbuild` → `dist/server.cjs` + frontend `dist/`.
