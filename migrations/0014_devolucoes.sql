-- Devolução depois de faturar (painel v0.19.0): nota de entrada (type "Input") no pedido faturado da OMS.
-- tipo: 'total' (entradas >= saídas), 'parcial' ou NULL (conferido, sem devolução). Sem dado pessoal.
CREATE TABLE devolucoes (
  pedido_id TEXT PRIMARY KEY,
  tipo TEXT,
  valor_saida INTEGER,
  valor_entrada INTEGER,
  detectado TEXT,
  conferido TEXT NOT NULL
);
