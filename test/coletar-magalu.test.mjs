import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { rodarMagalu, lerArgs } from '../coletores/coletar-magalu.mjs';
import { criarD1Falso } from './d1-falso.mjs';

const AGORA = Date.parse('2026-12-11T18:00:00.000Z');
const cfg = { fusoHoras: -3, rastreio: { semIntelipost: ['MGZ'], magalu: { prefixo: 'MGZ' } } };
const FX = JSON.parse(readFileSync(new URL('./fixtures/magalu-entregas.json', import.meta.url), 'utf8'));
const pid = (n) => `MGZ-100000000000000${n}`;

function magaluFalsa({ entregas = FX.entregas, historicos = FX.historicos, falhaEntrar = null } = {}) {
  const chamadas = [];
  return {
    chamadas,
    async entrar() {
      chamadas.push(['entrar']);
      if (falhaEntrar) throw falhaEntrar;
    },
    async entregas(op) {
      chamadas.push(['entregas', op.desdeIso]);
      return structuredClone(entregas);
    },
    async historico(id) {
      chamadas.push(['historico', id]);
      return structuredClone(historicos[id] ?? []);
    },
  };
}

// despacho: [n, {prazo, sufixo}]
async function montar({ despacho = [[1], [3], [4], [5]], anteriores = [], ...opcoes } = {}) {
  const db = await criarD1Falso();
  for (const [n, d = {}] of despacho) {
    db.exec(`INSERT INTO despacho_historico (pedido_id, marketplace, dia, compra, chegou_vtex, prazo, prazo_fonte, faturado)
      VALUES ('${pid(n)}${d.sufixo ?? ''}', 'Magalu', '2026-12-11', '2026-12-10T19:26:12Z', '2026-12-10T19:27:00Z',
      '${d.prazo ?? '2026-12-11T17:00:00.000Z'}', 'regra', '2026-12-11T12:52:54Z')`);
  }
  for (const a of anteriores) {
    db.exec(`INSERT INTO rastreio (pedido_id, numero_mkt, canal, situacao, estado, consultado, atualizado, encontrado, nf_emissao, finalizado, coletado_em, historico, fonte)
      VALUES ('${a.pedido_id}', 'x', 'Magalu', '${a.situacao ?? 'aguardando'}', 'x', '2026-12-11T10:00:00Z', '2026-12-11T10:00:00Z', ${a.encontrado ?? 1},
      '2026-12-11T12:00:00Z', ${a.finalizado ? `'${a.finalizado}'` : 'NULL'}, ${a.coletado_em ? `'${a.coletado_em}'` : 'NULL'}, '[]', '${a.fonte ?? 'magalu'}')`);
  }
  const logs = [];
  const aplicados = [];
  const magalu = magaluFalsa(opcoes);
  const deps = {
    magalu, cfg: opcoes.cfg ?? cfg, log: (m) => logs.push(m), relogio: () => AGORA,
    d1: { consulta: (s, p = []) => db.prepare(s).bind(...p).all().then((r) => r.results) },
    aplicar: async (sql) => { aplicados.push(sql); db.exec(sql); },
  };
  return { db, deps, magalu, logs, aplicados };
}
const rodar = (deps, extra = {}) => rodarMagalu({ agoraMs: AGORA, segredos: [], ...extra }, deps);
const linhas = (db) => db.prepare("SELECT * FROM rastreio WHERE fonte = 'magalu' ORDER BY pedido_id").all().then((r) => r.results);
const coletas = (db) => db.prepare("SELECT * FROM coletas WHERE fonte = 'magalu'").all().then((r) => r.results);

test('lerArgs exige --config', () => {
  assert.deepEqual(lerArgs(['--config', 'x.json']), { config: 'x.json' });
  assert.throws(() => lerArgs([]), /Uso/);
});

test('sem rastreio.magalu: desligada', async () => {
  const { deps, logs, magalu } = await montar({ cfg: { fusoHoras: -3, rastreio: { semIntelipost: [] } } });
  assert.equal(await rodar(deps), null);
  assert.deepEqual(logs, ['Magalu desligada (sem rastreio.magalu na config).']);
  assert.equal(magalu.chamadas.length, 0);
});

test('grava as entregas ligadas ao despacho, com agência e coleta', async () => {
  const { db, deps, logs, magalu } = await montar({ anteriores: [{ pedido_id: pid(3), fonte: 'intelipost', encontrado: 0 }] });
  const r = await rodar(deps);
  const ls = await linhas(db);
  assert.deepEqual(ls.map((l) => l.pedido_id), [pid(1), pid(3), pid(4), pid(5)]);
  const por = Object.fromEntries(ls.map((l) => [l.pedido_id, l]));
  assert.equal(por[pid(1)].coletado_em, '2026-12-11T17:11:49Z');
  assert.equal(por[pid(1)].na_agencia_em, '2026-12-11T13:10:27Z');
  assert.equal(por[pid(3)].na_agencia_em, '2026-12-11T15:23:44Z');
  assert.equal(por[pid(3)].canal, 'Magalu');
  assert.equal(por[pid(4)].na_agencia_em, null);
  assert.equal(por[pid(5)].situacao, 'cancelado');
  assert.equal(r.semLigacao, 1); // d2 (pedido 2) não está no despacho
  assert.equal(magalu.chamadas[0][0], 'entrar');
  assert.equal(magalu.chamadas[1][1], '2026-11-21T18:00:00.000Z');
  const [c] = await coletas(db);
  assert.equal(c.ok, 1);
  assert.match(logs.at(-1), /^Magalu: 6 entregas, 4 ligadas, 5 históricos, 4 gravados, 1 sem ligação, \d+ s$/);
});

test('pedido_id do despacho com sufixo -01 também liga', async () => {
  const { db, deps } = await montar({ despacho: [[1, { sufixo: '-01' }]] });
  await rodar(deps);
  assert.deepEqual((await linhas(db)).map((l) => l.pedido_id), [`${pid(1)}-01`]);
});

test('linha de outra fonte com dado não é sobrescrita', async () => {
  const { db, deps } = await montar({ despacho: [[1]], anteriores: [{ pedido_id: pid(1), fonte: 'raia', encontrado: 1 }] });
  const r = await rodar(deps);
  assert.equal((await linhas(db)).length, 0);
  assert.equal(r.semLigacao, 5); // pedidos 2, 3, 4 e 5 fora do despacho + o 1, que é da Raia
  const [l] = (await db.prepare('SELECT fonte FROM rastreio').all()).results;
  assert.equal(l.fonte, 'raia');
});

test('finalizada não relê o histórico; teto e prioridade dos históricos', async () => {
  const { deps, magalu } = await montar({ anteriores: [{ pedido_id: pid(5), finalizado: '2026-12-11T00:00:00Z', situacao: 'cancelado' }] });
  await rodar(deps);
  assert.ok(!magalu.chamadas.some((c) => c[0] === 'historico' && c[1] === 'd5'));

  // Teto 1: vai primeiro quem tem prazo até hoje sem coleta (pedido 3, prazo hoje), antes do novo de prazo futuro (1).
  const b = await montar({ despacho: [[1, { prazo: '2026-12-15T17:00:00.000Z' }], [3]] });
  await rodar(b.deps, { tetoHistoricos: 1 });
  assert.deepEqual(b.magalu.chamadas.filter((c) => c[0] === 'historico').map((c) => c[1]), ['d3']);
});

test('evento sem regra aparece no log, só com o texto', async () => {
  const historicos = { ...FX.historicos, d1: FX.historicos.d1x };
  const { deps, logs } = await montar({ despacho: [[1]], historicos });
  await rodar(deps);
  assert.ok(logs.includes('Magalu: eventos sem regra: "Objeto em rota misteriosa"'));
});

test('Magalu desconectada: registra a falha e rejeita', async () => {
  const falhaEntrar = Object.assign(new Error('Magalu desconectada: a responsável legal precisa autorizar de novo (ver README)'), { desconectada: true });
  const { db, deps } = await montar({ falhaEntrar });
  await assert.rejects(rodar(deps), /desconectada/);
  const [c] = await coletas(db);
  assert.equal(c.ok, 0);
  assert.match(c.erro, /Magalu desconectada/);
});

test('limpeza só toca linhas da Magalu e o SQL não leva dado pessoal', async () => {
  const { deps, aplicados } = await montar();
  await rodar(deps);
  const sql = aplicados.join('\n');
  assert.match(sql, /DELETE FROM rastreio WHERE fonte = 'magalu' AND finalizado IS NOT NULL/);
  assert.match(sql, /DELETE FROM rastreio WHERE fonte = 'magalu' AND finalizado IS NULL/);
  assert.ok(!/customer|recipient|drop_details/i.test(sql));
});
