// Marca, edita ou desfaz o "pedido feito" de um produto (qualquer pessoa com a aba Estoque); fica na auditoria.
// Ao marcar, guarda um retrato do produto (do top atual ou do pedido já existente) para ele seguir visível.
import { comandoAuditoria, invalido, lerCorpo, somenteChaves } from '../../_lib/admin.js';
import { hojeLocal } from '../../_lib/consultas.js';
import { exigirAba } from '../../_lib/permissoes.js';
import { json } from '../../_lib/resposta.js';
import { validarPedido } from '../../../coletores/estoque-regras.mjs';

const ID = /^[\w-]{1,40}$/;

export async function onRequestPost(context) {
  exigirAba(context, 'estoque');
  const corpo = await lerCorpo(context.request);
  somenteChaves(corpo, ['produto_id', 'previsao', 'obs', 'pedido']);
  const { produto_id: id, pedido } = corpo;
  if (typeof id !== 'string' || !ID.test(id)) throw invalido('Produto inválido.');
  if (typeof pedido !== 'boolean') throw invalido('pedido deve ser verdadeiro ou falso.');
  const db = context.env.DB;
  const quem = context.data.eu.email;
  if (!pedido) {
    await db.batch([
      db.prepare('DELETE FROM compras_pedidos WHERE produto_id = ?').bind(id),
      comandoAuditoria(db, { quem, acao: 'estoque.pedido-desfeito', alvo: id }),
    ]);
    return json({ produto_id: id, pedido: null });
  }
  let dados;
  try {
    dados = validarPedido({ previsao: corpo.previsao, obs: corpo.obs ?? '' }, hojeLocal(context.env));
  } catch (e) {
    throw invalido(e.message);
  }
  const retrato = await db.prepare('SELECT nome, marca, ref, url FROM estoque_top WHERE produto_id = ?').bind(id).first()
    ?? await db.prepare('SELECT nome, marca, ref, url FROM compras_pedidos WHERE produto_id = ?').bind(id).first();
  if (!retrato) throw invalido('Produto fora da lista de compras.');
  const quando = new Date().toISOString();
  await db.batch([
    db.prepare(`INSERT INTO compras_pedidos (produto_id, previsao, obs, quem, quando, nome, marca, ref, url) VALUES (?,?,?,?,?,?,?,?,?)
      ON CONFLICT(produto_id) DO UPDATE SET previsao=excluded.previsao, obs=excluded.obs, quem=excluded.quem, quando=excluded.quando`)
      .bind(id, dados.previsao, dados.obs, quem, quando, retrato.nome, retrato.marca, retrato.ref, retrato.url),
    comandoAuditoria(db, { quem, acao: 'estoque.pedido', alvo: id, depois: dados }),
  ]);
  return json({ produto_id: id, pedido: { ...dados, quem, quando } });
}
