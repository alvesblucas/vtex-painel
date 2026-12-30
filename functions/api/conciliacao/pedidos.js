// Conciliação: pedidos do mês, em páginas, de um canal, de uma transportadora ou todos (Excel).
import { exigirConciliacao, lerPeriodo, lerVisao, pedidosDoMes } from '../../_lib/conciliacao.js';
import { invalido } from '../../_lib/admin.js';
import { hojeLocal } from '../../_lib/consultas.js';
import { json } from '../../_lib/resposta.js';

export async function onRequestGet(context) {
  exigirConciliacao(context);
  const url = new URL(context.request.url);
  const periodo = lerPeriodo(url, hojeLocal(context.env).slice(0, 7));
  const visao = lerVisao(url.searchParams.get('visao'));
  const item = url.searchParams.get('item') ?? '';
  const pagina = url.searchParams.get('pagina') ?? '1';
  if (!/^[1-9]\d{0,2}$/.test(pagina)) throw invalido('Página inválida.');
  if (item.length > 100) throw invalido('Canal ou transportadora inválida.');
  return json(await pedidosDoMes(context.env.DB, periodo, { visao, item, cancelados: url.searchParams.get('cancelados') === '1', pagina: Number(pagina) }));
}
