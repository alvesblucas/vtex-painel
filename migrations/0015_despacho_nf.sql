-- Tela da Expedição (painel v0.20.0): número da nota de saída e transportadora de cada faturado de marketplace.
ALTER TABLE despacho_historico ADD COLUMN nf TEXT;
ALTER TABLE despacho_historico ADD COLUMN transportadora TEXT;
