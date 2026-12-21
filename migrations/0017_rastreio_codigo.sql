-- Código de rastreio do canal (painel v0.24.0): hoje só a Amazon (trackingNumber dos pacotes). Vai para a coluna
-- Rastreio da Expedição quando a VTEX não tem código.
ALTER TABLE rastreio ADD COLUMN codigo TEXT;
