// Conciliação: acha os pedidos de uma lista colada de notas ou pedidos, em qualquer mês (só leitura).
import { LOTE_MAX, buscar, exigirConciliacao, lerVisao } from '../../_lib/conciliacao.js';
import { invalido, lerCorpo, somenteChaves } from '../../_lib/admin.js';
import { json } from '../../_lib/resposta.js';
import { numeroDoPedido } from '../../_lib/numero-pedido.js';

export async function onRequestPost(context) {
  exigirConciliacao(context);
  const corpo = await lerCorpo(context.request);
  somenteChaves(corpo, ['visao', 'numeros']);
  const visao = lerVisao(corpo.visao);
  const { numeros } = corpo;
  if (!Array.isArray(numeros) || !numeros.length || numeros.length > LOTE_MAX || numeros.some((n) => typeof n !== 'string' || !/^[\w./-]{1,60}$/.test(n))) {
    throw invalido(`Envie de 1 a ${LOTE_MAX} notas ou pedidos.`);
  }
  return json({ linhas: await buscar(context.env.DB, visao, numeros.map((texto) => ({ texto, numero: numeroDoPedido(texto) }))) });
}
