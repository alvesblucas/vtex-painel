# Estoque para o Compras + sub-abas — design

Data: 08/12/2026. Produto: `alvesblucas/vtex-painel`. Instância: `bisturi-material-hospitalar/Bisturi-automacoes`.

## Intenção

O setor de **Compras** passa a usar o painel direto, na aba **Estoque**, para saber quais dos produtos mais vendidos
estão sem estoque no site, marcar o que já pediu ao fornecedor (com previsão de chegada) e ver o que voltou.
Hoje isso é uma "foto da manhã de segunda" num comentário de issue do Theme (lista de compras), que ninguém de
Compras abre e que não diz o que já foi pedido.

Junto, o painel ganha **sub-abas** (estilo "linha embaixo", aprovado no esboço de 08/12): a aba Estoque usa
Comprar / Pedido feito / Voltaram ao estoque, e a aba **Pedidos** passa a ser dividida em Site / Marketplaces /
Histórico dos marketplaces, para ficar dividida, limpa e informativa.

**Sucesso =** o Compras abre a aba de manhã, vê o que falta pedir, marca o que pediu e no dia seguinte não vê de novo
o que já pediu; o número no menu cai à medida que ele trabalha.

## Metas

1. Lista dos **200 mais vendidos sem estoque no site** (mesma regra da lista de compras atual:
   `fq=isAvailablePerSalesChannel_1:0&O=OrderByTopSaleDESC`), atualizada **todo dia útil às 07:30 e às 13:00**.
2. "Sem estoque há N dias" por produto, a partir de um registro diário próprio no D1.
3. **Marcar pedido feito** com previsão de chegada (obrigatória) e observação (opcional); editar e desfazer.
4. Sub-abas de Estoque: **Comprar** (falta pedir), **Pedido feito**, **Voltaram ao estoque**.
5. Sub-abas de Pedidos: **Site**, **Marketplaces**, **Histórico dos marketplaces** (conteúdo atual, só reorganizado).
6. Número no item **Estoque** do menu = itens que faltam pedir (mesmo mecanismo do número de Pedidos).
7. **Baixar planilha** (CSV) da sub-aba aberta, com o filtro aplicado.

## Fora do escopo (não-metas)

- Auditoria do catálogo (sem foto, descrição curta, meta, preço zerado, departamento sem meta): continua na issue de
  segunda do Theme; vai para a aba Saúde num projeto futuro.
- Estoque por SKU/quantidade, fornecedor, custo, integração com o Winthor.
- Liberar o login (Access) para o pessoal de Compras: é decisão do usuário quando a aba estiver pronta.
- Desligar a lista de compras da issue do Theme: só depois de o Compras validar a aba (passo de ops, com OK).

## Anti-metas (seria falha mesmo funcionando)

- Um produto **já pedido** voltar para "Comprar" no dia seguinte.
- Uma resposta parcial da busca pública **apagar o histórico** de "sem estoque desde" (a regra dos 90% do script
  atual tem de ser mantida).
- Compras ver valores de venda do painel (o perfil `compras` tem `ver_valores = 0`; o **preço de vitrine** do produto
  é público e aparece).
- Estourar o limite de gravações do D1 (100 mil/dia): o registro grava só o que mudou.

## Abordagem (escolhida: A)

- **A — coletor novo no produto, rodado pela instância (escolhida).** `coletores/coletar-estoque.mjs` lê a busca
  pública da loja (sem credencial VTEX) e grava no D1; workflow novo `painel-estoque.yml` disparado pelo agendador do
  PC (como o despacho) às 07:30 e 13:00 em dias úteis. Diário, tudo num lugar só.
- B — reaproveitar a auditoria de segunda do Theme e só gravar o resultado no D1. Menos trabalho, mas a lista segue
  semanal (produto que zera na terça só aparece na segunda seguinte) e a coleta fica em dois repositórios.
- C — agendar na Cloudflare. Pages não tem cron; exigiria um Worker separado só para isso.

## O que foi decidido (pelo usuário)

- Quem usa: o próprio setor de Compras (aba e planilha).
- "Pedido feito" com **previsão de chegada**.
- Sub-abas, estilo A (linha embaixo), também na aba Pedidos (Site / Marketplaces separados).
- Abordagem A.
- Visual: igual ao esboço aprovado (cartões no topo, busca + filtros de marca e categoria + Baixar planilha, tabela,
  formulário de pedido feito abrindo na própria linha). Esboço em
  `.superpowers/brainstorm/1661-1796755407/content/estoque-subabas.html` (local, não versionado).

## Comportamento

### Coleta (`coletores/coletar-estoque.mjs`)

Porta de `Theme/monitor/estoque.js` (`unavailableIds`, `update`) e de `topSellersOutOfStock` de
`Theme/monitor/catalogo.js`, em ESM, com as mesmas URLs, paginação por departamento, `_from` máx. 2500, 3 tentativas e
a trava: **se ler menos de 90% do total sem estoque, falha sem gravar nada** (`coletas ok=0`).

A cada rodada:
1. IDs de todos os produtos sem estoque (~2.700 hoje).
2. Registro `estoque_zerados (produto_id PK, desde)`: quem continua mantém `desde`; quem entrou ganha a data de hoje
   (local); quem voltou sai. Grava só as diferenças.
3. Top 200 sem estoque por vendas → `estoque_top` (posição, produto_id, nome, marca, ref, ean, categoria, preço em
   centavos, url), regravada inteira.
4. **Voltaram ao estoque**: produto que estava no top 200 da rodada anterior **ou** tinha pedido feito e agora tem
   estoque → `estoque_voltaram (produto_id PK, voltou, nome, marca, ref, url, tinha_pedido, previsao)`; mantém 14 dias.
   O pedido feito desse produto sai de `compras_pedidos` (vai junto para a linha de voltaram).
   *Decisão do construtor (revisão):* sair da lista de sem estoque **não basta** para apagar um pedido feito. Para
   produto com pedido feito que sumiu da varredura, o coletor consulta o produto pela busca pública (`fq=productId:`)
   e só o dá como "voltou" se vier **disponível**; se não vier (desativado, fora do canal 1), o pedido fica e a linha
   mostra "fora do site". Para os demais itens do top 200 anterior, sair da varredura basta (como hoje).
5. `estoque_dia (dia, total, novos)` (tabela já existente) com o total sem estoque e quantos zeraram no dia.
6. `registrarColeta` fonte `'estoque'`. Log sem dado pessoal: "Estoque: N sem estoque, N no top, N voltaram".

### Pedido feito

- `compras_pedidos (produto_id PK, previsao TEXT 'AAAA-MM-DD', obs TEXT ≤ 200, quem, quando, nome, marca, ref, url)`:
  guarda um retrato do produto no momento da marcação, para o item continuar aparecendo em "Pedido feito" mesmo se
  sair do top 200 enquanto segue sem estoque.
- Previsão obrigatória, data válida entre hoje −7 dias e hoje +365 dias. Observação opcional, texto livre curto
  (orientação na tela: número do pedido ou fornecedor, sem dados pessoais).
- POST `/api/estoque/pedido` (marcar/editar) e DELETE ou POST com `pedido:false` (desfazer): aba `estoque`, Origin,
  corpo validado, auditoria (`estoque.pedido`, `estoque.pedido-desfeito`), no mesmo `db.batch` — igual ao Conferido.
- Situação na tela: **Atrasado N dias** (previsão < hoje), **Chega em N dias** (≤ 3 dias), **No prazo**.

### API

- `GET /api/estoque` → `{ comprar: [...], pedidos: [...], voltaram: [...], cartoes: {...}, atualizado, contagem }`
  (aba `estoque`). Comprar = top 200 sem pedido feito. Cartões: falta pedir; zerados há +30 dias sem pedido; pedido
  feito (quantos atrasados); voltaram nos últimos 7 dias.
- `GET /api/estoque/contagem` → `{ total }` (falta pedir), para o número do menu.
- *Decisões do construtor (revisão):* números das sub-abas — Comprar = falta pedir; Pedido feito = total (os atrasados
  em destaque nos cartões); Voltaram = últimos 7 dias (a lista mostra 14); Site = não conferidos; Marketplaces =
  atrasados + vencem hoje; Histórico = sem número. Os números de Estoque vêm do próprio `GET /api/estoque`; os de
  Pedidos, das chamadas que a aba já faz ao abrir (site + despacho). O cartão "zerados há +30 dias sem pedido" conta
  só o top 200 (o que a lista Comprar explica).

### Tela

- Componente de sub-abas no `views/comum.js`, usado por Estoque e Pedidos. Rota pelo hash como sub-caminho:
  `#estoque/comprar`, `#estoque/pedido-feito`, `#estoque/voltaram`, `#pedidos/site`, `#pedidos/marketplaces`,
  `#pedidos/historico`; sem sub-caminho abre a primeira. Cada sub-aba mostra um número ao lado (Comprar e Site em
  amarelo quando > 0).
- Estoque › Comprar: 4 cartões, busca (nome, ref, EAN), filtro de marca e de categoria, Baixar planilha, tabela
  (#, produto + marca · categoria, ref / EAN, preço, sem estoque há N dias — vermelho ≥ 30, amarelo ≥ 7) e o botão
  "Marcar pedido feito" que abre o formulário na linha.
- Estoque › Pedido feito: produto, pedido por (quem · quando, obs), previsão, situação, Editar / Desfazer.
- Estoque › Voltaram ao estoque: produto, voltou em, "tinha pedido feito" (com a previsão), últimos 14 dias.
- Pedidos › Site = parte "Pedidos do site" de hoje; › Marketplaces = prazo de despacho (cartões + lista);
  › Histórico dos marketplaces = o bloco de histórico de hoje. O número do menu Pedidos não muda.
- Dias sem estoque mostra "N+ dias" quando `desde` é um limite inferior (não se sabe se começou antes): coluna
  `desde_minimo` (0/1) em `estoque_zerados`. Vale 1 para os importados que no Theme eram "AAAA-MM-DD ou antes"
  (contando da data do Theme) e para os que entram na primeira coleta sem dado importado; 0 para quem zera depois.

### Histórico inicial

O registro diário atual vive no cache do Actions do Theme (não exportável daqui). Na primeira carga:
- `desde` dos itens do top 200 vem do último `painel.json` da auditoria (artefato `painel-estoque`, 01/12/2026,
  campo `sem_estoque_desde`), para os que continuam sem estoque;
- os demais ganham a data da primeira coleta e aparecem como "N+ dias".
Script único de importação (`coletores/importar-estoque.mjs --arquivo painel.json`), rodado uma vez pela instância.

### Instância (ops, cada passo com OK)

- `painel-estoque.yml` (workflow_dispatch + cron de reserva), passo `node produto/coletores/coletar-estoque.mjs
  --config painel/config.json`, sem secrets VTEX (só os da Cloudflare).
- Tarefa do Windows "Bisturi - Estoque" às 07:30 e 13:00 seg–sex; vigia confere o workflow; `agenda.estoque` no config
  (selo de coleta atrasada); README.
- Perfil `compras` já existe (abas visão, estoque, avaliações, preços, saúde; sem valores). O usuário ajusta as abas
  pelo painel se quiser só Estoque.

## Também fora do escopo (decisão do construtor)

- Ferramenta do MCP para Estoque: fica para depois (mesmo padrão das outras abas), não foi pedida agora.

## Deixado para o construtor

Nomes internos, formato exato do CSV (colunas na ordem da tabela, separador `;`, UTF-8 com BOM para abrir no Excel),
espaçamento/estilos dentro do visual atual, índices das tabelas, mensagens de vazio.
