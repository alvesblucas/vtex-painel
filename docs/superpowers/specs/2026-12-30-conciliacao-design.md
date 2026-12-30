# Aba Conciliação (v0.26.0)

## Por quê
Quem fecha o mês dos marketplaces perde tempo montando o relatório: exporta da VTEX, limpa os cancelados e junta o
frete e a nota de cada pedido. Depois confere também o frete por transportadora. A aba entrega esse relatório pronto e
guarda o que já foi conferido.

**Quem usa:** uma pessoa do financeiro, uma vez por mês, quando o mês fecha.
**Deu certo se:** ela fecha o mês sem exportar nem limpar o relatório da VTEX.
**Seria um fracasso se:** um total saísse errado sem aviso, ou se ela precisasse refazer a planilha à mão.

## Decidido com o usuário (30/12)
- O frete é o **cobrado no pedido**.
- O fechamento é **por mês**, pela **data do pedido** (confirmado por quem usa), com opção de trocar para a data da nota.
- Duas visões: **Marketplaces** e **Transportadoras**.
- Os pedidos do **site** entram só em Transportadoras, em linha separada, para o total bater com a fatura.
- Cancelados fora da soma, em lista separada. Devolução e pedido sem nota aparecem destacados.
- Colar lista de notas ou pedidos, marcar como conferido e escrever observação.
- Baixar o Excel do mês. Perfil "Financeiro" que vê só esta aba.
- Coluna **Motivo da devolução**, pedida por quem usa: o texto que a equipe escreve ao registrar a devolução.
- Raia: também comissão, taxa do frete e líquido.
- Aprimorar depois, conforme o uso.

## Fora desta versão
- Cruzar com o extrato do canal, com a fatura da transportadora ou com o banco. Precisa de um arquivo real de cada um.
- Custo real da transportadora: o valor da Intelipost é a cotação, não a fatura.
- Comissão dos outros canais.

## Abordagens
1. **Aba no painel, com tabela própria (escolhida).** Permite marcar, buscar e corrigir. Exige coleta e tela novas.
2. **Só o Excel mensal, automático.** Mais simples, mas não há onde marcar o que foi conferido.
3. **Já cruzar com extratos e faturas.** Resolve mais, mas depende de arquivos que ainda não temos.

## A tela
```
Conciliação   [‹ Dezembro/2026 ›]  [Data do pedido ▾]        [Baixar Excel]
( Marketplaces ) ( Transportadoras )

Canal    Pedidos  Produtos  Frete  Total  Sem nota  Devolução  Conferidos
Canal A      100         …      …      …         2         16  20 de 100
Total          …         …      …      …         …          …           …
Cancelados: 5 (fora da soma)  [ver]

‹ Canal A   [Todos|Faltam conferir|Conferidos|Sem nota|Devolução]  [Colar lista]
[ ] Data  Pedido  Nota  Produtos  Frete  Total  Transportadora  Situação  Observação
```
- **Mês inicial:** o último mês fechado. O mês corrente aparece com o aviso "mês em andamento".
- **Marketplaces:** uma linha por canal, sem o site. Clicar abre os pedidos do canal.
- **Raia:** o detalhe ganha Comissão, Taxa do frete, Frete descontado e Líquido informado pelo canal. Sem o dado, "—", nunca zero.
  O resumo diz quantos pedidos têm o líquido, para a soma parcial não parecer completa.
- **Transportadoras:** uma linha por transportadora, com pedidos e frete divididos em Marketplaces, Site e Total.
  - Pedido com mais de uma transportadora conta na primeira e aparece com o aviso "mais de uma transportadora".
  - Retirada em loja sem frete fica fora; retirada com frete pago (pedido misto) entra. Entrega sem transportadora informada vira a linha "Sem transportadora".
  - Aviso fixo: "Frete cobrado no pedido; não é o valor da fatura."
- **Total = Produtos + Frete.** Total é o valor do pedido na VTEX; Produtos é o total menos o frete, já com desconto.
  - O frete gravado já vem com o desconto de frete aplicado (conferido em 76 pedidos com desconto, inclusive frete grátis).
  - Com `faturamento.comFrete = false`, `pedidos.valor` já não tem o frete: aí Total = valor + frete.
- **Devolvidos** continuam na soma, com o destaque total ou parcial e o valor devolvido, porque o acerto depende do canal.
- **Motivo da devolução:** no detalhe dos devolvidos e em todas as abas de pedidos do Excel. Vazio quando não há devolução.
  - Quem usa chama de "Output Invoices Numbers", nome da coluna no relatório da VTEX. Na API, o texto está no
    `invoiceNumber` das notas de **entrada** (`type: "Input"`), não nas de saída, conferido em pedidos devolvidos.
    Exemplo: "Solicitado cancelamento - CLI0000000000".
  - Várias notas de entrada: textos diferentes separados por " · ". A busca também encontra por esse texto dentro do mês.
- **Colar lista:** aceita notas ou pedidos separados por linha, espaço, vírgula ou ponto e vírgula.
  - Mostra encontrados, não encontrados, repetidos, em outro mês e cancelados.
  - Nota que bate com mais de um pedido aparece para escolha e não entra na marcação em lote.
  - A marcação acontece só depois de ela confirmar a quantidade e o valor somado.
- **Conferido:** uma marca para cada visão, porque conferir o repasse não é conferir o frete. Guarda quem e quando, e
  pode ser desfeita. A observação (até 300 caracteres) também é por visão e não exige a marca.
- **Mudou depois de conferido:** se o total, o frete, a devolução (tipo ou valor) ou o cancelamento mudar após a marca, o pedido
  ganha esse destaque e volta para "Faltam conferir".
- **Excel (.xlsx):** Resumo, Transportadoras, Todos, uma aba por canal e Cancelados. Valores como número, datas como
  data, nota e pedido como texto. Traz o mês, a base da data e quando os dados foram atualizados.

## Dados
**Migração 0019**
- `conciliacao`: `pedido_id` PK, `nf`, `nf_em` (data da primeira nota de saída), `transportadora` (nome original), `varias_transportadoras`, `grupo` (nome agrupado),
  `devolucao` ('total' | 'parcial' | NULL), `valor_devolvido`, `motivo_devolucao`, `atualizado`. Índice em `nf_em`.
- `conciliacao_canal`: `pedido_id` PK, `bruto`, `comissao`, `taxa_frete`, `frete_canal`, `liquido`, `diverge`, `atualizado`.
- `conciliacao_marcas`: PK (`pedido_id`, `visao`), `conferido`, `quem`, `quando`, `obs` e o retrato no momento da marca
  (`total`, `frete`, `devolucao`, `valor_devolvido`, `cancelado`).
- Perfil `financeiro`: abas `["conciliacao"]`, com valores. Os outros perfis não ganham a aba; o administrador libera pela tela de usuários.

Valores em centavos. Nenhum dado de cliente. O motivo é texto livre da equipe: corta em 200 caracteres e mascara o que
parecer CPF, CNPJ, telefone ou e-mail antes de gravar; o código de atendimento (CLI + números) fica. As linhas não são apagadas. Canal, data, valor, frete e cancelamento
continuam vindo de `pedidos`.

**Coleta**
- **Coletor de pedidos:** já abre todos os pedidos dos últimos 15 dias. A partir do mesmo pedido, grava também
  `conciliacao`, sem nova consulta à VTEX. Reaproveita `notaETransportadora` e `devolucaoDoPedido`.
  O motivo é gravado mesmo quando a nota de entrada vem sem valor; nesse caso o destaque é "devolução sem valor".
  Só regrava o que mudou, por causa do teto diário de gravações do D1.
- **Devolução ou cancelamento tardio:** cada execução agendada relê também 5 dias entre o 16º e o 60º dia para trás, os
  relidos há mais tempo primeiro. Cada dia volta a ser lido em cerca de 9 execuções.
- **Raia:** o coletor atual já recebe os valores na listagem. Grava em `conciliacao_canal`, ligando pelo número do
  marketplace à tabela `pedidos`. Zero ou mais de um pedido encontrado: não grava e conta no log.
  Nenhum campo de cliente é lido.
  - Ligação: `<prefixo>-` + `marketplace_number` contra `pedidos.id` sem o sufixo de desmembramento. Pedido desmembrado fica sem
    líquido e aparece no contador.
  - Valores em reais, positivos: `payments.gross_amount`, soma de `items[].product_fee` (comissão),
    `items[].freight_service_fee` (taxa do frete), `shipping.seller_shipping_cost` (frete) e `payments.net_amount`.
  - **A taxa do frete vem repetida em cada item: usar uma vez só (o maior valor), nunca somar.**
  - Conta: bruto − comissão − taxa do frete − frete = líquido, com folga de 3 centavos. Conferida num mês inteiro. Quem não fecha recebe `diverge = 1` e destaque na tela.
  - O líquido pode ser negativo; mostrar assim, não como falta de dado.
  - Cancelado também traz líquido na API: nunca entra na soma.
- **Carga inicial:** dezembro, com um comando próprio que cobre VTEX e Raia (todos os status, inclusive o 4; o coletor normal só
  lista os finalizados dos últimos 20 dias), conferindo antes o consumo do D1. O mês anterior também entra, para a
  base "data da nota" ficar completa. Outros meses só se ela pedir.
- **Falha:** erro ao gravar a conciliação não derruba a coleta de pedidos. A aba avisa quando os dados estão atrasados.

**Entrega contratada pelo canal** (Raia, Amazon DBA, Magalu Entregas): não vem na fatura das transportadoras da loja. Fica em
linha própria, "Entrega pelo canal · <canal>", e não junto da Total Express ou dos Correios. Reconhecida pelo nome interno
da doca (`vtex:fob_…`), pelo sufixo `_DBA`, pelo prefixo da Raia ou pelo nome do próprio canal.

**Agrupamento das transportadoras:** lista `[nome, regex]` na configuração da instância, no mesmo formato de `origens`.
Nome sem regra aparece como veio, para não sumir da conta.

## API
Todas exigem a aba `conciliacao` **e** permissão de ver valores; sem uma delas, 403.
- `GET /api/conciliacao?mes=AAAA-MM&base=pedido|nota`: os dois resumos, os cancelados e a data dos dados.
- `GET /api/conciliacao/pedidos?mes&base&canal|grupo`: linhas do detalhe. Sem canal nem grupo, o mês todo (Excel).
- `POST /api/conciliacao/buscar`: até 200 números por chamada, em qualquer mês. A tela divide listas maiores.
- `POST /api/conciliacao/marcar`: até 200 pedidos por chamada; marca, desmarca ou grava observação, com auditoria.
  Só marca o pedido que ainda está como a pessoa viu na tela; o que mudou volta para conferência.

Na base "nota", pedido sem nota fica fora do mês e aparece num contador à parte.
O MCP não ganha ferramenta para esta aba.

## Como provar que está certo
- Testes das regras (várias notas, devolução, motivo e máscara, retirada, transportadora sem regra), da API, das permissões e do Excel.
- Dezembro do painel contra o Excel já entregue (só marketplaces, data do pedido no horário
  de Brasília, sem cancelados, 01 a 28/12): mesmos pedidos e centavos. Diferença só com causa explicada.
- 60 pedidos sorteados contra a VTEX e 20 da Raia contra o portal.
- Leituras do D1 por abertura da aba medidas antes de publicar.
- O usuário confere a tela antes de publicar; o acesso do financeiro só é criado depois.

## Decisões minhas, para conferir
- Marca separada para repasse e para frete.
- Aviso quando o pedido muda depois de conferido. Cancelado depois de conferido fica no canal, fora da soma, até alguém dar ciência.
- Devolvido continua na soma, destacado.
- O Excel é gerado no navegador por um módulo próprio, sem biblioteca nova.

## Livre para quem for construir
Nomes de arquivos, detalhes visuais dentro do padrão atual, ordem das colunas no celular e textos de erro.
