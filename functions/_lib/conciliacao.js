// Consultas da aba Conciliação. O resumo é somado no banco; o detalhe vai em páginas (o Worker grátis tem pouca CPU).
import { invalido } from './admin.js';
import { ErroHttp } from './resposta.js';
import { exigirAba } from './permissoes.js';

export const VISOES = ['marketplaces', 'transportadoras'];
export const POR_PAGINA = 500;
export const LOTE_MAX = 200;
export const SEM_TRANSPORTADORA = 'Sem transportadora';

// A aba é toda de valores: sem permissão de ver valores não há o que mostrar.
export function exigirConciliacao(context) {
  exigirAba(context, 'conciliacao');
  if (context.data.eu.verValores !== true) throw new ErroHttp(403, 'sem-permissao', 'Você não tem acesso aos valores.');
}

const DIAS_MAX = 92; // período personalizado: até 3 meses
const paraMs = (dia) => Date.parse(`${dia}T00:00:00Z`);
function diaValido(s) {
  const ms = /^20\d{2}-\d{2}-\d{2}$/.test(s ?? '') ? paraMs(s) : NaN;
  return !Number.isNaN(ms) && new Date(ms).toISOString().slice(0, 10) === s;
}

// Um mês (`mes=AAAA-MM`) ou um período qualquer (`de` e `ate`, os dois dias incluídos).
export function lerPeriodo(url, hoje) {
  const mes = url.searchParams.get('mes') ?? '';
  const base = url.searchParams.get('base') ?? 'pedido';
  const de = url.searchParams.get('de');
  const ate = url.searchParams.get('ate');
  if (!['pedido', 'nota'].includes(base)) throw invalido('Base da data inválida.');
  if (de !== null || ate !== null) {
    if (!diaValido(de) || !diaValido(ate) || de > ate || de > hoje) throw invalido('Período inválido.');
    if ((paraMs(ate) - paraMs(de)) / 86_400_000 >= DIAS_MAX) throw invalido(`Escolha um período de até ${DIAS_MAX} dias.`);
    return { de, ate, base };
  }
  if (!/^20\d{2}-(0[1-9]|1[0-2])$/.test(mes) || mes > hoje.slice(0, 7)) throw invalido('Mês inválido.');
  return { mes, de: `${mes}-01`, ate: new Date(Date.UTC(Number(mes.slice(0, 4)), Number(mes.slice(5)), 0)).toISOString().slice(0, 10), base };
}

export function lerVisao(v) {
  if (!VISOES.includes(v)) throw invalido('Visão inválida.');
  return v;
}

const TOTAL = 'COALESCE(c.total, p.valor)';
const GRUPO = `COALESCE(c.grupo, '${SEM_TRANSPORTADORA}')`;
// Mudou depois de conferido: o retrato da marca não bate mais com o pedido.
const MUDOU = `(COALESCE(m.conferido, 0) = 1 AND NOT (m.total IS ${TOTAL} AND m.frete IS p.frete AND m.devolucao IS c.devolucao
  AND m.valor_devolvido IS c.valor_devolvido AND m.cancelado IS p.cancelado))`;
// Cancelado depois de conferido: continua visível no canal, fora das somas, até alguém dar ciência.
const CANCELADO_DEPOIS = '(p.cancelado = 1 AND COALESCE(m.conferido, 0) = 1 AND m.cancelado = 0)';
const CONFERIDO = `(COALESCE(m.conferido, 0) = 1 AND NOT ${MUDOU})`;
const DE = (visao) => `FROM pedidos p LEFT JOIN conciliacao c ON c.pedido_id = p.id
  LEFT JOIN conciliacao_marcas m ON m.pedido_id = p.id AND m.visao = '${lerVisao(visao)}'`;
// Retirada sem frete não passa por transportadora; retirada com frete pago (pedido misto) entra.
const DA_VISAO = { marketplaces: "p.canal <> 'Site'", transportadoras: "NOT (p.entrega = 'retirada' AND p.frete = 0)" };

function doPeriodo({ de, ate, base }) {
  const col = base === 'nota' ? 'c.nf_em' : 'p.dia';
  return { sql: `${col} >= ? AND ${col} <= ?`, params: [de, ate] };
}

const todas = async (db, sql, params) => (await db.prepare(sql).bind(...params).all()).results;

export async function resumo(db, periodo) {
  const m = doPeriodo(periodo);
  const somas = `count(*) AS pedidos, SUM(${TOTAL} - p.frete) AS produtos, SUM(p.frete) AS frete, SUM(${TOTAL}) AS total,
    SUM(c.pedido_id IS NOT NULL AND c.nf IS NULL) AS sem_nota, SUM(c.devolucao IS NOT NULL) AS devolucoes, SUM(${CONFERIDO}) AS conferidos,
    SUM(${MUDOU}) AS mudaram, SUM(c.pedido_id IS NULL) AS sem_dados`;
  const depois = (visao, nome) => todas(db, `SELECT ${nome} AS nome, count(*) AS pedidos ${DE(visao)}
    WHERE ${m.sql} AND ${CANCELADO_DEPOIS} AND ${DA_VISAO[visao]} GROUP BY 1 ORDER BY 1`, m.params);
  const [marketplaces, transportadoras, cancelados, fora, depoisMkt, depoisTransp] = await Promise.all([
    todas(db, `SELECT p.canal AS nome, ${somas}, COUNT(v.liquido) AS com_liquido, SUM(v.comissao) AS comissao,
        SUM(v.taxa_frete) AS taxa_frete, SUM(v.frete_canal) AS frete_canal, SUM(v.liquido) AS liquido, SUM(COALESCE(v.diverge, 0)) AS divergem
      ${DE('marketplaces')} LEFT JOIN conciliacao_canal v ON v.pedido_id = p.id
      WHERE ${m.sql} AND p.cancelado = 0 AND ${DA_VISAO.marketplaces} GROUP BY p.canal ORDER BY p.canal`, m.params),
    todas(db, `SELECT ${GRUPO} AS nome, ${somas}, SUM(p.canal = 'Site') AS pedidos_site, SUM(CASE WHEN p.canal = 'Site' THEN p.frete ELSE 0 END) AS frete_site,
        SUM(c.varias_transportadoras) AS varias
      ${DE('transportadoras')} WHERE ${m.sql} AND p.cancelado = 0 AND ${DA_VISAO.transportadoras} GROUP BY 1 ORDER BY 1`, m.params),
    todas(db, `SELECT count(*) AS pedidos, SUM(${TOTAL}) AS total ${DE('marketplaces')} WHERE ${m.sql} AND p.cancelado = 1 AND ${DA_VISAO.marketplaces}`, m.params),
    // Na data da nota, quem ainda não tem nota não entra em mês nenhum, e quem não teve a nota lida (até 60 dias antes)
    // pode estar faltando: os dois aparecem à parte.
    periodo.base === 'nota'
      ? todas(db, `SELECT SUM(p.canal <> 'Site' AND p.dia >= ?1 AND c.pedido_id IS NOT NULL AND c.nf_em IS NULL) AS sem_nota,
          SUM(p.canal <> 'Site' AND c.pedido_id IS NULL) AS marketplaces, SUM(c.pedido_id IS NULL AND ${DA_VISAO.transportadoras}) AS transportadoras
          FROM pedidos p LEFT JOIN conciliacao c ON c.pedido_id = p.id
          WHERE p.dia >= date(?1, '-60 days') AND p.dia <= ?2 AND p.cancelado = 0`, m.params)
      : [],
    depois('marketplaces', 'p.canal'), depois('transportadoras', GRUPO),
  ]);
  return {
    marketplaces, transportadoras,
    cancelados: { pedidos: cancelados[0].pedidos, total: cancelados[0].total ?? 0 },
    fora_sem_nota: fora[0]?.sem_nota ?? 0,
    fora_sem_dados: { marketplaces: fora[0]?.marketplaces ?? 0, transportadoras: fora[0]?.transportadoras ?? 0 },
    cancelados_depois: { marketplaces: depoisMkt, transportadoras: depoisTransp },
  };
}

const CAMPOS = `p.id, p.dia, p.canal, p.status, p.cancelado, p.entrega, c.nf, c.nf_em, c.numero, ${TOTAL} - p.frete AS produtos, p.frete, ${TOTAL} AS total,
  c.transportadora, ${GRUPO} AS grupo, COALESCE(c.varias_transportadoras, 0) AS varias, c.devolucao, c.valor_devolvido, c.motivo_devolucao,
  c.pedido_id IS NULL AS sem_dados, ${CONFERIDO} AS conferido, COALESCE(${MUDOU}, 0) AS mudou, m.quem, m.quando, COALESCE(m.obs, '') AS obs,
  v.comissao, v.taxa_frete, v.frete_canal, v.liquido, COALESCE(v.diverge, 0) AS diverge`;
const LIGA_CANAL = 'LEFT JOIN conciliacao_canal v ON v.pedido_id = p.id';

// item: canal (Marketplaces) ou transportadora agrupada; vazio = todos. Uma linha a mais que a página diz se há próxima.
export async function pedidosDoMes(db, periodo, { visao, item = '', cancelados = false, pagina = 1 }) {
  const m = doPeriodo(periodo);
  const params = [...m.params];
  let filtro = '';
  if (item) {
    filtro = `AND ${visao === 'marketplaces' ? 'p.canal' : GRUPO} = ?`;
    params.push(item);
  }
  const linhas = await todas(db, `SELECT ${CAMPOS} ${DE(visao)} ${LIGA_CANAL}
    WHERE ${m.sql} AND ${cancelados ? 'p.cancelado = 1' : `(p.cancelado = 0 OR ${CANCELADO_DEPOIS})`} AND ${DA_VISAO[visao]} ${filtro}
    ORDER BY p.criado, p.id LIMIT ${POR_PAGINA + 1} OFFSET ?`, [...params, (pagina - 1) * POR_PAGINA]);
  return { linhas: linhas.slice(0, POR_PAGINA), mais: linhas.length > POR_PAGINA };
}

// Notas ou pedidos colados, em qualquer mês. Nota com dois números ("1, 2") é achada por qualquer um deles.
export async function buscar(db, visao, itens) {
  const lista = JSON.stringify(itens.flatMap((i) => [i.texto, i.numero]));
  const exato = '(SELECT value FROM json_each(?1))';
  return todas(db, `WITH achados AS (
      SELECT id FROM pedidos WHERE id IN ${exato}
      UNION SELECT pedido_id FROM conciliacao WHERE nf IN ${exato}
      UNION SELECT pedido_id FROM conciliacao WHERE numero IN ${exato}
      UNION SELECT c2.pedido_id FROM conciliacao c2, json_each(?1) j WHERE c2.nf LIKE '%,%' AND ', ' || c2.nf || ',' LIKE '%, ' || j.value || ',%'
    ) SELECT ${CAMPOS} ${DE(visao)} ${LIGA_CANAL} WHERE p.id IN (SELECT id FROM achados) AND ${DA_VISAO[visao]} ORDER BY p.criado, p.id`, [lista]);
}

const CAMPOS_MARCA = ['conferido', 'quem', 'quando', 'total', 'frete', 'devolucao', 'valor_devolvido', 'cancelado'];

// Confere só o pedido que ainda está como a pessoa viu na tela ([id, total, frete, devolucao, valor_devolvido]).
// Cancelado ou sem os dados da nota não é conferido.
export function comandoConferir(db, { visao, vistos, quem, quando }) {
  return db.prepare(`INSERT INTO conciliacao_marcas (pedido_id, visao, ${CAMPOS_MARCA.join(', ')})
    SELECT p.id, ?2, 1, ?3, ?4, ${TOTAL}, p.frete, c.devolucao, c.valor_devolvido, p.cancelado
    FROM json_each(?1) j JOIN pedidos p ON p.id = json_extract(j.value, '$[0]') JOIN conciliacao c ON c.pedido_id = p.id
    WHERE p.cancelado = 0 AND ${TOTAL} IS json_extract(j.value, '$[1]') AND p.frete IS json_extract(j.value, '$[2]')
      AND c.devolucao IS json_extract(j.value, '$[3]') AND c.valor_devolvido IS json_extract(j.value, '$[4]')
    ON CONFLICT(pedido_id, visao) DO UPDATE SET ${CAMPOS_MARCA.map((k) => `${k} = excluded.${k}`).join(', ')}`)
    .bind(JSON.stringify(vistos), visao, quem, quando);
}

export function comandoDesmarcar(db, { visao, ids, quem, quando }) {
  return db.prepare(`UPDATE conciliacao_marcas SET conferido = 0, quem = ?3, quando = ?4
    WHERE visao = ?2 AND pedido_id IN (SELECT value FROM json_each(?1))`).bind(JSON.stringify(ids), visao, quem, quando);
}

export function comandoObs(db, { visao, ids, obs }) {
  return db.prepare(`INSERT INTO conciliacao_marcas (pedido_id, visao, obs)
    SELECT id, ?2, ?3 FROM pedidos WHERE id IN (SELECT value FROM json_each(?1))
    ON CONFLICT(pedido_id, visao) DO UPDATE SET obs = excluded.obs`).bind(JSON.stringify(ids), visao, obs);
}

// Quando os dados foram lidos: pedidos (VTEX), nota/transportadora/devolução e valores da Raia.
export async function atualizacao(db) {
  const r = await todas(db, `SELECT fonte, ok, COALESCE(ultimo_ok, CASE WHEN ok = 1 THEN quando END) AS ate FROM coletas
    WHERE fonte IN ('pedidos', 'interno:conciliacao', 'interno:conciliacao-raia')`, []);
  const de = (f) => {
    const l = r.find((x) => x.fonte === f);
    return l ? { ok: Boolean(l.ok), ate: l.ate ?? null } : null;
  };
  return { pedidos: de('pedidos'), notas: de('interno:conciliacao'), canal: de('interno:conciliacao-raia') };
}
