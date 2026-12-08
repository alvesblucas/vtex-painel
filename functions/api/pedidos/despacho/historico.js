// Histórico de despacho por marketplace no período (faturados).
import { despachoHistorico, dadosAte, filtrosDaRequisicao } from '../../../_lib/consultas.js';
import { exigirAba } from '../../../_lib/permissoes.js';
import { json } from '../../../_lib/resposta.js';

export async function onRequestGet(context) {
  exigirAba(context, 'pedidos');
  const db = context.env.DB;
  const { f } = filtrosDaRequisicao(context);
  return json({ marketplaces: await despachoHistorico(db, { de: f.de, ate: f.ate }), dadosAte: await dadosAte(db, 'despacho') });
}
