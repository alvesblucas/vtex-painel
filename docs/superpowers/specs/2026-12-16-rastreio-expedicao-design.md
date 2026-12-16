# Coluna Rastreio na Expedição (16/12/2026)

**Por quê:** a Gabriela (operação) aprovou a Expedição e pediu o rastreio ao lado da Etiqueta, para conferir o
pedido enquanto ele está no estoque: código legível na TV e link clicável no computador. Rastreio NÃO indica saída
(na Bisturi Express o número nasce na NF: em 16/12, 30 pedidos no estoque já tinham rastreio); a saída segue pelo
evento DESPACHADO / coleta, como hoje.

**Fonte:** o pacote de saída da nota na VTEX (`packageAttachment.packages[]`, sem `type: 'Input'`) traz
`trackingNumber` e `trackingUrl` (a Bisturi Express também sobe o rastreio para a VTEX). O coletor do despacho já
abre cada faturado de marketplace para ler nota e transportadora (`notaETransportadora`); passa a ler também o
rastreio.

**Fase 1 (esta entrega, sem tela):**
- Migração 0016: `despacho_historico.rastreio_codigo TEXT`, `despacho_historico.rastreio_link TEXT`.
- `notaETransportadora` devolve também `rastreio_codigo` (trackingNumbers distintos dos pacotes de saída, "a, b"
  quando mais de um; '-' e vazio = null) e `rastreio_link` (o 1º trackingUrl https/http válido; só http(s)).
- Gravados no histórico na hora do faturamento e no "completar" — que hoje relê quem está sem NF e passa a reler
  também quem está **sem rastreio e ainda não saiu** (o código pode chegar depois da nota, ex.: etiqueta da Raia
  gerada mais tarde). Mesmo teto (100/rodada) e janela (15 dias); prioridade igual (quem não saiu primeiro).
- Log do despacho ganha a contagem com rastreio; depois de 1 rodada, contar por canal no D1 e o usuário confere
  1 pedido de cada canal no portal.

**Fase 2 (depois da conferência, outra entrega):** coluna Rastreio depois de Etiqueta: código (link no
computador, texto na TV), "—" sem dado; fallback do link do canal (`rastreio.link`) e do código do pacote da Amazon
decididos pelas contagens da fase 1.

**Fora:** nenhum dado pessoal (trackingNumber/URL não identificam o comprador); nada muda em prazo, coleta ou
alertas.

**Abordagens:** (1) VTEX pelo despacho — escolhida: uma fonte para todos os canais, já aberta pelo coletor;
(2) cada coletor de canal grava seu código (Raia `tracking_code`, Intelipost, Amazon) — 4 coletores e canais sem
código ficariam de fora; vira só fallback se a VTEX não tiver.
