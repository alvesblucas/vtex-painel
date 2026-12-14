-- Bisturi Express (painel v0.18.0): noites em que o lote da integração do Winthor rodou sem trazer a baixa do pedido.
ALTER TABLE rastreio ADD COLUMN noites_sem_baixa INTEGER;
-- Última consulta à API própria de rastreio (no máximo uma por hora por pedido).
ALTER TABLE rastreio ADD COLUMN api_consultado TEXT;
-- Pedidos faturados abertos na OMS que não são Bisturi Express (para não reabrir a cada rodada).
CREATE TABLE be_vistos (pedido_id TEXT PRIMARY KEY, criado TEXT NOT NULL);
-- Noites já relidas: lote = 1 se a integração lançou alguma baixa naquela noite.
CREATE TABLE be_noites (dia TEXT PRIMARY KEY, lote INTEGER NOT NULL, relido TEXT NOT NULL);
