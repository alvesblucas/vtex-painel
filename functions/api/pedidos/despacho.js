// Pedidos de marketplace em aberto com o prazo de despacho e a situação calculada agora, mais os faturados que
// ainda aguardam a coleta (até o fim do dia do prazo). Amazon em aberto leva quando a etiqueta libera.
import { despachoAberto, despachoFaturadosRecentes, dadosAte, fusoHoras } from '../../_lib/consultas.js';
import { exigirAba } from '../../_lib/permissoes.js';
import { json } from '../../_lib/resposta.js';
import { situacao, faturadoVisivel, situacaoFaturado, etiquetaDoPedido } from '../../../coletores/despacho-regras.mjs';

const DIA_MS = 86_400_000;
const JANELA_DIAS = 7;

export async function onRequestGet(context) {
  exigirAba(context, 'pedidos');
  const db = context.env.DB;
  const agora = Date.now();
  const fuso = fusoHoras(context.env);
  const abertos = (await despachoAberto(db)).map((p) => ({ ...p, situacao: situacao(p.prazo, agora, fuso), etiqueta: etiquetaDoPedido(p, agora, fuso) }));
  const ids = new Set(abertos.map((p) => p.pedido_id));
  const desdeDia = new Date(agora - JANELA_DIAS * DIA_MS + fuso * 3_600_000).toISOString().slice(0, 10);
  const faturados = (await despachoFaturadosRecentes(db, desdeDia))
    .filter((p) => !ids.has(p.pedido_id) && faturadoVisivel(p.prazo, p.faturado, agora, fuso))
    .map((p) => ({ ...p, status: 'invoiced', chegou_atrasado: false, situacao: situacaoFaturado(p.prazo, p.faturado) }));
  const pedidos = [...abertos, ...faturados];
  const contagem = { atrasado: 0, hoje: 0, amanha: 0, sem_regra: 0, chegou_atrasado: 0, faturado: 0 };
  for (const p of pedidos) {
    if (p.situacao === 'faturado' || p.situacao === 'faturado_atrasado') contagem.faturado++;
    else if (p.situacao in contagem) contagem[p.situacao]++;
    if (p.chegou_atrasado) contagem.chegou_atrasado++;
  }
  return json({ pedidos, contagem, atualizado: await dadosAte(db, 'despacho') });
}
