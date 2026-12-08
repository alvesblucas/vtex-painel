// Estoque para o Compras: mais vendidos sem estoque (Comprar), pedidos feitos ao fornecedor e o que voltou.
import { estoqueCompras, dadosAte, hojeLocal } from '../_lib/consultas.js';
import { exigirAba } from '../_lib/permissoes.js';
import { json } from '../_lib/resposta.js';
import { situacaoPedido, diasSemEstoque } from '../../coletores/estoque-regras.mjs';

export async function onRequestGet(context) {
  exigirAba(context, 'estoque');
  const db = context.env.DB;
  const dados = await estoqueCompras(db, hojeLocal(context.env), { situacaoPedido, diasSemEstoque });
  return json({ ...dados, atualizado: await dadosAte(db, 'estoque') });
}
