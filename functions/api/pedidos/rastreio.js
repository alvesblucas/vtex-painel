// Rastreio da Intelipost (coleta de 30 em 30 min no expediente): cartões e lista da logística, e a busca do
// atendimento por número do pedido (VTEX ou marketplace) ou da nota fiscal (?q=).
import { rastreioResumo, rastreioBusca, dadosAte, fusoHoras } from '../../_lib/consultas.js';
import { exigirAba } from '../../_lib/permissoes.js';
import { json } from '../../_lib/resposta.js';
import { SITUACOES, atrasado, entregueComAtraso } from '../../../coletores/rastreio-regras.mjs';
import { horasUteis } from '../../../coletores/travados-regras.mjs';
import { situacaoBE, ROTULOS_BE, baixaDoUltimoLote } from '../../../coletores/bisturi-express-regras.mjs';

// Horas úteis sem feriados (a Function não consulta a BrasilAPI): feriado conta como dia útil.
// Bisturi Express: situação pelas noites sem baixa (situacaoBE), não pela previsão.
export const REGRAS = { rotulos: SITUACOES, atrasado, entregueComAtraso, horasUteis, situacaoBE, rotulosBE: ROTULOS_BE, baixaDoUltimoLote };

export async function onRequestGet(context) {
  exigirAba(context, 'pedidos');
  const db = context.env.DB;
  const agora = Date.now();
  const q = new URL(context.request.url).searchParams.get('q');
  if (q !== null) return json({ resultados: await rastreioBusca(db, q, agora, REGRAS, fusoHoras(context.env)) });
  const dados = await rastreioResumo(db, agora, fusoHoras(context.env), REGRAS);
  return json({ ...dados, atualizado: await dadosAte(db, 'rastreio') });
}
