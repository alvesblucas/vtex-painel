// Pedidos do site travados, sem rastreio e possíveis duplicados (coleta de 30 em 30 min no expediente), com o
// "Conferido" de cada caso e o link do Admin da VTEX.
import { pedidosSite, dadosAte } from '../../_lib/consultas.js';
import { exigirAba } from '../../_lib/permissoes.js';
import { json } from '../../_lib/resposta.js';
import { ETAPAS, chaveCaso } from '../../../coletores/travados-regras.mjs';

export const adminPedidos = (env) => (/^[a-z0-9-]+$/i.test(String(env?.VTEX_CONTA ?? '')) ? `https://${env.VTEX_CONTA}.myvtex.com/admin/orders/` : null);

export async function onRequestGet(context) {
  exigirAba(context, 'pedidos');
  const db = context.env.DB;
  const dados = await pedidosSite(db, ETAPAS, chaveCaso);
  return json({ ...dados, atualizado: await dadosAte(db, 'travados'), admin: adminPedidos(context.env) });
}
