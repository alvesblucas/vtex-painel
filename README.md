# vtex-painel

Painel de vendas e clientes para lojas VTEX. Roda em Cloudflare Pages + Functions + D1, sem build (HTML/CSS/JS puros) e com coletor em Node 22.

## O que é

- Visão geral, vendas e clientes (novos x recorrentes) a partir dos pedidos da VTEX
- Filtros por período, origem, categoria, marca, pagamento, UF, cidade e entrega
- Login pelo Cloudflare Access, permissões por pessoa e por aba
- Aviso quando a coleta de dados está atrasada
- Aba Pedidos: prazo de despacho dos pedidos de marketplace e histórico por marketplace
- Abas "estoque", "avaliações", "preços" e "saúde" já existem no menu (marcadas "em breve")

## Prints

Dados fictícios gerados por `scripts/semear-local.mjs`.

![Visão geral](docs/prints/visao-geral.png)

![Vendas](docs/prints/vendas.png)

![Usuários e permissões](docs/prints/usuarios.png)

## Arquitetura

```
 VTEX (OMS)                      Cloudflare
 ┌────────┐   coletor (Node)   ┌─────────────────────────────┐
 │ pedidos│ ─────────────────► │ D1 (SQLite)                 │
 └────────┘  cron / manual     │   pedidos, usuarios, perfis │
                               │          ▲                  │
 Navegador ── Access (login) ─►│ Pages ── Functions /api/*   │
 (public/ HTML+JS)             └─────────────────────────────┘
```

- `public/`: o painel (front-end estático)
- `functions/`: API (`/api/*`) e regras de permissão
- `coletores/`: lê pedidos da VTEX e grava no D1
- `migrations/`: esquema do banco e perfis padrão

## Requisitos

- Conta Cloudflare (Pages, D1 e Access/Zero Trust)
- Node 22.5 ou superior
- Loja VTEX com uma chave de API (appKey/appToken) que leia pedidos (OMS)

## Instalação

1. Clone e instale:
   ```bash
   git clone <url-do-repositorio> vtex-painel && cd vtex-painel
   npm ci
   ```
2. Crie o banco D1 e anote o `database_id`:
   ```bash
   npx wrangler d1 create painel
   ```
3. Crie o `wrangler.toml` a partir do exemplo e preencha o `database_id` e as variáveis (tabela abaixo):
   ```bash
   cp wrangler.exemplo.toml wrangler.toml
   ```
4. Crie o `config.json` a partir do exemplo (nome da loja, fuso, origens, afiliados, abas):
   ```bash
   cp config.exemplo.json config.json
   ```
5. Aplique as migrações no banco remoto:
   ```bash
   npx wrangler d1 migrations apply painel --remote
   ```
6. Crie um token de API da Cloudflare com permissão de editar o D1 e rode a primeira coleta (13 meses de histórico):
   ```bash
   export VTEX_CONTA=minhaloja VTEX_APP_KEY=... VTEX_APP_TOKEN=...
   export CF_ACCOUNT_ID=... CF_D1_ID=<database_id> CF_API_TOKEN=...
   node coletores/coletar-pedidos.mjs --config config.json --meses 13
   ```
   A carga para sozinha no limite de tempo (padrão 300 min) e continua de onde parou na próxima execução com `--meses`.
7. Publique o painel:
   ```bash
   npx wrangler pages project create minhaloja-painel --production-branch main
   npx wrangler pages deploy public --project-name minhaloja-painel
   ```
8. Proteja com Cloudflare Access: crie uma aplicação (Zero Trust > Access > Applications) para o domínio do Pages, copie o **Application Audience (AUD)** e o nome da equipe para `ACCESS_AUD` e `ACCESS_TEAM`, e publique de novo.
9. Agende a coleta diária (cron do seu servidor, GitHub Actions ou similar):
   ```bash
   node coletores/coletar-pedidos.mjs --config config.json --dias 15
   ```

### Variáveis das Functions (`wrangler.toml` > `[vars]`)

| Variável | Para quê |
|---|---|
| `SUPER_ADMIN` | e-mail do administrador principal (vê tudo, não depende de cadastro) |
| `ACCESS_TEAM` | nome da equipe no Cloudflare Access |
| `ACCESS_AUD` | AUD da aplicação no Access |
| `LOJA_NOME` | nome exibido no topo |
| `FUSO_HORAS` | fuso da loja em horas, ex.: `-3` |
| `AGENDA_JSON` | atraso máximo por fonte antes do aviso, ex.: `{"pedidos":{"horasMax":3}}` |
| `DOMINIO_PERMITIDO` | opcional: só aceita cadastrar e-mails desse domínio |
| `DEV_EMAIL` | só desenvolvimento local (ver abaixo); não use em produção |

### Variáveis do coletor (ambiente, nunca no Cloudflare)

| Variável | Para quê |
|---|---|
| `VTEX_CONTA` | nome da conta VTEX (`minhaloja`) |
| `VTEX_APP_KEY` / `VTEX_APP_TOKEN` | credenciais da VTEX; ficam só no ambiente do coletor |
| `CF_ACCOUNT_ID` | ID da conta Cloudflare |
| `CF_D1_ID` | `database_id` do D1 |
| `CF_API_TOKEN` | token com permissão de editar o D1 |

Opções do coletor:

| Opção | Para quê |
|---|---|
| `--config <arquivo>` | obrigatória |
| `--dias N` | janela dos últimos N dias, sempre relida (padrão 15) |
| `--meses N` | também carrega o histórico: os N meses anteriores ao atual e os dias do mês corrente antes da janela |
| `--limite-minutos N` | tempo máximo da execução (padrão 300); a carga para entre dois dias ao passar dele |

Como a coleta anda:

- A janela roda primeiro e a carga usa o tempo que sobrar. Uma falha numa não impede a outra.
- Cada dia da carga gravado sem erro fica marcado (`carga:AAAA-MM-DD` na tabela `coletas`); um mês interrompido retoma do próximo dia que falta. O mês inteiro sem erro vira `carga:AAAA-MM` e não é refeito.
- `coletas` guarda a última tentativa (`quando`, `ok`, `erro`) e a última coleta boa (`ultimo_ok`, migração `0003`). Uma falha não apaga o "dados até": o topo avisa "Última coleta falhou às X; dados até Y".
- Os valores da barra de filtros (origens, marcas, cidades…) ficam prontos na tabela `opcoes` (migração `0004`), com o último dia em que cada um apareceu. O coletor atualiza só os dias que acabou de gravar, e a barra lê poucas mil linhas em vez de varrer o histórico a cada abertura. Um valor que deixou de existir nos pedidos sai da barra quando passa de 400 dias sem aparecer.
- O coletor usa o wrangler fixado no `package.json` (`node_modules` do produto, mesmo rodando de outra pasta) e repete até 3 vezes quando ele falha (5 s, 15 s, 45 s). Rode `npm ci` na pasta do produto antes.
- Quem roda o coletor de outra pasta (ex.: o produto em `produto/`) aponta o `--config` para o arquivo da instância normalmente; só o wrangler vem do produto.

Arquivos com segredos ou dados da loja (`config.json`, `wrangler.toml`, `.dev.vars`) estão no `.gitignore`.

### Prazo de despacho

A aba Pedidos mostra os pedidos de marketplace ainda não faturados com o prazo de despacho e a situação (atrasado, hoje,
amanhã, no prazo, sem regra), mais o histórico por marketplace. Precisa da migração `0006`.
Pedidos faturados continuam na lista como "Aguardando coleta" até o fim do dia do prazo (ou do faturamento, se
faturou depois do prazo), porque a VTEX não sabe quando o marketplace coletou; há filtro por marketplace.
Com o rastreio da Intelipost ligado (migração `0010`), o faturado cruza com a tabela `rastreio`: vira
"Coletado às HH:MM" quando a transportadora coletou, e o que ainda aguarda coleta depois do dia do prazo fica na
lista como "Não coletado" (alerta, entra no número da sub-aba) por até 7 dias do faturamento. Envio próprio e
pedidos fora da Intelipost seguem a regra acima.

No `config.json` do coletor:

```json
"despacho": { "marketplaces": { "AAA": { "diasUteis": 1, "horaLimite": "14:00" } }, "chegadaAtrasadaHoras": 2, "feriados": "brasilapi" },
"agenda": { "despacho": { "horasMax": 2, "expediente": { "dias": [1, 2, 3, 4, 5, 6], "inicio": "08:00", "fim": "18:00" } } }
```

- `despacho.marketplaces`: uma entrada por afiliado (a mesma chave de `afiliados`) com `diasUteis` e, opcionalmente,
  `horaLimite` / `horaLimiteEmpurra`. Sem regra e sem prazo do marketplace, o pedido aparece como "sem regra".
- `chegadaAtrasadaHoras` (padrão 2): pedido que chegou à VTEX depois disso da compra recebe a marca "chegou atrasado".
- `feriados`: `brasilapi` (padrão) ou `nenhum`.
- `agenda.despacho.expediente`: o aviso de coleta atrasada só vale dentro do expediente (dias 0-6, domingo = 0). O mesmo
  campo `expediente` funciona em qualquer fonte de `agenda`. No Cloudflare, `AGENDA_JSON` leva o mesmo trecho.

Coletor (lê a lista em aberto da VTEX e grava no D1; escreve `novos=<n>` em `$GITHUB_OUTPUT`):

```bash
node coletores/coletar-despacho.mjs --config config.json [--saida-novos novos.md]
```

`--saida-novos` grava uma tabela em Markdown com os pedidos com caso novo desde a última execução (atrasado, vence hoje, chegou atrasado à VTEX ou sem regra), para alertas. Agende de hora em hora, por exemplo `cron: '7 * * * *'` no GitHub Actions.

### Estoque (Compras)

`coletores/coletar-estoque.mjs --config <arquivo>` lê a **busca pública** da loja (sem credencial VTEX) no endereço
`estoque.host` do config (ex.: `"estoque": { "host": "https://www.minhaloja.com.br" }`) e grava: produtos sem estoque
desde quando, os 200 mais vendidos sem estoque, o que voltou (14 dias) e a série diária. Se ler menos de 90% do total sem
estoque, não grava nada. Rode de 1 a 2 vezes por dia útil. Na aba **Estoque** quem tem a aba marca **pedido feito** com
a previsão de chegada (sub-abas Comprar / Pedido feito / Voltaram ao estoque, número no menu e planilha por sub-aba).
Produto com pedido feito só sai como "voltou" se a loja mostrá-lo disponível; se sumir do catálogo, o pedido fica como
"fora do site". Importação única de um histórico anterior: `--importar <painel.json>`.

### Rastreio (Intelipost)

`coletores/coletar-rastreio.mjs --config <arquivo>` lê os faturados da OMS (todos os canais) e consulta cada um na
API da Intelipost **só com GET** (`INTELIPOST_API_KEY` no ambiente; a chave da Intelipost é de acesso total, guarde-a
só como secret). Liga pelo número do pedido da VTEX e, se não achar, pela nota fiscal. Grava situação, último evento,
previsão, link público de rastreio e o link do comprovante, **sem dado pessoal** do cliente. Cada rodada tem orçamento
de 30 s; o que não couber fica para a próxima. Marketplaces que não passam pela Intelipost vão em
`"rastreio": { "semIntelipost": ["MZN"] }`. Aba **Pedidos → Rastreio**: busca por pedido ou NF, cartões e a lista
"Aguardando coleta". Rode junto com o despacho (a cada 30 min no expediente).

### Rastreio da Raia (Portal RD / Conecta Lá)

`coletores/coletar-raia.mjs --config <arquivo>` lê a lista de pedidos do Portal RD **só com GET**
(`RAIA_EMAIL`, `RAIA_API_KEY` = "Chave de Integração - API" e `RAIA_STORE_KEY` = "Código" da loja, no Perfil do
portal; `RAIA_BASE` opcional). O histórico da transportadora já vem na lista. Cada pedido é ligado ao faturado do
despacho pelo número (`RDM-<n>`, com ou sem sufixo `-01`, só com exatamente um) e gravado na tabela `rastreio` com
`fonte = 'raia'`, **sem dado pessoal**. "Coletado" = evento COLETA REALIZADA ou o 1º evento depois da etiqueta.
Ligue com `"rastreio": { "semIntelipost": ["RDM"], "raia": { "prefixo": "RDM" } }` (`status` opcional, padrão
`[50, 53, 5, 6, 96, 97, 98]`). Pedidos em aberto são acompanhados por 45 dias; entregues e cancelados, por 20.
Cada rodada tem orçamento de 60 s (timeout de 10 s e até 3 tentativas por GET): se acabar, grava o que já veio e o
resto entra na próxima. Link de rastreio (`GET /Tracking`) só depois da coleta, até 30 por rodada. A limpeza das
linhas da Raia (finalizadas há 30 dias, abertas há 60) é feita pelo próprio coletor. Rode depois do rastreio da
Intelipost; a coleta `raia` aparece em `coletas`.

### Rastreio da Amazon (DBA)

`coletores/coletar-amazon.mjs --config <arquivo>` lê a SP-API da Amazon (Orders v2026-01-01) **só com GET**, com o
aplicativo privado autorizado na conta da loja (`AMAZON_CLIENT_ID`, `AMAZON_CLIENT_SECRET` e
`AMAZON_REFRESH_TOKEN`). A função "Inventário e rastreamento de pedidos" não dá acesso a dado pessoal, e o coletor
nunca pede comprador nem destinatário. Cada pedido é ligado ao faturado do despacho por `MZN-<orderId>_DBA` (etiqueta
Amazon) ou `MZN-<orderId>` (envio pela transportadora da loja, ex.: Total Express) e gravado na tabela `rastreio` com
`fonte = 'amazon'`.

Cada rodada:
- faz a busca em lote dos pedidos atualizados desde a última coleta boa, com 2 h de margem e no máximo 3 dias para
  trás. Se o orçamento de 60 s acabar, grava o que veio e a janela não avança;
- confere um a um até 20 pedidos faturados nos últimos 45 dias: primeiro os aguardando com prazo nos últimos 7 dias
  (o de hoje primeiro), depois os faturados sem linha, depois os em trânsito, saiu ou problema sem consulta há 24 h.
  Se o lote falhar, a conferência roda mesmo assim.

"Coletado" = o primeiro estado do pacote posterior à coleta. A hora é estimada: o `lastUpdatedTime` quando o pacote
acabou de ser coletado, senão a hora da rodada. A Amazon não informa a hora real. No pedido sem DBA, "Enviado"
(`SHIPPED`) conta como coletado na hora em que o envio foi confirmado na Amazon (não a retirada pela transportadora).

**Pedido cancelado no marketplace** depois de faturar (v0.20.1; Raia e Magalu desde a v0.20.3) — Amazon: o pedido inteiro
(`fulfillmentStatus: CANCELLED`); Raia: status 96, 97 ou 98; Magalu: todas as entregas canceladas. Na aba
Marketplaces fica esmaecido como "Cancelado", fora das contagens; na Expedição fica no fim da lista como "Cancelado",
sem alerta e fora dos quadros, para o estoque não enviar. "Cancelado" da Intelipost segue como antes (pode ser só o
envio refeito).

Ligue com `"rastreio": { "semIntelipost": ["MZN", ...], "amazon": {} }` (`marketplaceId` opcional, padrão
`A2Q3Y263D00KWC`). Rode depois da Raia; a coleta `amazon` aparece em `coletas`.

### Rastreio da Magalu (Agência Magalu)

`coletores/coletar-magalu.mjs --config <arquivo>` lê a API seller v1 da Magalu (entregas e histórico) **só com GET**,
com o aplicativo "Painel Bisturi - Rastreio" autorizado pela responsável legal da loja no ID Magalu
(`MAGALU_CLIENT_ID` e `MAGALU_CLIENT_SECRET`; escopos `open:order-order-seller:read open:order-delivery-seller:read`).
O coletor nunca grava cliente, destinatário, endereço nem documento. Cada entrega é ligada ao faturado do despacho por
`MGZ-<order.code>` (16 dígitos; com ou sem sufixo `-01`, só com exatamente um) e gravada na tabela `rastreio` com
`fonte = 'magalu'`. Uma linha da Intelipost sem dado (`encontrado = 0`) é substituída; de outra fonte, não.

A Bisturi leva o pacote à agência Magalu até as 14h e a transportadora da Magalu retira lá. Na aba Marketplaces:

| Situação | Quando |
|---|---|
| Levar à agência | faturado, a agência ainda não recebeu, falta mais de 1 h para as 14h do prazo |
| Levar à agência até 14h (aviso) | a partir das 13h do dia do prazo |
| Não entregue na agência (alerta) | passou das 14h e a agência não registrou o recebimento |
| Na agência | a agência recebeu ("Pedido Recebido em Loja"), até o fim do dia; chegou depois das 14h ou em dia não útil, até o fim do próximo dia útil |
| Não coletado (alerta) | passou essa janela e a Magalu não retirou ("coletado na loja parceira") |
| Coletado | a Magalu retirou o pacote da agência |
| Sem dado da Magalu | a coleta da Magalu está parada há mais de 2 h de expediente (`agenda.magalu`); os alertas ficam neste estado em vez de acusar a Bisturi |

Faturado depois do prazo: o alvo passa para as 14h do primeiro dia útil em que ainda dá para levar.

Cada rodada lista as entregas dos últimos 20 dias (50 por página; a API não ordena dentro da página, mas as páginas
vêm das mais novas para as mais velhas) e lê o histórico de até 60 entregas em aberto, primeiro as com prazo até hoje
sem coleta. Orçamento de 60 s; timeout de 10 s e até 3 tentativas por GET. Textos de evento sem regra aparecem no log
("eventos sem regra") para a regra ser ajustada em `coletores/magalu-regras.mjs`. A limpeza das linhas da Magalu
(finalizadas há 30 dias, abertas há 60) é do próprio coletor. Ligue com
`"rastreio": { "semIntelipost": ["MGZ", ...], "magalu": { "prefixo": "MGZ" } }`. Rode depois da Amazon; a coleta
`magalu` aparece em `coletas`.

**O refresh token gira a cada uso** (o anterior deixa de valer). Ele fica no D1, na tabela `credenciais`
(`nome = 'magalu_refresh'`), que **só o coletor** lê e grava; nenhuma rota do painel a lê (há teste para isso). O
coletor grava o refresh novo antes de qualquer outra chamada. Por isso:

- **não rode o coletor da Magalu à mão com o job ligado**: as duas execuções disputam o mesmo refresh e uma delas
  derruba a outra;
- um cron diário (`7 12 * * *`) roda só a Magalu para o refresh não vencer em fins de semana e feriados.

**Autorizar de novo** (log "Magalu desconectada"): a responsável legal abre o Chrome anônimo, roda
`node autorizar.mjs` na pasta `Documents/Bisturi/magalu-idm` (recebe o retorno em `localhost:3000`), entra com a conta
dela e escolhe a loja (o token precisa ser da organização, não da pessoa). O refresh obtido vai para o D1 por um SQL
temporário com parâmetro (`INSERT INTO credenciais (nome, valor, atualizado) VALUES ('magalu_refresh', ?, ?) ON
CONFLICT(nome) DO UPDATE ...`), nunca no texto de um comando ou log. Depois, apague ou renomeie o arquivo local de
tokens: só o D1 vale.

### Rastreio da Bisturi Express (entrega própria)

`coletores/coletar-bisturi-express.mjs --config <arquivo>` acompanha os pedidos entregues pela frota própria (SLA
"Bisturi Express ..."; pedido só de retirada não entra). Da **OMS da VTEX, só com GET**, vêm a NF, a transportadora
(`BISTURI EXPRESS NIT`, `SG`, `RJ` ...), a previsão e o link `rastreamento.bisturi.com.br`. A linha vai para a
tabela `rastreio` com `fonte = 'bisturi_express'`. Nada de cliente, endereço ou documento é gravado.

**A baixa de entregue** é lançada no Winthor ao fechar o carregamento e chega à VTEX num **lote por volta das 20h**
(`courierStatus.data[0].createDate` entre 20:01 e 20:07), de segunda a sábado, e às vezes o lote pula noites. O
`deliveredDate` da VTEX é a previsão copiada, então **não há hora de entrega**: vale a hora do lote ("Baixa no
Winthor").

**Sem baixa e Atrasado contam só as noites em que o lote rodou** (`noites_sem_baixa`). A cada noite (a partir das
20:30) o coletor relê uma vez as linhas abertas; se a releitura foi completa e alguma baixa daquela noite apareceu, cada
pedido ainda aberto, com o dia de referência (o mais tarde entre previsão e NF) já alcançado, soma uma noite:

| Situação | Quando |
|---|---|
| Em entrega | aberto, nenhuma noite com lote sem a baixa |
| Aguardando saída | a API própria diz que está faturado e ainda não saiu no carregamento |
| Saiu para entrega | a API própria registrou o despacho (com a hora) |
| Sem baixa (aviso) | 1 noite com lote sem a baixa |
| Atrasado (alerta) | 2 noites ou mais com lote sem a baixa |
| Entregue | baixa no Winthor (VTEX) ou entregue pela API própria |

Os alertas valem para pedidos com referência nos últimos 15 dias. Na aba Marketplaces o atraso aparece como "Entrega
atrasada", para não confundir com o atraso do faturamento. Tabelas do coletor: `be_vistos` (faturados que não são
Bisturi Express, para não reabrir; 25 dias) e `be_noites` (noites já relidas e se houve lote; 40 dias). A limpeza das
linhas (finalizadas há 30 dias, abertas há 60) é do próprio coletor.

**API própria (complemento)**: com `rastreio.bisturiExpress.api`, o coletor consulta
`GET {base}/api/v1/order/tracking/{código do link}`, que traz "Aguardando saída", "Saiu para entrega" com a hora do
despacho e o entregue no mesmo dia, antes do lote da VTEX. O servidor é frágil, por isso:

- no máximo `porRodada` (padrão 30) consultas por rodada, **uma por vez**, com `intervaloMs` (padrão 2000) entre elas
  e timeout de 10 s;
- **na 1ª falha** (timeout, rede ou erro do servidor) a API para até a próxima rodada; a VTEX segue valendo;
- fila (v0.20.4): primeiro os que ainda estão no estoque ("Aguardando saída") ou nunca foram consultados, depois os em
  entrega, por último os que já saíram. Cada pedido é consultado no máximo a cada 60 min (`api_consultado`); os que já
  saíram, a cada 3 h (a entrega também chega no lote da noite);
- a resposta só vale se `orderWeb` for o próprio pedido; nome, código do cliente e valor nunca são gravados.

O entregue pela API fica com a data (meio-dia local); quando a baixa do lote chega, vale a hora da VTEX. Status da API
sem regra aparecem no log.

Ligue com `"rastreio": { "bisturiExpress": { "api": { "base": "https://api.bisturi.com.br" } } }` (sem `api`, só a
VTEX) e `"agenda": { "bisturi_express": { "horasMax": 26 } }`. Rode no job do despacho, depois da Magalu, e num cron
só dele às 20:45 (`45 23 * * *`, UTC) para pegar o lote da noite. A coleta `bisturi_express` aparece em `coletas`.

### Devolução depois de faturar (v0.19.0)

A VTEX mantém o status "Faturado" quando o pedido é cancelado ou devolvido depois da nota. O que muda é que entra
uma **nota de entrada** (`type: "Input"`, com `restitutions.Refund`) em `packageAttachment.packages`. O texto do
número dessa nota é livre ("Solicitado cancelamento", "CLI… - CANCELOU") e não entra na regra.

- **Coleta:** o coletor de despacho (`coletar-despacho.mjs`, de 30 em 30 min) confere, só com GET, os faturados que
  ainda não saíram. São os que estão no rastreio como aguardando, pendente ou fora, os Bisturi Express sem saída e os
  de marketplace dos últimos 7 dias ainda sem rastreio.
  - Até 150 pedidos por rodada; cada pedido é conferido no máximo a cada 3 h.
  - Uma devolução total não é mais conferida.
  - Grava na tabela `devolucoes` (migração 0014), sem dado pessoal.
  - Falha nessa conferência só gera `Aviso: devoluções puladas` no log; o despacho segue gravado.
- **Devolução total** (entradas maiores ou iguais às saídas): vira **Devolvido**.
  - Na aba Marketplaces, a linha fica esmaecida e não conta em nada.
  - Na aba Rastreio, aparece por 7 dias no fim da lista, com o filtro "Devolvidos", e não conta em nenhum cartão.
  - A busca sempre acha o pedido.
- **Devolução parcial:** o pedido segue normal, porque o resto ainda sai, e ganha a marca "devolução parcial".
- Log: `Devoluções: N conferidos, X totais, Y parciais`.

### Expedição — tela do estoque e Modo TV (v0.20.0)

Sub-aba **Pedidos › Expedição**: cada pedido de marketplace que ainda depende do estoque, para uma TV ou um PC.

- **Quadros:** Pendentes (a faturar + aguardando coleta), A faturar, Aguardando coleta e Despachados hoje. Clicar
  num quadro filtra a lista.
- **Filtros:** chips de marketplace, busca por número do pedido ou da NF e "Só com alerta".
- **Colunas:** Pedido, NF, Canal, Transp., Status, Etiqueta (gerada pelo estoque: "Sem etiqueta" ou "Etiqueta emitida" — Raia pelo status do Portal RD, 50 = sem e 4/53/5 = emitida; Magalu pelo evento "Etiqueta emitida"; Amazon DBA pela regra da véspera às 16h ("Etiqueta liberada"), com "Sem etiqueta"/"Etiqueta cancelada" pelo pacote; "sem etiqueta" só vira alerta depois de 1 h da nota), Desde e
  Prazo de envio. Só o prazo tem cor:
  vermelho vencido, amarelo vence hoje.
- **Regras:** as mesmas da aba Marketplaces (prazo, coleta, agência da Magalu, etiqueta da Amazon, Bisturi Express).
  A diferença é que o faturado que ainda não saiu **não some** depois do dia do prazo: fica em vermelho por até
  15 dias. "Despachados hoje" conta o que saiu hoje (data da coleta ou da entrega na agência), qualquer que seja o
  prazo.
- **Endereço:** a etapa, o marketplace e "só com alerta" ficam no endereço (`#pedidos/expedicao?etapa=aguardando&mkt=Magalu&alerta=1`), então a TV reabre no mesmo filtro depois de uma recarga.
- **Modo TV:** botão na sub-aba ou `tv=1` no endereço. Esconde menu e filtros, aumenta a letra
  e passa 15 pedidos por página a cada 15 s. Sai com Esc ou com o botão. A tela cheia só abre pelo botão (o
  navegador exige um clique).
- **Dados:** `/api/pedidos/expedicao` (aba `pedidos`). A tela confere a cada 1 min se houve coleta nova (`?desde=`, 1 linha lida) e só então relê a lista; relê de qualquer jeito a cada 5 min.
- **NF e transportadora:** o coletor de despacho grava os dois em `despacho_historico` (migração 0015). Cada rodada
  também completa até 100 faturados dos últimos 15 dias ainda sem NF, primeiro os que ainda não saíram (v0.20.2). Log: `…, N NF completadas`.
- **Rastreio (v0.22.0, migração 0016):** código (`trackingNumber`, distintos, ", ") e link (`trackingUrl` http/https) do
  pacote de saída da VTEX em `despacho_historico.rastreio_codigo` / `rastreio_link`. O completar relê também quem tem NF,
  está sem código, ainda não saiu e foi faturado nos últimos 3 dias (o código pode chegar depois da nota); quem está
  sem NF vem antes. Rastreio não indica saída: na Bisturi Express
  nasce com a NF. Log: `…, N com rastreio`.
- **Coluna Rastreio (v0.23.0):** depois de Etiqueta. Código da VTEX; link da VTEX ou, sem ele, o do rastreio do canal
  (`rastreio.link`: Intelipost, Raia), só http(s). No PC o código (ou "Ver rastreio", sem código) abre o link em outra
  aba; na TV só o código, e "—" sem código. Raia: a VTEX não traz código (só link). Amazon (v0.24.0, migração 0017
  `rastreio.codigo`): o coletor da Amazon grava o código (`trackingNumber` distintos dos pacotes, ", ") e o link do
  pedido na Seller Central (`orders-v3/order/<orderId>`; não há página pública de rastreio DBA); a coluna usa o código
  do canal quando a VTEX não tem. Magalu (v0.24.1): link Magalog da listagem (`shipping.tracking.url`, ou
  `tracking_url` do detalhe) e código = `code_id` do link (distintos, ", "). A faturar: "—". Até 1440 px a tabela usa letra e espaço menores para as 9 colunas caberem.

## Atualizando

Aplique as migrações novas **antes** de rodar o coletor da versão nova (o coletor grava colunas que elas criam):

```bash
npx wrangler d1 migrations apply painel --remote
```

Depois publique o `public/` de novo.

## Permissões

- **Perfis padrão** (migração `0002`): Gestão, Marketing, Compras e Atendimento, cada um com um conjunto de abas e a opção de ver valores em R$
- **Ajustes por pessoa**: para cada aba, `herdado` (segue o perfil), `liberado` ou `bloqueado`; também "ver R$" e "admin"
- **Super admin**: definido por `SUPER_ADMIN`; sempre vê tudo e não pode ser editado pelo painel
- **Admin comum**: gerencia pessoas, mas não edita o próprio registro (exceto o nome) nem outros admins
- **Perfis**: só o super admin cria ou edita
- Quem entra pelo Access mas não está cadastrado vê a tela "sem acesso"
- Toda alteração fica no histórico (aba Usuários e permissões > Histórico)

## Usar com Claude (MCP)

O painel tem um servidor [MCP](https://modelcontextprotocol.io) **só de leitura** em `/mcp`, para assistentes de IA
(Claude, Claude Code, Cowork) consultarem vendas, produtos, clientes e campanhas sem exportar nada. Ele respeita as
mesmas permissões do painel: abas do perfil e valores em R$ só para quem pode ver.

**Ferramentas:** `quem_sou_eu`, `resumo_geral`, `vendas_resumo`, `vendas_serie`, `vendas_quebra`, `produtos`,
`clientes`, `campanhas`, `opcoes_filtro`, `prazo_despacho` (só para quem tem a aba Pedidos). Valores em reais; período
máximo de 400 dias por consulta (120 no histórico do `prazo_despacho`).

**Ligar:**
1. No Cloudflare Zero Trust, crie uma aplicação Access *self-hosted* **separada** só para o caminho `/mcp`
   (`<projeto>.pages.dev/mcp` e `*.<projeto>.pages.dev/mcp`), com a mesma política de e-mails do painel e
   **Managed OAuth** ligado (Advanced settings). A aplicação do painel não muda.
2. No `wrangler.toml`: `MCP_ATIVO = "1"`, `ACCESS_AUD_MCP = "<AUD da aplicação do /mcp>"` e, se quiser,
   `MCP_LINHAS_DIA` (padrão 2.500.000). Aplique as migrações (tabela `mcp_uso`) e publique.
3. No Claude: Configurações → Conectores → Adicionar conector personalizado → `https://<projeto>.pages.dev/mcp`.
   O login é o do Access; só usuários ativos do painel entram.

**Teto diário:** cada chamada soma as linhas lidas do D1 em `mcp_uso`. Ao atingir `MCP_LINHAS_DIA` no dia (UTC), as
ferramentas respondem "limite diário atingido" até 00:00 UTC. O painel no navegador não é afetado. `quem_sou_eu`
mostra o uso do dia.

## Desenvolvimento local

```bash
cp wrangler.exemplo.toml wrangler.toml
printf 'DEV_EMAIL=admin@exemplo.com\nSUPER_ADMIN=admin@exemplo.com\n' > .dev.vars
npm run db:migrar     # cria o banco local
npm run semear        # 90 dias de pedidos fictícios
npm run dev           # http://localhost:8788
npm test              # testes (node:test)
```

- `DEV_EMAIL` só vale em `localhost` e dispensa o Access
- Os dados semeados são fictícios e determinísticos

## Licença

MIT. Veja [LICENSE](LICENSE).
