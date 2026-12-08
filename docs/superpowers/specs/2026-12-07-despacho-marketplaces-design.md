# Prazo de despacho dos marketplaces (aba Pedidos) — design

Data: 2026-12-07 · Estado: rascunho para aprovação do dono

## 1. Intenção

Lojas VTEX que vendem em marketplaces precisam faturar e despachar cada pedido dentro do prazo que o marketplace dá. Estourar o prazo derruba a reputação da loja no marketplace. Hoje alguém confere isso à mão, entrando no portal de cada marketplace.

O painel deve mostrar o que a VTEX sozinha não mostra: **quais pedidos de marketplace ainda não foram faturados e quanto falta para o prazo vencer**, todos numa lista só, independentemente do marketplace, mais as exceções que ninguém vê (pedido que chegou atrasado à VTEX por falha de integração) e o histórico de cumprimento por marketplace.

Princípio do produto (do dono): o painel não repete o que a VTEX já mostra; ele junta o que está espalhado em vários sistemas/processos.

## 2. Objetivos

- Lista "Falta faturar": pedidos de marketplace não faturados e não cancelados, ordenados pelo prazo, com situação **atrasado / vence hoje / vence amanhã / no prazo** e tempo restante.
- Prazo por pedido:
  - **do marketplace**, quando o pedido traz a data (campo do conector; hoje só um conector traz);
  - **calculado**, pela regra configurada para aquele marketplace, quando o pedido não traz.
  A lista mostra qual das duas é a fonte.
- Alerta "chegou atrasado": quando o pedido traz a data da compra no marketplace e a diferença até a criação na VTEX passa de um limite.
- Histórico: ao ser faturado, cada pedido grava prazo, faturamento e folga. A aba mostra por marketplace: pedidos, tempo mediano até faturar, % faturados nas últimas horas do prazo e % atrasados, no período da barra de filtros.
- Atualização de hora em hora no expediente.
- Aviso ativo quando surge pedido atrasado, que vence hoje ou que chegou atrasado (ver §7).

## 3. Não objetivos

- Ler os portais dos marketplaces (não há acesso automatizado).
- Integrar o AnyMarket agora. O desenho deixa o caminho aberto (§9), mas a fase atual só lê a OMS da VTEX.
- Pedidos do próprio site (continuam com a automação de pedidos travados da instância).
- Rastreio/entrega após o faturamento.
- Relatórios gerais (assunto separado, adiado pelo dono).

## 4. Anti-objetivos

- **Regra única para todos os marketplaces.** O dono rejeitou: cada marketplace tem sua particularidade. A regra é sempre por marketplace.
- **Falso "no prazo".** Se não houver regra para um marketplace e o pedido não trouxer a data, a lista mostra o pedido com prazo "sem regra", em destaque. Nunca se presume um prazo.
- **Dados pessoais.** Nada de nome, documento, e-mail, telefone ou endereço do cliente no banco, nos logs ou na tela. Só número do pedido, marketplace, datas e status.
- **Estourar a cota do D1 gratuito** (100 mil gravações e 5 milhões de leituras por dia).

## 5. Restrições

- Produto público e genérico (`vtex-painel`, MIT): nada de nomes ou códigos de uma loja específica no código, na documentação ou nos testes. As regras de cada loja ficam no `config.json` da instância.
- Stack atual: Cloudflare Pages + Functions + D1, front sem build, coletor em Node 22 rodando fora do Cloudflare (a chave da VTEX não fica no Cloudflare).
- O coletor de pedidos atual roda 2x por dia, o que é insuficiente aqui. O agendamento de hora em hora fica na instância (como a automação de pedidos travados: GitHub Actions + agendador local como reforço).
- A listagem da OMS para em 30 páginas de 100 e não traz `customData`. É preciso abrir cada pedido em aberto (são dezenas, não milhares).

## 6. O que o pedido da VTEX traz (diagnóstico de 07/12/2026, 8 pedidos reais)

- `affiliateId` identifica o marketplace; `origin = Fulfillment`.
- `creationDate`, `authorizedDate`, `invoicedDate`, `status`.
- Conector da Amazon: `customData.customApps[].fields.marketplaceCreationDate`, `marketplaceLatestShipDate` (prazo de envio, bate com o portal) e `marketplaceLatestDeliveryDate`.
- Conector da Magalu: só `marketplaceCreationDate` e `marketplaceEstimatedDeliveryDate` (sem prazo de envio).
- Demais conectores vistos: nenhum campo de prazo nem de data de compra.
- `shippingEstimate - transitTime` **não** reproduz o prazo dos portais (descartado).
- Conferência com os portais: nos 5 marketplaces comparados, o prazo de envio foi **1 dia útil após a compra no marketplace** (compra no sábado/domingo conta a partir de segunda). Um portal mostrou hora-limite (14:00); os outros só a data. O dono confirma que a variação é por marketplace, não por pedido.

## 7. Abordagens consideradas

- **A) Coletor novo e leve no painel, de hora em hora (escolhida pelo dono).** `coletar-despacho` busca só os pedidos de marketplace em aberto, calcula o prazo e grava no D1; a aba lê do D1; o histórico nasce no faturamento. Tudo dentro do produto, com testes e configuração; base para o AnyMarket depois.
- B) Esticar a automação de pedidos travados da instância para marketplaces, só com aviso por issue/e-mail. Mais rápida, mas sem tela, sem histórico e sem acesso para quem fatura. Descartada.
- C) Worker do Cloudflare buscando direto na VTEX. Descartada: contraria a decisão de não guardar a chave da VTEX no Cloudflare.

## 8. Desenho

### 8.1 Configuração (`config.json` da instância)

```json
"despacho": {
  "marketplaces": {
    "<affiliateId>": { "diasUteis": 1, "horaLimite": "14:00" },
    "<affiliateId>": { "diasUteis": 1 }
  },
  "chegadaAtrasadaHoras": 2,
  "feriados": "brasilapi"
}
```

- `diasUteis` (regra de contagem, confere com os 5 pedidos do §6): **dia-base** = dia da compra se for útil, senão o próximo dia útil; **prazo** = dia-base + `diasUteis` dias úteis, às 23:59 no fuso da loja ou na `horaLimite`. Com `diasUteis: 1`:
  - compra quarta 10h → quinta;
  - compra sexta 23h → segunda;
  - compra sábado ou domingo → dia-base segunda → **terça**;
  - véspera de feriado nacional: o feriado não conta.
  - compra num dia útil **depois da `horaLimite`** → o dia-base passa para o próximo dia útil (ex.: horaLimite 14:00, compra terça 15h → prazo **quinta** 14:00). Decisão do dono, por lógica operacional (a hora-limite é a da coleta/bipagem no marketplace), **não confirmada no portal**: no rollout, conferir 1 pedido real comprado depois da hora-limite contra o portal antes de confiar; se o portal mostrar o dia seguinte à compra, inverter a regra (chave `horaLimiteEmpurra: false`).
- Marketplace = qualquer pedido com `affiliateId` que **não** esteja mapeado para "Site" em `afiliados`.
- Momento da compra: `marketplaceCreationDate` quando existir; senão `creationDate`.
- Prazo "do marketplace": `marketplaceLatestShipDate` quando existir em qualquer `customApps` (vence a regra).
- Feriados nacionais pela BrasilAPI; se a API falhar, o dia conta como útil (no pior caso o alerta sai antes, nunca depois).

### 8.2 Coletor `coletores/coletar-despacho.mjs`

Status considerados "falta faturar" (decisão do construtor-arquiteto): todos os anteriores ao faturamento (`payment-pending`, `payment-approved`, `window-to-cancel`, `waiting-for-sellers-confirmation`, `ready-for-handling`, `handling`, etc.), porque o prazo do marketplace corre independentemente da etapa interna. "Faturado" = `invoicedDate` do pedido (faturamento parcial fica fora desta fase).

A cada execução:
1. Lista pedidos dos últimos 30 dias em status anterior ao faturamento (não `invoiced`, `invoice` nem `canceled`), excluindo o canal do site.
2. Abre cada um (detalhe) e extrai só os campos do §6.
3. Calcula prazo, fonte do prazo, situação e "chegou atrasado".
4. Substitui o conjunto `despacho_aberto` pelo atual.
5. Histórico: lista os pedidos de marketplace com `invoicedDate` desde a última coleta bem-sucedida (com 2 h de sobreposição; upsert por `pedido_id`), abre o detalhe e grava em `despacho_historico`. Assim entram também os criados e faturados entre duas execuções e nada se perde por falha pontual. Na primeira execução, a janela é de 7 dias.
6. Registra a execução em `coletas` (fonte `despacho`), para o aviso de "coleta atrasada" já existente.

### 8.3 Banco (migração nova)

- `despacho_aberto(pedido_id PK, marketplace, compra, chegou_vtex, prazo, prazo_fonte ['marketplace'|'regra'|'sem_regra'], status, chegou_atrasado INTEGER, atualizado)`
- `despacho_historico(pedido_id PK, marketplace, dia, compra, chegou_vtex, prazo, prazo_fonte, faturado, folga_min)` (folga negativa = atrasou). `dia` = dia local do **faturamento** (é o que a barra de filtros usa); índice por `dia`.
- `despacho_aberto` ganha `avisado TEXT` (última situação já avisada), para o aviso só disparar em caso novo.
- Estimativa de gravações: ~50 abertos × ~11 execuções + ~150 faturados/dia ≈ 1 mil/dia.

### 8.4 API e tela

- `GET /api/pedidos/despacho` (lista em aberto + horário da última coleta) e `GET /api/pedidos/despacho/historico?de&ate` (agregado por marketplace).
- A aba **Pedidos**, que já existe no menu como "em breve" e já está nos perfis Gestão e Atendimento, vira esta tela:
  - topo: contadores (atrasados, vencem hoje, vencem amanhã, chegaram atrasados) e "atualizado às HH:MM";
  - lista: marketplace, pedido, compra, prazo (com selo "do marketplace"/"calculado"/"sem regra"), tempo restante, status;
  - bloco histórico por marketplace, usando o período da barra de filtros (por dia do faturamento): pedidos, mediana de horas **da compra no marketplace até o faturamento**, % faturados nas **últimas 2 h** antes do prazo (fixo nesta fase) e % atrasados. Pedidos com `prazo_fonte = 'sem_regra'` contam no total, mas não nas porcentagens.
- Sem valores em R$ (a tela não depende de `ver_valores`).
- Ferramenta MCP somente leitura com a lista e o histórico, no mesmo padrão das existentes.

### 8.5 Aviso ativo

- Produto: o coletor escreve `despacho-novos.md` (só quando há caso novo: pedido atrasado, que passa a vencer hoje, ou que chegou atrasado, comparado com `avisado`) e devolve o número no `GITHUB_OUTPUT`/saída. Caso novo **não** é falha: `coletas.ok` continua 1, para não acender o aviso de coleta falhou.
- Instância (faz parte deste trabalho, no repositório da instância): workflow de hora em hora no expediente (seg–sex 8–18, sáb 9–13, BRT) que roda o coletor e, quando há caso novo, comenta na issue "Prazo de despacho" e marca a execução como falha para gerar o e-mail do GitHub, como na automação de pedidos travados. Mais a entrada no vigia das automações.

### 8.6 Aviso de coleta atrasada

`agenda` ganha uma janela opcional de expediente (`"despacho": { "horasMax": 2, "expediente": { "dias": [1,2,3,4,5,6], "inicio": "08:00", "fim": "18:00" } }`): fora dela o aviso de coleta atrasada não acende. Pede ajuste em `visao.js`/`ui.js` e na validação da config.

## 9. Depois (fora desta fase)

- AnyMarket: quando os marketplaces migrarem, um segundo leitor alimenta as mesmas tabelas com prazo do próprio AnyMarket (`prazo_fonte = 'marketplace'`). Sem ele, os pedidos que saírem da VTEX somem da lista.
- Separação de abas por setor.

## 10. Deixado para quem constrói

- Formato exato do JSON das rotas, layout fino da tela (seguindo o visual azul atual), nomes internos.
- Estratégia de retentativa na OMS (reaproveitar a do coletor atual).
- Como a instância agenda o coletor (horários do expediente) e passa o estado entre execuções (o próprio D1 serve).
