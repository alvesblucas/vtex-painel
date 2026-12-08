# Despacho: faturados aguardando coleta, filtro por marketplace e layout (v0.9.0)

Data: 2026-12-08 · Tamanho: mudança pequena · Aprovado pelo usuário (opção a)

## Por quê
A lista "Falta faturar" some com o pedido assim que a nota sai. Para o time, faturado não encerra o pedido: falta a coleta
(entrega própria do marketplace). Mostrar o faturado na lista dá o controle do dia; e um pedido faturado, mesmo com o prazo
"vencendo hoje", não é mais risco de faturamento — só espera a coleta.

## Fato que limita
Magalu, Amazon e Raia usam entrega própria: o rastreio não volta para a VTEX (conferido pelo usuário no Admin). A VTEX
não sabe quando houve coleta. Logo, o fim da exibição do faturado é por regra de data.

## Abordagens
- **(a) Faturado fica até o fim do dia do prazo** (ou do dia do faturamento, se faturou depois do prazo). Automático. **Escolhida.**
- (b) Até alguém marcar "coletado" no painel. Exato, mas exige gravação no banco e disciplina diária; esquecido, a lista incha.
- (c) Pelo rastreio. Inviável: rastreio não chega na VTEX nesses marketplaces.

## Desenho
- **Fonte dos faturados:** `despacho_historico` (já gravado pelo coletor a cada hora: pedido, marketplace, compra, prazo,
  prazo_fonte, faturado). Sem mudança no coletor, no banco ou nas automações.
- **Regra de exibição:** faturado aparece enquanto `hoje (dia local) <= max(dia local do prazo, dia local do faturamento)`;
  sem prazo, usa o dia do faturamento. Pedido presente em `despacho_aberto` tem prioridade (não duplica).
- **Situação nova:** `faturado` ("Aguardando coleta") e `faturado_atrasado` ("Faturado com atraso", quando faturado > prazo).
  Não contam em atrasado/hoje/amanhã. Não geram aviso (o aviso só olha `despacho_aberto`, já é assim).
- **Ordem:** em aberto primeiro (como hoje: sem prazo, depois prazo crescente); faturados no fim, por faturamento, linha esmaecida.
  Tempo restante dos faturados: "—". Status: "Faturado".
- **Cartões (continuam 5):** Atrasados, Vencem hoje, Vencem amanhã, **Aguardando coleta** (faturados exibidos, inclui com
  atraso), Chegada atrasada. "Sem regra" sai dos cartões (raro; segue como pílula na tabela e no aviso da issue).
- **Filtro:** seletor "Marketplace" (Todos + marketplaces presentes na resposta) no cabeçalho do bloco; filtra lista e
  cartões no navegador, sem nova consulta. Histórico não muda (já é por marketplace).
- **Layout da tabela:** títulos sem quebra, espaço entre colunas (padding horizontal maior), pedido em fonte mono sem
  quebrar. Status VTEX traduzido (ex.: handling → Em manuseio, ready-for-handling → Pronto p/ manuseio,
  payment-approved → Pagamento aprovado, invoiced → Faturado; desconhecido mostra o código).
- **API:** `/api/pedidos/despacho` devolve `pedidos` (abertos + faturados exibidos, cada um com `situacao`) e `contagem`
  com `faturado` no lugar de `sem_regra` (manter `sem_regra` na contagem por compatibilidade do MCP). A ferramenta MCP
  `prazo_despacho` herda (descrição atualizada com as situações novas).
- Versão 0.9.0; testes para a regra de exibição, a ordem, a contagem e os rótulos.

## Fora do escopo
Marcar coletado manualmente; rastreio; AnyMarket; mudanças no coletor/aviso.

## Decisões minhas (para conferir)
- Card "Sem regra" substituído por "Aguardando coleta".
- Faturados no fim da lista, esmaecidos; filtro só no navegador.
