-- Menos linhas lidas por consulta (painel v0.25.2): o D1 grátis tem teto de 5 milhões de leituras por dia.
-- Rastreio por canal (coletores da Raia, Amazon, Intelipost e Bisturi Express liam a tabela inteira).
CREATE INDEX rastreio_fonte ON rastreio (fonte, finalizado);
-- Tela Rastreio: só os entregues recentes.
CREATE INDEX rastreio_entregue ON rastreio (situacao, entregue_em);
-- Tela Rastreio: devoluções totais recentes.
CREATE INDEX devolucoes_total ON devolucoes (detectado) WHERE tipo = 'total';
