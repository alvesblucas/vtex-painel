-- Pedidos do site travados, sem rastreio e duplicados (lista substituída a cada coleta), faturados já
-- resolvidos (não reabrir), contagem da Azul e os casos marcados como "Conferido" (nunca apagados pela coleta).
CREATE TABLE site_casos (
  pedido_id TEXT NOT NULL, tipo TEXT NOT NULL, etapa TEXT NOT NULL DEFAULT '', horas REAL, desde TEXT,
  frete TEXT, grupo TEXT, minutos INTEGER, atualizado TEXT NOT NULL,
  PRIMARY KEY (pedido_id, tipo)
);
CREATE TABLE site_resolvidos (pedido_id TEXT PRIMARY KEY, faturado TEXT NOT NULL);
CREATE TABLE site_resumo (chave TEXT PRIMARY KEY, valor INTEGER NOT NULL);
CREATE TABLE site_conferidos (chave TEXT PRIMARY KEY, quem TEXT NOT NULL, quando TEXT NOT NULL);
