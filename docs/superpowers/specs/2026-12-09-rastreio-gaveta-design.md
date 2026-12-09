# Rastreio: detalhe do pedido em gaveta (design curto)

**Intenção:** na lista da sub-aba Pedidos › Rastreio, clicar no pedido abre uma gaveta lateral com o mesmo
conteúdo da busca do atendimento, sem copiar o número e buscar.

**Escopo:** só a lista do Rastreio (Site e Marketplaces ficam como estão — decisão do usuário).

**Abordagens consideradas**
- **Escolhida:** reaproveitar `gavetaLeitura` (modal.js, já usada em Vendas) e, no clique, buscar o detalhe em
  `GET /api/pedidos/rastreio?q=<pedido_id>`, escolhendo o resultado de `pedido_id` exatamente igual.
- Mandar o detalhe (histórico, link, comprovante) junto com a lista: payload bem maior a cada abertura para
  dados que quase nunca são abertos. Descartada.
- Expandir a linha dentro da tabela: apertado, ruim no celular. Descartada.

**Comportamento**
- Número do pedido na lista vira botão (acessível por teclado) `data-detalhe-rastreio="<id>"`.
- Gaveta com título "Pedido <id>", "Carregando…", depois `htmlResultadoRastreio` do resultado exato.
- Sem resultado exato: "Não foi possível carregar este pedido." Falha na API: mesma mensagem.
- Fecha por ×, Esc, clique fora ou troca de rota (comportamento da própria gaveta).
- Botão "Copiar link de rastreio" funciona dentro da gaveta.
- Versão 0.13.3.

**Deixado ao construtor:** estilo do botão do número (parecer link), sem mudar a API.
