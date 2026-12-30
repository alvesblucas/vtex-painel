// Conciliação: os dois resumos do mês (marketplaces e transportadoras), os cancelados e a data dos dados.
import { atualizacao, exigirConciliacao, lerPeriodo, resumo } from '../_lib/conciliacao.js';
import { hojeLocal } from '../_lib/consultas.js';
import { json } from '../_lib/resposta.js';

export async function onRequestGet(context) {
  exigirConciliacao(context);
  const hoje = hojeLocal(context.env);
  const periodo = lerPeriodo(new URL(context.request.url), hoje);
  const db = context.env.DB;
  const [dados, atualizado] = await Promise.all([resumo(db, periodo), atualizacao(db)]);
  return json({ ...periodo, em_andamento: periodo.ate >= hoje, ...dados, atualizado });
}
