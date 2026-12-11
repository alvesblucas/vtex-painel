# Rastreio da Magalu (agência + coleta) no painel

Data: 11/12/2026 · Status: aguardando aprovação do usuário (revisão do construtor feita)

## Por quê
Na sub-aba Pedidos › Marketplaces, o pedido faturado mostra **Coletado / Não coletado** a partir do rastreio da
Intelipost (v0.14.0), da Raia (v0.15.1) e da Amazon (v0.16.0). A **Magalu (afiliado `MGZ`, pedidos `MGZ-<n>`)**
ainda fica de fora: aparece como "Aguardando coleta" só pela regra de prazo. São cerca de 4 pedidos por dia.

A dor, nas palavras do usuário: às vezes a Magalu não coleta, ninguém percebe e a loja perde reputação. Em 11/12 o
usuário explicou como funciona de fato: **a Bisturi leva os pacotes até a agência Magalu até as 14h**, e a
transportadora da Magalu retira na agência. Então são duas etapas, e cada uma tem um responsável diferente:
1. **Bisturi → agência** (obrigação nossa, até as 14h do dia do prazo);
2. **agência → transportadora da Magalu** (obrigação da Magalu; serve para cobrar a Magalu).

## Metas
- Pedido MGZ faturado ganha linha na tabela `rastreio` (fonte `'magalu'`), como os da Intelipost, Raia e Amazon:
  - aba Rastreio: MGZ entra nos cartões e na lista, com link público da Magalog e "Problema na entrega" como alerta;
  - aba Marketplaces, para MGZ faturado:
    - **"Levar à agência"** enquanto a agência não recebeu, com **aviso (amarelo) a partir das 13h** do dia do prazo;
    - **"Não entregue na agência"** (vermelho) depois das 14h do dia do prazo, se a agência ainda não recebeu;
    - **"Na agência"** quando a agência recebeu e a transportadora ainda não retirou;
    - **"Coletado"** quando a transportadora retirou;
    - **"Não coletado"** (vermelho) se, no dia seguinte ao prazo, o pacote está na agência e não foi retirado.
- A coleta roda no job `painel-despacho.yml` (de 30 em 30 min no expediente) como **passo próprio**: se falhar, não
  derruba os outros passos.
- Se o acesso à Magalu cair, o painel avisa em vermelho ("Magalu desconectada"), para alguém pedir nova autorização.

## Não-metas
- Webhook da Magalu (tempo real) — ver Abordagens.
- Aviso por e-mail ou issue: tudo fica só no painel.
- Qualquer escrita na API da Magalu. Só GET (o único POST é a renovação do token no ID Magalu).
- Mudar o prazo de despacho da Magalu (segue `diasUteis 1`, `horaLimite 14:00`, `horaLimiteEmpurra false`).

## Antimetas
- Gravar dado pessoal: `customer`, `shipping.recipient`, `shipping.drop_details`, endereços, documentos, nomes.
- Ligar entrega ao pedido errado.
- Credencial (client secret, refresh token, access token) aparecer em log, erro, resposta de API do painel ou navegador.
- Perder o acesso à Magalu por descuido nosso (ver "Credencial que gira").
- Alerta falso de "Não entregue na agência" por falta de dado (coletor parado não pode virar alerta).

## Fonte: API Magalu (testada em 11/12, só leitura)
- Autorização: OAuth2 do ID Magalu feito em 11/12 pela responsável legal da loja (tenant `organization`). Client
  "Painel Bisturi - Rastreio", escopos `open:order-order-seller:read open:order-delivery-seller:read`. Client id e
  secret em `Documents/Bisturi/magalu-idm/client.txt`; tokens em `tokens.json` (nunca impressos).
- Token: `POST https://id.magalu.com/oauth/token` (form-urlencoded, `grant_type=refresh_token`, `client_id`,
  `client_secret`, `refresh_token`). Devolve `access_token` (2 h) e **um refresh_token novo; o anterior deixa de
  valer** (testado: reusar o antigo dá 400 `invalid_grant`, e o novo continua valendo). Validade máxima do refresh
  não informada.
- Base `https://api.magalu.com`, header `Authorization: Bearer <access>`. Limite 850 req/min.
- **Lista:** `GET /seller/v1/deliveries?_limit=50&_offset=N` → `{ meta: { page: {limit, offset, count, max_limit 50},
  links: {next, self} }, results: [...] }`. Filtros por status/data a confirmar no construtor (ver abaixo).
- **Entrega** (`results[]` ou `GET /seller/v1/deliveries/{id}`), campos usados: `id` (uuid), `code`
  (`LU-<order.code>-<n>`), `status` (new, approved, invoiced, shipped, delivered, cancelled, frozen),
  `order.code`, `purchased_at`, `approved_at`, `invoiced_at`, `shipped_at`, `delivered_at`,
  `invoices[].key` (chave da NF; número = posições 26–34), `shipping.handling_time.limit_date`,
  `shipping.deadline.limit_date`, `shipping.provider.{id, description}` (todos "magalog" / "Magalu Entregas",
  `extras.shipping_type` "Agência Magalu"), `shipping.logistic_network.description`, `tracking_url`.
- **Histórico:** `GET /seller/v1/deliveries/{id}/histories` → `results[]` com **só `description` e `created_at`**
  (sem código). Sequência real de 11/12 (horário de Brasília):
  - 16:30 (dia anterior) "Pagamento Aprovado"
  - 09:52 "Nota fiscal emitida"
  - 09:57 "Foi realizada a emissão da etiqueta de postagem disponibilizar ao transportador"
  - 10:10 **"Pedido Recebido em Loja"** e "Pedido na loja pronto para coleta do transportador" (= `shipped_at`)
  - 14:11 **"O seu produto já foi coletado na loja parceira!"**
  - 14:13 "Seu produto já esta com a transportadora responsável pela entrega : )"
- Conclusões: `shipped_at` **não** é a coleta; é a agência recebendo (confirmado com o usuário: a Bisturi leva até
  14h e a Magalu retirou às 14h11). Os textos dos eventos depois da coleta (saiu para entrega, entregue, problemas)
  **ainda não foram vistos** — o mapeamento abaixo é hipótese e precisa ser conferido na primeira semana.

## Abordagens (escolha do usuário: A)
- **A, escolhida: coletor no job do despacho**, igual à Raia e à Amazon: lista as entregas recentes e lê o histórico
  das que estão em aberto. Volume pequeno, sem aperto de limite. Atraso de até 30 min no dado.
- **B: webhook da Magalu** (tempo real). Exige abrir uma rota pública no painel (hoje todo atrás do Cloudflare
  Access), validar quem chama, e ainda precisaria do coletor para avisos perdidos. Descartada.
- **C: igual à A sem coluna nova**, guardando "na agência" só no `estado`. Mistura regra específica da Magalu na
  lógica geral do despacho. Descartada.

## Desenho

### Banco — migração `0012_rastreio_magalu.sql`
- `ALTER TABLE rastreio ADD COLUMN na_agencia_em TEXT;` — quando a agência recebeu o pacote (genérica: "entregue no
  ponto de postagem"; só a Magalu preenche por enquanto).
- `CREATE TABLE credenciais (nome TEXT PRIMARY KEY, valor TEXT NOT NULL, atualizado TEXT NOT NULL);` — guarda o
  refresh token da Magalu (`nome = 'magalu_refresh'`). **Nenhuma rota do painel lê essa tabela** (conferir com grep
  no PR e deixar um comentário na migração).

### Credencial que gira
- Secrets fixos `MAGALU_CLIENT_ID` e `MAGALU_CLIENT_SECRET` no `bisturi-automacoes`.
- Refresh token em `credenciais`. A cada rodada:
  1. lê `magalu_refresh` do D1;
  2. renova no ID Magalu;
  3. **grava o refresh novo no D1 imediatamente**, antes de qualquer outra chamada (com retentativa; se a gravação
     falhar depois de renovar, o erro diz claramente que pode ser preciso autorizar de novo);
  4. usa o access token só nesta rodada (não é guardado).
- O job já tem `concurrency: group: painel-despacho`, então duas rodadas não renovam ao mesmo tempo. Rodar o coletor
  à mão fora do job é proibido enquanto ele estiver ligado (README).
- Renovação com `invalid_grant` (ou 401 depois de renovar): a coleta registra a falha com o erro
  **"Magalu desconectada: a responsável legal precisa autorizar de novo (ver README)"**. O aviso vermelho que já existe
  ("Última coleta de magalu falhou…") mostra isso no topo do painel. Nenhum alerta de agência/coleta é calculado a
  partir de dado velho (ver Regras).
- Carga inicial (operação, com OK): o refresh atual de `tokens.json` vai para o D1 por arquivo SQL temporário (valor
  nunca impresso); depois `tokens.json` é renomeado para `tokens-NAO-USAR.json` (usar localmente quebraria o do D1).
- README: como autorizar de novo (`autorizar.mjs`, Chrome anônimo, responsável legal escolhe a loja, carregar no D1).

### Cliente `coletores/magalu.mjs` (`criarMagalu({clientId, clientSecret, lerRefresh, gravarRefresh, fetch, esperar})`)
- `entrar()` faz os passos 1–3 acima e guarda o access token em memória.
- Só GET na API, timeout 10 s; 429/5xx/timeout/rede: até 3 tentativas (no 429 respeita `Retry-After`).
- `entregas({ desdeIso, prazoMs })` pagina a lista (50 por página, segue `meta.links.next`); orçamento esgotado →
  devolve parcial marcado como incompleto (como Raia/Amazon).
- `historico(id)` lê `/histories`.
- Mensagens de erro sem query, tokens ou segredos (usar `limparErro` com os segredos).

### Rodada `coletores/coletar-magalu.mjs` + regras puras `coletores/magalu-regras.mjs`
1. Sem `cfg.rastreio.magalu`, registra "Magalu desligada" e retorna.
2. **Lista:** entregas compradas nos últimos **20 dias** (filtro da API se existir; senão pagina por ordem e para
   quando `purchased_at` fica mais velho que 20 dias — confirmar a ordem). Orçamento 60 s.
3. **Ligação Magalu → painel:** `pedido_id` do despacho = `cfg.rastreio.magalu.prefixo` (`MGZ`) + `-` +
   `order.code`, que precisa existir **exatamente uma vez** em `despacho_historico` (aceitar sufixo `-01`/`-02` como
   na Raia; conferir o formato real no D1 antes de codar). Sem ligação: conta em "sem ligação" e pula.
   Várias entregas no mesmo pedido (`-1`, `-2`): a linha do pedido usa a menos avançada (mesma `ORDEM`), e
   `na_agencia_em`/`coletado_em` só valem quando **todas** as entregas chegaram lá (o maior horário).
4. **Histórico** só para entregas ligadas e **não finalizadas** na linha anterior (entregue/cancelado não são
   relidos). Teto 60 por rodada; prioridade: prazo de hoje ou antes sem `coletado_em`, depois novas, depois o resto.
5. **Eventos → estado** (`magalu-regras.mjs`, texto normalizado sem acento e minúsculo, por "contém"):
   - "recebido em loja" ou "pronto para coleta do transportador" → `na_agencia` (situação `aguardando`) e
     `na_agencia_em` = `created_at` do primeiro desses eventos;
   - "coletado na loja parceira" → `coletado` (situação `transito`) e `coletado_em` = `created_at` dele;
   - "com a transportadora" → `transito`;
   - **hipóteses, conferir:** "saiu para entrega" → `saiu`; "entregue"/status `delivered` → `entregue`
     (`entregue_em` = `delivered_at`); "devolv", "extravi", "avaria", "recusad", "ausente", "nao foi possivel" →
     `problema`;
   - status `cancelled` → `cancelado`; `frozen` → `problema`;
   - sem nenhum desses: `aguardando`, estado `faturado`/`etiqueta` conforme o último evento.
   - Fallback: `shipped_at` preenchido e nenhum evento de agência → usa `shipped_at` como `na_agencia_em`.
   - Evento que não casa com nada: vai ao histórico com o texto original e é listado no log
     (`Magalu: eventos sem regra: "…"`), só o texto, para ajustar o mapeamento depois.
   - Problema visto depois da coleta mantém `coletado_em` (como na Amazon).
6. **Linha gravada** (via `linhaCompleta` + `na_agencia_em`):
   `pedido_id`, `numero_mkt` = `code` da entrega, `canal` = do despacho, `nf` = número da NF (da chave),
   `nf_emissao` = `invoiced_at` (ou `despacho_historico.faturado`), `transportadora` = "Magalu Entregas",
   `metodo` = `shipping_type` + rede (ex.: "Agência Magalu · Malha direta"), `estado`, `estado_rotulo`
   (rótulo em português), `situacao`, `ultimo_evento`/`ultimo_evento_em` = último evento, `previsao` =
   `shipping.deadline.limit_date` (fim do dia local), `previsao_original` = primeira vista, `entregue_em`,
   `link` = `tracking_url` (página pública da Magalog), `comprovante` = null, `historico` = eventos (20 mais
   recentes, `{em, estado, mensagem}`), `encontrado` = 1, `consultado`/`atualizado` = agora, `finalizado` = agora
   se entregue/cancelado (mantém o anterior), `coletado_em`, `na_agencia_em`, `fonte` = 'magalu'.
7. Um `aplicar` só (upsert por `pedido_id`), limpeza própria igual à da Raia (finalizadas há mais de 30 dias, abertas
   há mais de 60), `registrarColeta(d1, { fonte: 'magalu', ... })` e log:
   `Magalu: N entregas, N ligadas, N históricos, N gravados, N sem ligação, X s`.
8. Linha existente de outra fonte para o mesmo `pedido_id` (ex.: Intelipost com `encontrado = 0`): a Magalu
   sobrescreve se `fonte = 'intelipost'` e `encontrado = 0`; qualquer outro caso, pula e conta.

### Regras do despacho (`despacho-regras.mjs`, `coletaDoFaturado`)
Vale quando a linha do rastreio é `fonte = 'magalu'`. A consulta `despachoFaturadosRecentes` passa a trazer
`r.fonte` e `r.na_agencia_em`, e a rota recebe também a última coleta `magalu` (tabela `coletas`).

**Dado velho (decisão minha, após a revisão):** "fresco" = a última coleta `magalu` boa é de no máximo 2 h atrás
**contando só o expediente** (fora do expediente, vale a última rodada do expediente anterior; reaproveitar a lógica de
`dentroDoExpediente`/`agenda`). Com dado fresco, as regras abaixo valem inteiras. Com dado velho, as linhas MGZ com
fonte `magalu` mostram o último estado conhecido, mas as situações de alerta (`levar_agencia_hoje`,
`nao_entregue_agencia`, `nao_coletado`) viram `magalu_sem_dado` ("Sem dado da Magalu", pílula neutra); o aviso
vermelho de coleta falhou/atrasada no topo explica o motivo. Nunca cai na regra genérica (que culparia a Magalu por um
pacote que talvez nem foi à agência).

Com `prazo` = `despacho_historico.prazo` (14:00 do dia do prazo) e `aviso` = `prazo − 60 min` (13:00; constante no
código, `AVISO_AGENCIA_MIN = 60` — a rota do Pages não lê a config do coletor):
**Alvo da agência (decisão do usuário, 11/12):** normalmente é o `prazo`. Se o pedido foi faturado **depois** do
`prazo`, o alvo passa a ser o **próximo dia útil às 14:00** depois do faturamento (o atraso já aparece como
"Faturado com atraso"; não ganha vermelho de agência na hora). Mesmas regras de dia útil do despacho
(`despacho-regras.mjs`). `aviso` = alvo − 60 min. Nas regras abaixo, "prazo" = alvo.

**Janela da retirada (decisão do usuário, 11/12):** a Magalu retira uma vez por dia, por volta das 14h. Se o pacote
chegou à agência **até as 14:00** de um dia útil, a Magalu tem até o fim desse dia; se chegou **depois das 14:00**
(ou em dia não útil), tem até o fim do **próximo dia útil**. Só depois disso vira `nao_coletado`.

- `coletado_em` ou situação `transito`/`saiu`/`entregue` → `coletado` (como hoje);
- sem `na_agencia_em`:
  - agora < aviso → `levar_agencia` ("Levar à agência", pílula neutra/ok);
  - aviso ≤ agora < prazo → `levar_agencia_hoje` ("Levar à agência até 14h", pílula **aviso**);
  - agora ≥ prazo → `nao_entregue_agencia` ("Não entregue na agência", pílula **erro**), fica visível até chegar;
- com `na_agencia_em` e sem coleta:
  - dentro da janela da retirada (acima) → `na_agencia` ("Na agência", ok);
  - depois dela → `nao_coletado` ("Não coletado", erro).
- `cancelado` → comportamento de hoje.

### Tela (`public/js/views/pedidos.js` e `functions/api/pedidos/despacho.js`)
- `ROTULO_SITUACAO`/`PILULA` com as 5 situações novas (incluindo `magalu_sem_dado`); `FATURADO` e `AGUARDA_COLETA` incluem todas (ainda
  aguardam coleta, então contam no cartão Faturados).
- Ordem dos faturados: `nao_entregue_agencia`, `nao_coletado`, `levar_agencia_hoje`, depois os outros.
- Contagem: campo novo `nao_entregue_agencia`; o número da sub-aba Marketplaces soma também
  `nao_entregue_agencia` e `levar_agencia_hoje`. Cartão novo "Não entregue na agência" só aparece com valor > 0.
- Coluna Status: `na_agencia` mostra "Na agência dd/mm hh:mm" (como "Coletado dd/mm hh:mm").
- Aba Rastreio: sem mudança obrigatória (MGZ entra pela tabela).

### Ajustes no que já existe
- `config.mjs`: valida `rastreio.magalu = { prefixo: string }`.
- Instância: `MGZ` entra em `rastreio.semIntelipost` (hoje a Intelipost consulta MGZ à toa).
- `agenda.magalu = { horasMax: 2, expediente igual ao do despacho }` para o aviso de atraso. Chega ao Pages como
  `AGENDA_JSON`, montado pelo `painel-deploy.yml` a partir de `painel/config.json`: o merge do PR da instância
  dispara o deploy; conferir depois que o aviso aparece.
- **Manter o acesso vivo** (decisão minha): a validade do refresh é desconhecida e o job do despacho não roda à noite
  nem no domingo. O `painel-despacho.yml` ganha um cron extra diário (todo dia, 12:07 UTC) **só para o passo da
  Magalu**, que renova o token e grava a coleta (é barato). Na primeira semana, observar se alguma renovação falha.
- O job já usa `concurrency: painel-despacho` com `cancel-in-progress: false` (conferido): uma rodada nunca é
  cancelada no meio de um giro do token.

### Operação (cada passo com OK do usuário)
1. PR no `vtex-painel`, revisão, merge, tag `v0.17.0`, `PAINEL_VERSAO=v0.17.0`, deploy (migração 0012).
2. Secrets `MAGALU_CLIENT_ID` e `MAGALU_CLIENT_SECRET` no `bisturi-automacoes` (de `client.txt`, sem imprimir).
3. Carga do refresh token no D1 e renomear `tokens.json` (ver Credencial que gira).
4. PR da instância: `rastreio.magalu {prefixo "MGZ", avisoMin 60}`, `MGZ` em `semIntelipost`, `agenda.magalu`,
   passo "Coletar rastreio da Magalu" no `painel-despacho.yml` depois do da Amazon (mesmo `if`,
   `timeout-minutes: 3`, env com os 2 secrets + CF_*), README.
5. Rodada manual; conferir log e, no painel, 1 MGZ "Coletado" (os de 11/12) e 1 em "Levar à agência".
6. Primeira semana: olhar o log "eventos sem regra" e ajustar o mapeamento (PR pequeno).

## Decisões minhas (para conferir)
- Aviso às 13h = prazo do despacho − 60 min (constante no código); alerta às 14h = o próprio prazo do despacho.
- Dado da Magalu velho (mais de 2 h de expediente sem coleta boa): alertas de MGZ viram "Sem dado da Magalu", nunca a
  regra genérica; o aviso de coleta falhou/atrasada no topo explica.
- Cron diário extra só para a Magalu, para o token não vencer em fim de semana/feriado.
- (Do usuário) Faturado depois do prazo: alvo da agência = próximo dia útil 14:00. Pacote que chega à agência depois
  das 14:00: a Magalu tem até o fim do próximo dia útil para retirar.
- Refresh token no D1 (tabela `credenciais`), não em secret do GitHub (gira a cada uso).
- Coluna nova `na_agencia_em` (genérica) em vez de esconder no `estado`.
- NF gravada (número da chave), para a busca do atendimento.
- Janela de 20 dias de entregas; histórico só das abertas, teto 60.
- Versão 0.17.0 (migração nova).

## Para o construtor
- Conferir no D1 o formato real do `pedido_id` MGZ (`MGZ-<order.code>` com ou sem `-01`) antes de codar a ligação.
- Conferir quais filtros a lista aceita (`purchased_at`, `status`, ordenação) com GET real só leitura; registrar no
  plano. Sem filtro de data, paginar até passar de 20 dias.
- Os GETs de teste usam o token local **antes** da carga no D1; depois da carga, só o job usa a credencial.
- Testes no padrão do repositório (`node --test`), com respostas falsas montadas a partir do teste real de 11/12, sem
  PII. Cobrir: giro do refresh (gravar antes de usar), `invalid_grant` → erro "desconectada", as 6 situações do
  despacho nos horários de borda (12:59, 13:00, 13:59, 14:00, 23:59, dia seguinte), coletor parado → sem alerta,
  várias entregas por pedido, evento sem regra.
