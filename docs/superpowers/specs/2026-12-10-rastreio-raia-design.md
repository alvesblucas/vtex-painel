# Rastreio da Raia (Portal RD / Conecta Lá) no painel

Data: 10/12/2026 · Status: aguardando aprovação do usuário

## Por quê
Na sub-aba Pedidos › Marketplaces, o faturado mostra **Coletado / Não coletado** a partir do rastreio da Intelipost
(v0.14.0). A **Raia/Drogasil (afiliado `RDM`)** é o 2º maior volume que fica de fora: o envio é pelo contrato da RD
com a **Total Express**, não passa pela Intelipost nem pela conta da Bisturi na Total, e a VTEX recebe o pedido
sem código de rastreio. Então ele aparece como "Aguardando coleta" só pela regra de prazo.

O portal de seller da Raia (portal.rdmarketplace.com.br) roda na plataforma Conecta Lá e tem API. Testada em
09/12 (só GET): a lista de pedidos já traz o histórico de eventos da Total.

## Metas
- Pedido RDM faturado ganha linha na tabela `rastreio`, com a mesma forma das linhas da Intelipost. Com isso, **sem
  mexer em tela nem nas regras do despacho**:
  - aba Marketplaces: Coletado (com a hora) / Não coletado para RDM;
  - sub-aba Rastreio: RDM entra nos cartões e na lista, e a busca acha o pedido pelo id da VTEX
    (`RDM-261208696461-01`) ou pelo número RD (`RDM-261208696461`), com histórico e link de rastreio.
- A coleta roda no job `painel-despacho.yml` (de 30 em 30 min no expediente), como **passo próprio**: se falhar,
  não derruba despacho, pedidos do site nem rastreio da Intelipost.

## Não-metas
- Magalu e Amazon (outras frentes).
- Aviso por e-mail ou issue: tudo fica só no painel. "Problema na entrega" já vira alerta na sub-aba Rastreio.
- Nenhuma escrita na API da Raia, só GET.

## Antimetas (o que faria falhar, mesmo funcionando)
- Gravar dado pessoal: `shipping_address`, `customer`, `billing_address`, nome/documento de recebedor. Nada disso
  entra no banco nem no log.
- Mostrar a uma pessoa do atendimento o rastreio de outro pedido (ligação errada RD → VTEX).
- A chave da Raia aparecer em log, erro ou no navegador.

## Fonte: API do Portal RD
- Base `https://portal.rdmarketplace.com.br/app/Api/V1`. Headers `x-user-email`, `x-api-key`, `x-store-key`
  (secrets `RAIA_EMAIL`, `RAIA_API_KEY`, `RAIA_STORE_KEY`; `x-application-id` não foi preciso no teste).
- `GET /Orders/list?status=&start_date=aaaa-mm-dd&end_date=aaaa-mm-dd&page=N&per_page=50` →
  `result.data[].order` com `code` (nº Conecta Lá), `marketplace_number` (número; na VTEX vira `RDM-<n>`),
  `status{code,label}`, `shipping{real_shipping_carrier, status[]{code,date,label}, shipped_date,
  cross_docking_deadline, estimated_delivery, delivered_date, tracking_code}` e link de rastreio
  (`status.ondeestameupedido.com/...`), além de dados pessoais (ignorados). `result.pages_count` para paginar.
- Status do pedido: 3 aguardando faturamento, 50 aguardando etiqueta, 4 aguardando coleta/envio, 5 em transporte,
  6 entregue (cancelado: código a descobrir no primeiro teste; ver "Para o construtor").
- Datas vêm sem fuso (`2026-12-08 14:41:25`) e são horário de Brasília: convertidas para ISO UTC com
  `cfg.fusoHoras`.
- Eventos vistos de 01 a 09/12 (139 pedidos): CRIADO NA TRANSPORTADORA, DESPACHADO, EM TRANSFERENCIA, PROCESSAMENTO
  NA FILIAL, ENTRADA/SAIDA FILIAL, COLETA REALIZADA (só 21 de 139), SAIU PARA ENTREGA, PROBLEMA OPERACIONAL,
  DESTINATÁRIO AUSENTE, CARGA REDESPACHADA, ENTREGUE.
- Limite de chamadas: não publicado. No teste, 1 lista com 139 pedidos + 139 GETs em lotes de 3 passaram sem 429.

## Abordagens (escolha do usuário: A)
- **A, escolhida:** coletor `coletar-raia.mjs` grava na **mesma tabela `rastreio`**, com uma coluna nova
  `fonte` (`intelipost` | `raia`). Marketplaces e Rastreio funcionam sem mudança. Custo: migração e versão nova.
- **B:** tabela só da Raia, usada só na aba Marketplaces. Ficariam duas fontes para o Coletado, e a busca do
  atendimento não acharia RDM. Descartada.
- **C:** consultar a API na hora em que a tela abre (Pages Function). Tela lenta, chave no servidor da página e uma
  chamada por visita. Descartada.

## Desenho

### Banco (migração 0011)
`ALTER TABLE rastreio ADD COLUMN fonte TEXT NOT NULL DEFAULT 'intelipost';` As linhas existentes ficam como
Intelipost.

### Coletor `coletores/coletar-raia.mjs` + regras puras `coletores/raia-regras.mjs` + cliente `coletores/raia.mjs`
1. **Lista:** `GET /Orders/list` para os status 4, 5 e 6 (e o de cancelado, se existir), janela de **20 dias**
   (`start_date` = hoje − 20, `end_date` = hoje, no dia local), 50 por página, até acabar as páginas.
   Orçamento de 60 s por rodada e timeout de 10 s por GET. Em 429/5xx: até 3 tentativas com espera curta. Se
   esgotar, grava o que já veio e o resto fica para a próxima rodada.
2. **Ligação RD → VTEX:** `rdm = 'RDM-' + marketplace_number`. O `pedido_id` vem do próprio painel:
   `despacho_historico` (já faturado na VTEX) com `pedido_id LIKE rdm || '-%'`. **Só grava se achar exatamente um**
   (nenhum ou mais de um: pula e conta em "sem ligação" no log). Não chama a OMS da VTEX.
3. **Situação** (mesmas chaves de `SITUACOES`). Vem **dos eventos**; o código de status da RD só decide entregue e
   cancelado. No teste, os 139 pedidos estavam em status 5 ("em transporte") já na etiqueta, então status 5
   sozinho **não** quer dizer coletado. Assim, as duas telas (Marketplaces e Rastreio) sempre concordam:
   - `cancelado`: status de cancelado;
   - `entregue`: status 6 ou evento ENTREGUE (`entregue_em` = `delivered_date`, senão a data do evento);
   - `problema`: último evento PROBLEMA OPERACIONAL, DESTINATÁRIO AUSENTE ou outra falha de entrega;
   - `saiu`: último evento SAIU PARA ENTREGA;
   - `transito`: tem `coletado_em` (abaixo);
   - `aguardando`: nenhum dos anteriores (só eventos de etiqueta, ou nenhum evento).
4. **`coletado_em`:** data do evento **COLETA REALIZADA**, se houver. Se não houver, o 1º evento que não seja
   CRIADO NA TRANSPORTADORA nem DESPACHADO. Antes disso, null. Esses dois eventos são da etiqueta e **não** contam
   como coleta. **`shipping.shipped_date` não é usado**: no teste, a data "despachado" coincidia com a etiqueta.
   Eventos repetidos (mesma data e rótulo) entram uma vez só.
5. **Linha gravada** (via `linhaCompleta`, sem dado pessoal): `pedido_id`, `numero_mkt` = `rdm`,
   `canal` = o do despacho (`marketplace`), `nf` = nº da nota se a lista trouxer (senão null),
   `nf_emissao` = `despacho_historico.faturado` (sempre existe, então a limpeza de 60 dias funciona), `transportadora` = `real_shipping_carrier`,
   `metodo` = null, `estado` = código do status RD, `estado_rotulo` = `status.label`, `situacao`, `ultimo_evento`
   e `ultimo_evento_em`, `previsao` = `estimated_delivery`, `previsao_original` = a primeira previsão vista (mantida
   entre rodadas), `entregue_em`, `link` (só https), `comprovante` = null, `historico` = JSON
   `[{em, estado, mensagem}]` com rótulo do evento (passa por `semRecebedor`), `encontrado` = 1,
   `consultado`/`atualizado` = agora, `finalizado` = agora se entregue/cancelado (senão null), `coletado_em`,
   `fonte` = 'raia'.
6. Grava num `aplicar` só (upsert por `pedido_id`) e `registrarColeta(d1, { fonte: 'raia', ... })`. Erros sem
   segredos (`limparErro` com as 3 chaves).

### Ajustes na Intelipost (o que já existe)
- `escolherConsultas`/consulta de linhas: só linhas com `fonte = 'intelipost'` vão para a Intelipost.
- RDM **continua** em `rastreio.semIntelipost`: o coletor da Intelipost segue pondo RDM em `rastreio_ignorados`,
  e a linha da Raia não é tocada por ele. A limpeza (finalizado > 30 dias, aberto > 60 dias) vale para as duas fontes.
- O upsert da Intelipost **não pode** sobrescrever uma linha `fonte = 'raia'` (não deve acontecer, porque RDM é
  ignorado, mas fica garantido).

### Tela
Sem mudança obrigatória. A sub-aba Rastreio mostra "Total Express" como transportadora. A idade do dado mostrada é
a da coleta `rastreio` (Intelipost). Indicar também a da Raia fica para o construtor decidir (ver abaixo).

### Operação (cada passo com OK do usuário)
1. PR, revisão, merge, tag `v0.15.0`, `PAINEL_VERSAO=v0.15.0` e deploy com a migração 0011.
2. Secrets `RAIA_EMAIL`, `RAIA_API_KEY` e `RAIA_STORE_KEY` no repositório `bisturi-automacoes` (valores em
   `Desktop/raia rastreio/acesso.env.txt`, nunca impressos).
3. PR da instância: passo "Coletar rastreio da Raia" no `painel-despacho.yml`, depois do da Intelipost, com
   `continue-on-error` igual aos outros passos e `timeout-minutes: 3`.
4. Rodada manual, conferir o log e buscar no painel 1 pedido RDM coletado e 1 não coletado.

## Decisões minhas (para conferir)
- Janela de 20 dias e status 4/5/6: o despacho mostra faturados por 7 dias, e o rastreio acompanha até 45.
- Ligação pelo `pedido_id` do `despacho_historico` (só faturados), sem chamar a OMS. RDM antigo que não está no
  despacho não entra. Pedido ainda não faturado na VTEX também não entra (fica para a rodada depois do faturamento).
- Situação pelos eventos, não pelo status da RD, e `shipped_date` ignorado (revisão de 10/12).
- Versão 0.15.0 (migração nova).

## Para o construtor
- Código do status "cancelado" e se `start_date`/`end_date` filtram por criação ou por atualização: confirmar com
  um GET real no início da execução (só leitura) e registrar no plano. Se for por criação, 20 dias cobrem o que
  importa.
- Se a lista traz o número da NF (`invoice`/`nfe`): usar. Se não, `nf` fica null (a busca funciona pelo número).
- Mostrar ou não "Raia atualizado há X min" na sub-aba Rastreio: decidir pela simplicidade.
- Testes no padrão do repositório (`node --test`), com respostas falsas montadas a partir de `lista.json` sem PII.
