// Consultas de leitura reaproveitadas pelos handlers. Todo valor vai por `?`; cada consulta aplica os filtros uma vez.
import { CANAL_SITE, lerFiltros, ORIGEM_SQL, periodoComparacao, somarDias, usaItens, whereItens, wherePedidos } from './filtros.js';
import { ErroHttp } from './resposta.js';

const HORA_MS = 3600000;
const FUSO_PADRAO = -3;
const SEM_CHAVE = '(não informado)';

// Fuso da loja em horas (env.FUSO_HORAS); vazio ou inválido = -3.
export function fusoHoras(env) {
  const bruto = env?.FUSO_HORAS;
  const h = bruto === undefined || bruto === null || bruto === '' ? FUSO_PADRAO : Number(bruto);
  return Number.isFinite(h) ? h : FUSO_PADRAO;
}

export function hojeLocal(env, agora = Date.now()) {
  return new Date(agora + fusoHoras(env) * HORA_MS).toISOString().slice(0, 10);
}

// Última coleta boa da fonte: com a última tentativa ok, o próprio quando; se ela falhou, ultimo_ok
// (gravado pelo coletor; uma falha não apaga o "dados até").
export const SQL_ULTIMO_OK = 'CASE WHEN ok = 1 THEN quando ELSE ultimo_ok END';

export async function dadosAte(db, fonte) {
  const r = await db.prepare(`SELECT ${SQL_ULTIMO_OK} AS ate FROM coletas WHERE fonte = ?`).bind(fonte).first();
  return r?.ate ?? null;
}

export function filtrosDaRequisicao(context) {
  const params = new URL(context.request.url).searchParams;
  const f = lerFiltros(params, hojeLocal(context.env));
  return { f, params, cmp: periodoComparacao(f) };
}

export function diasDoPeriodo({ de, ate }) {
  const dias = [];
  for (let d = de; d <= ate; d = somarDias(d, 1)) dias.push(d);
  return dias;
}

export const pct = (atual, antes) => (antes > 0 ? Math.round(((atual - antes) / antes) * 1000) / 10 : null);

async function todas(db, sql, params) {
  return (await db.prepare(sql).bind(...params).all()).results ?? [];
}

// FROM/WHERE dos pedidos filtrados. Com marca/categoria (ou `itens: true`) junta `itens i` e soma i.valor (sem frete).
function base(f, periodo, { cancelado = 0, itens = false, extra = null } = {}) {
  const wp = wherePedidos(f, periodo, { cancelado, itens: false });
  const sql = [wp.sql];
  const params = [...wp.params];
  if (extra) {
    sql.push(extra.sql);
    params.push(...extra.params);
  }
  if (!itens && !usaItens(f)) return { from: 'pedidos p', where: sql.join(' AND '), params, valor: 'p.valor' };
  if (usaItens(f)) {
    const wi = whereItens(f);
    sql.push(wi.sql);
    params.push(...wi.params);
  }
  return { from: 'pedidos p JOIN itens i ON i.pedido_id = p.id', where: sql.join(' AND '), params, valor: 'i.valor' };
}

const ticket = (valor, pedidos) => (pedidos ? Math.round(valor / pedidos) : 0);

export async function resumo(db, f, periodo) {
  const b = base(f, periodo, { cancelado: null });
  const r = await db
    .prepare(
      `SELECT COALESCE(SUM(CASE WHEN p.cancelado = 0 THEN ${b.valor} END), 0) AS valor,
              COUNT(DISTINCT CASE WHEN p.cancelado = 0 THEN p.id END) AS pedidos,
              COUNT(DISTINCT CASE WHEN p.cancelado = 1 THEN p.id END) AS cancelados
         FROM ${b.from} WHERE ${b.where}`,
    )
    .bind(...b.params)
    .first();
  const valor = r?.valor ?? 0;
  const pedidos = r?.pedidos ?? 0;
  return { valor, pedidos, ticket: ticket(valor, pedidos), cancelados: r?.cancelados ?? 0 };
}

export async function serie(db, f, periodo) {
  const b = base(f, periodo);
  const linhas = await todas(
    db,
    `SELECT p.dia AS dia, SUM(${b.valor}) AS valor, COUNT(DISTINCT p.id) AS pedidos
       FROM ${b.from} WHERE ${b.where} GROUP BY p.dia`,
    b.params,
  );
  const porDia = new Map(linhas.map((l) => [l.dia, l]));
  return diasDoPeriodo(periodo).map((dia) => ({ dia, valor: porDia.get(dia)?.valor ?? 0, pedidos: porDia.get(dia)?.pedidos ?? 0 }));
}

export const QUEBRAS = {
  origem: ORIGEM_SQL, categoria: 'i.categoria', marca: 'i.marca', pagamento: 'p.pagamento', uf: 'p.uf', entrega: 'p.entrega',
};

// Todos os grupos, sem ordem; quem chama ordena e corta o top N.
export async function quebra(db, f, periodo, por) {
  const coluna = QUEBRAS[por];
  const b = base(f, periodo, { itens: coluna.startsWith('i.') });
  return todas(
    db,
    `SELECT COALESCE(${coluna}, ?) AS chave, SUM(${b.valor}) AS valor, COUNT(DISTINCT p.id) AS pedidos
       FROM ${b.from} WHERE ${b.where} GROUP BY 1`,
    [SEM_CHAVE, ...b.params],
  );
}

const escaparLike = (s) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

// Uma passada só: a página e o total (COUNT(*) OVER ()) saem da mesma consulta. Página além do fim volta vazia
// e aí o total sai de uma contagem à parte (caso raro).
async function paginaComTotal(db, sqlPagina, sqlTotal, params, porPagina, pagina) {
  const linhas = await todas(db, sqlPagina, [...params, porPagina, (pagina - 1) * porPagina]);
  if (!linhas.length) {
    const total = pagina > 1 ? (await db.prepare(sqlTotal).bind(...params).first())?.n ?? 0 : 0;
    return { itens: [], total };
  }
  return { itens: linhas.map(({ total_: _, ...resto }) => resto), total: linhas[0].total_ };
}

const filtroBusca = (busca) => (busca
  ? { sql: "(i.nome LIKE ? ESCAPE '\\' OR i.sku LIKE ? ESCAPE '\\')", params: [`%${escaparLike(busca)}%`, `%${escaparLike(busca)}%`] }
  : null);

export async function produtos(db, f, periodo, { pagina, porPagina, ordem, busca }) {
  const b = base(f, periodo, { itens: true, extra: filtroBusca(busca) });
  const agrupado = `SELECT i.sku AS sku, MAX(i.nome) AS nome, MAX(i.marca) AS marca, MAX(i.categoria) AS categoria,
       SUM(i.qtd) AS qtd, SUM(i.valor) AS valor, COUNT(DISTINCT p.id) AS pedidos
       FROM ${b.from} WHERE ${b.where} GROUP BY i.sku`;
  return paginaComTotal(
    db,
    `SELECT g.*, COUNT(*) OVER () AS total_ FROM (${agrupado}) g ORDER BY ${ordem} DESC, sku LIMIT ? OFFSET ?`,
    `SELECT COUNT(*) AS n FROM (${agrupado})`,
    b.params,
    porPagina,
    pagina,
  );
}

// Produtos que subiram/caíram em quantidade contra o período de comparação. O lado "antes" manda (só SKUs com
// 3+ pedidos lá): quem zerou aparece com -100%, quem não vendia antes fica de fora (sem base não há variação).
const MIN_PEDIDOS_ANTES = 3;
const FILTRO_MODO = { subiram: 'qtd > qtdAntes', caiu: 'qtd < qtdAntes' };
const ORDEM_MODO = { subiram: 'varQtd DESC, sku', caiu: 'varQtd ASC, sku' };

export async function produtosVariacao(db, f, atual, antes, { modo, pagina, porPagina, busca }) {
  const extra = filtroBusca(busca);
  const agregado = (periodo) => {
    const b = base(f, periodo, { itens: true, extra });
    return {
      sql: `SELECT i.sku AS sku, MAX(i.nome) AS nome, MAX(i.marca) AS marca, MAX(i.categoria) AS categoria,
              SUM(i.qtd) AS qtd, SUM(i.valor) AS valor, COUNT(DISTINCT p.id) AS pedidos
            FROM ${b.from} WHERE ${b.where} GROUP BY i.sku`,
      params: b.params,
    };
  };
  const at = agregado(atual);
  const an = agregado(antes);
  const juntos = `WITH atual AS (${at.sql}), antes AS (${an.sql} HAVING COUNT(DISTINCT p.id) >= ${MIN_PEDIDOS_ANTES}),
    j AS (SELECT a.sku AS sku, COALESCE(t.nome, a.nome) AS nome, COALESCE(t.marca, a.marca) AS marca,
            COALESCE(t.categoria, a.categoria) AS categoria, COALESCE(t.qtd, 0) AS qtd, a.qtd AS qtdAntes,
            COALESCE(t.pedidos, 0) AS pedidos, COALESCE(t.valor, 0) AS valor, a.valor AS valorAntes,
            ROUND((COALESCE(t.qtd, 0) - a.qtd) * 100.0 / a.qtd, 1) AS varQtd
          FROM antes a LEFT JOIN atual t ON t.sku = a.sku)`;
  const where = FILTRO_MODO[modo];
  const params = [...at.params, ...an.params];
  return paginaComTotal(
    db,
    `${juntos} SELECT sku, nome, marca, categoria, qtd, qtdAntes, pedidos, varQtd, valor,
       CASE WHEN qtd = 0 OR qtdAntes = 0 OR valorAntes = 0 THEN NULL
            ELSE ROUND(((valor * 1.0 / qtd) / (valorAntes * 1.0 / qtdAntes) - 1) * 100, 1) END AS varPreco,
       COUNT(*) OVER () AS total_
     FROM j WHERE ${where} ORDER BY ${ORDEM_MODO[modo]} LIMIT ? OFFSET ?`,
    `${juntos} SELECT COUNT(*) AS n FROM j WHERE ${where}`,
    params,
    porPagina,
    pagina,
  );
}

const TIPOS = ['novo', 'recorrente', 'indefinido'];

export function segundaFeira(dia) {
  const dow = new Date(`${dia}T00:00:00Z`).getUTCDay();
  return somarDias(dia, -((dow + 6) % 7));
}

const pctNovos = (novo, recorrente) => (novo + recorrente ? Math.round((novo / (novo + recorrente)) * 1000) / 10 : 0);

// Só pedidos do site (marketplace não tem cliente classificado).
export async function clientes(db, f, periodo) {
  const b = base(f, periodo, { extra: { sql: 'p.canal = ?', params: [CANAL_SITE] } });
  const linhas = await todas(
    db,
    `SELECT p.dia AS dia, p.origem AS origem, p.cliente_tipo AS tipo, SUM(${b.valor}) AS valor, COUNT(DISTINCT p.id) AS pedidos
       FROM ${b.from} WHERE ${b.where} GROUP BY p.dia, p.origem, p.cliente_tipo`,
    b.params,
  );
  const tot = Object.fromEntries(TIPOS.map((t) => [t, { pedidos: 0, valor: 0 }]));
  const origens = new Map();
  const semanas = new Map();
  for (let s = segundaFeira(periodo.de); s <= periodo.ate; s = somarDias(s, 7)) semanas.set(s, { inicio: s, novo: 0, recorrente: 0 });
  for (const l of linhas) {
    const tipo = TIPOS.includes(l.tipo) ? l.tipo : 'indefinido';
    tot[tipo].pedidos += l.pedidos;
    tot[tipo].valor += l.valor;
    if (tipo === 'indefinido') continue;
    if (!origens.has(l.origem)) origens.set(l.origem, { origem: l.origem, novo: 0, recorrente: 0 });
    origens.get(l.origem)[tipo] += l.pedidos;
    semanas.get(segundaFeira(l.dia))[tipo] += l.pedidos;
  }
  const porOrigem = [...origens.values()].sort((a, b2) => b2.novo + b2.recorrente - (a.novo + a.recorrente) || a.origem.localeCompare(b2.origem));
  return { ...tot, pctNovos: pctNovos(tot.novo.pedidos, tot.recorrente.pedidos), porOrigem, porSemana: [...semanas.values()] };
}

// Novos x recorrentes por origem → utm_campaign (só canal Site, só pedidos classificados). Ordem: mais novos primeiro.
export const SEM_CAMPANHA = '(sem campanha)';

export async function campanhas(db, f, periodo, { limite = 50 } = {}) {
  const b = base(f, periodo, { extra: { sql: "p.canal = ? AND p.cliente_tipo IN ('novo', 'recorrente')", params: [CANAL_SITE] } });
  return todas(
    db,
    `SELECT ${ORIGEM_SQL} AS origem, COALESCE(NULLIF(TRIM(p.utm_campaign), ''), ?) AS campanha,
            COUNT(DISTINCT CASE WHEN p.cliente_tipo = 'novo' THEN p.id END) AS novo,
            COUNT(DISTINCT CASE WHEN p.cliente_tipo = 'recorrente' THEN p.id END) AS recorrente,
            SUM(${b.valor}) AS valor
       FROM ${b.from} WHERE ${b.where}
      GROUP BY 1, 2
      ORDER BY novo DESC, recorrente DESC, origem, campanha
      LIMIT ?`,
    [SEM_CAMPANHA, ...b.params, limite],
  );
}

const ordenar = (a, b) => String(a).localeCompare(String(b), 'pt-BR');

// Lê a tabela `opcoes` (mantida pelo coletor, ver opcoes-sql.js): poucas mil linhas em vez de varrer o histórico.
export async function opcoes(db, desde) {
  const linhas = await todas(db, 'SELECT lista, uf, valor FROM opcoes WHERE ultimo_dia >= ?', [desde]);
  const listas = { origem: [], pagamento: [], entrega: [], uf: [], marca: [], categoria: [] };
  const cidades = {};
  for (const { lista, uf, valor } of linhas) {
    if (lista === 'cidade') (cidades[uf] ??= []).push(valor);
    else listas[lista]?.push(valor);
  }
  for (const uf of Object.keys(cidades)) cidades[uf].sort(ordenar);
  for (const l of Object.values(listas)) l.sort(ordenar);
  return {
    origens: listas.origem,
    pagamentos: listas.pagamento,
    entregas: listas.entrega,
    ufs: listas.uf,
    cidades,
    marcas: listas.marca,
    categorias: listas.categoria,
  };
}

export async function coletas(db) {
  const linhas = await todas(
    db,
    `SELECT fonte, quando, ok, ${SQL_ULTIMO_OK} AS ultimo_ok FROM coletas WHERE fonte NOT LIKE 'carga:%' AND fonte NOT LIKE 'interno:%' ORDER BY fonte`,
    [],
  );
  // quando/ok: última tentativa; ultimoOk: última coleta boa (null se nunca houve).
  return linhas.map((l) => ({ fonte: l.fonte, quando: l.quando, ok: Boolean(l.ok), ultimoOk: l.ultimo_ok ?? null }));
}

export function lerAgenda(env) {
  try {
    const a = JSON.parse(env?.AGENDA_JSON || '{}');
    return a && typeof a === 'object' && !Array.isArray(a) ? a : {};
  } catch {
    return {};
  }
}

export const invalido = (msg) => new ErroHttp(400, 'filtro-invalido', msg);

// Despacho de marketplaces: lista em aberto (sem regra primeiro, depois o prazo mais urgente).
export async function despachoAberto(db) {
  const { results } = await db
    .prepare(
      `SELECT pedido_id, marketplace, compra, prazo, prazo_fonte, status, chegou_atrasado
       FROM despacho_aberto ORDER BY prazo IS NULL DESC, prazo ASC, pedido_id ASC`,
    )
    .all();
  return results.map((r) => ({ ...r, chegou_atrasado: !!r.chegou_atrasado }));
}

// Faturados desde um dia (dia local do faturamento); a rota decide quais ainda aparecem na lista.
export async function despachoFaturadosRecentes(db, desdeDia) {
  const { results } = await db
    .prepare(
      `SELECT h.pedido_id, h.marketplace, h.compra, h.prazo, h.prazo_fonte, h.faturado,
              r.situacao AS ras_situacao, r.coletado_em, r.fonte, r.na_agencia_em,
              r.estado AS ras_estado, r.noites_sem_baixa, r.previsao, r.nf_emissao, d.tipo AS devolucao
       FROM despacho_historico h LEFT JOIN rastreio r ON r.pedido_id = h.pedido_id
       LEFT JOIN devolucoes d ON d.pedido_id = h.pedido_id
       WHERE h.dia >= ? ORDER BY h.faturado DESC, h.pedido_id DESC`,
    )
    .bind(desdeDia)
    .all();
  return results;
}

// Tela da Expedição: faturados desde `desdeDia` com o rastreio (NF/transportadora do histórico, senão do rastreio).
export async function expedicaoFaturados(db, desdeDia) {
  const { results } = await db
    .prepare(
      `SELECT h.pedido_id, h.marketplace, h.compra, h.prazo, h.prazo_fonte, h.faturado,
              COALESCE(h.nf, r.nf) AS nf, COALESCE(h.transportadora, r.transportadora) AS transportadora,
              r.transportadora AS ras_transportadora,
              r.situacao AS ras_situacao, r.coletado_em, r.fonte, r.na_agencia_em,
              r.estado AS ras_estado, r.noites_sem_baixa, r.previsao, r.nf_emissao, d.tipo AS devolucao,
              h.rastreio_codigo, h.rastreio_link, r.link AS ras_link, r.codigo AS ras_codigo
       FROM despacho_historico h LEFT JOIN rastreio r ON r.pedido_id = h.pedido_id
       LEFT JOIN devolucoes d ON d.pedido_id = h.pedido_id
       WHERE h.dia >= ?`,
    )
    .bind(desdeDia)
    .all();
  return results;
}

const um = (n) => Math.round(n * 10) / 10;

// Histórico do período (por dia de faturamento) agregado por marketplace.
export async function despachoHistorico(db, { de, ate }) {
  const { results } = await db
    .prepare('SELECT marketplace, compra, faturado, prazo_fonte, folga_min FROM despacho_historico WHERE dia >= ? AND dia <= ?')
    .bind(de, ate)
    .all();
  const grupos = new Map();
  for (const r of results) {
    if (!grupos.has(r.marketplace)) grupos.set(r.marketplace, []);
    grupos.get(r.marketplace).push(r);
  }
  const saida = [];
  for (const [marketplace, linhas] of grupos) {
    const horas = linhas
      .map((l) => (Date.parse(l.faturado) - Date.parse(l.compra)) / HORA_MS)
      .filter(Number.isFinite)
      .sort((a, b) => a - b);
    const m = Math.floor(horas.length / 2);
    const mediana = horas.length ? (horas.length % 2 ? horas[m] : (horas[m - 1] + horas[m]) / 2) : null;
    const comRegra = linhas.filter((l) => l.prazo_fonte !== 'sem_regra' && l.folga_min !== null);
    const taxa = (fn) => (comRegra.length ? um((comRegra.filter(fn).length / comRegra.length) * 100) : null);
    saida.push({
      marketplace,
      pedidos: linhas.length,
      medianaHoras: mediana === null ? null : um(mediana),
      pctUltimas2h: taxa((l) => l.folga_min >= 0 && l.folga_min < 120),
      pctAtrasados: taxa((l) => l.folga_min < 0),
    });
  }
  return saida.sort((a, b) => b.pedidos - a.pedidos);
}

// Pedidos do site (travados, sem rastreio, duplicados): casos da última coleta + o que foi marcado como conferido.
// A contagem conta só os não conferidos (duplicado por grupo); a chave do conferido inclui a etapa.
export async function pedidosSite(db, rotulos, chaveCaso) {
  const [{ results: linhas }, { results: conferidos }, azul] = await Promise.all([
    db.prepare('SELECT pedido_id, tipo, etapa, horas, desde, frete, grupo, minutos FROM site_casos').all(),
    db.prepare('SELECT chave, quem, quando FROM site_conferidos').all(),
    db.prepare("SELECT valor FROM site_resumo WHERE chave = 'azul'").first(),
  ]);
  const porChave = new Map(conferidos.map((c) => [c.chave, { quem: c.quem, quando: c.quando }]));
  const casos = linhas
    .filter((l) => l.tipo !== 'duplicado')
    .map((l) => {
      const chave = chaveCaso(l);
      return { tipo: l.tipo, pedido_id: l.pedido_id, etapa: l.etapa, rotulo: rotulos[l.etapa] ?? l.etapa, horas: l.horas, desde: l.desde, frete: l.frete, chave, conferido: porChave.get(chave) ?? null };
    })
    .sort((a, b) => Boolean(a.conferido) - Boolean(b.conferido) || (b.horas ?? 0) - (a.horas ?? 0) || a.pedido_id.localeCompare(b.pedido_id));
  const grupos = new Map();
  for (const l of linhas.filter((x) => x.tipo === 'duplicado')) {
    const g = grupos.get(l.grupo) ?? { grupo: l.grupo, pedidos: l.grupo.split('+'), minutos: l.minutos, chave: chaveCaso(l) };
    grupos.set(l.grupo, g);
  }
  // Grupo que encolheu (um pedido saiu da janela de 48h) segue conferido se todos os pedidos dele estavam num
  // grupo já conferido; grupo com pedido novo volta a contar.
  const confDup = conferidos.filter((c) => c.chave.startsWith('dup:')).map((c) => ({ ids: new Set(c.chave.slice(4).split('+')), quem: c.quem, quando: c.quando, chave: c.chave }));
  const herdado = (g) => {
    const c = confDup.find((x) => g.pedidos.every((id) => x.ids.has(id)));
    return c ? { quem: c.quem, quando: c.quando, chave: c.chave } : null;
  };
  const duplicados = [...grupos.values()].map((g) => ({ ...g, conferido: porChave.get(g.chave) ?? herdado(g) }));
  const pendente = (x) => !x.conferido;
  const contagem = {
    travado: casos.filter((c) => c.tipo === 'travado' && pendente(c)).length,
    sem_rastreio: casos.filter((c) => c.tipo === 'sem_rastreio' && pendente(c)).length,
    duplicado: duplicados.filter(pendente).length,
  };
  return { casos, duplicados, azul: azul?.valor ?? 0, contagem };
}

// Estoque para o Compras: os mais vendidos sem estoque ainda sem pedido feito (Comprar), os pedidos feitos com a
// situação da previsão e o que voltou (14 dias). Cartões e números das sub-abas saem da mesma leitura.
export async function estoqueCompras(db, hoje, { situacaoPedido, diasSemEstoque }) {
  const [{ results: top }, { results: pedidos }, { results: voltaram }] = await Promise.all([
    db.prepare(`SELECT t.posicao, t.produto_id, t.nome, t.marca, t.ref, t.ean, t.categoria, t.preco, t.url, z.desde, z.desde_minimo
      FROM estoque_top t LEFT JOIN estoque_zerados z ON z.produto_id = t.produto_id ORDER BY t.posicao`).all(),
    db.prepare(`SELECT p.produto_id, p.previsao, p.obs, p.quem, p.quando, p.nome, p.marca, p.ref, p.url, p.fora_do_site,
      z.desde, z.desde_minimo FROM compras_pedidos p LEFT JOIN estoque_zerados z ON z.produto_id = p.produto_id`).all(),
    db.prepare('SELECT produto_id, voltou, nome, marca, ref, url, tinha_pedido, previsao FROM estoque_voltaram ORDER BY voltou DESC, produto_id').all(),
  ]);
  const dias = (r) => (r.desde ? diasSemEstoque(r.desde, r.desde_minimo, hoje) : { dias: null, texto: null });
  const comPedido = new Set(pedidos.map((p) => p.produto_id));
  const comprar = top.filter((t) => !comPedido.has(t.produto_id)).map(({ desde, desde_minimo: _m, ...t }) => {
    const d = dias({ desde, desde_minimo: _m });
    return { ...t, dias: d.dias, texto_dias: d.texto };
  });
  const ORDEM = { atrasado: 0, chega: 1, no_prazo: 2 };
  const listaPedidos = pedidos.map(({ desde, desde_minimo: m, ...p }) => {
    const s = situacaoPedido(p.previsao, hoje);
    const d = dias({ desde, desde_minimo: m });
    return { ...p, fora_do_site: Boolean(p.fora_do_site), situacao: s.situacao, dias_situacao: s.dias, dias: d.dias, texto_dias: d.texto };
  }).sort((a, b) => ORDEM[a.situacao] - ORDEM[b.situacao] || a.previsao.localeCompare(b.previsao) || a.produto_id.localeCompare(b.produto_id));
  const seteDias = new Date(Date.parse(`${hoje}T00:00:00Z`) - 7 * 86_400_000).toISOString().slice(0, 10);
  const voltaram7 = voltaram.filter((v) => v.voltou > seteDias).length;
  const lista = voltaram.map((v) => ({ ...v, tinha_pedido: Boolean(v.tinha_pedido) }));
  return {
    comprar,
    pedidos: listaPedidos,
    voltaram: lista,
    cartoes: {
      falta_pedir: comprar.length,
      zerados_30: comprar.filter((c) => c.dias !== null && c.dias >= 30).length,
      pedido_feito: listaPedidos.length,
      atrasados: listaPedidos.filter((p) => p.situacao === 'atrasado').length,
      voltaram_7: voltaram7,
    },
    contagem: { comprar: comprar.length, pedido_feito: listaPedidos.length, voltaram: voltaram7 },
  };
}

// Rastreio da Intelipost: cartões e lista (sem histórico) e a busca do atendimento por pedido/NF.
// Devolução depois de faturar (tabela devolucoes): total vira "Devolvido", fora das contagens; parcial só marca.
const CAMPOS_DEVOLUCAO = "(SELECT d.tipo FROM devolucoes d WHERE d.pedido_id = rastreio.pedido_id) AS devolucao, (SELECT d.detectado FROM devolucoes d WHERE d.pedido_id = rastreio.pedido_id) AS devolucao_em";
const DEVOLVIDO_DIAS = 7;
// NF gravada pelo despacho: Amazon, Raia e Magalu não trazem a nota no rastreio.
const CAMPO_NF_DESPACHO = "(SELECT h.nf FROM despacho_historico h WHERE h.pedido_id = rastreio.pedido_id) AS nf_despacho";
const CAMPOS_LISTA_RASTREIO = "pedido_id, canal, transportadora, nf, nf_emissao, situacao, estado, ultimo_evento, ultimo_evento_em, previsao, previsao_original, entregue_em, consultado, coletado_em, fonte, noites_sem_baixa, (historico LIKE '%Baixa no Winthor%') AS tem_baixa, " + CAMPOS_DEVOLUCAO + ', ' + CAMPO_NF_DESPACHO;
const FONTE_BE = 'bisturi_express';

// Situação, rótulo e atraso: a Bisturi Express segue as noites sem baixa (situacaoBE); as outras, a previsão.
function situacaoDaLinha(l, agoraMs, fuso, { rotulos, atrasado, entregueComAtraso, situacaoBE, rotulosBE }) {
  if (l.devolucao === 'total') return { situacao: 'devolvido', be: null, rotulo: 'Devolvido', atrasado: false, entregue_com_atraso: false };
  if (l.fonte === FONTE_BE && situacaoBE) {
    const be = situacaoBE(l, agoraMs, fuso);
    return { situacao: l.situacao, be, rotulo: rotulosBE[be] ?? be, atrasado: be === 'atrasado', entregue_com_atraso: false };
  }
  return { situacao: l.situacao, be: null, rotulo: rotulos[l.situacao] ?? l.situacao, atrasado: atrasado(l, agoraMs), entregue_com_atraso: entregueComAtraso(l) };
}
const ORDEM_RASTREIO = ['aguardando', 'pendente', 'problema', 'saiu', 'transito', 'fora', 'entregue', 'devolvido'];

export async function rastreioResumo(db, agoraMs, fuso, regras) {
  const { horasUteis, baixaDoUltimoLote } = regras;
  const dia = (ms) => new Date(ms + fuso * HORA_MS).toISOString().slice(0, 10);
  // Só as linhas que podem aparecer: não entregues (as três faixas usam o índice por situação; um NOT IN leria a tabela
  // inteira), entregues recentes e devolvidos recentes. O filtro exato continua logo abaixo.
  const desde = (dias) => new Date(agoraMs - dias * 24 * HORA_MS).toISOString();
  // Entregues que contam como de hoje: os de hoje e os do dia do último lote da Bisturi Express (ontem, sexta...).
  // Compara só o dia: entregue_em vem em UTC (Z) ou com o fuso (-03:00), conforme o canal.
  let entregueDesde = Date.parse(`${dia(agoraMs)}T00:00:00.000Z`) - fuso * HORA_MS;
  for (let n = 7; n >= 1 && baixaDoUltimoLote; n--) {
    const inicio = entregueDesde - n * 24 * HORA_MS;
    if (baixaDoUltimoLote(new Date(inicio + 12 * HORA_MS).toISOString(), agoraMs, fuso)) { entregueDesde = inicio; break; }
  }
  const { results } = await db.prepare(`SELECT ${CAMPOS_LISTA_RASTREIO} FROM rastreio WHERE situacao != 'cancelado' AND pedido_id IN (
      SELECT pedido_id FROM rastreio WHERE situacao < 'cancelado'
      UNION ALL SELECT pedido_id FROM rastreio WHERE situacao > 'cancelado' AND situacao < 'entregue'
      UNION ALL SELECT pedido_id FROM rastreio WHERE situacao > 'entregue'
      UNION ALL SELECT pedido_id FROM rastreio WHERE situacao = 'entregue' AND entregue_em >= ?
      UNION ALL SELECT pedido_id FROM devolucoes WHERE tipo = 'total' AND detectado >= ?)`)
    .bind(dia(entregueDesde), desde(DEVOLVIDO_DIAS)).all();
  const hoje = dia(agoraMs);
  // A baixa da Bisturi Express chega no lote das 20h: a do último lote conta como de hoje até a releitura seguinte.
  const entregueHoje = (l) => l.situacao === 'entregue' && l.entregue_em && (dia(Date.parse(l.entregue_em)) === hoje
    || (l.fonte === FONTE_BE && Number(l.tem_baixa) === 1 && baixaDoUltimoLote && baixaDoUltimoLote(l.entregue_em, agoraMs, fuso)));
  // Devolvido: só os detectados nos últimos DEVOLVIDO_DIAS (a busca acha sempre).
  const devolvidoRecente = (l) => Date.parse(l.devolucao_em ?? '') >= agoraMs - DEVOLVIDO_DIAS * 24 * HORA_MS;
  const linhas = results.filter((l) => (l.devolucao === 'total' ? devolvidoRecente(l) : l.situacao !== 'entregue' || entregueHoje(l)));
  // alerta = atrasado OU problema (sem contar duas vezes): é o número da sub-aba.
  const contagem = { aguardando: 0, transito: 0, saiu: 0, atrasado: 0, problema: 0, entregues_hoje: 0, alerta: 0 };
  const pedidos = linhas.map((l) => {
    const sit = situacaoDaLinha(l, agoraMs, fuso, regras);
    const atr = sit.atrasado;
    if (sit.situacao in contagem) contagem[sit.situacao]++;
    if (atr) contagem.atrasado++;
    if (atr || sit.situacao === 'problema') contagem.alerta++;
    if (sit.situacao !== 'devolvido' && entregueHoje(l)) contagem.entregues_hoje++;
    return {
      pedido_id: l.pedido_id, canal: l.canal, transportadora: l.transportadora, nf: l.nf || l.nf_despacho || null, situacao: sit.situacao,
      rotulo: sit.rotulo, ultimo_evento: l.ultimo_evento, ultimo_evento_em: l.ultimo_evento_em,
      previsao: l.previsao ?? l.previsao_original, atrasado: atr, entregue_com_atraso: sit.entregue_com_atraso,
      nf_emissao: l.nf_emissao, consultado: l.consultado, fonte: l.fonte, be: sit.be, coletado_em: l.coletado_em, devolucao: l.devolucao ?? null,
      horas_uteis: sit.situacao === 'aguardando' && l.nf_emissao && horasUteis
        ? Math.round(horasUteis(Date.parse(l.nf_emissao), agoraMs) * 10) / 10 : null,
    };
  });
  const pos = (s) => (ORDEM_RASTREIO.includes(s) ? ORDEM_RASTREIO.indexOf(s) : ORDEM_RASTREIO.length);
  pedidos.sort((a, b) => pos(a.situacao) - pos(b.situacao)
    || (a.situacao === 'aguardando' ? String(a.nf_emissao).localeCompare(String(b.nf_emissao)) : String(b.ultimo_evento_em ?? '').localeCompare(String(a.ultimo_evento_em ?? '')))
    || a.pedido_id.localeCompare(b.pedido_id));
  return { contagem, pedidos };
}


export async function rastreioBusca(db, texto, agoraMs, regras, fuso = -3) {
  const q = String(texto ?? '').trim();
  if (q.replace(/[%_\s]/g, '').length < 4) return [];
  const semZeros = q.replace(/^0+/, '');
  const like = escaparLike(q);
  const { results } = await db
    .prepare(
      `SELECT *, ${CAMPOS_DEVOLUCAO}, ${CAMPO_NF_DESPACHO} FROM rastreio
       WHERE pedido_id LIKE ? ESCAPE '\\' OR numero_mkt LIKE ? ESCAPE '\\' OR (? != '' AND ltrim(nf, '0') = ?)
         OR (? != '' AND pedido_id IN (SELECT h.pedido_id FROM despacho_historico h
           WHERE (', ' || h.nf || ',') LIKE '%, ' || ? || ',%' OR (', ' || h.nf || ',') LIKE '%, 0' || ? || ',%'))
       ORDER BY nf_emissao DESC LIMIT 10`,
    )
    .bind(`${like}%`, `%${like}%`, semZeros, semZeros, semZeros, semZeros, semZeros)
    .all();
  return results.map((l) => ({ l, sit: situacaoDaLinha(l, agoraMs, fuso, regras) })).map(({ l, sit }) => ({
    pedido_id: l.pedido_id, numero_mkt: l.numero_mkt, canal: l.canal, transportadora: l.transportadora, metodo: l.metodo, nf: l.nf || l.nf_despacho || null,
    situacao: sit.situacao, rotulo: sit.rotulo, estado_rotulo: l.estado_rotulo, fonte: l.fonte, be: sit.be, coletado_em: l.coletado_em, devolucao: l.devolucao ?? null,
    ultimo_evento: l.ultimo_evento, ultimo_evento_em: l.ultimo_evento_em, previsao: l.previsao ?? l.previsao_original,
    atrasado: sit.atrasado, entregue_com_atraso: sit.entregue_com_atraso, entregue_em: l.entregue_em,
    link: l.link, comprovante: l.comprovante, historico: JSON.parse(l.historico || '[]'), nf_emissao: l.nf_emissao, consultado: l.consultado,
  }));
}
