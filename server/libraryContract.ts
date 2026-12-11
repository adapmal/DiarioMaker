export function libraryContract(author: string, timestamp: string) {
  return `# Biblioteca MB — Estilos, Personagens, Objetos e Cenários

(autor: ${author}, ${timestamp})

## Como consultar

Cada verbete tem um identificador permanente e uma pasta:

- estilos/<entry.id>/revisions/<revision.id>.json
- personagens/<entry.id>/revisions/<revision.id>.json
- objetos/<entry.id>/revisions/<revision.id>.json
- cenarios/<entry.id>/revisions/<revision.id>.json

Leia as revisões da pasta. A revisão atual é a que não aparece em parentIds
de nenhuma outra revisão. Se houver mais de uma, existe um conflito:
preserve todas e peça uma revisão explícita. Não escolha pelo horário.
Se um parentId ainda não existir, aguarde a sincronização do Drive.

## Como escrever

1. Use JSON UTF-8, schemaVersion: 2, nomes de campos em inglês. Revisões antigas
   em versão 1 continuam legíveis. Aplicações antigas devem recusar a versão 2.
2. Nunca altere uma revisão existente. Gere outro UUID para revision.id e
   registre os IDs das revisões substituídas em parentIds.
3. Uma criação usa parentIds: []. Uma edição normal tem um pai. Resolver
   um conflito explicitamente pode ter vários pais.
4. entry.id nunca muda ao renomear. Antes de criar, procure nome e aliases
   para evitar duplicar o mesmo verbete.
5. Grave o arquivo completo em temporário e renomeie para <revision.id>.json.
   Só arquivos terminados em .json são consultados. A sincronização pode
   entregar arquivos fora de ordem; não apague históricos incompletos.
6. Registre author (pessoa / agente) e createdAt (ISO 8601 com fuso).
7. Edições locais não devem substituir o Global sem comparação e aprovação
   do usuário. Importações para o Local também exigem aprovação.
8. Não use comentários dentro do JSON. Informe conflitos em documento
   separado, seguindo o LEIA-MULTIUSUARIO.md do ecossistema.

## Formato mínimo

\`\`\`json
{
  "schemaVersion": 2,
  "id": "UUID-DESTA-REVISAO",
  "parentIds": [],
  "author": "Pessoa / Agente",
  "createdAt": "2026-12-10T22:00:00-03:00",
  "entry": {
    "id": "jesus",
    "kind": "character",
    "name": "Jesus",
    "description": "Características que permanecem entre as fases.",
    "keywords": ["Jesus", "Cristo"],
    "versions": [
      {
        "id": "adulto",
        "name": "33 anos",
        "description": "Características visuais desta fase.",
        "keywords": ["adulto"]
      }
    ]
  }
}
\`\`\`

kind: style | character | object | location. Para estilos, description é
o prompt de direção artística, keywords são gatilhos de detecção e versions
é uma lista vazia. Valores textuais podem estar em português ou inglês.
IDs: letras ASCII, números, hífen e underscore; até 128 caracteres.

entry e cada item de versions podem ter referenceImages: uma lista de objetos
com id, name, path e purpose. path é sempre media/<sha256>.<png|jpg|webp>,
relativo à raiz do acervo. purpose: identity | costume | environment | style |
sheet | general. Arquivos são imutáveis e o hash SHA-256 é conferido na leitura.
Nunca grave Base64, URL externa, caminho absoluto ou idb:// no JSON global.
Copie todas as imagens para media/ ANTES de publicar uma revisão que as usa.
Cada imagem deve ter no máximo 12 MB; cada lista aceita até 12 referências.
entry.defaultVersionId, quando presente, identifica uma versão existente.

As chamadas @ nas cenas guardam cópias das descrições e referências dentro do
projeto. Adaptações de uma cena nunca editam automaticamente o verbete global.
Não acrescente campos que o leitor ainda não preserva.

As pastas locais de cache e os caminhos específicos de cada computador não
pertencem ao Global. O DiarioMaker mantém sua cópia em library_local/library.json.
`;
}
