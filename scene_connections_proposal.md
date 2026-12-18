# Proposta Final Aprovada — Conexão entre Cenas (Modo Grade, Múltiplos Grupos e Instrução Geral)

> **Status:** ✅ Proposta aprovada. A especificação visual/UX de referência é o **`scene_connections_mockup.html`** (abrir no navegador). O detalhamento técnico está em **`scene_connections_plan.md`**.

---

## 1. Resumo

O recurso **Conectar Cenas** deixa de ser uma lista vertical com 1 grupo por cena e passa a ser um **modo grade compacto** com **múltiplos grupos simultâneos por cena** e **marcação multi-cor**. Além disso, cada grupo ganha uma **instrução geral de continuidade** (com chips `@personagem`) enviada à IA.

- Ao clicar em **Conectar Cenas**, as cartelas **diminuem e se reorganizam em grade**, destacando a **imagem 16:9** e um **trecho da narração**.
- Uma cena pode pertencer a **vários grupos ao mesmo tempo** (ex.: Cena 02 em *Grupo Alfa* por personagem e em *Grupo Beta* por cenário/iluminação).
- Toda conexão fica visível por **cores**: faixa segmentada (lateral na cartela, superior na grade) + pílulas coloridas + tooltip.

---

## 2. Decisões aprovadas

| # | Decisão | Escolha aprovada |
| :--- | :--- | :--- |
| 1 | Fluxo de conexão | Grupo ativo na barra + **clique direto** nas cartelas; `Shift+Clique` para intervalo; **salvamento imediato**; `Concluir`/`Esc` só saem da grade; `Desfazer sessão` opcional. |
| 2 | Marcação multi-cor | Faixa **segmentada** (lateral na cartela, superior na grade) + **pílulas** + **tooltip**. |
| 3 | Grupos por projeto | **CRUD completo** (criar, renomear, cor, descrever/instruir, excluir), salvos **junto ao projeto**. |
| 4 | Chip do grupo ativo | **1º clique ativa · 2º abre edição · 3º fecha**. |
| 5 | Edição do grupo | **Salvamento automático** por caractere (nome/instrução) e cor imediata — **sem botão "Salvar"**. |
| 6 | Chip na cartela (grade) | **Clicar no chip** remove a cena daquele grupo (não só o `×`). |
| 7 | Narração na grade | Limitada a 3 linhas; **hover mostra o texto completo**. |
| 8 | Instrução geral por grupo | Campo novo `ConnectionGroup.instruction`, aceita chips `@personagem`, enviada à IA **uma vez**; **sem duplicar** `@chips` já presentes na instrução individual da cartela. |

---

## 3. A experiência (referência visual: `scene_connections_mockup.html`)

### 3.1 Entrar no modo grade
- Clicou em **Conectar Cenas** → a lista dá lugar a uma **grade responsiva** (2–6 colunas, densidade **P/M/G**), com destaque suave na cena focada.

### 3.2 A cartela compacta (grade)
De cima para baixo: **faixa superior multi-cor** → **número da cena + estado no grupo ativo** → **miniatura 16:9** → **narração (3 linhas, hover mostra tudo)** → **chips de grupo** (clicar remove).

### 3.3 Conectar cenas
- **Clique** alterna no grupo ativo (remove **apenas** do grupo ativo, preservando os demais).
- **Shift+Clique** aplica ao intervalo.
- **Clique no chip** remove só daquele grupo.

### 3.4 Grupos
- **Chips** com bolinha de cor + nome + contador; ciclo **ativar/editar/fechar**.
- **＋ Novo grupo** (inline), **✎ Editar grupo** e **🗑 Excluir** (confirmação inline).
- Editor do grupo: **nome** + **instrução geral** (textarea) + **chips de personagem** (`@Maria`, `@São José`…) + **cor** — tudo salvo automaticamente.

### 3.5 Sair
- **Concluir** e **Esc** apenas voltam às cartelas maiores (tudo já foi salvo automaticamente). Para reverter esta abertura, use **Desfazer sessão** (aparece só quando há mudanças).

---

## 4. Marcação multi-cor

- **1 grupo** → cor sólida. **2+ grupos** → faixa dividida em segmentos iguais (lado a lado no topo da grade; empilhados na lateral da cartela normal). **Sem grupo** → barra neutra discreta.
- **Pílulas** por grupo com tooltip: `● Grupo Alfa · Conectada às cenas 02, 05, 09` (ou `· Apenas esta cena por enquanto`).

---

## 5. Instrução geral por grupo (novo)

- Cada grupo tem um campo **`instruction`** (texto livre que aceita `@chips` de personagem).
- É enviada à IA **uma única vez**, junto às cenas do grupo, no bloco de continuidade.
- **Deduplicação:** um `@personagem` que já apareça na **instrução individual** da cartela não é enviado duas vezes.
- A instrução **individual** da cena continua com **prioridade máxima** (comportamento atual preservado).

---

## 6. Escopo

**Incluído:** grade compacta responsiva (P/M/G) · múltiplos grupos por cena · marcação multi-cor + tooltip · CRUD de grupos + paleta · instrução geral por grupo (com deduplicação de `@chips`) · ciclo de clique no chip · salvamento automático (imediato) · `Concluir`/`Esc` apenas saem · `Desfazer sessão` opcional · contexto IA enriquecido e deduplicado · preservar conexões ao dividir/mesclar cenas.

**Fora de escopo (por ora):** conexões direcionais (A→B ≠ B→A) · linhas/arestas desenhadas entre cartelas · regras automáticas de conexão.

---

## 7. Critérios de aceite

1. Entrar/sair da grade sem perder rolagem/foco.
2. Miniaturas 16:9 sem distorção (incluindo `idb://`).
3. Cena em 2 e 3 grupos exibindo faixas multi-cor (grade e cartela).
4. Ciclo de clique no chip (ativar/editar/fechar) e salvamento automático.
5. Criar/renomear/colorir/excluir grupo + salvamento imediato, `Concluir`/`Esc` saindo e `Desfazer sessão`.
6. Projeto antigo (`connectionGroupId`) carrega e converte sem erros.
7. IA recebe cenas conectadas **sem duplicação** + instrução geral do grupo, **sem `@chips` duplicados**.
8. `lint`, `test` e `build` passando.

---

## 8. Documentos relacionados

- **`scene_connections_plan.md`** — plano técnico de implementação (arquivos, funções, linhas).
- **`scene_connections_mockup.html`** — mockup interativo (especificação visual/UX).
- **`PROJECT_HANDOVER.md`** — guia geral do projeto.
