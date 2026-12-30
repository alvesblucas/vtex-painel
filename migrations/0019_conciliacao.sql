-- Aba Conciliação (painel v0.26.0): fechamento mensal dos marketplaces e do frete por transportadora.
-- Canal, data, valor, frete e cancelamento continuam em `pedidos`; aqui fica o que faltava. Sem dado de cliente.
-- As linhas não são apagadas: o mês fechado precisa continuar igual.
CREATE TABLE conciliacao (
  pedido_id TEXT PRIMARY KEY,
  numero TEXT NOT NULL,             -- id sem o prefixo do afiliado nem o sufixo: como aparece no extrato do canal
  total INTEGER NOT NULL,           -- valor do pedido com frete, qualquer que seja faturamento.comFrete
  nf TEXT, nf_em TEXT,              -- números da nota de saída ("1, 2") e dia local da primeira
  transportadora TEXT, grupo TEXT,  -- nome original e nome agrupado
  varias_transportadoras INTEGER NOT NULL DEFAULT 0,
  devolucao TEXT,                   -- 'total' | 'parcial' | 'sem_valor' | NULL
  valor_devolvido INTEGER, motivo_devolucao TEXT,
  atualizado TEXT NOT NULL
) WITHOUT ROWID;
CREATE INDEX conciliacao_nf ON conciliacao (nf);
CREATE INDEX conciliacao_nf_varias ON conciliacao (pedido_id, nf) WHERE nf LIKE '%,%';
CREATE INDEX conciliacao_nf_em ON conciliacao (nf_em);
CREATE INDEX conciliacao_numero ON conciliacao (numero);
-- Valores informados pelo próprio canal (hoje, Raia). diverge = 1: bruto - descontos não dá o líquido informado.
CREATE TABLE conciliacao_canal (
  pedido_id TEXT PRIMARY KEY,
  bruto INTEGER, comissao INTEGER, taxa_frete INTEGER, frete_canal INTEGER, liquido INTEGER,
  diverge INTEGER NOT NULL DEFAULT 0, atualizado TEXT NOT NULL
) WITHOUT ROWID;
-- Marca de conferido e observação, uma por visão, com o retrato do pedido no momento da marca.
CREATE TABLE conciliacao_marcas (
  pedido_id TEXT NOT NULL,
  visao TEXT NOT NULL,              -- 'marketplaces' | 'transportadoras'
  conferido INTEGER NOT NULL DEFAULT 0, quem TEXT, quando TEXT, obs TEXT NOT NULL DEFAULT '',
  total INTEGER, frete INTEGER, devolucao TEXT, valor_devolvido INTEGER, cancelado INTEGER,
  PRIMARY KEY (pedido_id, visao)
) WITHOUT ROWID;
-- Quando cada dia antigo foi relido (devolução ou cancelamento tardio).
CREATE TABLE conciliacao_dias (dia TEXT PRIMARY KEY, relido TEXT NOT NULL) WITHOUT ROWID;
INSERT INTO perfis (id, nome, abas, ver_valores) VALUES ('financeiro', 'Financeiro', '["conciliacao"]', 1)
  ON CONFLICT(id) DO NOTHING;
