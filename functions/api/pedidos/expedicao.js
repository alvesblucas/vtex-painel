// Tela da Expedição: pedidos de marketplace que ainda dependem do estoque (a faturar, aguardando coleta) e os
// despachados hoje. Diferente de /api/pedidos/despacho, o faturado parado não some depois do dia do prazo (15 dias).
import { despachoAberto, expedicaoFaturados, dadosAte, fusoHoras, lerAgenda } from '../../_lib/consultas.js';
import { exigirAba } from '../../_lib/permissoes.js';
import { json } from '../../_lib/resposta.js';
import { magaluFresca } from '../../../coletores/despacho-regras.mjs';
import { linhaDoAberto, linhaDoFaturado, ordenar, contarEtapas } from '../../../coletores/expedicao-regras.mjs';

const DIA_MS = 86_400_000;
export const JANELA_DIAS = 15;

export async function onRequestGet(context) {
  exigirAba(context, 'pedidos');
  const db = context.env.DB;
  // ?desde=<atualizado da última lista>: se não houve coleta nova de despacho, responde só isso (1 linha lida),
  // para a tela poder perguntar a cada minuto sem reler a lista inteira (~4 mil linhas).
  const desde = new URL(context.request.url).searchParams.get('desde');
  if (desde) {
    const atualizado = await dadosAte(db, 'despacho');
    if (atualizado === desde) return json({ mudou: false, atualizado });
  }
  const agora = Date.now();
  const fuso = fusoHoras(context.env);
  const abertos = (await despachoAberto(db)).map((p) => linhaDoAberto(p, agora, fuso));
  const ids = new Set(abertos.map((l) => l.pedido_id));
  const desdeDia = new Date(agora - JANELA_DIAS * DIA_MS + fuso * 3_600_000).toISOString().slice(0, 10);
  const ultimaMagalu = await db.prepare('SELECT MAX(quando) AS q FROM coletas WHERE fonte = ? AND ok = 1').bind('magalu').first();
  const opcoes = { magaluFresca: magaluFresca(ultimaMagalu?.q ?? null, agora, lerAgenda(context.env).magalu?.expediente, fuso) };
  const faturados = (await expedicaoFaturados(db, desdeDia))
    .filter((p) => !ids.has(p.pedido_id))
    .map((p) => linhaDoFaturado(p, agora, fuso, opcoes))
    .filter(Boolean);
  const linhas = ordenar([...abertos, ...faturados]);
  return json({ linhas, contagem: contarEtapas(linhas), atualizado: await dadosAte(db, 'despacho') });
}
