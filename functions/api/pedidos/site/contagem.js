// Total de casos do site não conferidos, para o número no menu.
import { pedidosSite } from '../../../_lib/consultas.js';
import { exigirAba } from '../../../_lib/permissoes.js';
import { json } from '../../../_lib/resposta.js';
import { ETAPAS, chaveCaso } from '../../../../coletores/travados-regras.mjs';

export async function onRequestGet(context) {
  exigirAba(context, 'pedidos');
  const { contagem } = await pedidosSite(context.env.DB, ETAPAS, chaveCaso);
  return json({ total: contagem.travado + contagem.sem_rastreio + contagem.duplicado });
}
