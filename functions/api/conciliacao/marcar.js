// Conciliação: uma ação por chamada, em até 200 pedidos de uma visão; fica na auditoria.
//   { visao, conferir: [[id, total, frete, devolucao, valor_devolvido], …] }   o que a pessoa viu na tela
//   { visao, desfazer: [id, …] }     { visao, obs: 'texto', ids: [id, …] }
import { LOTE_MAX, comandoConferir, comandoDesmarcar, comandoObs, exigirConciliacao, lerVisao } from '../../_lib/conciliacao.js';
import { comandoAuditoria, invalido, lerCorpo, somenteChaves } from '../../_lib/admin.js';
import { mascarar } from '../../_lib/mascarar.js';
import { json } from '../../_lib/resposta.js';

const OBS_MAX = 300;
const idValido = (i) => typeof i === 'string' && /^[\w-]{1,60}$/.test(i);
const inteiro = (n) => Number.isSafeInteger(n);
const vistoValido = (v) => Array.isArray(v) && v.length === 5 && idValido(v[0]) && inteiro(v[1]) && inteiro(v[2])
  && (v[3] === null || typeof v[3] === 'string') && (v[4] === null || inteiro(v[4]));

function lista(v, valido) {
  if (!Array.isArray(v) || !v.length || v.length > LOTE_MAX || !v.every(valido)) throw invalido(`Envie de 1 a ${LOTE_MAX} pedidos.`);
  return v;
}

export async function onRequestPost(context) {
  exigirConciliacao(context);
  const corpo = await lerCorpo(context.request);
  somenteChaves(corpo, ['visao', 'conferir', 'desfazer', 'obs', 'ids']);
  const visao = lerVisao(corpo.visao);
  if (['conferir', 'desfazer', 'obs'].filter((k) => corpo[k] !== undefined).length !== 1) throw invalido('Envie uma ação por vez.');
  const db = context.env.DB;
  const quem = context.data.eu.email;
  const quando = new Date().toISOString();
  let ids;
  let acao;
  let comando;
  let obs;
  if (corpo.conferir !== undefined) {
    const vistos = lista(corpo.conferir, vistoValido);
    ids = vistos.map((v) => v[0]);
    acao = 'conciliacao.conferido';
    comando = comandoConferir(db, { visao, vistos, quem, quando });
  } else if (corpo.desfazer !== undefined) {
    ids = lista(corpo.desfazer, idValido);
    acao = 'conciliacao.desconferido';
    comando = comandoDesmarcar(db, { visao, ids, quem, quando });
  } else {
    ids = lista(corpo.ids, idValido);
    if (typeof corpo.obs !== 'string' || corpo.obs.trim().length > OBS_MAX) throw invalido(`A observação pode ter até ${OBS_MAX} caracteres.`);
    obs = mascarar(corpo.obs, OBS_MAX);
    acao = 'conciliacao.obs';
    comando = comandoObs(db, { visao, ids, obs });
  }
  const [r] = await db.batch([
    comando,
    comandoAuditoria(db, { quem, acao, alvo: ids.length === 1 ? ids[0] : `${ids.length} pedidos`, depois: { visao, ids, ...(obs === undefined ? {} : { obs }) } }),
  ]);
  return json({ gravados: r?.meta?.changes ?? 0, quem, quando, ...(obs === undefined ? {} : { obs }) });
}
