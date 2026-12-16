# Etiqueta emitida na Expedição — Raia, Magalu e Amazon (16/12/2026)

**Por quê:** o estoque gera a etiqueta (Portal RD na Raia, Magalu Entregas, Amazon DBA). Na TV da Expedição a operação
quer ver quem ainda precisa de etiqueta e quem só espera coleta. Hoje a coluna Etiqueta só existe para a Amazon e,
quando a etiqueta existe, mostra o horário calculado ("Etiqueta liberada"), não a confirmação.

**Objetivo:** coluna Etiqueta da Expedição (pedidos "Aguardando coleta") mostra, por canal:
- **Raia:** `ras_estado` '50' (Aguardando Etiqueta) ou '53' (Aguardando Coleta / Envio, antes da etiqueta) → "Sem etiqueta"; '5' (Em Transporte, sem
  coleta) → "Etiqueta emitida". Outros códigos ou sem linha de rastreio → vazio.
- **Magalu:** `ras_estado` 'faturado' → "Sem etiqueta"; 'etiqueta' → "Etiqueta emitida". Sem linha → vazio.
- **Amazon DBA:** pacote existe (PENDING_*) → "Etiqueta emitida" (antes "Etiqueta liberada"); SEM_PACOTE e
  LABEL_CANCELLED seguem como hoje.
- "Sem etiqueta" é alerta (vermelho) só 1 h depois da NF, nos três canais (mesma tolerância da Amazon).

**Fora:** A faturar continua com a regra de liberação da Amazon; aba Pedidos/Marketplaces sem mudança; nenhum coletor
novo (os dados já estão no rastreio); sem migração.

**Abordagens:** (1) traduzir o estado que já está no rastreio, na regra da Expedição — escolhida, sem rede nem banco
novo; (2) gravar uma coluna "etiqueta_em" nos coletores — daria a hora, mas exige migração e mexe em 3 coletores, sem
ganho para a TV agora.

**Decidido com o usuário:** o estoque gera a etiqueta no Portal RD (16/12), então 53 = sem etiqueta.

**Correção 16/12 (v0.21.1):** 53 NÃO é "sem etiqueta". Sequência do Portal RD (spec 2026-12-10-rastreio-raia):
3 aguardando faturamento → 50 aguardando etiqueta → 4/53 aguardando coleta/envio → 5 em transporte. Pedido
RDM-261215054561 em 53 estava com etiqueta impressa no portal. Agora: 50 = sem; 4, 53 e 5 (sem coleta) = emitida.
