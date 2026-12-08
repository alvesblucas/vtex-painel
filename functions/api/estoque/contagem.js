// Quantos dos mais vendidos sem estoque ainda faltam pedir, para o número no menu.
import { exigirAba } from '../../_lib/permissoes.js';
import { json } from '../../_lib/resposta.js';

export async function onRequestGet(context) {
  exigirAba(context, 'estoque');
  const linha = await context.env.DB.prepare(
    'SELECT COUNT(*) AS n FROM estoque_top t WHERE NOT EXISTS (SELECT 1 FROM compras_pedidos p WHERE p.produto_id = t.produto_id)',
  ).first();
  return json({ total: linha?.n ?? 0 });
}
