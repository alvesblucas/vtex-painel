# Devolução depois de faturar (v0.19.0)

## Por quê
Na VTEX, um pedido cancelado ou devolvido depois do faturamento continua com o status "Faturado". Exemplo:
PGM-1681026015261-01. Por isso o painel o mostra para sempre como "Aguardando coleta" (aba Rastreio) ou
"Não coletado" (aba Marketplaces). A expedição perde tempo com pedidos que não vão sair.

Em 14/12, dos 121 pedidos parados em "aguardando coleta", 8 tinham devolução: 6 totais e 2 parciais.

## Como a VTEX marca a devolução
- Em `packageAttachment.packages[]` aparece uma nota do tipo `"Input"` (nota de entrada), com
  `restitutions.Refund`, além da nota de saída (sem `type` ou com `type: "Output"`).
- O `invoiceNumber` da nota de entrada é texto livre ("Solicitado cancelamento", "CLI… - CANCELOU") e não serve
  para a regra.

## Regra (decisão do usuário, 14/12)
- **Total:** a soma dos `invoiceValue` das notas de entrada é maior ou igual à soma das notas de saída.
  - Situação "Devolvido".
  - Sai dos alertas e dos cartões.
  - Na aba Marketplaces, fica na lista só enquanto o pedido faturado ficaria visível normalmente, nunca como alerta.
  - Na aba Rastreio, aparece por 7 dias depois de detectada, sem contar em nenhum cartão. A busca sempre a encontra.
- **Parcial:** a soma das entradas é maior que 0 e menor que a das saídas.
  - O pedido segue normal, porque o resto da mercadoria ainda sai.
  - Ganha a etiqueta "devolução parcial" ao lado da situação, nas duas abas.
- **Sem nota de entrada:** nada muda.

## Como (minhas decisões)
- **Tabela nova `devolucoes`** (migração 0014): `pedido_id` PK, `tipo` ('total' | 'parcial' | NULL), `valor_saida`,
  `valor_entrada`, `detectado`, `conferido`. Sem dado pessoal.
- **Coletor de despacho:** ganha a conferência das devoluções, rodando de 30 em 30 min no expediente.
  - Por isso não precisa mudar nada na instância.
  - A conferência fica num bloco próprio: se ela falhar, só gera um aviso no log e o despacho grava normalmente.
- **Quem é conferido, só com GET na OMS:**
  - Grupo 1: linhas do `rastreio` em aberto (`finalizado IS NULL`) e que ainda não saíram: situação aguardando,
    pendente ou fora (todas as fontes), mais as Bisturi Express sem `coletado_em`.
  - Grupo 2: faturados de marketplace dos últimos 7 dias (`despacho_historico`) que ainda não têm linha no rastreio.
  - Ficam de fora a devolução total já marcada e quem foi conferido há menos de 3 h.
  - Até 150 pedidos por rodada, os nunca conferidos e os mais antigos primeiro.
  - Em 14/12, o total de candidatos ficaria entre 300 e 450.
- **Leitura:** a API junta `devolucoes` por LEFT JOIN, em Marketplaces (`despachoFaturadosRecentes`) e em Rastreio
  (resumo e busca).
- **Limpeza:** linha com `conferido` de mais de 30 dias sai.

## Fora do escopo
- Devolução de pedido que já saiu ou foi entregue: é assunto do rastreio da transportadora.
- Ler o motivo da devolução.
