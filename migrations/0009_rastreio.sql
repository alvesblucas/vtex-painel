-- Rastreio da Intelipost (painel v0.13.0): um registro por pedido faturado acompanhado. Sem dado pessoal: nada de
-- nome, documento, telefone ou endereço do cliente nem de quem recebeu (o comprovante é só a URL da imagem).
CREATE TABLE rastreio (
  pedido_id TEXT PRIMARY KEY, numero_mkt TEXT, canal TEXT, nf TEXT, nf_emissao TEXT,
  transportadora TEXT, metodo TEXT, estado TEXT, estado_rotulo TEXT, situacao TEXT NOT NULL,
  ultimo_evento TEXT, ultimo_evento_em TEXT, previsao TEXT, previsao_original TEXT, entregue_em TEXT,
  link TEXT, comprovante TEXT, historico TEXT, encontrado INTEGER NOT NULL DEFAULT 1,
  consultado TEXT, finalizado TEXT, atualizado TEXT NOT NULL
);
CREATE INDEX rastreio_nf ON rastreio (nf);
CREATE INDEX rastreio_numero_mkt ON rastreio (numero_mkt);
CREATE INDEX rastreio_situacao ON rastreio (situacao);
-- Faturados que não vão para a Intelipost (entrega própria, marketplace sem Intelipost): para não reabrir na OMS.
CREATE TABLE rastreio_ignorados (pedido_id TEXT PRIMARY KEY, criado TEXT NOT NULL);
