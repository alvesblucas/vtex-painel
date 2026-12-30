import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { rodarRaia, lerArgs } from '../coletores/coletar-raia.mjs';
import { criarD1Falso } from './d1-falso.mjs';

const CHAVE = 'chave-raia-secreta-123';
const AGORA = Date.parse('2026-12-10T15:00:00.000Z');
const cfg = { fusoHoras: -3, rastreio: { semIntelipost: ['RDM'], raia: { prefixo: 'RDM', status: [53, 5, 6] } } };
const LISTA = JSON.parse(readFileSync(new URL('./fixtures/raia-lista.json', import.meta.url), 'utf8')).result.data.map((d) => d.order);
const [, TRANSF, COLETA, SAIU] = LISTA;

function raiaFalsa(porStatus, { links = {}, falha = null } = {}) {
  const chamadas = [];
  return {
    chamadas, stats: { consultas: 0, erros429: 0 },
    async listar(status, inicio, fim, opcoes) {
      chamadas.push(['listar', status, inicio, fim, opcoes?.prazoMs]);
      if (falha) throw new Error(falha);
      return structuredClone(porStatus[status] ?? []);
    },
    async link(code) {
      chamadas.push(['link', code]);
      return links[code] ?? null;
    },
  };
}

async function montar({ porStatus = {}, despacho = [], db, ...opcoes } = {}) {
  db ??= await criarD1Falso();
  for (const [id, mkt = 'Raia'] of despacho) {
    db.exec(`INSERT INTO despacho_historico (pedido_id, marketplace, dia, compra, chegou_vtex, prazo_fonte, faturado)
      VALUES ('${id}', '${mkt}', '2026-12-08', '2026-12-08T10:00:00.000Z', '2026-12-08T10:00:00.000Z', 'regra', '2026-12-08T17:00:00.000Z')`);
  }
  const logs = [];
  const raia = raiaFalsa(porStatus, opcoes);
  const deps = {
    raia, cfg: opcoes.cfg ?? cfg, log: (m) => logs.push(m), relogio: () => AGORA,
    d1: { consulta: (s, p = []) => db.prepare(s).bind(...p).all().then((r) => r.results) },
    aplicar: async (sql) => { db.exec(sql); },
  };
  return { db, deps, raia, logs };
}
const rodar = (deps) => rodarRaia({ agoraMs: AGORA, segredos: [CHAVE] }, deps);
const linhas = (db) => db.prepare('SELECT * FROM rastreio ORDER BY pedido_id').all().then((r) => r.results);

test('lerArgs exige --config', () => {
  assert.deepEqual(lerArgs(['--config', 'c.json']), { config: 'c.json' });
  assert.throws(() => lerArgs([]), /--config/);
});

test('grava os pedidos ligados ao despacho, com fonte raia, numero RD e NF = faturado', async () => {
  const { db, deps, raia } = await montar({
    porStatus: { 5: [TRANSF, COLETA], 6: [SAIU] },
    despacho: [['RDM-261208696461-01'], ['RDM-261208000003-01'], ['RDM-261208000004-01']],
    links: { 4557852: 'https://status.ondeestameupedido.com/tracking/x' },
  });
  const r = await rodar(deps);
  const l = await linhas(db);
  assert.deepEqual(l.map((x) => x.pedido_id), ['RDM-261208000003-01', 'RDM-261208000004-01', 'RDM-261208696461-01']);
  assert.ok(l.every((x) => x.fonte === 'raia' && x.nf_emissao === '2026-12-08T17:00:00.000Z' && x.canal === 'Raia'));
  assert.equal(l[2].numero_mkt, 'RDM-261208696461');
  assert.equal(l[2].link, 'https://status.ondeestameupedido.com/tracking/x');
  assert.equal(l[2].coletado_em, '2026-12-09T10:59:26.000Z');
  assert.deepEqual(raia.chamadas.filter((c) => c[0] === 'listar').map((c) => [c[1], c[2], c[3]]),
    [[53, '2026-10-26', '2026-12-10'], [5, '2026-10-26', '2026-12-10'], [6, '2026-11-20', '2026-12-10']]);
  assert.deepEqual({ lidos: r.lidos, gravados: r.gravados, semLigacao: r.semLigacao }, { lidos: 3, gravados: 3, semLigacao: 0 });
  const c = await db.prepare("SELECT ok, registros FROM coletas WHERE fonte='raia'").first();
  assert.deepEqual({ ...c }, { ok: 1, registros: 3 });
});

test('sem pedido no despacho ou com dois (-01 e -02): não grava e conta sem ligação', async () => {
  const { db, deps } = await montar({
    porStatus: { 5: [TRANSF, COLETA] },
    despacho: [['RDM-261208000003-01'], ['RDM-261208000003-02']],
  });
  const r = await rodar(deps);
  assert.equal((await linhas(db)).length, 0);
  assert.equal(r.semLigacao, 2);
});

test('linha RDM existente da Intelipost vira fonte raia (dados da Raia, link buscado)', async () => {
  const db = await criarD1Falso();
  db.exec(`INSERT INTO rastreio (pedido_id, situacao, encontrado, atualizado, previsao_original, link)
    VALUES ('RDM-261208696461-01', 'fora', 0, '2026-12-01T00:00:00.000Z', '2026-12-20T03:00:00.000Z', 'https://antigo/x')`);
  const { deps } = await montar({ db, porStatus: { 5: [TRANSF] }, despacho: [['RDM-261208696461-01']], links: { 4557852: 'https://novo/y' } });
  await rodar(deps);
  const [l] = await linhas(db);
  assert.equal(l.fonte, 'raia');
  assert.equal(l.situacao, 'transito');
  assert.equal(l.encontrado, 1);
  assert.equal(l.previsao_original, '2026-12-22T02:59:59.000Z');
  assert.equal(l.link, 'https://novo/y');
});

test('linha da Raia já gravada: previsão original e link mantidos, sem buscar link de novo', async () => {
  const db = await criarD1Falso();
  db.exec(`INSERT INTO rastreio (pedido_id, situacao, encontrado, atualizado, previsao_original, link, fonte)
    VALUES ('RDM-261208696461-01', 'aguardando', 1, '2026-12-09T00:00:00.000Z', '2026-12-20T03:00:00.000Z', 'https://antigo/x', 'raia')`);
  const { deps, raia } = await montar({ db, porStatus: { 5: [TRANSF] }, despacho: [['RDM-261208696461-01']] });
  await rodar(deps);
  const [l] = await linhas(db);
  assert.equal(l.previsao_original, '2026-12-20T03:00:00.000Z');
  assert.equal(l.link, 'https://antigo/x');
  assert.ok(!raia.chamadas.some((c) => c[0] === 'link'));
});

test('falha na lista: registra ok=0 sem a chave, não grava nada e relança', async () => {
  const { db, deps } = await montar({ porStatus: { 5: [TRANSF] }, despacho: [['RDM-261208696461-01']], falha: `GET /Orders/list -> 500 ${CHAVE}` });
  await assert.rejects(rodar(deps));
  assert.equal((await linhas(db)).length, 0);
  const c = await db.prepare("SELECT ok, erro FROM coletas WHERE fonte='raia'").first();
  assert.equal(c.ok, 0);
  assert.ok(!c.erro.includes(CHAVE));
});

test('sem rastreio.raia na config: não chama a Raia', async () => {
  const { deps, raia, logs } = await montar({ cfg: { fusoHoras: -3, rastreio: { semIntelipost: [] } } });
  assert.equal(await rodar(deps), null);
  assert.equal(raia.chamadas.length, 0);
  assert.ok(logs.some((m) => /Raia desligada/.test(m)));
});

test('falha ao buscar o link não derruba a rodada: grava sem link', async () => {
  const { db, deps } = await montar({ porStatus: { 5: [TRANSF] }, despacho: [['RDM-261208696461-01']] });
  deps.raia.link = async () => { throw new Error(`GET /Tracking -> 500 ${CHAVE}`); };
  await rodar(deps);
  const [l] = await linhas(db);
  assert.equal(l.link, null);
  assert.equal(l.situacao, 'transito');
});

test('em aberto: 45 dias; finalizados: 20 dias, e 21–45 só se houver linha da Raia aberta antiga', async () => {
  const db = await criarD1Falso();
  const { deps, raia } = await montar({ db, porStatus: {}, despacho: [] });
  await rodar(deps);
  const finais = () => raia.chamadas.filter((c) => c[0] === 'listar' && c[1] === 6).map((c) => [c[2], c[3]]);
  assert.deepEqual(finais(), [['2026-11-20', '2026-12-10']]);
  db.exec(`INSERT INTO rastreio (pedido_id, situacao, encontrado, atualizado, nf_emissao, fonte)
    VALUES ('RDM-9-01', 'transito', 1, '2026-12-01T00:00:00.000Z', '2026-11-01T12:00:00.000Z', 'raia')`);
  raia.chamadas.length = 0;
  await rodar(deps);
  assert.deepEqual(finais(), [['2026-11-20', '2026-12-10'], ['2026-10-26', '2026-11-19']]);
});

test('link só para pedido já coletado/entregue; aguardando e cancelado não gastam GET', async () => {
  const [SO_ETIQUETA] = LISTA;
  const cancelado = { ...structuredClone(TRANSF), marketplace_number: '777', code: 777, status: { code: 97, label: 'Cancelado' } };
  const { deps, raia } = await montar({
    porStatus: { 53: [SO_ETIQUETA], 5: [TRANSF], 6: [cancelado] },
    despacho: [['RDM-261208000001-01'], ['RDM-261208696461-01'], ['RDM-777-01']],
    links: { 4557852: 'https://l/x' },
  });
  await rodar(deps);
  assert.deepEqual(raia.chamadas.filter((c) => c[0] === 'link').map((c) => c[1]), [4557852]);
});

test('prefixo da config vale para a ligação e o numero_mkt', async () => {
  const c = { fusoHoras: -3, rastreio: { semIntelipost: [], raia: { prefixo: 'XYZ', status: [5] } } };
  const { db, deps } = await montar({ cfg: c, porStatus: { 5: [TRANSF] }, despacho: [['XYZ-261208696461-01']] });
  await rodar(deps);
  const [l] = await linhas(db);
  assert.equal(l.numero_mkt, 'XYZ-261208696461');
});

test('orçamento esgotado no meio: grava o que já veio, coleta ok, e não lista os status seguintes', async () => {
  const { db, deps, raia, logs } = await montar({ porStatus: {}, despacho: [['RDM-261208696461-01']] });
  raia.listar = async (status) => {
    raia.chamadas.push(['listar', status]);
    throw Object.assign(new Error('orçamento da Raia esgotado'), { esgotado: true, parcial: [structuredClone(TRANSF)] });
  };
  const r = await rodar(deps);
  assert.equal(raia.chamadas.filter((x) => x[0] === 'listar').length, 1);
  assert.equal((await linhas(db)).length, 1);
  assert.equal(r.incompleto, true);
  assert.ok(logs.some((m) => /incompleta/.test(m)));
});

test('limpeza própria: Raia finalizada há 30+ dias e aberta com NF de 60+ dias saem; Intelipost não é tocada', async () => {
  const db = await criarD1Falso();
  const velho = '2026-10-01T00:00:00.000Z';
  db.exec(`INSERT INTO rastreio (pedido_id, situacao, encontrado, atualizado, nf_emissao, finalizado, fonte) VALUES
    ('RDM-F-01', 'entregue', 1, '${velho}', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z', 'raia'),
    ('RDM-A-01', 'transito', 1, '${velho}', '${velho}', NULL, 'raia'),
    ('RDM-N-01', 'transito', 1, '${velho}', '2026-12-01T00:00:00.000Z', NULL, 'raia'),
    ('S-01', 'entregue', 1, '${velho}', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z', 'intelipost')`);
  const { deps } = await montar({ db, porStatus: {} });
  await rodar(deps);
  assert.deepEqual((await linhas(db)).map((l) => l.pedido_id), ['RDM-N-01', 'S-01']);
});

test('pedido RDM sem sufixo na VTEX (RDM-<n>, como em produção) também liga', async () => {
  const { db, deps } = await montar({ porStatus: { 5: [TRANSF] }, despacho: [['RDM-261208696461']] });
  const r = await rodar(deps);
  const [l] = await linhas(db);
  assert.equal(l?.pedido_id, 'RDM-261208696461');
  assert.equal(l.numero_mkt, 'RDM-261208696461');
  assert.equal(r.semLigacao, 0);
});

test('valores da conciliação: falha ao gravar não derruba o rastreio e fica registrada com ok = 0', async () => {
  const { db, deps } = await montar({ porStatus: { 5: [TRANSF] }, despacho: [['RDM-261208696461-01']] });
  const aplicar = deps.aplicar;
  const consulta = deps.d1.consulta;
  deps.d1.consulta = (s, p) => (s.includes('conciliacao_canal') || s.includes('json_each') ? Promise.reject(new Error('banco cheio')) : consulta(s, p));
  deps.aplicar = aplicar;
  const r = await rodar(deps);
  assert.equal(r.gravados, 1);
  assert.deepEqual({ ...(await db.prepare("SELECT ok, erro FROM coletas WHERE fonte = 'interno:conciliacao-raia'").first()) }, { ok: 0, erro: 'banco cheio' });
});
