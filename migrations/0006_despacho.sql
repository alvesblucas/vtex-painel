-- Prazo de despacho dos pedidos de marketplace: lista em aberto (substituída a cada coleta) e histórico no faturamento.
CREATE TABLE despacho_aberto (
  pedido_id TEXT PRIMARY KEY, marketplace TEXT NOT NULL, compra TEXT NOT NULL, chegou_vtex TEXT NOT NULL,
  prazo TEXT, prazo_fonte TEXT NOT NULL, status TEXT NOT NULL, chegou_atrasado INTEGER NOT NULL DEFAULT 0,
  avisado TEXT NOT NULL DEFAULT '', atualizado TEXT NOT NULL
);
CREATE TABLE despacho_historico (
  pedido_id TEXT PRIMARY KEY, marketplace TEXT NOT NULL, dia TEXT NOT NULL, compra TEXT NOT NULL, chegou_vtex TEXT NOT NULL,
  prazo TEXT, prazo_fonte TEXT NOT NULL, faturado TEXT NOT NULL, folga_min INTEGER
);
CREATE INDEX despacho_historico_dia ON despacho_historico (dia);
