# Tela da expedição (TV / PC do estoque) — desenho

Data: 15/12/2026 · Status: aguardando aprovação do usuário (revisão do construtor feita)

## Intenção

O painel vai para uma TV (ou um PC que alguém mexe) no estoque. A equipe precisa ver, num lugar só, cada pedido que
ainda depende dela: o que falta faturar, o que aguarda coleta ou precisa ser levado (agência Magalu, ponto de
postagem Amazon) e o que já saiu hoje, com o prazo de envio em destaque. O objetivo é nenhum pedido ser esquecido
entre o faturamento e a saída do estoque. A tela é consultiva: o trabalho continua no Winthor/VTEX.

Base visual e de regras: modelo v3 aprovado pelo usuário em 14/12 (artifact "Painel do estoque — modelo da TV",
gerador `gen-tv3.mjs`). A Gabriela (gestão) ainda não viu; o usuário pediu para seguir mesmo assim.

## Metas

- Sub-aba nova **"Expedição"** em Pedidos (ao lado de Site / Marketplaces / Rastreio / Histórico).
- Quadros de etapa no topo, clicáveis (filtram a lista): **Pendentes** (todos não despachados), **A faturar**,
  **Aguardando coleta**, **Despachados hoje**. Número grande em cada um.
- Chips de marketplace (filtro), busca por nº do pedido ou da NF, chave "só com alerta".
- Tabela, um pedido por linha: **Pedido | NF | Canal | Transp. | Status | Etiqueta | Desde | Prazo de envio**.
  Só o prazo tem cor (vermelho vencido, amarelo vence hoje, neutro no prazo); linha vencida com fundo vermelho
  discreto. Ordem: vermelhos, amarelos, demais por prazo; despachados hoje por último (mais recente primeiro).
- Botão **"Modo TV"**: tela cheia, letra grande, página troca sozinha a cada 15 s (15 linhas por página),
  indicador "página X de Y".
- Atualiza sozinha (recarrega os dados a cada 5 min; a coleta roda a cada 30 min no expediente) e mostra
  "atualizado às HH:MM" (da última coleta do despacho).

## Não-metas (agora)

- Pedidos do **site** a faturar (o coletor só guarda os travados) — fase 2, mexe no coletor.
- Pedidos feitos direto no **Winthor** — projeto separado (porta da IOTA).
- Acompanhar depois do despacho (trânsito/entrega): já está na aba Rastreio; a tela para em "despachado".
- **Login próprio da TV** — fica para depois da aprovação da Gabriela; por ora a TV/PC usa o login de uma pessoa
  com acesso à aba Pedidos.
- Filtro "dá para imprimir hoje" (usuário recusou; a coluna Etiqueta basta).

## Anti-metas

- Inventar regra nova de prazo ou coleta. Toda regra vem do que o painel já tem (`despacho-regras.mjs`:
  `situacao`, `coletaDoFaturado`, `etiquetaDoPedido`/`liberacaoEtiqueta`, regras Magalu). (Lição de 14/12.)
- Mostrar dado pessoal do cliente.
- Pedido sumir da tela antes de sair do estoque.

## Restrições

- D1 grátis: 100 mil gravações e 5 milhões de leituras por dia. A tela lê o mesmo que a sub-aba Marketplaces
  (`despacho_aberto` + `despacho_historico` 7 dias + `rastreio`), sem varrer tabelas grandes. Em Modo TV a
  paginação é no navegador (sem nova chamada a cada página).
- Produto open source (`alvesblucas/vtex-painel`): nada da Bisturi no código; nomes de marketplace vêm da config.
- Permissão: aba `pedidos` (`exigirAba`).

## Abordagens consideradas

1. **Sub-aba nova em Pedidos sobre os dados e regras do despacho que já existem, mais NF e transportadora
   gravadas no histórico** — escolhida. Endpoint próprio fino (`/api/pedidos/expedicao`) que reaproveita as
   consultas e as funções de `despacho-regras.mjs` (situação, coleta, etiqueta); só muda a janela e o filtro de
   visibilidade (ver Dados). Uma regra só para Marketplaces e Expedição.
2. Página separada `/tv` com endpoint próprio — facilitaria o login da TV no futuro, mas duplica regras e o
   login ainda não foi decidido. Pode virar isso depois, reaproveitando a mesma view.
3. Reformar a sub-aba Marketplaces — perde a visão que o e-commerce já usa (alertas, histórico de prazo).

## Como funciona

### Dados

- **NF e transportadora no faturamento.** O coletor de despacho já abre o detalhe de cada pedido faturado para o
  histórico. Passa a gravar também `nf` (número da nota de saída: `packageAttachment.packages[].invoiceNumber` do
  pacote de saída, ignorando notas de entrada/devolução; vários pacotes → números separados por vírgula) e
  `transportadora` (`courier` do pacote ou, sem ele, `shippingData.logisticsInfo[].deliveryCompany`).
  Migração **0015**: `ALTER TABLE despacho_historico ADD COLUMN nf TEXT; ADD COLUMN transportadora TEXT;`.
  O coletor só relê os faturados desde a última rodada boa (−2 h, no máximo 3 dias), então as linhas já gravadas
  não se preenchem sozinhas: cada rodada também abre na OMS até **100** pedidos do histórico dos últimos 7 dias
  com `nf IS NULL` (mais recentes primeiro) e grava só `nf`/`transportadora` deles (UPDATE). Em 2–3 rodadas a
  janela da tela fica completa; depois, quase sempre zero. Erro ao abrir um pedido só pula esse pedido.
- **API.** `/api/pedidos/despacho` passa a devolver em cada faturado `nf`, `transportadora` (do histórico; se
  nulo, `rastreio.nf`/`rastreio.transportadora`) e `coletado_em` (já vem da consulta). Nada muda para a sub-aba
  Marketplaces: o filtro `visivel` dela continua igual.
- **Endpoint próprio `/api/pedidos/expedicao`** (mesma permissão), reaproveitando as funções de
  `despacho-regras.mjs` e as consultas de `consultas.js`, mas **sem o filtro `visivel`** — *decisão do construtor,
  pela anti-meta "não sumir antes de sair"*: a regra de `faturadoVisivel` da aba Marketplaces esconde o faturado
  depois do fim do dia do prazo, o que tiraria da TV um pedido ainda parado no estoque e também esconderia de
  "Despachados hoje" um pedido de prazo ontem coletado hoje.
  - Janela do histórico: **15 dias** (não 7). Medido em 15/12: ~860 faturados em 8 dias → ~1.600 linhas por
    leitura em 15 dias, uso pequeno de D1 com recarga a cada 5 min só com a tela aberta.
  - Faturado que ainda não saiu fica na tela (vermelho depois do prazo) até sair ou até 15 dias. Medido 08–15/12:
    só 1 de 858 faturados não tinha linha em `rastreio`; todos os canais têm sinal de saída (Intelipost, Amazon,
    Raia, Magalu, Bisturi Express).
- **Despachados hoje** = faturados cujo `coletado_em` (ou Magalu `na_agencia_em`) é de hoje (dia local),
  qualquer que seja o prazo. Bisturi Express: `coletado_em` já é gravado com a hora do evento DESPACHADO da API
  (`aplicarApi`), então "Saiu às HH:MM" vem dele.
- **Bisturi Express sem hora de saída** (só VTEX, `be_em_entrega` sem `coletado_em`): *decisão do construtor* —
  fora da tela (já está com a rota pela regra da VTEX; aparece na aba Rastreio). `be_sem_baixa` e `be_atrasado`
  são pós-despacho: fora desta tela.

### Etapa e status de cada linha (mapeando a situação que o painel já calcula)

| Situação do painel | Etapa (quadro) | Status na tela |
|---|---|---|
| abertos: `atrasado`, `hoje`, `amanha`, `no_prazo`, `sem_regra` | A faturar | A faturar |
| `faturado`, `faturado_atrasado`, `nao_coletado` | Aguardando coleta | Aguardando coleta |
| Magalu `levar_agencia`, `levar_agencia_hoje`, `nao_entregue_agencia`, `magalu_sem_dado` | Aguardando coleta | Levar à agência |
| Amazon com rastreio `PENDING_DROP_OFF` | Aguardando coleta | Levar à postagem |
| faturado com `prazo` nulo (como no modelo v3) | Aguardando coleta | Sem despacho (alerta), prazo "—", fica até sair |
| `be_aguardando_saida` | Aguardando coleta | Aguardando saída |
| qualquer faturado com `coletado_em`/`na_agencia_em` de hoje | Despachados hoje | Despachado |
| saiu em outro dia; `be_em_entrega` sem hora; `be_sem_baixa`; `be_atrasado`; `be_entregue` | fora da tela | — |
| `devolvido` | fora da tela | — |

"Pendentes" = A faturar + Aguardando coleta. Devolução parcial mantém a marca "devolução parcial" como na aba
Marketplaces.

### Colunas

- **Pedido**: código do pedido (como na aba Marketplaces).
- **NF**: número da nota; "—" se não faturado.
- **Canal**: nome do marketplace da config.
- **Transp.**: transportadora (apelidos curtos da config, ex.: ECTBR → Correios); "—" se não faturado.
- **Status**: tabela acima, como etiqueta discreta; "Sem despacho" em vermelho.
- **Etiqueta** (só Amazon): `textoEtiqueta` que já existe ("Etiqueta liberada" verde / "hoje às 16h" /
  "amanhã às 16h" / dd/mm); para faturados com rastreio `SEM_PACOTE` → "sem etiqueta" e `LABEL_CANCELLED` →
  "cancelada", em vermelho. Demais canais: vazio.
- **Desde**: a faturar → "Entrou hoje HH:MM" / "Entrou dd/mm HH:MM" (compra); aguardando →
  "Faturado dd/mm" (ou "hoje HH:MM"); despachado → "Saiu às HH:MM".
- **Prazo de envio**: a faturar → prazo de despacho; aguardando → mesmo prazo (data de envio do marketplace ou
  regra do painel; Magalu "Hoje até 14h"); texto "Vencido dd/mm" / "Hoje" / "Amanhã" / dd/mm. Despachado → "—".

### Alerta ("só com alerta")

Linha com prazo vencido, "Sem despacho", etiqueta sem/cancelada, `nao_coletado`, `nao_entregue_agencia`,
`magalu_sem_dado`, ou chegou atrasado à VTEX.

### Modo TV

Botão na barra da sub-aba. Entra em tela cheia (Fullscreen API; sem ela, só esconde menu e barra de filtros),
aumenta a letra, esconde busca/chips e mostra o filtro atual no título. Pagina de 15 em 15 a cada 15 s, volta à
página 1 ao final, mostra "página X de Y". Sai com Esc ou clique no botão "Sair". O estado (filtros, modo TV)
fica na URL (`#pedidos/expedicao?...`) para a TV abrir direto nele.

## Partes decididas pelo usuário

- Tela só até despachado/coletado; pode ficar num PC manuseável, com filtro por marketplace (14/12).
- Colunas e status sem bolinhas; só o prazo tem cor; coluna NF e busca por NF (14/12).
- Regra de cor = prazo que o painel já tem (vencido vermelho, hoje amarelo, senão neutro) (14/12).
- Etiqueta da Amazon pela regra existente (16h da véspera) (14/12).
- Primeira versão só marketplaces; site depois; login da TV depois da Gabriela (15/12).

## Deixado para quem constrói

- Nome exato do arquivo da view e do CSS; reaproveitar `comum.js`/`ui.js`.
- Intervalo de recarga (proposto 5 min) e tamanho da página (proposto 15) como constantes.
- Testes: mapeamento situação → etapa/status, extração de NF/transportadora do pedido da OMS, despachados hoje
  pelo dia local, ordem das linhas.
