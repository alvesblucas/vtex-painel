# Marketplaces: "Coletado" vindo do rastreio (design curto)

**Intenção:** na sub-aba Pedidos › Marketplaces, o faturado deixa de ficar "Aguardando coleta" às cegas: com o
rastreio da Intelipost, mostra quando a transportadora de fato coletou, e o que ela não coletou continua à vista.

**Escolha do usuário (opção A):**
- Coletado: fica na lista até o fim do dia (regra de hoje), com "Coletado às HH:MM" em verde.
- Não coletado: continua na lista depois do dia do prazo como "Não coletado" (alerta), até ser coletado.
- O cartão "Faturados" conta só o que aguarda coleta.
- Envio próprio / fora da Intelipost (sem linha no rastreio, `fora`, ignorados): comportamento de hoje.

**Abordagens**
- **Escolhida:** coletor do rastreio grava `coletado_em` (migração 0010) e a API do despacho cruza
  `despacho_historico` com `rastreio` pelo `pedido_id`. Uma fonte só da verdade, sem chamada nova.
- Ler a coleta do histórico na hora da consulta: o histórico guarda o estado traduzido, frágil. Descartada.
- Consultar a Intelipost no coletor do despacho: duplica chamadas e tempo de job. Descartada.

**Decisões (minhas, para conferência)**
- `coletado_em` por volume = `shipped_date_iso` do volume, ou o 1º evento com estado SHIPPED, IN_TRANSIT,
  TO_BE_DELIVERED ou DELIVERED. Pedido coletado quando todos os volumes foram; vale a maior data.
- Linha antiga sem `coletado_em` mas em trânsito/saiu/entregue conta como coletada, sem hora ("Coletado").
- "Não coletado": tem rastreio encontrado, não coletado, e o dia do prazo (ou do faturamento, se depois) já
  passou. Fica visível enquanto o faturamento estiver na janela de 7 dias da lista (a mesma de hoje).
- Pílula: Coletado = ok (verde); Não coletado = erro. Não coletado entra no número da sub-aba Marketplaces.
- Versão 0.14.0 (migração nova).
