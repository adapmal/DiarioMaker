# Auditoria de Projetar → Ligar Cenas

15/12/2026 · Revisão do estado local, incluindo alterações ainda sem commit.

**Parecer** — As oito decisões coincidem entre proposta e plano. A implementação ainda depende de ajustes no plano e no mockup. O handover (linhas 432–451) identifica corretamente a funcionalidade como planejada. As referências centrais a tipos, divisão, mesclagem e aos três blocos de contexto conferem. Hoje esses blocos não leem a descrição do grupo.

## Prioridade alta

### 1. Desfazer uma exclusão pode restaurar vínculos órfãos

O plano (§§6.3 e 9) pede uma chamada a `pushToHistory`. Em `src/App.tsx:336–368`, Undo e Redo guardam apenas cenas. Após excluir Beta e concluir, desfazer restauraria as cenas com Beta sem restaurar o grupo. Uma simples renomeação também ficaria fora do histórico.

Registrar cenas e grupos juntos nas duas pilhas, com atualizações imutáveis. Manter o rascunho separado e aplicar apenas os vínculos por ID às cenas atuais, preservando uma geração que termine durante a edição. Cancelar descarta o rascunho. Evitar histórico em sessões sem mudanças.

**Aceite** — Renomear Alfa, excluir Beta e alterar vínculos. Concluir, desfazer uma vez e refazer uma vez. Conferir grupos, instruções, cores e vínculos em cada etapa. Repetir com alteração exclusiva de nome.

### 2. A assinatura ignora alterações exclusivas de vínculo

Em `src/lib/useProjectPersistence.ts:34–96`, a assinatura inclui o catálogo de grupos, mas omite os dois campos de vínculo. A comparação também participa da recuperação (linhas 250, 353 e 377). O §9 exige a correção, mas o arquivo falta na lista do §10.

**Reprodução em Node** — Com o mesmo ID de cena e os demais dados iguais, comparei as assinaturas para uma cena sem grupo e outra com `connectionGroupIds: ["group-1"]` e o espelho legado preenchido. O resultado foi igualdade.

Incluir IDs normalizados na assinatura por cena. Preservar a precedência de uma lista explicitamente vazia sobre o campo legado. Testar alteração exclusiva de vínculo, recuperação antes de salvar e reabertura depois de salvar.

### 3. Remover referências não deduplica o texto e pode perder a descrição visual

O §7, linha 177, deixa o mesmo token nas duas instruções e elimina do bloco do acervo os detalhes de base, versão e adaptação (`src/lib/sceneAssets.ts:99–107`). Além disso, `server.ts:2145–2180` interpola a orientação individual diretamente e via `directionPrompt`. A repetição já ocorre sem grupos quando a orientação contém uma menção.

Usar uma montagem comum de texto. Emitir a orientação individual uma vez, cada instrução por ID de grupo uma vez e cada cena por ID uma vez. Resolver menções inteiras, inclusive nomes compostos. Manter o primeiro token prioritário e usar o nome legível nas demais referências ao mesmo personagem, preservando o sentido das frases. Manter dados, adaptações e imagens do acervo. Deduplicar somente na representação enviada, sem alterar o projeto.

**Aceite** — Individual “@Maria usa azul”, Alfa “@Maria segura o livro”, Beta “@Maria está à esquerda”. Conferir no texto final um token, as três orientações e os detalhes visuais. Repetir com nomes sobrepostos, duas cenas compartilhando dois grupos e instruções conflitantes. A individual prevalece.

### 4. Os clientes ainda não transportam o contexto necessário

Os três pontos de renderização de texto do §7 não cobrem a construção dos pedidos. Os mapeamentos em `src/App.tsx:3049–3086,3537–3573` e `src/components/StoryboardCard.tsx:1170–1227` descartam a identidade dos grupos. O chat não lê `generationGuidelines` como campo próprio (`server.ts:2305–2316`). O retorno proposto no §5 envolve a cena em `{ scene, sharedGroups }`, mas o cartão espera cenas diretamente (linha 121).

Definir um formato comum com grupos únicos (ID, nome e instrução efetiva), cenas únicas (ID, número, texto, descrição, prompt e IDs compartilhados) e orientação individual. Projetar só os campos utilizados. As duas montagens de contexto no servidor leem texto, dispensando imagens das cenas vizinhas. Preservar as referências visuais da cena atual. Testar cópia de contexto, regeneração e os dois caminhos de chat com a mesma entrada. A geração direta de imagem em `server.ts:2644` merece um teste separado se também precisar receber a instrução sem regenerar o prompt.

### 5. O mockup quebra quando o grupo ativo deixa de existir

Reproduzi dois percursos executando o script do HTML com DOM simulado em Node.

1. Entrar, criar grupo, cancelar, reabrir e clicar na cena 04.
2. Entrar, excluir todos os grupos e clicar na cena 04.

Nos dois casos ocorre `Cannot read properties of undefined (reading 'color')`. O snapshot não restaura o grupo ativo (linhas 261–267 e 506–512). Ao excluir o último, o ID vira nulo (613–623). O clique grava um ID inválido (530–547) e a grade procura sua cor (337).

Restaurar uma seleção válida ao cancelar e reentrar. Sem grupos, manter disponível a criação e desabilitar marcação, edição e exclusão. Validar o ID antes de alterar vínculos.

## Prioridade média

### 6. Isolamento entre projetos e migração

O estado já inclui grupos em `src/App.tsx:1428`. Há duas chaves globais distintas (784, 797 e 2097), restaurações condicionais (748 e 2141), inicialização com lista vazia (1662), importações JSON e ZIP (5400 e 5689) e reinícios (2377 e 8372). Centralizar a inicialização em todos os caminhos. As rotas em `server.ts:275,392,603` convertem ausência em lista vazia. Diferenciar um legado sem catálogo de um projeto que excluiu todos os grupos, por exemplo por versão do formato. Testar A com grupos próprios → B legado → projeto novo → A. Não associar IDs desconhecidos a grupos de outro projeto.

### 7. Shift+Clique pode mudar cenas ocultas

Com o filtro “Sem grupo”, clicar em 06 e usar Shift+Clique em 08 adicionou Alfa à cena 07, que estava oculta e pertencia só a Beta. O filtro usa a lista visível (327–333), mas o intervalo percorre todas as cenas (536–547). A âncora também sobrevive à troca de grupo. Recomendo limitar a ação às cenas visíveis, manter a posição da âncora quando a primeira cena sair do filtro e redefini-la ao mudar grupo ou filtro. Registrar a regra escolhida no §8.

### 8. Delimitar o que o mockup comprova

- Esc fecha primeiro o painel aberto e só depois cancela a sessão (682–689). Explicitar essa ordem na tabela do plano.
- Concluir exibe uma mensagem de Undo (500–505). A restauração real precisa de teste no aplicativo.
- A proposta fala em 2–6 colunas. A grade com `auto-fill` do plano não garante esses limites. Conferir em telas estreitas e largas.
- O §7 usa a descrição como fallback. Distinguir instrução ausente em legado de instrução apagada intencionalmente. Especificar se um grupo de uma cena envia instrução, pois os blocos atuais dependem de haver vizinhos.

## Verificação e entrega

Inspeção dos quatro artefatos e dos caminhos de código citados. Executei a função real de assinatura e o JavaScript do mockup com DOM simulado, incluindo o ciclo de ativar, editar e fechar. Sem validação visual em navegador, chamadas a provedores, gravação de projetos ou execução de lint, suíte completa e build. Esses testes continuam como aceite da implementação.

Na inspeção inicial, os três arquivos `scene_connections_*` de referência estavam fora do controle de versão e `PROJECT_HANDOVER.md` tinha mudanças locais. Para transferir por Git, incluir os documentos junto com o handover e esta auditoria.
