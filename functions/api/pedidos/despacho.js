// Pedidos de marketplace em aberto com o prazo de despacho e a situação calculada agora.
import { despachoAberto, dadosAte, fusoHoras } from '../../_lib/consultas.js';
import { exigirAba } from '../../_lib/permissoes.js';
import { json } from '../../_lib/resposta.js';
import { situacao } from '../../../coletores/despacho-regras.mjs';

export async function onRequestGet(context) {
  exigirAba(context, 'pedidos');
  const db = context.env.DB;
  const agora = Date.now();
  const fuso = fusoHoras(context.env);
  const pedidos = (await despachoAberto(db)).map((p) => ({ ...p, situacao: situacao(p.prazo, agora, fuso) }));
  const contagem = { atrasado: 0, hoje: 0, amanha: 0, sem_regra: 0, chegou_atrasado: 0 };
  for (const p of pedidos) {
    if (p.situacao in contagem) contagem[p.situacao]++;
    if (p.chegou_atrasado) contagem.chegou_atrasado++;
  }
  return json({ pedidos, contagem, atualizado: await dadosAte(db, 'despacho') });
}
