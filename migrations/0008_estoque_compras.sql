-- Estoque para o Compras: registro de desde quando cada produto está sem estoque (desde_minimo = 1 quando a data é
-- só um limite inferior), os mais vendidos sem estoque da última coleta, o que voltou (14 dias) e os pedidos feitos
-- ao fornecedor (marcados no painel; retrato do produto para seguir visível fora do top).
CREATE TABLE estoque_zerados (produto_id TEXT PRIMARY KEY, desde TEXT NOT NULL, desde_minimo INTEGER NOT NULL DEFAULT 0);
CREATE TABLE estoque_top (
  posicao INTEGER PRIMARY KEY, produto_id TEXT NOT NULL, nome TEXT, marca TEXT, ref TEXT, ean TEXT,
  categoria TEXT, preco INTEGER, url TEXT
);
CREATE TABLE estoque_voltaram (
  produto_id TEXT PRIMARY KEY, voltou TEXT NOT NULL, nome TEXT, marca TEXT, ref TEXT, url TEXT,
  tinha_pedido INTEGER NOT NULL DEFAULT 0, previsao TEXT
);
CREATE TABLE compras_pedidos (
  produto_id TEXT PRIMARY KEY, previsao TEXT NOT NULL, obs TEXT NOT NULL DEFAULT '', quem TEXT NOT NULL,
  quando TEXT NOT NULL, nome TEXT, marca TEXT, ref TEXT, url TEXT, fora_do_site INTEGER NOT NULL DEFAULT 0
);
