# Rastreio da Bisturi Express (entrega própria) no painel

Data: 14/12/2026 · Status: aprovado pelo usuário (14/12)

## Por quê
O painel vai para uma **TV no estoque**: a equipe precisa ver, num lugar só, o que falta faturar, despachar, ser
coletado e entregue, com os prazos, para **nenhum pedido ser perdido ou esquecido** (palavras do usuário, 14/12).

O rastreio já cobre Intelipost, Raia, Amazon e Magalu. Falta a **Bisturi Express**, a entrega própria da loja (BE NIT,
BE SG, BE RJ/Plus), que atende pedidos do site e de marketplaces (Venâncio, ProFarma, Pague Menos…). Hoje o coletor do
rastreio marca esses pedidos como "ignorados" (`tipoFrete === 'propria'`) e nunca mais olha para eles:
- somem da aba Rastreio;
- na aba Marketplaces aparecem como "Aguardando coleta", que não se aplica à entrega própria.

## Como a entrega própria funciona hoje (confirmado com o usuário e na VTEX, 14/12, só leitura)
- **No faturamento** a NF chega à VTEX com `courier` ("BISTURI EXPRESS NIT/SG/RJ"), `trackingNumber` (ex.: 69343894),
  `trackingUrl` (`http://rastreamento.bisturi.com.br/#/tracking/<nº>`) e a previsão
  (`logisticsInfo[].shippingEstimateDate`).
- **Baixa de entregue:** o motoboy volta das entregas, confere com uma pessoa da expedição e essa pessoa **fecha o
  carregamento no Winthor**. A integração leva o "entregue" à VTEX num **lote diário por volta das 20h** (horário de
  Brasília; `courierStatus.data[0].createDate` entre 20:01 e 20:07), às vezes 1–2 dias depois.
- `packageAttachment.packages[].courierStatus` = `{ finished: true, status: 'ok', deliveredDate, data: [1 evento] }`.
  **Só existe esse evento final**: não há "saiu para entrega" nem etapas.
- **`deliveredDate` é a previsão copiada**: em 118 de 118 pedidos BE faturados de 08 a 11/12, `deliveredDate ==
  shippingEstimateDate`. O dia real da entrega não está na VTEX.
- A baixa **não é automática por data**: dos 172 BE daquele período, ~20 com previsão já vencida (10–12/12) seguiam sem
  aviso. "Sem baixa depois da previsão" = **carregamento não fechado** (motoboy não voltou, baixa esquecida ou
  problema na entrega). Isso é o que a TV precisa mostrar.
- Previsões vistas: BE NIT `0bd` (previsão = hora da compra), Plus/RJ `1bd`–`2bd` às 19:00Z, outras às 02:59Z.
- **Retirada na loja também vem com `courier` "BISTURI EXPRESS SG"**: o nome na NF não serve para separar. Vale a
  escolha do cliente: `selectedDeliveryChannel === 'delivery'` e `selectedSla` contendo "Bisturi Express".
- Volume: ~43 pedidos BE com entrega por dia útil (172 em 4 dias).
- **Medição de 25/11 a 02/12 (881 BE com entrega, só leitura, 14/12):**
  - o lote roda **de segunda a sábado** (domingo nunca) e **às vezes pula dias** (03 e 04/12 sem lote; 05/12 trouxe 142);
  - a baixa chegou no mesmo dia da referência em 40%, 1 dia depois em 36%, 2 dias em 8%, 3 dias em 11%
    (boa parte por lote que não rodou), 5+ dias em 1%;
  - **41 (4,7%) nunca receberam baixa**, 12 a 19 dias depois: carregamentos não fechados de verdade.

## Metas
- Pedido faturado com entrega Bisturi Express (todos os canais) ganha linha na tabela `rastreio`, com
  `fonte = 'bisturi_express'`.
- **Situações** (na aba Rastreio e no detalhe do pedido):

  | Situação | Quando | Pílula |
  |---|---|---|
  | **Em entrega** | faturado, sem baixa | neutra |
  | **Sem baixa** | o dia da previsão passou **e** a releitura noturna daquele dia já rodou sem trazer a baixa | aviso (amarelo) |
  | **Atrasado** | também a releitura noturna do **dia útil seguinte** rodou sem baixa | erro (vermelho) |
  | **Entregue** | a baixa chegou. Mostra "baixa em dd/mm", com o dia em que o painel viu a baixa (não a hora) | ok |
  | **Cancelado** | pedido cancelado depois de faturado | neutra |

- Aba **Rastreio**: BE entra nos cartões que já existem ("Em trânsito" conta Em entrega e Sem baixa; "Atrasados";
  "Entregues hoje" = baixas vistas hoje), na lista (Transportadora = "Bisturi Express NIT/SG/RJ", link do rastreio
  próprio) e ganha a opção de filtro **"Bisturi Express"**.
- Aba **Marketplaces**: o faturado BE (VNC, PRF, PGM…) deixa de mostrar "Aguardando coleta" e passa a mostrar a
  situação BE ("Em entrega", "Sem baixa", "Atrasado", "Entregue").
- **Só VTEX, só GET.** Nenhuma chamada ao servidor de Alcântara (`api.bisturi.com.br`), que cai com pouca carga
  (testado em 14/12).
- Etapa **própria** no job do despacho: se falhar, não derruba as outras.

## Não-metas
- Hora real da entrega (não existe na VTEX).
- Etapas intermediárias ("saiu para entrega").
- Retirada na loja (continua ignorada).
- Pedidos feitos direto no Winthor sem passar pela VTEX (projeto separado, futuro).
- Aviso por e-mail ou issue: tudo fica no painel.

## Antimetas
- Gravar dado pessoal (nome, endereço, documento, telefone). Do pedido da OMS só se leem os campos listados aqui.
- **Vermelho falso na TV**, por releitura que não rodou, lote da integração atrasado ou dado velho. Se a releitura
  noturna não rodou, a situação não avança.
- Misturar retirada na loja com entrega.
- Qualquer escrita na VTEX ou chamada à API de Alcântara.

## Abordagens (escolha do usuário: A)
- **A, escolhida: etapa própria no job do despacho** (`coletar-bisturi-express.mjs`), como Raia, Amazon e Magalu.
  Lista os faturados recentes, abre só os que precisa e relê as linhas abertas uma vez por noite. Uma falha fica
  isolada, o que é importante para uma TV que precisa ser confiável. Custo: algumas consultas a mais na OMS.
- **B: dentro do coletor do rastreio (Intelipost)**, gravando a linha em vez de ignorar, já que o pedido é aberto ali.
  Mais barato, mas a Bisturi Express cairia junto com a Intelipost (a etapa lança erro se a Intelipost falhar toda).
  Descartada.
- **C: API própria (`api.bisturi.com.br`)**. Caiu duas vezes em 14/12 com ~25 consultas seguidas. Descartada.

## Desenho

### Rodada `coletores/coletar-bisturi-express.mjs` + regras puras `coletores/bisturi-express-regras.mjs`
1. Sem `cfg.rastreio.bisturiExpress`, registra "Bisturi Express desligada" e retorna.
2. **Novos:** lista na OMS os faturados com NF dos últimos **10 dias** (`f_invoicedDate`, ou por criação como
   `listarFaturados`; à escolha do construtor), sem os `pedido_id` que já têm linha em `rastreio` (qualquer fonte).
   Abre o detalhe dos restantes, até um teto por rodada (como `abrirMax`), os mais novos primeiro.
   - É BE quando há pelo menos um `logisticsInfo` com `selectedDeliveryChannel === 'delivery'` e **todos** os de
     entrega têm `selectedSla` contendo "bisturi express" (sem diferenciar maiúsculas). Itens de retirada no mesmo
     pedido não impedem (decisão minha: senão ninguém acompanharia esse pedido). Pedido com transportadora fica com a
     Intelipost, como hoje (`tipoFrete`).
   - Pedido aberto que **não** é BE não pode ser reaberto toda rodada. **Escolha do construtor:** reaproveitar uma
     lista do que já foi visto (ex.: tabela/coluna própria) ou outro critério barato.
3. **Releitura noturna:** relê na OMS as linhas `fonte = 'bisturi_express'` não finalizadas, **uma vez por noite**,
   depois das **20:30** (horário local). Vale para a primeira rodada que acontecer depois das 20:30 do último dia
   (o cron noturno abaixo, ou a primeira do dia seguinte, se ele falhar). Fora disso, as abertas não são relidas.
   Teto por rodada (volume esperado: ~100–150 abertas).
4. **Linha gravada** (via `linhaCompleta`, mesmas colunas de hoje, **sem migração**):
   `pedido_id`, `numero_mkt` = `marketplaceOrderId` (ou null), `canal` = `canalDe(p, cfg)`, `nf`, `nf_emissao`,
   `transportadora` = `courier` (ex.: "BISTURI EXPRESS NIT", podendo exibir "Bisturi Express NIT"),
   `metodo` = `selectedSla`, `estado` = `'em_entrega' | 'entregue' | 'cancelado'`, `estado_rotulo`, `situacao` =
   `'transito' | 'entregue' | 'cancelado'`, `previsao` = maior `shippingEstimateDate` (`previsao_original` = a primeira
   vista), `entregue_em` = **`courierStatus.data[0].createDate`** (hora em que o lote lançou a baixa; o `deliveredDate` é a
   previsão copiada),
   `link` = `trackingUrl` (trocar `http://` por `https://`; o site responde nos dois), `historico` = `[]` ou só o
   evento de baixa `{em, estado:'entregue', mensagem:'Baixa no Winthor'}`, `ultimo_evento`/`ultimo_evento_em`,
   `encontrado` = 1, `consultado` = hora da última leitura na OMS, `atualizado`, `finalizado` = agora quando
   entregue/cancelado, `coletado_em` = null, `na_agencia_em` = null, `fonte` = 'bisturi_express'.
   - Baixa = `courierStatus.finished === true` ou `deliveredDate` preenchido (o construtor decide qual é mais seguro,
     de preferência os dois).
   - `status` da OMS `canceled` → `cancelado`.
5. Um `aplicar` só (upsert por `pedido_id`), mesma limpeza da Raia/Magalu (finalizadas há mais de 30 dias, abertas há
   mais de 60), `registrarColeta(d1, { fonte: 'bisturi_express', ... })` e log:
   `Bisturi Express: N faturados, N abertos, N novos BE, N relidos, N baixas, X s`.
6. Linha de outra fonte para o mesmo pedido: só sobrescreve `fonte = 'intelipost'` com `encontrado = 0` (regra da
   Magalu); qualquer outro caso pula e conta.

### Regra das situações: conta **noites com lote** (decisão minha após a revisão e a medição de 14/12)
Dia útil e feriado não servem: o lote roda de segunda a sábado e às vezes pula dias. O que importa é se **o lote da
integração rodou** e a baixa não veio.
- **Noite com lote** = a releitura noturna viu **pelo menos uma baixa BE com `courierStatus.data[0].createDate`
  naquela noite** (qualquer pedido). O coletor registra isso a cada releitura.
- **Dia de referência** = o mais tarde entre o dia local da previsão e o dia local do faturamento (BE NIT tem
  previsão = hora da compra; pedido faturado depois do dia da previsão não pode nascer atrasado).
- O coletor guarda por pedido **`noites_sem_baixa`** = quantas noites com lote, a partir da noite do dia de
  referência, já passaram sem a baixa dele. Só aumenta em releitura de noite com lote; noite sem lote, feriado,
  domingo ou releitura que falhou **não contam**.
  - `0` → **Em entrega**;
  - `1` → **Sem baixa** (amarelo). Na medição, 36% chegam aqui e se resolvem na noite seguinte;
  - `≥ 2` → **Atrasado** (vermelho).
- Como o coletor calcula, a rota só lê a coluna: sem feriados na Function, sem vermelho falso por lote que não rodou.
- A função genérica `atrasado()` (previsão < agora) **não vale** para BE.
- **Janela dos alertas (decisão do usuário, 14/12):** "Sem baixa" e "Atrasado" só aparecem para pedidos com dia de
  referência nos **últimos 15 dias**. Mais velhos que isso continuam na tabela (até a limpeza de 60 dias) com a
  situação "Em entrega", mas não entram nos cartões nem na lista de alertas, para a TV não começar cheia de
  carregamentos antigos (~5% nunca recebem baixa).
- **Migração permitida** (decisão minha, revendo o "sem migração"): coluna `rastreio.noites_sem_baixa INTEGER`, tabela
  de pedidos já vistos que não são BE (para não reabrir; nome a critério do construtor), e o registro da noite com
  lote (ex.: em `coletas`, fonte `bisturi_express_lote`).

### Agenda
- Mesmo job `painel-despacho.yml` (instância `bisturi-automacoes`), passo novo **depois da Magalu**.
- Cron extra diário **`45 23 * * *`** (20:45 de Brasília), rodando **só** a etapa da Bisturi Express (como o cron só
  da Magalu: `if` pelo `schedule`), para a releitura noturna sair mesmo fora do expediente e nos fins de semana.
- `agenda.bisturiExpress` (aviso de coleta atrasada no topo): "atrasada" se a última coleta boa tiver mais de 26 h
  (perder uma noite já aparece). Valor exato a critério do construtor.

### Tela
- `rastreio-regras.mjs`/`SITUACOES`: rótulos BE ("Em entrega", "Sem baixa", "Atrasado", "Entregue", "Cancelado");
  pílulas conforme a tabela das Metas.
- `rastreioResumo`: BE "Sem baixa" conta em "Em trânsito"; BE "Atrasado" conta em "Atrasados". Em "Entregues hoje",
  BE conta as **baixas do último lote** (desde a noite anterior), porque a baixa só chega às 20h (decisão minha).
- Lista: coluna "Último evento" de BE em entrega mostra "faturado dd/mm hh:mm". "Previsão" mostra o dia.
- Filtro novo: "Bisturi Express" (por `fonte`).
- Aba Marketplaces (`coletaDoFaturado`): `fonte = 'bisturi_express'` → situações `be_em_entrega`, `be_sem_baixa`,
  `be_atrasado`, `be_entregue` (nomes à escolha do construtor). Não contam em "Aguardando coleta", não usam a regra
  `nao_coletado`. Ficam visíveis pela regra de hoje (`faturadoVisivel`), e os de alerta (Sem baixa, Atrasado)
  continuam visíveis até a baixa.
- Gaveta (detalhe): transportadora, NF, previsão, link do rastreio e um aviso: "A hora da entrega não vem do
  Winthor. Baixa vista em dd/mm."

### Instância (`bisturi-automacoes`) — no escopo, PR separado com OK, como Magalu
- `painel-despacho.yml`: passo novo depois da Magalu; cron `45 23 * * *` só da Bisturi Express.
- `painel/config.json`: `rastreio.bisturiExpress`, `agenda.bisturiExpress`.

### Config e versão
- `config.mjs` valida `rastreio.bisturiExpress = {}` (ligado/desligado; espaço para tetos).
- Instância: liga `rastreio.bisturiExpress`; nada muda em `semIntelipost` (o coletor da Intelipost continua
  ignorando BE pelo `tipoFrete`).
- README: seção "Rastreio da Bisturi Express" (de onde vem, baixa no Winthor + lote das 20h, por que não há hora).
- Versão **v0.18.0**. Com migração (ver Regra das situações). Sem secrets novos (usa `VTEX_APP_KEY/TOKEN` que o job já tem).

## Conferência antes de ligar (só leitura)
- Rodar a rodada contra a VTEX real com D1 de teste ou modo "não grava": conferir que ~43 BE/dia aparecem, que
  retirada fica de fora e que os ~20 sem baixa de 10–12/12 (ex.: `1682701043006-01`) dão "Atrasado".
- Depois de ligar: na 1ª semana, conferir com a expedição 3–5 pedidos "Atrasado" (o carregamento estava mesmo aberto?).

## Fica para o construtor
- Como evitar reabrir pedidos não-BE (item 2).
- Tetos por rodada e orçamento de tempo.
- Nomes exatos das situações novas na aba Marketplaces.
- Testes: regras puras (identificação BE, situações com/sem releitura, dia útil, cancelado, retirada), rodada com
  dependências falsas (como os coletores existentes).

## Adendo 14/12 (tarde): API própria como complemento (escolha do usuário: A)
O usuário testou e a API de Alcântara voltou. Uma consulta (`GET https://api.bisturi.com.br/api/v1/order/tracking/69343776`)
respondeu em 0,6 s com:
- `orderWeb` = pedido da VTEX (`1683201043633-01`);
- `invoiceNumber`;
- `status[]` = `{status, date, hour, minute}`, do mais novo para o mais velho: `REALIZADO`, `FATURADO`, `DESPACHADO`
  (`date` com hora, ex. 14/12 08:46 local) e `ENTREGUE` (só o dia, `date` = meia-noite local, `hour` null);
- dados pessoais (`customerName`, `customerId`) que **nunca** são lidos para fora da resposta nem gravados.

O que a VTEX não tem: a **hora do despacho** (saída no carregamento) e o **entregue no mesmo dia** (a VTEX só recebe a
baixa no lote das ~20h).

**Desenho (A):** a VTEX continua como base, com tudo do desenho acima. A API entra como complemento, com limite
rígido para não derrubar o servidor (ele caiu com ~25 consultas seguidas e também serve a página de rastreio dos
clientes).

**Quais pedidos e com que limite**
- Só linhas BE abertas com dia de referência nos últimos 15 dias.
- No máximo **30 consultas por rodada**, **uma por vez**, com **2 s** entre elas e timeout de 10 s.
- Na primeira falha da rodada (timeout, erro de rede ou 5xx), **para de consultar** até a próxima rodada.
- Prioridade:
  1. os ainda sem despacho, com a consulta mais antiga primeiro;
  2. depois os despachados sem entregue.
- Cada pedido é consultado no máximo a cada 60 min.

**Como liga a resposta ao pedido**
- O código consultado é o `trackingNumber` da NF na VTEX, tirado do `link`.
- A resposta só vale se `orderWeb` = `pedido_id`. Senão é ignorada e contada.

**Como a resposta muda a linha**
- `DESPACHADO`:
  - `coletado_em` = a hora do despacho, `situacao` = `saiu` e estado `saiu`, com o rótulo "Saiu para entrega";
  - se a hora vier em `hour`/`minute`, usa o horário local; senão usa o próprio `date`.
- Só `FATURADO`/`REALIZADO`: estado `aguardando_saida`, rótulo "Aguardando saída", e `situacao` segue `transito`.
- `ENTREGUE`:
  - `situacao` = `entregue`;
  - `entregue_em` = o meio-dia local do dia informado. A API não dá a hora, e o meio-dia evita que a conversão de fuso
    jogue a data para o dia errado.
  - `finalizado` = agora.
  - Se depois vier a baixa da VTEX, prevalece o `createDate` dela só para `entregue_em`.
- Status desconhecido: vai ao histórico com o texto original e é contado no log.
- O histórico ganha os eventos da API, com as mensagens:
  - "Pedido realizado"
  - "Faturado"
  - "Saiu para entrega"
  - "Entregue (Bisturi Express)"

**Situações e regra das noites**
- As situações da TV ganham **Aguardando saída** e **Saiu para entrega**.
- "Sem baixa" e "Atrasado" continuam pela regra das noites com lote e mandam sobre essas duas.
- O "entregue" da API encerra o pedido antes do lote.

**API fora do ar ou desligada:** tudo funciona só pela VTEX, como no desenho original, com a situação "Em entrega".

**Config:** `rastreio.bisturiExpress.api = { base, porRodada, intervaloMs }` (opcional). Sem ela, a API fica desligada.
