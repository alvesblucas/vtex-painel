-- Coluna Rastreio da Expedição (painel v0.22.0): código e link de rastreio do pacote de saída na VTEX.
ALTER TABLE despacho_historico ADD COLUMN rastreio_codigo TEXT;
ALTER TABLE despacho_historico ADD COLUMN rastreio_link TEXT;
