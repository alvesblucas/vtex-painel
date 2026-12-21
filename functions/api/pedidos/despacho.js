// Pedidos de marketplace em aberto com o prazo de despacho e a situação calculada agora, mais os faturados que
// ainda aguardam a coleta (até o fim do dia do prazo). Amazon em aberto leva quando a etiqueta libera.
import { despachoAberto, despachoFaturadosRecentes, dadosAte, fusoHoras, lerAgenda } from '../../_lib/consultas.js';
import { exigirAba } from '../../_lib/permissoes.js';
import { json } from '../../_lib/resposta.js';
import { situacaoDoAberto, coletaDoFaturado, etiquetaDoPedido, magaluFresca } from '../../../coletores/despacho-regras.mjs';

const DIA_MS = 86_400_000;
const JANELA_DIAS = 7;
// Alertas (vão à frente dos outros faturados, nesta ordem).
const ALERTAS = ['nao_entregue_agencia', 'nao_coletado', 'magalu_sem_dado', 'levar_agencia_hoje', 'be_atrasado', 'be_sem_baixa'];
const AGUARDA = new Set(['faturado', 'faturado_atrasado', 'nao_coletado', 'levar_agencia', 'levar_agencia_hoje', 'nao_entregue_agencia', 'na_agencia', 'magalu_sem_dado']);

export async function onRequestGet(context) {
  exigirAba(context, 'pedidos');
  const db = context.env.DB;
  const agora = Date.now();
  const fuso = fusoHoras(context.env);
  const abertos = (await despachoAberto(db)).map((p) => ({ ...p, situacao: situacaoDoAberto(p, agora, fuso), etiqueta: etiquetaDoPedido(p, agora, fuso) }));
  const ids = new Set(abertos.map((p) => p.pedido_id));
  const desdeDia = new Date(agora - JANELA_DIAS * DIA_MS + fuso * 3_600_000).toISOString().slice(0, 10);
  // Magalu: dado fresco = coleta boa há até 2 h de expediente (agenda.magalu); velho troca os alertas por "sem dado".
  const ultimaMagalu = await db.prepare('SELECT MAX(quando) AS q FROM coletas WHERE fonte = ? AND ok = 1').bind('magalu').first();
  const opcoes = { magaluFresca: magaluFresca(ultimaMagalu?.q ?? null, agora, lerAgenda(context.env).magalu?.expediente, fuso) };
  const faturados = (await despachoFaturadosRecentes(db, desdeDia))
    .filter((p) => !ids.has(p.pedido_id))
    .map((p) => ({ p, coleta: coletaDoFaturado(p, agora, fuso, opcoes) }))
    .filter(({ coleta }) => coleta.visivel)
    .map(({ p: { ras_situacao, ras_estado, fonte, noites_sem_baixa, previsao, nf_emissao, ...p }, coleta }) => ({ ...p, status: 'invoiced', chegou_atrasado: false, situacao: coleta.situacao }));
  // Alertas à frente dos outros faturados, na ordem de ALERTAS; a ordem entre os demais se mantém (sort estável).
  const peso = (p) => { const i = ALERTAS.indexOf(p.situacao); return i < 0 ? ALERTAS.length : i; };
  const pedidos = [...abertos, ...[...faturados].sort((a, b) => peso(a) - peso(b))];
  // faturado = ainda aguardando coleta (inclui alertas e etapas da Magalu); coletado e alertas também à parte.
  const contagem = { atrasado: 0, hoje: 0, amanha: 0, sem_regra: 0, chegou_atrasado: 0, faturado: 0, coletado: 0, nao_coletado: 0, nao_entregue_agencia: 0, levar_agencia_hoje: 0, be_atrasado: 0, be_sem_baixa: 0 };
  for (const p of pedidos) {
    if (AGUARDA.has(p.situacao)) contagem.faturado++;
    if (p.situacao !== 'faturado' && p.situacao in contagem) contagem[p.situacao]++;
    if (p.chegou_atrasado) contagem.chegou_atrasado++;
  }
  return json({ pedidos, contagem, atualizado: await dadosAte(db, 'despacho') });
}
