# Documentação Completa e Guia de Transferência (Handover) - Storyboard & Screenplay Studio

> **Documento de Handover Técnico para Desenvolvimento no Antigravity / GitHub**  
> *Data:* Julho de 2026  
> *Aplicação:* Storyboard & Screenplay Studio (Nano Banana Engine)  
> *Stack:* React 19, TypeScript, Vite 6, Express 4, Tailwind CSS 4, Google Gemini API (@google/genai)

---

## 1. Visão Geral do Projeto

O **Storyboard & Screenplay Studio** é uma estação de trabalho completa desenvolvida para roteiristas, diretores de cinema e produtores audiovisuais. O aplicativo permite a criação, edição, organização e renderização de storyboards cinematográficos no formato **16:9 (Widescreen)**, acompanhados de roteiros técnicos detalhados (planos, ângulos de câmera, iluminação, diálogos, áudio e notas de produção).

### Principais Destaques do Sistema
- **Engine de Renderização Visual Nano Banana**: Suporte a geração de imagens por Inteligência Artificial (usando **Google Gemini / Imagen 3** com fallbacks automáticos em alta velocidade para **Pollinations AI Flux** e **Picsum Photos**).
- **Zero Black Frames & Zero Distorção**: Pipeline de conversão server-side para `data:image/...;base64` que elimina problemas de CORS, imagens pretas e falhas de carregamento em navegadores.
- **Manutenção de Proporção Cenográfica (16:9)**: Matemática de corte centralizado (`center-crop cover`) no HTML5 Canvas (`src/lib/imageUtils.ts`) garantindo que downloads em PNG e PDFs nunca fiquem esticados ou achatados.
- **Persistência Dupla Robusta**:
  1. **Servidor Local (Disco)**: Salva dados e imagens fisicamente na pasta `/projects/<pasta_do_projeto>/`.
  2. **Navegador (IndexedDB & LocalStorage)**: Cache local de alta performance com identificadores `idb://` para carregamento instantâneo.
- **Histórico de Versões por Cena**: Cada cena permite gerar múltiplas variações de imagens, alternando entre elas com um clique na barra de miniaturas.

---

## 2. Arquitetura e Estrutura de Arquivos

```
/
├── server.ts                   # Servidor backend Express (API de IA, persistência em disco, proxy de imagens)
├── src/
│   ├── main.tsx                # Ponto de entrada do React
│   ├── App.tsx                 # Gerenciador de estado global, persistência, atalhos de teclado e import/export
│   ├── index.css               # Estilos globais e Tailwind v4 (@import "tailwindcss")
│   ├── types.ts                # Definições de interfaces TypeScript (Scene, Storyboard, ImageVersion, etc.)
│   ├── components/
│   │   ├── StoryboardCard.tsx  # Card individual de cena (Viewport 16:9, controles de renderização, versões)
│   │   ├── Header.tsx          # Barra superior, menus de projetos, busca e ações globais
│   │   ├── TimelineView.tsx    # Visualização em linha do tempo cinematográfica
│   │   ├── ScriptEditor.tsx    # Editor de roteiro formatado com parser de cenas
│   │   └── ...                 # Outros componentes modulares
│   └── lib/
│       ├── imageUtils.ts       # Utilitários de Canvas 2D, exportação ZIP/PNG com matemática de proporção
│       └── indexedDB.ts        # Driver do IndexedDB para armazenamento local de alta capacidade
├── projects/                   # Diretório de armazenamento físico dos projetos (criado automaticamente)
│   └── <nome_do_projeto>/
│       ├── storyboard.json     # Estado JSON da história e cenas
│       └── imagens/            # Imagens salvas localmente no formato PNG/JPG
├── session_store.json          # Registro server-side de projetos e sessões ativas
├── package.json                # Dependências e scripts de execução
├── tsconfig.json               # Configuração TypeScript
└── vite.config.ts              # Configuração do Vite
```

---

## 3. Como Executar o Projeto Totalmente Local no PC

### Pré-requisitos
- **Node.js**: Versão 18, 20 ou superior instalada no sistema.
- **NPM** ou **Bun**: Gerenciador de pacotes.
- **Chave de API do Gemini (Opcional, mas recomendado)**: [Google AI Studio](https://aistudio.google.com/).

### Passo a Passo de Instalação e Execução

1. **Clonar o Repositório do GitHub**:
   ```bash
   git clone <URL_DO_SEU_REPOSITORIO_GITHUB>
   cd <NOME_DA_PASTA>
   ```

2. **Instalar as Dependências**:
   ```bash
   npm install
   ```

3. **Configurar as Variáveis de Ambiente**:
   Crie um arquivo `.env` na raiz do projeto (baseado no `.env.example`):
   ```env
   GEMINI_API_KEY="Sua_Chave_Gemini_Aqui"
   PORT=3000
   ```

4. **Executar em Modo de Desenvolvimento (Hot Reload)**:
   ```bash
   npm run dev
   ```
   Acesse a aplicação no navegador em: `http://localhost:3000`

5. **Gerar Build de Produção e Executar Localmente**:
   ```bash
   npm run build
   npm start
   ```

---

## 4. Funcionamento Interno dos Módulos Principais

### A. Pipeline de Geração e Renderização de Imagens (`server.ts` & `App.tsx`)
1. **Endpoint**: `POST /api/storyboard/generate-image`
2. **Motor de IA**:
   - Tenta invocar a SDK oficial `@google/genai` (Modelo `imagen-3.0-generate-002` / `gemini-2.5-flash`).
   - Se a cota do Gemini estiver excedida ou sem chave, aciona instantaneamente o motor **Pollinations AI Flux**.
   - Se o Pollinations estiver inacessível, aciona a API fotográfica **Picsum Photos**.
3. **Conversão Server-Side em Base64**:
   - Qualquer imagem remota baixada pelo servidor é convertida para `data:image/jpeg;base64,...` antes de ser enviada ao cliente.
   - **Benefício**: Evita bloqueios de CORS no navegador, garante carregamento offline e elimina quadros pretos (*black frames*).

### B. Salvamento em Disco Local (`server.ts`)
- **Endpoint**: `POST /api/storyboard/projects/save-image`
- As imagens geradas são gravadas fisicamente na pasta `./projects/<nome_do_projeto>/imagens/`.
- O caminho relativo no disco é registrado no arquivo `./projects/<nome_do_projeto>/storyboard.json`.

### C. Sistema de Download sem Distorção (`src/lib/imageUtils.ts`)
- A função `renderSvgToPngBlob` processa a renderização de imagens e exportação do storyboard.
- **Matemática Center-Crop**:
  ```typescript
  const imgRatio = naturalW / naturalH;
  const canvasRatio = canvasW / canvasH;

  if (imgRatio > canvasRatio) {
    drawW = canvasH * imgRatio;
    offsetX = (canvasW - drawW) / 2;
  } else {
    drawH = canvasW / imgRatio;
    offsetY = (canvasH - drawH) / 2;
  }
  ctx.drawImage(img, offsetX, offsetY, drawW, drawH);
  ```
- Garante que a imagem preencha exatamente a proporção 16:9 sem achatar rostos, esticar personagens ou deixar bordas transparentes.

---

## 5. Rotas de API Backend (`server.ts`)

| Método | Rota | Descrição |
| :--- | :--- | :--- |
| `GET` | `/api/health` | Verificação de status do servidor local |
| `POST` | `/api/storyboard/generate-image` | Geração de imagem via IA/Fallback com conversão Base64 |
| `POST` | `/api/storyboard/projects/save-image` | Grava um buffer base64/URL na pasta `/projects/<folder>/imagens/` |
| `POST` | `/api/storyboard/projects/save-state` | Salva o estado do projeto no arquivo `storyboard.json` |
| `GET` | `/api/storyboard/projects/load-state` | Carrega o estado salvo de um projeto em disco |
| `GET` | `/api/storyboard/projects/list` | Lista todos os projetos salvos no diretório local `/projects` |

---

## 6. Próximos Passos Sugeridos para o Antigravity

Quando for continuar o desenvolvimento no **Antigravity**, recomenda-se explorar as seguintes melhorias:
1. **Integração de Áudio Local (VFX / Locução)**: Adicionar suporte a geração/upload de áudio por cena com player sincronizado na Timeline.
2. **Exportação em Vídeo MP4 / WebM**: Renderizar a sequência de quadros 16:9 em um arquivo de vídeo usando `ffmpeg.wasm` ou backend Node.js.
3. **Suporte a Múltiplos Formatos Aspect Ratio**: Permitir alternar entre 16:9 (Cinema), 9:16 (Vertical/Reels) e 1:1 (Quadrado) nas configurações da cena.
4. **Modo Apresentação / Pitching Deck**: Tela cheia interativa para apresentar o storyboard a clientes com transições de câmera.

---
## 7. Acervo Local e Global — atualização de 10/12/2026

(autor: Lp / Codex, 2026-12-10)

As configurações agora têm a seção **Acervo**, com Estilos, Personagens,
Objetos e Cenários. Estilos alimentam os seletores e a geração já existente;
as demais categorias permitem cadastro textual, versões, imagens de referência
e fichas visuais. As chamadas `@` vinculam cópias desses elementos às cenas.

- `src/components/LibrarySettings.tsx`: edição local e comparação Local/Global.
- `src/lib/useLibrary.ts`: carrega a cópia do servidor e mantém o cache de estilos.
- `server/libraryRepository.ts`: persistência, migração de estilos, comparação e aplicação.
- `server/libraryRoutes.ts`: rotas sob `/api/library`.
- `server/libraryContract.ts`: regras criadas no Global na primeira publicação;
  nunca substitui um `00-LEIA-PRIMEIRO.md` existente. O contrato de imagens também
  é disponibilizado em `01-FORMATO-ACERVO-V2.md`, sem sobrescrever arquivos existentes.

O arquivo local `library_local/library.json` (ignorado pelo Git) contém verbetes,
revisões de origem, caminho configurável do Drive e autoria. O navegador mantém
os estilos na chave anterior para compatibilidade e guarda uma cópia anterior
em `ethos_artistic_styles_before_library`. Se outro navegador tiver estilos
divergentes, o painel oferece revisão antes de adotá-los no acervo local.

**Fluxo:** salvar um verbete existente altera apenas o Local. Verificar Global
gera uma comparação sem importar; Publicar alterações gera uma comparação sem
publicar. A confirmação aplica somente os itens selecionados. Novos verbetes
podem ser criados sem confirmação de atualização, mas duplicatas por ID ou nome
são bloqueadas. Se o Drive falhar, o cadastro salvo no Local é preservado.
Remover do Local não exclui conteúdo global. Rascunhos do formulário sobrevivem
à troca entre Configurações e Storyboard durante a sessão.

**Contrato compartilhado:** cada verbete fica em
`<estilos|personagens|objetos|cenarios>/<entry.id>/revisions/<revision.id>.json`.
Uma revisão tem `schemaVersion`, `id`, `parentIds`, `entry`, `author`, `createdAt`.
Revisões publicadas são imutáveis. A revisão atual não é pai de nenhuma outra;
mais de uma revisão atual significa conflito, sem escolha automática por data.
Um pai ausente significa histórico ainda incompleto. Publicação explícita de uma
edição conciliada pode substituir vários pais, preservando todas as revisões.

As comparações expiram em dez minutos e são verificadas novamente ao confirmar.
Mudança no Local, no verbete global ou no caminho bloqueia uma confirmação antiga.
O rename local não oferece exclusão mútua distribuída: publicações simultâneas
em computadores desconectados podem criar ramificações, detectadas quando os
arquivos chegarem. O botão verifica a pasta montada; não força nem confirma a
sincronização do Google Drive para a nuvem.

Validação: `npm run lint`, `npm run build`, `npm test`. Os testes de acervo usam
pastas temporárias e simulam duas instalações, aprovação seletiva, escrita local,
Drive indisponível, comparação vencida por mudança e revisões concorrentes.

## 8. Chamadas de acervo, referências e fichas visuais — 10/12/2026

`SceneAssetInstructions.tsx` substitui a caixa de instruções da cartela. Digitar
`@` abre sugestões textuais de personagens, objetos e cenários, filtradas por
nome, palavra-chave e versão; setas/Enter selecionam e Escape fecha. O popup
acompanha o cursor e fica contido no campo, sem miniaturas ou chips abaixo dele.
Estilos são escolhidos exclusivamente no campo **Estilo de imagem**.
O único botão **@ Elementos da cena**, ao lado do título, abre as adaptações
individuais, referências extras, troca de versões e criação de temporários.
Sugestões por palavras inteiras ignoram acentos; ambiguidade exige escolha.
**Gerar Cenas Vazias** oferece autoaplicação opcional das sugestões sem ambiguidade.
Nenhuma dessas buscas usa API de IA. Uma análise semântica de entidades ausentes
do acervo com IA continua sendo uma extensão opcional, não implementada aqui.

- `src/lib/sceneAssets.ts`: resolução de nomes, sugestões, snapshots textuais,
  bloco de continuidade idempotente, rótulos de referência e mesclagem de chamadas.
- `src/lib/assetImages.ts`: copia imagens do acervo para IndexedDB e resolve
  `idb://` antes de enviá-las ao servidor. Falha de cache impede o envio incompleto.
- `AssetReferenceImages.tsx`: upload, arrastar/soltar e colar em área focada;
  finalidades de rosto/identidade, roupa, ambiente, estilo, ficha e geral.
- `SaveImageToLibrary.tsx`: botão **Salvar no acervo** em cartelas com imagem.
  Cria um novo verbete com a imagem inteira e descrição revisável; não modifica
  automaticamente as referências ativas da cena nem um verbete global existente.
- `server/libraryMedia.ts`: arquivos imutáveis `media/<sha256>.<png|jpg|webp>`;
  valida formato, tamanho, caminho e hash. O Global nunca contém Base64 nos JSONs.
- `server/sceneAssets.ts`: valida os snapshots recebidos antes de gerar.

O schema do acervo passa a **2**, mantendo leitura de revisões antigas da versão 1.
Cada base/versão aceita até 12 imagens, de até 12 MB cada. A comparação traz as
imagens globais para cache sem aplicar suas definições; referências ausentes ou
corrompidas bloqueiam o pull. Upload: `POST /api/library/images`; leitura Base64:
`GET /api/library/images/:name`. Publicação copia as imagens antes da revisão.

`StoryboardScene.assetRefs` guarda identificação, descrição base/versão, revisão
de origem, imagens independentes do acervo e `overrides` específicos da cena.
Revisões posteriores do acervo não mudam cenas existentes: o painel oferece
atualização explícita da cópia. Dividir preserva os vínculos; mesclar conserva
instâncias divergentes e renomeia suas chamadas para evitar colisões. Documentos
de projeto materializam imagens aninhadas em disco, incluindo `assetRefsUsed`
no histórico e nas tentativas do Estúdio. Adaptar referências marca o prompt
como alterado e participa do salvamento e do Desfazer.

As rotas `regenerate-scene` e `chat-edit` recebem descrições e adaptações; a rota
`generate-image` acrescenta referências rotuladas com papel `asset_reference`.
Até 24 elementos por cena e 16 imagens por geração (incluindo base/marcações).
As imagens de cada personagem permanecem identificadas separadamente.
Modelos incompatíveis com referências continuam retornando erro: o usuário
pode escolher **Usar apenas as descrições do acervo nesta cena** explicitamente.
Não existe descarte silencioso de imagens nem troca automática de provedor.

No Acervo, **Gerar ficha visual** usa o modelo escolhido e as referências da
base/versão. A ficha entra no rascunho para revisão antes de salvar. É uma ação
de geração de IA com o provedor já configurado. Miniaturas usam `object-contain`
para mostrar a ficha inteira; o renderizador de cenas mantém seu cover 16:9.

Validação desta etapa: TypeScript, build e testes com provedores simulados;
cobertura de chamadas, fases ambíguas, continuidade, referências rotuladas,
mesclagem, mídia compartilhada incompleta/corrompida e reabertura de projetos.
Não é necessário chamar uma API paga para executar a suíte.

## 9. Instruções e geração do Estúdio em segundo plano — 11/12/2026

Chamadas digitadas ou coladas são resolvidas antes das rotas de prompt, imagem
e Estúdio. Nome completo, ID, palavra-chave ou nome com versão têm de identificar
uma única opção; nomes ambíguos ou desconhecidos recebem uma mensagem específica.
Não há mais uma etapa manual obrigatória de vinculação quando o cadastro é
inequívoco. A resolução cria o snapshot com descrições e referências, preservando
as cópias já salvas no projeto. Chamadas de estilo são rejeitadas com orientação
para usar o campo próprio. A detecção e o autocomplete não consultam IA.

No campo de instruções, **Ctrl+Enter** aciona **Prompt + Imagem** e
**Ctrl+Shift+Enter** aciona **Regerar Prompt** da própria cartela. Os atalhos
confirmam o texto atual, impedem propagação para o atalho global e ignoram
repetição de tecla e composição de texto. `instructionEditor.ts` calcula a
posição do popup considerando cursor, rolagem e redimensionamento do campo.

Se o Estúdio AI estiver fechado quando a geração terminar, a imagem recebida
torna-se a imagem ativa da cartela. A aplicação passa pelo histórico de imagens,
Desfazer e salvamento normais, preservando alterações feitas em outros campos
durante a espera. Com o Estúdio aberto, permanece a comparação Antes/Depois.
Trocar de projeto cancela a operação para evitar aplicar o resultado em outro
documento. Os testes cobrem conclusão em segundo plano, edições concorrentes,
histórico, cancelamento, resolução dos nomes e atalhos; a UI também foi conferida
em uma página isolada, sem gerar imagens pagas.

## 10. Chamadas visíveis e histórico completo do Estúdio — 11/12/2026

Chamadas `@` vinculadas têm fundo azul dentro do campo de instruções. Chamadas
sem vínculo continuam brancas sobre o fundo escuro. O realce é uma camada de
texto sincronizada à caixa de edição; não usa imagens e não modifica o texto
copiado ou salvo. O painel **Elementos da cena** tem rolagem própria, sem
propagação para as cartelas, e **Ajuste rápido / variação nesta cena** aparece
logo abaixo do nome do elemento, editando suas instruções locais em `overrides`.

O Estúdio oferece uma galeria de versões com prévias maiores, indicação de
**Ativa na cartela** e **Fundo de edição**, botão **Tornar ativa** e ampliação.
Selecionar uma prévia muda apenas o fundo usado para editar. Fechar e reabrir
sempre mostra a imagem ativa da cartela e mantém as anotações, posições, pedido
geral e referências pendentes, mesmo que tenham sido escritos sobre outro fundo.
É possível voltar à original ou a qualquer resultado intermediário disponível.

`studioVersions.ts` reúne versões, imagens das rodadas e tentativas, bases de
edição e registros da mesma cena no acervo da sessão, sem duplicar as imagens.
Resultados novos entram no histórico mesmo antes de serem ativados. Foram
removidos os cortes automáticos de seis versões, quatro versões no Desfazer e
vinte tentativas. `ImageVersion.baseImageUrl` e `VisualMarkerCandidate.baseImageUrl`
registram a origem, permitindo identificar gerações derivadas sucessivas. A
persistência materializa essas URLs como as demais imagens do projeto. Dados
antigos são reunidos a partir dos registros existentes; arquivos e históricos
já eliminados não podem ser reconstruídos por essa migração.

Validação: 94 testes, incluindo realce exato dos vínculos, histórico acima dos
limites antigos, linhagem das imagens, reabertura e anotações pendentes. A
conferência no navegador incluiu rolagem por mouse sem movimentar o fundo e o
ciclo de ativar B, editar sobre C, fechar e reabrir em B, recuperando depois A.

## 11. Editor e fichas do Acervo — 13/12/2026

`ACERVO_UI_ESPECIFICACAO.md` e `acervo-ui-rascunho.html` orientam a interface.
O campo de instruções usa `MentionEditor.tsx` com `contenteditable`; o documento
salvo continua sendo texto com chamadas `@`, acompanhado dos mesmos `assetRefs`.
`mentionDocument.ts` converte seleção e conteúdo entre DOM e texto, sem armazenar
HTML. Copiar mantém as chamadas originais; colar aceita texto simples. Menções
vinculadas são chips atômicos `[Nome | Versão ▾]`, substituindo o antigo realce azul
descrito na seção 10. A versão pode ser trocada no próprio campo. Menções sem
vínculo continuam como texto comum. Não há imagens no editor de instruções.

Autocomplete, Ctrl+Enter e Ctrl+Shift+Enter continuam no campo. `mentionHistory.ts`
agrupa digitação e apagamentos contínuos em operações (até 100 estados), bloqueia o
reagrupamento logo após Undo/Redo (`coalesceBlocked`) para iniciar nova operação,
preserva a posição/seleção exata e coordena a sincronização com o histórico global
via `GuidelinesSyncSession` (a primeira divergência real da sessão de foco —
inclusive via Refazer local antes do debounce de 500 ms — registra 1 entrada global;
os demais passos locais usam `skipHistory: true`, preservando a pilha de 12 estados
e o Refazer global). `applySelectedAsset` revalida as fronteiras completas do token
`@` (caracteres anterior e posterior), a unicidade da menção e o limite de 24
elementos contra o estado ao vivo após o carregamento assíncrono de referências.
Sugestões locais aparecem como chips discretos na base interna da caixa e só são
adicionadas por escolha do usuário. Sugestões ambíguas abrem a escolha explícita
da versão. Elementos temporários ou sem versões cadastradas (`canChooseAssetVersion`)
não exibem seta de seleção inexistente.

`SceneAssetPanel.tsx` exibe duas colunas, uma em telas estreitas. Cada ficha tem
foto de 72 px, ajuste rápido sempre acessível e expansão apenas na própria coluna.
Referências copiadas do acervo aparecem em miniaturas de 48 px; referências
adicionais continuam editáveis no accordion. A ordem é: elementos selecionados,
opção de usar somente descrições, busca/sugestões e criação temporária. O painel
retém a rolagem e o foco. `AssetVersionMenu.tsx` oferece somente versões do verbete
selecionado, fecha ao rolar externamente ou redimensionar, e responde a `Esc` e
setas mesmo em estados sem botões. Trocar versão preserva `id`, `mention` e
`overrides`, usando `snapshotAsset` para a nova cópia de descrições e imagens.

## 12. Buscar online: modelos e preços — 13/12/2026

O endpoint `GET /api/storyboard/available-models` aceita `provider=gemini|openai|all`
e `refreshPrices=1`. A resolução de credenciais é uniforme com as demais rotas
(`resolveProviderApiKey` / `resolveServerApiKey`): cabeçalhos
`x-gemini-key`/`x-openai-key` → chaves persistidas em `api_secrets.json` via
`loadUserConfig()` → variáveis de ambiente do servidor; nunca na URL. A resposta
por provedor contém `status`, `models`, `checkedAt`, `message` e um catálogo
`pricing` separado.

`server/modelCatalog.ts` percorre a paginação REST do Gemini, respeita métodos de
geração suportados e separa texto, imagem e transcrição. Isso substitui a leitura
incorreta do Pager do SDK como Array. OpenAI consulta `/v1/models`. Falhas,
ausência de chave e listas vazias são resultados distintos. Nenhuma lista fixa
é devolvida como consulta bem-sucedida. As consultas têm prazo de 12 segundos e
erros não repassam corpos de resposta que possam conter credenciais.

`server/modelPricing.ts` consulta as versões Markdown das tabelas oficiais de
OpenAI e Gemini. O parser reconhece tarifas Standard, seus cabeçalhos/unidades,
modalidades e condições de contexto/resolução. Não estima um custo fixo por
imagem nem presume gratuidade. Identificadores sem correspondência exata exibem
“Preço não verificado”. Cada preço guarda fonte e data de consulta. Mudança de
formato desconhecida é tratada como indisponibilidade, sem inventar valores.

O cache de preços é público, em memória, por 10 minutos; consultas concorrentes
compartilham o mesmo carregamento. O botão força a renovação. Falhas preservam
preços anteriores com sua data e status de consulta antiga. Não se trata de uma
cotação da conta ou de confirmação de saldo, cota ou acesso à geração.

`useModelCatalog.ts` trata cada provedor separadamente, cancela consultas
substituídas, ignora respostas atrasadas e preserva listas anteriores em erros.
A busca automática aguarda 800 ms após edição da chave, em vez de consultar a
cada tecla. `ModelCatalogStatus.tsx` distingue o resultado dos modelos do resultado
dos preços e oferece o link oficial. A ordem das listas é alfabética: preços por
token, minuto e imagem não constituem uma escala única de custo.

`IMAGE_MODEL_ALIASES` é compartilhado entre preços, geração e deduplicação da
lista de imagem Gemini (`buildGeminiImageModelChoices` / `toggleImageModelSelection`),
evitando duplicar alias e ID canônico enquanto preserva seleções salvas e mantém
correspondência exata de preços para variantes `-preview`. O botão de consulta
exibe `Buscar online` / `Atualizar agora` com o resultado da última consulta ao
lado. A geração reconhece também IDs `gemini-nano-banana-*`.
Os testes automatizados (112) cobrem paginação, resolução de chaves, erros,
classificação, formatos de preço, mudança da ordem das colunas, preservação de
cache, deduplicação de aliases, histórico agrupado e pós-Undo/Redo, integração
local-global de 12 posições, fronteiras de concorrência em `select()`, listeners
de rolagem/`Esc`/teclado do `AssetVersionMenu` e ocultação de versões em elementos
sem versões. A persistência de projetos, Base64 e corte 16:9 permanecem nos
fluxos existentes.

## Referências de geração do Acervo — 15/12/2026

O servidor usa Sharp para criar cópias WebP (qualidade 86, lado maior até
1024 px, orientação corrigida, sem ampliar, com transparência) em
`library_local/generation/entry-<id>/<sha256>-v1-1024-q86.webp`.
O cache é local e descartável. Não integra as revisões nem o push Global.
É preparado ao iniciar, salvar e receber por pull; cópias truncadas ou com
payload corrompido (mesmo com cabeçalho RIFF/WEBP válido) são detectadas por
decodificação completa via Sharp (`metadata` + `stats`) e regeneradas
automaticamente, e arquivos/pastas órfãos são removidos ao editar, excluir
verbetes (`removeLocal`) ou aquecer o cache. A rota
`GET /api/library/generation/:id/:name` valida pertencimento ao verbete salvo
antes de criar ou servir cópias. Instale as dependências nativas do Sharp na
plataforma alvo.

`referenceSelection.ts` escolhe até três imagens por elemento antes de resolver
os dados, aplicando hierarquia estrita por finalidade (`Cena > Versão > Base`):
uma finalidade presente na Versão substitui integralmente a mesma finalidade da
Base, e segundos ângulos nunca são puxados de uma origem inferior substituída.
A identidade/sujeito principal ocupa sempre o Rank 0 (preservada sob restrição
de vagas), seguida pelos extras explícitos da cena (até 2 por finalidade) e pelas
demais finalidades da Versão e da Base complementar. Versões com fotos holísticas
(`general`/`sheet`) não herdam `identity`/`costume`/`general`/`sheet` da Base,
enquanto versões apenas de figurino/ambiente mantêm a identidade da Base. Na
geração de ficha visual (`fillSamePurpose`), aceita até 4 ângulos da origem
vencedora. Distribui até 16 vagas reservando as imagens explícitas do Estúdio e
da cartela. O modo texto dispensa leitura de imagens na preparação da requisição.

Os projetos conservam as referências completas. Novos vínculos registram a
origem e o caminho por hash. Para vínculos antigos, a recuperação desses dados
exige revisão e ID correspondentes. Sem o original local, o navegador compacta
a cópia preservada no projeto. Os campos assetRefsUsed mantêm o conjunto
disponível na cena, não um registro de faturamento ou dos arquivos transmitidos.

## Conexão entre Cenas — modo grade, múltiplos grupos e instrução geral — 15/12/2026

O recurso **Conectar Cenas** foi evoluído conforme `scene_connections_proposal.md`,
`scene_connections_plan.md` e `scene_connections_mockup.html`:

- `src/types.ts`: adicionados `StoryboardScene.connectionGroupIds?: string[]`
  (mantendo `connectionGroupId?: string` sincronizado como espelho legado) e
  `ConnectionGroup.instruction?: string`.
- `src/lib/sceneConnections.ts`: helpers puros para leitura retrocompatível
  (`getSceneGroupIds`), pertencimento multi-grupo, `Shift+Clique` em intervalo
  (`applyRangeToggle`), CRUD de grupos com paleta de 8 cores de alto contraste,
  deduplicação de cenas conectadas (`getConnectedScenesForScene`), clonagem/união
  em dividir/mesclar cenas, rascunho de sessão e montagem do bloco de continuidade
  (`buildGroupContinuityContext`) com deduplicação de `@chips` entre instrução
  individual da cartela e instruções dos grupos.
- `src/components/SceneConnectionGrid.tsx`: substitui a lista vertical ao entrar
  em **Conectar Cenas** por grade responsiva com densidade P/M/G, barra superior
  fixa de grupos (ciclo de clique no chip: 1º ativa, 2º abre editor inline com
  salvamento automático por caractere + `@chips` de personagens + swatches,
  3º fecha; criar/excluir inline sem `prompt()`/`confirm()`), filtros, aviso não
  bloqueante para grupos com ≤ 1 cena, miniaturas 16:9 com `object-cover` e
  resolução `idb://`, faixas superiores multi-cor, hover de narração completa e
  remoção direta clicando em qualquer pílula da cartela.
- `src/components/StoryboardCard.tsx`: faixa lateral segmentada multi-cor na
  cartela normal, múltiplas pílulas clicáveis com tooltip das cenas conectadas
  (abrindo o modo grade diretamente no grupo clicado) e remoção da antiga coluna
  `Ligar`.
- `src/App.tsx`, `src/lib/useProjectPersistence.ts` e `server.ts`: grupos salvos por projeto (removido `localStorage`
  global; `resolveProjectConnectionGroups` distingue projetos legados sem o campo `connectionGroups` — restaurando os 3 padrões — de projetos em que todos os grupos foram excluídos explicitamente como `[]`, recuperando ainda vínculos legados de `storyboard.json` antigos quando houver cenas apontando para IDs), `snapshotContentSignature` inclui os vínculos por cena (`cg: getSceneGroupIds(s)`) garantindo autosave em qualquer alteração de conexão sem falsos positivos em recarregamentos; no Modo Grade, cada seleção, desmarcação ou edição de grupo é aplicada e salva automaticamente em tempo real sobre as cenas ao vivo (preservando renders em segundo plano e registrando 1 único passo de Undo global na primeira mudança da sessão), enquanto **Concluir** (assim como `Esc` sem subpainel aberto e o botão **Modo Grade Ativo**) apenas retorna à apresentação das cartelas maiores, com opção explícita de **Desfazer sessão** quando houver alterações; `regenerate-scene`, **Ollama local**, `chat-edit`, renderização de imagem e cópia de prompt usam `buildGroupContinuityContext`, `deduplicateAssetRefsByMention` e **herança inteligente de `@personagem` por grupo** (`resolveGroupInheritedAssetRefs`, `inspectGroupInstructionMentions` e `sanitizeAssetRefsForHistory`): aplica a mesma condição de continuidade textual (somente grupos compartilhados com ≥ 2 cenas), disponibilizando dinamicamente ficha e fotos de referência (passando por `selectReferences` e compactação WebP `/api/library/generation`) em geração de prompts, renderização, Estúdio AI, chat e **ambos** os botões de cópia (`Copiar prompt` e `Copiar informações completas do prompt`), sempre com prevalência da versão individual da cartela e envio único. Menções sem vínculo, ambíguas, de estilo ou que ultrapassem o limite de 24 elementos são diagnosticadas por um resolvedor unificado (`resolveGroupMentionTarget`, incluindo todas as cenas do grupo — inclusive a própria cena de origem), oferecendo apenas opções de desambiguação verificadas e distintas na grade e bloqueando gerações pagas via `SceneMentionError` (`strict: true`).

Resumo do que muda: `StoryboardScene.connectionGroupIds: string[]` (mantendo
`connectionGroupId` legado), `ConnectionGroup.instruction` (instrução geral com
chips `@personagem`, enviada à IA uma única vez e sem duplicar `@chips` já
presentes na instrução individual da cena), um componente `SceneConnectionGrid.tsx`
(substituindo o painel vertical) e o enriquecimento do bloco `connectedContext`
em `server.ts` e `StoryboardCard.tsx`.

*Fim do documento de handover.*
