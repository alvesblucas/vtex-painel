import { test } from 'node:test';
import assert from 'node:assert/strict';
import { criarFeriados, STATUS_ABERTOS, ehMarketplace, casosNovos, rodarDespacho, lerArgs, tabelaNovos } from '../coletores/coletar-despacho.mjs';
import { criarD1Falso } from './d1-falso.mjs';

const cfg = {
  fusoHoras: -3,
  canalSite: '1',
  afiliados: { GSM: 'Site' },
  despacho: { marketplaces: { AAA: { diasUteis: 1 }, BBB: { diasUteis: 2 } }, chegadaAtrasadaHoras: 6, feriados: 'nenhum' },
};
const AGORA = Date.parse('2026-12-07T15:00:00.000Z'); // segunda 12:00 local
const SEGREDOS = ['fulano@exemplo.com', '12345678909', 'Zeferino Quintanilha'];

function pedido(id, afiliado, criado, extra = {}) {
  return {
    orderId: id, affiliateId: afiliado, status: 'handling', creationDate: criado, salesChannel: '1',
    clientProfileData: { email: 'fulano@exemplo.com', document: '12345678909', firstName: 'Zeferino', lastName: 'Quintanilha' },
    customData: { customApps: [] },
    ...extra,
  };
}
const comCampos = (p, campos) => ({ ...p, customData: { customApps: [{ id: 'marketplace', fields: campos }] } });

function vtexFalso({ abertos = [], faturados = [], paginas = 1, paginasFaturados = paginas, semDetalhe = [] } = {}) {
  const chamadas = [];
  const todos = [...abertos, ...faturados];
  return {
    chamadas,
    async get(caminho) {
      chamadas.push(caminho);
      const u = new URL(caminho, 'http://falso');
      if (u.pathname === '/api/oms/pvt/orders') {
        const base = u.searchParams.has('f_status') ? abertos : faturados;
        return {
          list: base.map((p) => ({ orderId: p.orderId, affiliateId: p.affiliateId, status: p.status, creationDate: p.creationDate })),
          paging: { pages: u.searchParams.has('f_status') ? paginas : paginasFaturados },
        };
      }
      if (semDetalhe.includes(u.pathname.split('/').pop())) throw new Error(`GET ${u.pathname} -> 404`);
      const achado = todos.find((p) => p.orderId === u.pathname.split('/').pop());
      if (!achado) throw new Error(`GET ${u.pathname} -> 404`);
      return structuredClone(achado);
    },
  };
}

async function montar(vtex, extra = {}) {
  const db = await criarD1Falso();
  const sqls = [];
  const logs = [];
  const deps = {
    vtex, cfg,
    d1: { consulta: (s, p = []) => db.prepare(s).bind(...p).all().then((r) => r.results) },
    aplicar: async (sql) => { sqls.push(sql); db.exec(sql); },
    feriados: async () => new Set(),
    log: (m) => logs.push(m),
    ...extra,
  };
  return { db, deps, sqls, logs };
}
const todas = (db, t) => db.prepare(`SELECT * FROM ${t} ORDER BY pedido_id`).all().then((r) => r.results);
const rodar = (deps, agoraMs = AGORA) => rodarDespacho({ agoraMs, segredos: SEGREDOS }, deps);

test('STATUS_ABERTOS, ehMarketplace e casosNovos', () => {
  assert.equal(STATUS_ABERTOS.length, 14);
  assert.equal(ehMarketplace({ affiliateId: 'AAA' }, cfg), true);
  assert.equal(ehMarketplace({ affiliateId: 'GSM' }, cfg), false);
  assert.equal(ehMarketplace({ affiliateId: '' }, cfg), false);
  assert.deepEqual(casosNovos({ situacao: 'hoje', chegou_atrasado: 1 }, 'hoje'), ['chegada']);
  assert.deepEqual(casosNovos({ situacao: 'no_prazo', chegou_atrasado: 0 }, ''), []);
  assert.deepEqual(casosNovos({ situacao: 'sem_regra', chegou_atrasado: 0 }, ''), ['sem_regra']);
});

test('lerArgs e tabelaNovos', () => {
  assert.deepEqual(lerArgs(['--config', 'c.json', '--saida-novos', 'n.md']), { config: 'c.json', 'saida-novos': 'n.md' });
  assert.throws(() => lerArgs([]), /--config/);
  const t = tabelaNovos([
    { marketplace: 'AAA', pedido_id: 'X-01', prazo: '2026-12-09T02:59:59.000Z', situacao: 'hoje', flags: ['hoje', 'chegada'] },
    { marketplace: 'CCC', pedido_id: 'X-02', prazo: null, situacao: 'sem_regra', flags: ['sem_regra'] },
    { marketplace: 'BBB', pedido_id: 'X-03', prazo: '2026-12-01T02:59:59.000Z', situacao: 'atrasado', flags: ['atrasado'] },
  ], -3);
  assert.match(t, /\| Marketplace \| Pedido \| Prazo \(local\) \| Motivo \|/);
  assert.match(t, /\| AAA \| X-01 \| 2026-12-08 23:59 \| Vence hoje, Chegou atrasado à VTEX \|/);
  assert.match(t, /\| CCC \| X-02 \| sem prazo \| Sem regra de prazo \|/);
  assert.match(t, /\| BBB \| X-03 \| 2026-11-30 23:59 \| Atrasado \|/);
});

test('grava abertos de marketplace e ignora o site', async () => {
  const a = pedido('A-01', 'AAA', '2026-12-07T12:00:00.000Z');
  const s = pedido('S-01', 'GSM', '2026-12-07T12:00:00.000Z');
  const { db, deps } = await montar(vtexFalso({ abertos: [a, s] }));
  const r = await rodar(deps);
  assert.equal(r.abertos, 1);
  const linhas = await todas(db, 'despacho_aberto');
  assert.equal(linhas.length, 1);
  assert.equal(linhas[0].pedido_id, 'A-01');
  assert.equal(linhas[0].prazo_fonte, 'regra');
  assert.equal(linhas[0].prazo, '2026-12-09T02:59:59.000Z');
  assert.equal(linhas[0].marketplace, 'AAA');
  assert.equal((await db.prepare("SELECT ok FROM coletas WHERE fonte='despacho'").first()).ok, 1);
});

test('prazo do marketplace', async () => {
  const p = comCampos(pedido('A-02', 'AAA', '2026-12-07T12:00:00.000Z'), { marketplaceLatestShipDate: '2026-12-10T20:00:00.000Z' });
  const { db, deps } = await montar(vtexFalso({ abertos: [p] }));
  await rodar(deps);
  const [l] = await todas(db, 'despacho_aberto');
  assert.equal(l.prazo_fonte, 'marketplace');
  assert.equal(l.prazo, '2026-12-10T20:00:00.000Z');
});

test('caso novo sem_regra', async () => {
  const p = pedido('C-01', 'CCC', '2026-12-07T12:00:00.000Z');
  const { db, deps } = await montar(vtexFalso({ abertos: [p] }));
  const r = await rodar(deps);
  const [l] = await todas(db, 'despacho_aberto');
  assert.equal(l.prazo, null);
  assert.equal(l.prazo_fonte, 'sem_regra');
  assert.ok(r.novos[0].flags.includes('sem_regra'));
  assert.equal(r.novos[0].pedido_id, 'C-01');
  assert.equal((await db.prepare("SELECT ok FROM coletas WHERE fonte='despacho'").first()).ok, 1);
});

test('não repete aviso', async () => {
  const p = pedido('C-01', 'CCC', '2026-12-07T12:00:00.000Z');
  const { db, deps } = await montar(vtexFalso({ abertos: [p] }));
  assert.equal((await rodar(deps)).novos.length, 1);
  assert.equal((await rodar(deps)).novos.length, 0);
  assert.equal((await todas(db, 'despacho_aberto'))[0].avisado, 'sem_regra');
});

test('atrasado avisa de novo ao mudar de hoje para atrasado', async () => {
  const p = pedido('A-03', 'AAA', '2026-12-03T12:00:00.000Z'); // quinta: prazo sexta, já passou
  const { db, deps } = await montar(vtexFalso({ abertos: [p] }));
  await db.exec(
    "INSERT INTO despacho_aberto (pedido_id, marketplace, compra, chegou_vtex, prazo, prazo_fonte, status, chegou_atrasado, avisado, atualizado) "
    + "VALUES ('A-03','AAA','x','x',NULL,'regra','handling',0,'hoje','x')",
  );
  const r = await rodar(deps);
  assert.deepEqual(r.novos[0].flags, ['atrasado']);
  assert.equal((await todas(db, 'despacho_aberto'))[0].avisado, 'hoje,atrasado');
});

test('chegada atrasada', async () => {
  const p = comCampos(pedido('B-01', 'BBB', '2026-12-07T12:00:00.000Z'), { marketplaceCreationDate: '2026-12-07T01:00:00.000Z' });
  const { db, deps } = await montar(vtexFalso({ abertos: [p] }));
  const r = await rodar(deps);
  assert.ok(r.novos[0].flags.includes('chegada'));
  const [l] = await todas(db, 'despacho_aberto');
  assert.equal(l.chegou_atrasado, 1);
  assert.equal(l.compra, '2026-12-07T01:00:00.000Z');
});

test('faturado entra no histórico com folga', async () => {
  // AAA: compra seg 09:00 local -> prazo ter 23:59:59 local (02:59:59Z de qua); faturado seg 23:30 local (02:30Z de ter)
  const f = pedido('F-01', 'AAA', '2026-12-07T12:00:00.000Z', { status: 'invoiced', invoicedDate: '2026-12-08T02:30:00.000Z' });
  const { db, deps } = await montar(vtexFalso({ faturados: [f] }));
  const r = await rodar(deps);
  assert.equal(r.faturados, 1);
  const [h] = await todas(db, 'despacho_historico');
  assert.equal(h.dia, '2026-12-07');
  assert.equal(h.folga_min, 1470); // 24h29m59s -> arredonda para 1470
  assert.equal(h.prazo_fonte, 'regra');
  assert.equal(h.faturado, '2026-12-08T02:30:00.000Z');
});

test('histórico desde ultimo_ok - 2 h', async () => {
  const { db, deps } = await montar(vtexFalso());
  await db.exec("INSERT INTO coletas (fonte, quando, ok, registros, erro, ultimo_ok) VALUES ('despacho','x',1,0,NULL,'2026-12-07T14:00:00.000Z')");
  await rodar(deps);
  const q = deps.vtex.chamadas.find((c) => c.includes('f_invoicedDate'));
  assert.ok(decodeURIComponent(q.replaceAll('+', ' ')).includes('[2026-12-07T12:00:00.000Z TO 2026-12-07T15:00:00.000Z]'));
});

test('cancelado sai sem histórico', async () => {
  const { db, deps } = await montar(vtexFalso());
  await db.exec(
    "INSERT INTO despacho_aberto (pedido_id, marketplace, compra, chegou_vtex, prazo, prazo_fonte, status, chegou_atrasado, avisado, atualizado) "
    + "VALUES ('K-01','AAA','x','x',NULL,'regra','handling',0,'','x')",
  );
  const r = await rodar(deps);
  assert.equal(r.abertos, 0);
  assert.equal((await todas(db, 'despacho_aberto')).length, 0);
  assert.equal((await todas(db, 'despacho_historico')).length, 0);
});

test('feriados indisponíveis', async () => {
  const { db, deps, logs } = await montar(vtexFalso({ abertos: [pedido('A-01', 'AAA', '2026-12-07T12:00:00.000Z')] }), {
    feriados: async () => { throw new Error('fora do ar'); },
  });
  await rodar(deps);
  assert.ok(logs.some((l) => l.includes('feriados indisponíveis')));
  assert.equal((await db.prepare("SELECT ok FROM coletas WHERE fonte='despacho'").first()).ok, 1);
});

test('listagem grande falha', async () => {
  const { db, deps } = await montar(vtexFalso({ paginas: 31 }));
  await assert.rejects(rodar(deps), /mais de 3\.000 pedidos em aberto/);
  const c = await db.prepare("SELECT ok, erro FROM coletas WHERE fonte='despacho'").first();
  assert.equal(c.ok, 0);
  assert.match(c.erro, /listagem incompleta/);
});

test('nenhum dado pessoal no SQL', async () => {
  const a = pedido('A-01', 'AAA', '2026-12-07T12:00:00.000Z');
  const f = pedido('F-01', 'AAA', '2026-12-07T12:00:00.000Z', { status: 'invoiced', invoicedDate: '2026-12-08T02:30:00.000Z' });
  const { deps, sqls } = await montar(vtexFalso({ abertos: [a], faturados: [f] }));
  await rodar(deps);
  assert.equal(sqls.length, 2); // despacho + devoluções
  for (const s of ['fulano@exemplo.com', '12345678909', 'Zeferino', 'Quintanilha']) assert.ok(sqls.every((q) => !q.includes(s)), s);
});

test('feriados do ano seguinte entram no prazo de fim de ano', async () => {
  const agora = Date.parse('2026-12-31T15:00:00.000Z');
  const p = pedido('A-31', 'AAA', '2026-12-31T12:00:00.000Z');
  const { db, deps } = await montar(vtexFalso({ abertos: [p] }), {
    feriados: async (anos) => (anos.includes(2027) ? new Set(['2027-01-01']) : new Set()),
  });
  await rodar(deps, agora);
  const [l] = await todas(db, 'despacho_aberto');
  assert.equal(l.prazo, '2027-01-05T02:59:59.000Z');
});

test('criarFeriados passa timeout à BrasilAPI', async () => {
  let opcoes;
  const f = async (url, o) => { opcoes = o; return { ok: true, json: async () => [{ date: '2027-01-01' }] }; };
  const set = await criarFeriados({ despacho: { feriados: 'brasilapi' } }, { fetch: f })([2027]);
  assert.ok(set.has('2027-01-01'));
  assert.ok(opcoes.signal);
});

test('histórico limitado a 3 dias quando ultimo_ok é antigo', async () => {
  const { db, deps } = await montar(vtexFalso());
  await db.exec("INSERT INTO coletas (fonte, quando, ok, registros, erro, ultimo_ok) VALUES ('despacho','x',1,0,NULL,'2026-11-01T00:00:00.000Z')");
  await rodar(deps);
  const q = deps.vtex.chamadas.find((c) => c.includes('f_invoicedDate'));
  assert.ok(decodeURIComponent(q.replaceAll('+', ' ')).includes('[2026-12-04T15:00:00.000Z TO 2026-12-07T15:00:00.000Z]'));
});

test('primeira execução busca o histórico dos últimos 2 dias', async () => {
  const { deps } = await montar(vtexFalso());
  await rodar(deps);
  const q = deps.vtex.chamadas.find((c) => c.includes('f_invoicedDate'));
  assert.ok(decodeURIComponent(q.replaceAll('+', ' ')).includes('[2026-12-05T15:00:00.000Z TO 2026-12-07T15:00:00.000Z]'));
});

test('histórico com mais de 30 páginas é pulado sem falhar a coleta', async () => {
  const a = pedido('A-01', 'AAA', '2026-12-07T12:00:00.000Z');
  const f = pedido('F-01', 'AAA', '2026-12-07T12:00:00.000Z', { status: 'invoiced', invoicedDate: '2026-12-08T02:30:00.000Z' });
  const { db, deps, logs } = await montar(vtexFalso({ abertos: [a], faturados: [f], paginasFaturados: 31 }));
  const r = await rodar(deps);
  assert.equal(r.abertos, 1);
  assert.equal(r.faturados, 0);
  assert.equal((await todas(db, 'despacho_aberto')).length, 1);
  assert.equal((await todas(db, 'despacho_historico')).length, 0);
  assert.ok(logs.includes('Aviso: histórico com mais de 3.000 pedidos faturados; pulado nesta execução.'));
  assert.equal((await db.prepare("SELECT ok FROM coletas WHERE fonte='despacho'").first()).ok, 1);
});

test('1 de 3 detalhes falha: pedido segue pelo resumo, com prazo pela regra', async () => {
  const ps = ['A-01', 'A-02', 'A-03'].map((id) => pedido(id, 'AAA', '2026-12-07T12:00:00.000Z'));
  const { db, deps, logs } = await montar(vtexFalso({ abertos: ps, semDetalhe: ['A-02'] }));
  const r = await rodar(deps);
  assert.equal(r.abertos, 3);
  const l = (await todas(db, 'despacho_aberto')).find((x) => x.pedido_id === 'A-02');
  assert.equal(l.prazo_fonte, 'regra');
  assert.equal(l.prazo, '2026-12-09T02:59:59.000Z');
  assert.equal(l.marketplace, 'AAA');
  assert.ok(logs.some((m) => m.includes('A-02')));
  assert.equal((await db.prepare("SELECT ok FROM coletas WHERE fonte='despacho'").first()).ok, 1);
});

test('mais da metade dos detalhes falha: coleta falha com ok=0', async () => {
  const ps = ['A-01', 'A-02', 'A-03'].map((id) => pedido(id, 'AAA', '2026-12-07T12:00:00.000Z'));
  const { db, deps } = await montar(vtexFalso({ abertos: ps, semDetalhe: ['A-01', 'A-02'] }));
  await assert.rejects(rodar(deps));
  assert.equal((await db.prepare("SELECT ok FROM coletas WHERE fonte='despacho'").first()).ok, 0);
  assert.equal((await todas(db, 'despacho_aberto')).length, 0);
});

test('detalhe do histórico falha: pedido pulado e coleta segue', async () => {
  const fs = ['F-01', 'F-02', 'F-03'].map((id) => pedido(id, 'AAA', '2026-12-07T12:00:00.000Z', { status: 'invoiced', invoicedDate: '2026-12-08T02:30:00.000Z' }));
  const { db, deps, logs } = await montar(vtexFalso({ faturados: fs, semDetalhe: ['F-02'] }));
  const r = await rodar(deps);
  assert.equal(r.faturados, 2);
  assert.deepEqual((await todas(db, 'despacho_historico')).map((h) => h.pedido_id), ['F-01', 'F-03']);
  assert.ok(logs.some((m) => m.includes('F-02')));
  assert.equal((await db.prepare("SELECT ok FROM coletas WHERE fonte='despacho'").first()).ok, 1);
});

test('devolução: faturado com nota de entrada vira total em devolucoes, com log', async () => {
  const f = pedido('F-DEV', 'AAA', '2026-12-07T12:00:00.000Z', {
    status: 'invoiced', invoicedDate: '2026-12-07T14:00:00.000Z',
    packageAttachment: { packages: [{ invoiceNumber: '1', invoiceValue: 500, issuanceDate: '2026-12-07T14:00:00.000Z' }, { type: 'Input', invoiceNumber: 'Solicitado cancelamento', invoiceValue: 500 }] },
  });
  const { db, deps, logs } = await montar(vtexFalso({ faturados: [f] }));
  await rodar(deps);
  const [d] = await todas(db, 'devolucoes');
  assert.equal(d.pedido_id, 'F-DEV');
  assert.equal(d.tipo, 'total');
  assert.ok(logs.some((m) => /^Devoluções: 1 conferidos, 1 totais, 0 parciais/.test(m)), logs.join('\n'));
});

test('devolução: conferida a cada 30 min, e não a cada rodada; marca interna fica fora do aviso de coletas', async () => {
  const { db, deps, logs } = await montar(vtexFalso());
  const conferencias = () => logs.filter((m) => m.startsWith('Devoluções:')).length;
  await rodar(deps);
  assert.equal(conferencias(), 1);
  const marca = (ms) => db.prepare("UPDATE coletas SET quando = ?, ultimo_ok = ? WHERE fonte = 'interno:devolucoes'")
    .bind(new Date(ms).toISOString(), new Date(ms).toISOString()).run();
  const base = Date.parse((await db.prepare("SELECT ultimo_ok FROM coletas WHERE fonte = 'interno:devolucoes'").first()).ultimo_ok);
  await marca(base - 25 * 60_000);
  await rodar(deps);
  assert.equal(conferencias(), 1);
  await marca(base - 29 * 60_000);
  await rodar(deps);
  assert.equal(conferencias(), 2);
  const { coletas } = await import('../functions/_lib/consultas.js');
  assert.deepEqual((await coletas(db)).map((c) => c.fonte), ['despacho']);
});

test('devolução: falha na conferência só avisa; o despacho grava e registra ok', async () => {
  const a = pedido('A-01', 'AAA', '2026-12-07T12:00:00.000Z');
  const { db, deps, logs } = await montar(vtexFalso({ abertos: [a] }));
  const consulta = deps.d1.consulta;
  deps.d1 = { consulta: (s, p) => (/devolucoes/.test(s) ? Promise.reject(new Error('D1 fora do ar')) : consulta(s, p)) };
  await rodar(deps);
  assert.equal((await todas(db, 'despacho_aberto')).length, 1);
  assert.equal((await db.prepare("SELECT ok FROM coletas WHERE fonte='despacho'").first()).ok, 1);
  assert.ok(logs.some((m) => /^Aviso: devoluções puladas \(D1 fora do ar\)/.test(m)), logs.join('\n'));
});

test('faturado grava nf e transportadora no histórico', async () => {
  const f = pedido('F-NF', 'AAA', '2026-12-07T12:00:00.000Z', {
    status: 'invoiced', invoicedDate: '2026-12-07T14:00:00.000Z',
    packageAttachment: { packages: [{ invoiceNumber: '404968', courier: 'ECTBR' }] },
  });
  const { db, deps } = await montar(vtexFalso({ faturados: [f] }));
  await rodar(deps);
  const [h] = await todas(db, 'despacho_historico');
  assert.equal(h.nf, '404968');
  assert.equal(h.transportadora, 'ECTBR');
});

// Histórico antigo (já gravado) sem NF: a rodada abre até 100 dos últimos 15 dias (os que não saíram primeiro).
async function historicoSemNf(db, n, { diasAtras = 1, prefixo = "H" } = {}) {
  const ids = [];
  for (let i = 0; i < n; i++) {
    const id = `${prefixo}-${String(i).padStart(3, "0")}`;
    const fat = new Date(AGORA - diasAtras * 86_400_000 - i * 60_000).toISOString();
    await db.prepare('INSERT INTO despacho_historico (pedido_id, marketplace, dia, compra, chegou_vtex, prazo, prazo_fonte, faturado, folga_min) VALUES (?,?,?,?,?,?,?,?,?)')
      .bind(id, 'AAA', fat.slice(0, 10), fat, fat, null, 'regra', fat, null).run();
    ids.push(id);
  }
  return ids;
}
const comNota = (id, nf) => pedido(id, 'AAA', '2026-12-01T12:00:00.000Z', {
  status: 'invoiced', invoicedDate: '2026-12-01T14:00:00.000Z',
  packageAttachment: { packages: [{ invoiceNumber: nf, courier: 'Transp' }] },
});

test('completa nf de até 100 faturados antigos sem nf', async () => {
  const vtex = vtexFalso();
  const { db, deps } = await montar(vtex);
  const ids = await historicoSemNf(db, 102);
  const velhos = await historicoSemNf(db, 1, { diasAtras: 17, prefixo: "V" }); // fora dos 15 dias
  const detalhes = [...ids, ...velhos].map((id) => comNota(id, `N${id}`));
  const getOriginal = vtex.get;
  vtex.get = async (c) => {
    const id = new URL(c, 'http://falso').pathname.split('/').pop();
    const d = detalhes.find((p) => p.orderId === id);
    return d ? structuredClone(d) : getOriginal(c);
  };
  await rodar(deps);
  const linhas = await todas(db, 'despacho_historico');
  const comNf = linhas.filter((l) => l.nf);
  assert.equal(comNf.length, 100);
  assert.deepEqual(comNf.map((l) => l.pedido_id).sort(), ids.slice(0, 100).sort());
  assert.equal(linhas.find((l) => l.pedido_id === ids[0]).nf, `N${ids[0]}`);
  assert.equal(linhas.find((l) => l.pedido_id === ids[0]).transportadora, 'Transp');
  assert.equal(linhas.find((l) => l.pedido_id === velhos[0]).nf, null);
});

test('erro ao abrir um antigo só pula esse pedido', async () => {
  const vtex = vtexFalso();
  const { db, deps, logs } = await montar(vtex);
  const ids = await historicoSemNf(db, 3);
  const getOriginal = vtex.get;
  vtex.get = async (c) => {
    const id = new URL(c, 'http://falso').pathname.split('/').pop();
    if (id === ids[1]) throw new Error('GET -> 500');
    if (ids.includes(id)) return structuredClone(comNota(id, `N${id}`));
    return getOriginal(c);
  };
  await rodar(deps);
  const linhas = await todas(db, 'despacho_historico');
  assert.deepEqual(linhas.map((l) => l.nf), [`N${ids[0]}`, null, `N${ids[2]}`]);
  assert.ok(logs.some((m) => m.startsWith('Despacho:') && m.includes('2 NF completadas')));
});

test('completar NF: volta 15 dias e põe primeiro quem ainda não saiu', async () => {
  const vtex = vtexFalso();
  const { db, deps } = await montar(vtex);
  const saiu = await historicoSemNf(db, 101, { diasAtras: 1, prefixo: 'S' });
  for (const id of saiu) {
    await db.prepare("INSERT INTO rastreio (pedido_id, situacao, atualizado, coletado_em, fonte) VALUES (?, 'transito', ?, ?, 'intelipost')")
      .bind(id, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z').run();
  }
  const [parado] = await historicoSemNf(db, 1, { diasAtras: 12, prefixo: 'P' }); // ainda na tela, 12 dias atrás
  const detalhes = [...saiu, parado].map((id) => comNota(id, `N${id}`));
  const getOriginal = vtex.get;
  vtex.get = async (c) => {
    const id = new URL(c, 'http://falso').pathname.split('/').pop();
    const d = detalhes.find((p) => p.orderId === id);
    return d ? structuredClone(d) : getOriginal(c);
  };
  await rodar(deps);
  const linhas = await todas(db, 'despacho_historico');
  assert.equal(linhas.find((l) => l.pedido_id === parado).nf, `N${parado}`);
  assert.equal(linhas.filter((l) => l.nf).length, 100);
});

test('faturado grava rastreio no histórico', async () => {
  const url = 'http://rastreamento.bisturi.com.br/#/tracking/69343894';
  const f = pedido('F-RS', 'AAA', '2026-12-07T12:00:00.000Z', {
    status: 'invoiced', invoicedDate: '2026-12-07T14:00:00.000Z',
    packageAttachment: { packages: [{ invoiceNumber: '404968', courier: 'BISTURI EXPRESS NIT', trackingNumber: '69343894', trackingUrl: url }] },
  });
  const { db, deps, logs } = await montar(vtexFalso({ faturados: [f] }));
  await rodar(deps);
  const [h] = await todas(db, 'despacho_historico');
  assert.equal(h.rastreio_codigo, '69343894');
  assert.equal(h.rastreio_link, url);
  assert.ok(logs.some((m) => m.startsWith('Despacho:') && m.includes(', 1 com rastreio')), logs.join('\n'));
});

test('completa rastreio de quem tem nf, ainda não saiu e está sem código', async () => {
  const vtex = vtexFalso();
  const { db, deps, logs } = await montar(vtex);
  const [parado, saiu, comCodigo] = await historicoSemNf(db, 3, { prefixo: 'R' });
  await db.prepare("UPDATE despacho_historico SET nf = 'N1'").run();
  await db.prepare("UPDATE despacho_historico SET rastreio_codigo = 'JA' WHERE pedido_id = ?").bind(comCodigo).run();
  await db.prepare("INSERT INTO rastreio (pedido_id, situacao, atualizado, coletado_em, fonte) VALUES (?, 'transito', ?, ?, 'raia')")
    .bind(saiu, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z').run();
  const abertos = [];
  const getOriginal = vtex.get;
  vtex.get = async (c) => {
    const id = new URL(c, 'http://falso').pathname.split('/').pop();
    if ([parado, saiu, comCodigo].includes(id)) {
      abertos.push(id);
      return structuredClone(pedido(id, 'AAA', '2026-12-01T12:00:00.000Z', { status: 'invoiced', invoicedDate: '2026-12-01T14:00:00.000Z',
        packageAttachment: { packages: [{ invoiceNumber: 'N1', courier: 'Total Express', trackingNumber: `T${id}`, trackingUrl: `https://t.x/${id}` }] } }));
    }
    return getOriginal(c);
  };
  await rodar(deps);
  assert.ok(abertos.includes(parado));
  assert.ok(!abertos.includes(saiu)); // já saiu: não é relido
  const linhas = await todas(db, 'despacho_historico');
  const l = linhas.find((x) => x.pedido_id === parado);
  assert.equal(l.rastreio_codigo, `T${parado}`);
  assert.equal(l.rastreio_link, `https://t.x/${parado}`);
  assert.equal(l.nf, 'N1');
  assert.equal(linhas.find((x) => x.pedido_id === comCodigo).rastreio_codigo, 'JA'); // já tinha: não é relido pelo completar
  assert.equal(linhas.find((x) => x.pedido_id === saiu).rastreio_codigo, null);
  assert.ok(logs.some((m) => m.startsWith('Despacho:') && m.includes(', 1 com rastreio')), logs.join('\n'));
});

test('completar: sem NF vem antes do rastreio; rastreio só nos faturados dos últimos 3 dias', async () => {
  const vtex = vtexFalso();
  const { db, deps } = await montar(vtex);
  const rastreio = await historicoSemNf(db, 100, { diasAtras: 1, prefixo: 'T' }); // com NF, sem código, não saíram
  await db.prepare("UPDATE despacho_historico SET nf = 'N' WHERE pedido_id LIKE 'T-%'").run();
  const [semNf] = await historicoSemNf(db, 1, { diasAtras: 5, prefixo: 'S' }); // sem NF, já saiu, mais antigo
  await db.prepare("INSERT INTO rastreio (pedido_id, situacao, atualizado, coletado_em, fonte) VALUES (?, 'transito', ?, ?, 'raia')")
    .bind(semNf, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z').run();
  const [velho] = await historicoSemNf(db, 1, { diasAtras: 5, prefixo: 'V' }); // com NF, sem código, 5 dias: não relê
  await db.prepare("UPDATE despacho_historico SET nf = 'N' WHERE pedido_id = ?").bind(velho).run();
  const getOriginal = vtex.get;
  vtex.get = async (c) => {
    const id = new URL(c, 'http://falso').pathname.split('/').pop();
    if ([...rastreio, semNf, velho].includes(id)) return structuredClone(comNota(id, `N${id}`));
    return getOriginal(c);
  };
  await rodar(deps);
  const linhas = await todas(db, 'despacho_historico');
  assert.equal(linhas.find((l) => l.pedido_id === semNf).nf, `N${semNf}`);
  assert.equal(linhas.find((l) => l.pedido_id === velho).nf, 'N');
});

test('aguardando liberação do canal: sem prazo e sem caso novo; liberado tarde conta da liberação', async () => {
  // Panvel 21/12: "Aguardando autorização para despachar", criado há dias, sem authorizedDate.
  const preso = pedido('PVL-1', 'AAA', '2026-12-01T12:00:00.000Z', { status: 'waiting-ffmt-authorization' });
  // Liberado dois dias depois de criado (seg 07/12 10:00 local): prazo de 1 dia útil a partir daí.
  const tarde = pedido('PVL-2', 'AAA', '2026-12-03T12:00:00.000Z', { authorizedDate: '2026-12-07T13:00:00.000Z' });
  // Autorização normal (minutos depois): prazo da compra, como antes.
  const normal = pedido('PVL-3', 'AAA', '2026-12-07T12:00:00.000Z', { authorizedDate: '2026-12-07T12:04:00.000Z' });
  const { db, deps } = await montar(vtexFalso({ abertos: [preso, tarde, normal] }));
  const r = await rodar(deps);
  const [l1, l2, l3] = await todas(db, 'despacho_aberto');
  assert.equal(l1.prazo, null);
  assert.equal(l1.prazo_fonte, 'liberacao');
  assert.equal(l1.status, 'waiting-ffmt-authorization');
  assert.equal(l1.compra, '2026-12-01T12:00:00.000Z');
  assert.equal(l2.prazo, '2026-12-09T02:59:59.000Z');
  assert.equal(l2.compra, '2026-12-03T12:00:00.000Z');
  assert.equal(l3.prazo, '2026-12-09T02:59:59.000Z');
  assert.ok(!r.novos.some((n) => n.pedido_id === 'PVL-1' || n.pedido_id === 'PVL-2'));
});

test('aguardando liberação zera os avisos já dados; atraso depois da liberação avisa de novo', async () => {
  const preso = pedido('PVL-9', 'AAA', '2026-12-01T12:00:00.000Z', { status: 'waiting-ffmt-authorization' });
  const { db, deps } = await montar(vtexFalso({ abertos: [preso] }));
  await db.prepare("INSERT INTO despacho_aberto (pedido_id, marketplace, compra, chegou_vtex, prazo, prazo_fonte, status, chegou_atrasado, avisado, atualizado) VALUES ('PVL-9','AAA','2026-12-01T12:00:00.000Z','2026-12-01T12:00:00.000Z',NULL,'regra','handling',0,'hoje,atrasado','x')").run();
  await rodar(deps);
  assert.equal((await todas(db, 'despacho_aberto'))[0].avisado, '');
  const { deps: deps2 } = await montar(vtexFalso({ abertos: [pedido('PVL-9', 'AAA', '2026-12-01T12:00:00.000Z')] }), {});
  deps2.d1 = deps.d1; deps2.aplicar = deps.aplicar;
  const r = await rodar(deps2);
  assert.ok(r.novos.some((n) => n.pedido_id === 'PVL-9' && n.flags.includes('atrasado')));
});
