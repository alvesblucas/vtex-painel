import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { rodarRastreio, lerArgs } from '../coletores/coletar-rastreio.mjs';
import { criarD1Falso } from './d1-falso.mjs';

const CHAVE = 'chave-secreta-de-teste-123';
const cfg = { fusoHoras: -3, canalSite: '1', afiliados: { PVL: 'Panvel', MZN: 'Amazon' }, rastreio: { semIntelipost: ['MZN'] } };
const AGORA = Date.parse('2026-12-09T15:00:00.000Z');
const HORA = 3_600_000;
const DIA = 24 * HORA;
const iso = (ms) => new Date(ms).toISOString();
const ENVIO = JSON.parse(readFileSync(new URL('./fixtures/intelipost-pedido.json', import.meta.url), 'utf8')).content;

function faturado(id, { sla = 'Azul Cargo', canal = 'delivery', nfDias = 1, nf = '000403581', afiliado = '', mkt = null, salesChannel = '1' } = {}) {
  return {
    orderId: id, status: 'invoiced', creationDate: iso(AGORA - (nfDias + 1) * DIA), salesChannel, affiliateId: afiliado,
    marketplaceOrderId: mkt,
    clientProfileData: { firstName: 'Zeferino', document: '12345678909', email: 'fulano@exemplo.com' },
    shippingData: { logisticsInfo: [{ selectedSla: sla, selectedDeliveryChannel: canal }] },
    packageAttachment: { packages: [{ issuanceDate: iso(AGORA - nfDias * DIA), invoiceNumber: nf, trackingNumber: '' }] },
  };
}

function vtexFalso(pedidos) {
  const chamadas = [];
  return {
    chamadas,
    async get(caminho) {
      chamadas.push(caminho);
      const u = new URL(caminho, 'http://falso');
      if (u.pathname === '/api/oms/pvt/orders') {
        assert.equal(u.searchParams.get('salesChannelId'), null, 'lista sem filtro de canal');
        assert.equal(u.searchParams.get('f_status'), 'invoiced');
        const [, de, ate] = /\[(.+) TO (.+)\]/.exec(u.searchParams.get('f_creationDate'));
        const list = pedidos.filter((p) => p.creationDate >= de && p.creationDate <= ate)
          .map((p) => ({ orderId: p.orderId, status: p.status, creationDate: p.creationDate, affiliateId: p.affiliateId, salesChannel: p.salesChannel }));
        return { list, paging: { pages: 1 } };
      }
      const achado = pedidos.find((p) => p.orderId === u.pathname.split('/').pop());
      if (!achado) throw new Error('404');
      return structuredClone(achado);
    },
  };
}

// Intelipost falsa: mapa id -> envio (ou null = não está na Intelipost); 'erro' lança.
function intelipostFalsa(mapa, { esgotaDepois = Infinity } = {}) {
  const chamadas = [];
  const stats = { consultas: 0, erros429: 0 };
  let esgotado = false;
  return {
    chamadas, stats,
    get esgotado() { return esgotado; },
    async consultar(orderId, nf, outros) {
      if (esgotado) throw new Error('limite da Intelipost');
      if (chamadas.length >= esgotaDepois) { esgotado = true; stats.erros429 = 3; throw new Error('limite da Intelipost'); }
      chamadas.push(outros === undefined ? [orderId, nf] : [orderId, nf, outros]);
      stats.consultas++;
      const v = mapa[orderId];
      if (v === 'erro') throw new Error(`GET /shipment_order/${orderId} -> 500 ${CHAVE}`);
      return v ? { envio: { ...structuredClone(ENVIO), order_number: orderId }, via: 'pedido' } : { envio: null, via: null };
    },
  };
}

async function montar({ pedidos = [], mapa = {}, db, relogio, esgotaDepois } = {}) {
  db ??= await criarD1Falso();
  const logs = [];
  const intelipost = intelipostFalsa(mapa, { esgotaDepois });
  const vtex = vtexFalso(pedidos);
  const deps = {
    vtex, intelipost, cfg,
    d1: { consulta: (s, p = []) => db.prepare(s).bind(...p).all().then((r) => r.results) },
    aplicar: async (sql) => { db.exec(sql); },
    relogio: relogio ?? (() => AGORA),
    log: (m) => logs.push(m),
  };
  return { db, deps, logs, intelipost, vtex };
}
const rodar = (deps, extra = {}) => rodarRastreio({ agoraMs: AGORA, segredos: [CHAVE], paralelo: 1, ...extra }, deps);
const linhas = (db) => db.prepare('SELECT * FROM rastreio ORDER BY pedido_id').all().then((r) => r.results);

test('lerArgs exige --config', () => {
  assert.deepEqual(lerArgs(['--config', 'c.json']), { config: 'c.json' });
  assert.throws(() => lerArgs([]), /--config/);
});

test('consulta faturados de todos os canais; ignora própria, semIntelipost e NF com mais de 15 dias', async () => {
  const pedidos = [
    faturado('S-01'),
    faturado('PVL-1-01', { afiliado: 'PVL', mkt: '999888', salesChannel: '2' }),
    faturado('MZN-1-01', { afiliado: 'MZN', salesChannel: '2' }),
    faturado('E-01', { sla: 'Bisturi Express' }),
    faturado('R-01', { sla: 'Retirada', canal: 'pickup-in-point' }),
    faturado('V-01', { nfDias: 16 }),
  ];
  const { db, deps, intelipost, vtex } = await montar({ pedidos, mapa: { 'S-01': true, 'PVL-1-01': true } });
  const r = await rodar(deps);
  assert.deepEqual(intelipost.chamadas.map((c) => c[0]).sort(), ['PVL-1-01', 'S-01']);
  assert.ok(!vtex.chamadas.some((c) => c.endsWith('/MZN-1-01')), 'afiliado sem Intelipost nem é aberto');
  const l = await linhas(db);
  assert.deepEqual(l.map((x) => x.pedido_id), ['PVL-1-01', 'S-01']);
  const pvl = l[0];
  assert.equal(pvl.numero_mkt, '999888');
  assert.equal(pvl.canal, 'Panvel');
  assert.equal(pvl.nf, '000403581');
  assert.equal(pvl.situacao, 'entregue');
  assert.equal(l[1].canal, 'Site');
  assert.equal(r.consultados, 2);
  assert.equal((await db.prepare("SELECT ok FROM coletas WHERE fonte='rastreio'").first()).ok, 1);
});

test('própria e semIntelipost não são reabertas na rodada seguinte', async () => {
  const pedidos = [faturado('E-01', { sla: 'Bisturi Express' })];
  const { deps, vtex } = await montar({ pedidos });
  await rodar(deps);
  vtex.chamadas.length = 0;
  await rodar(deps);
  assert.ok(!vtex.chamadas.some((c) => c.endsWith('/E-01')));
});

test('não encontrado vira situacao fora; pedido já conhecido não é reaberto na OMS', async () => {
  const { db, deps, vtex } = await montar({ pedidos: [faturado('S-02')], mapa: {} });
  await rodar(deps);
  const [l] = await linhas(db);
  assert.equal(l.encontrado, 0);
  assert.equal(l.situacao, 'fora');
  vtex.chamadas.length = 0;
  await rodar(deps);
  assert.ok(!vtex.chamadas.some((c) => c.endsWith('/S-02')));
});

test('orçamento de 30 s: para de consultar e grava o resto como pendente', async () => {
  let t = AGORA;
  const pedidos = ['A', 'B', 'C', 'D', 'E'].map((x) => faturado(`${x}-01`));
  const mapa = Object.fromEntries(pedidos.map((p) => [p.orderId, true]));
  const { db, deps, intelipost } = await montar({ pedidos, mapa, relogio: () => { const v = t; t += 10_000; return v; } });
  await rodar(deps);
  assert.equal(intelipost.chamadas.length, 3);
  const l = await linhas(db);
  assert.equal(l.length, 5);
  assert.equal(l.filter((x) => x.situacao === 'pendente').length, 2);
  assert.ok(l.filter((x) => x.situacao === 'pendente').every((x) => x.consultado === null));
});

test('429 esgotado: grava as consultadas e a coleta termina ok', async () => {
  const pedidos = ['A', 'B', 'C'].map((x) => faturado(`${x}-01`));
  const mapa = Object.fromEntries(pedidos.map((p) => [p.orderId, true]));
  const { db, deps, logs } = await montar({ pedidos, mapa, esgotaDepois: 2 });
  const r = await rodar(deps);
  assert.equal(r.consultados, 2);
  assert.equal(r.erros429, 3);
  assert.equal((await linhas(db)).filter((x) => x.situacao === 'entregue').length, 2);
  assert.equal((await db.prepare("SELECT ok FROM coletas WHERE fonte='rastreio'").first()).ok, 1);
  assert.match(logs.at(-1), /^Rastreio: 3 acompanhados, 2 consultados, 0 não encontrados, 3 429, \d+ s \(passo \d+ s\)$/);
});

test('erro em um pedido não derruba a coleta e não vaza a chave nem dado pessoal', async () => {
  const pedidos = [faturado('A-01'), faturado('B-01')];
  const { deps, logs } = await montar({ pedidos, mapa: { 'A-01': 'erro', 'B-01': true } });
  await rodar(deps);
  const tudo = logs.join('\n');
  for (const s of [CHAVE, 'Zeferino', '12345678909', 'fulano@exemplo.com']) assert.ok(!tudo.includes(s), s);
});

test('limpeza: finalizado há >30 dias, não finalizado com NF >60 dias e não encontrado com NF >15 dias saem', async () => {
  const db = await criarD1Falso();
  const ins = (id, extra) => db.prepare(`INSERT INTO rastreio (pedido_id, nf_emissao, situacao, encontrado, consultado, finalizado, atualizado)
    VALUES (?, ?, ?, ?, ?, ?, ?)`).bind(id, extra.nf, extra.sit, extra.enc, iso(AGORA - HORA), extra.fin ?? null, iso(AGORA)).run();
  await ins('fin31', { nf: iso(AGORA - 40 * DIA), sit: 'entregue', enc: 1, fin: iso(AGORA - 31 * DIA) });
  await ins('fin29', { nf: iso(AGORA - 35 * DIA), sit: 'entregue', enc: 1, fin: iso(AGORA - 29 * DIA) });
  await ins('aberto61', { nf: iso(AGORA - 61 * DIA), sit: 'transito', enc: 1 });
  await ins('aberto50', { nf: iso(AGORA - 50 * DIA), sit: 'transito', enc: 1 });
  await ins('fora16', { nf: iso(AGORA - 16 * DIA), sit: 'fora', enc: 0 });
  await ins('fora10', { nf: iso(AGORA - 10 * DIA), sit: 'fora', enc: 0 });
  const { deps } = await montar({ db });
  await rodar(deps);
  assert.deepEqual((await linhas(db)).map((x) => x.pedido_id), ['aberto50', 'fin29', 'fora10']);
});

test('falha geral registra coleta com erro limpo e relança', async () => {
  const { db, deps } = await montar();
  deps.vtex = { async get() { throw new Error(`OMS fora ${CHAVE}`); } };
  await assert.rejects(rodar(deps), /OMS fora/);
  const c = await db.prepare("SELECT ok, erro FROM coletas WHERE fonte='rastreio'").first();
  assert.equal(c.ok, 0);
  assert.ok(!c.erro.includes(CHAVE));
});

test('NF fora da janela, pedido sem NF e não encontrado vencido não são reabertos na OMS', async () => {
  const semNf = faturado('SN-01');
  semNf.packageAttachment.packages[0].issuanceDate = null;
  const pedidos = [faturado('V-01', { nfDias: 16 }), semNf];
  const { deps, vtex } = await montar({ pedidos });
  await rodar(deps);
  vtex.chamadas.length = 0;
  await rodar(deps);
  assert.ok(!vtex.chamadas.some((c) => c.endsWith('/V-01') || c.endsWith('/SN-01')), vtex.chamadas.join(' '));
  const db = await criarD1Falso();
  await db.prepare("INSERT INTO rastreio (pedido_id, nf_emissao, situacao, encontrado, atualizado) VALUES ('F-16', ?, 'fora', 0, ?)").bind(iso(AGORA - 16 * DIA), iso(AGORA)).run();
  const m = await montar({ db, pedidos: [faturado('F-16', { nfDias: 16 })] });
  await rodar(m.deps);
  assert.equal((await db.prepare("SELECT COUNT(*) n FROM rastreio_ignorados WHERE pedido_id = 'F-16'").first()).n, 1);
});

test('consulta passa o número do marketplace como alternativa e o log traz a duração total', async () => {
  const pedidos = [faturado('PGM-1-01', { afiliado: 'PGM', mkt: '251003823', salesChannel: '2' })];
  const { deps, intelipost, logs } = await montar({ pedidos, mapa: { 'PGM-1-01': true } });
  await rodar(deps);
  assert.deepEqual(intelipost.chamadas[0], ['PGM-1-01', '000403581', ['251003823']]);
  assert.match(logs.at(-1), /, \d+ s \(passo \d+ s\)$/);
});

test('abre no máximo abrirMax pedidos novos por rodada, os mais novos primeiro; o resto na próxima', async () => {
  const pedidos = [faturado('A-01', { nfDias: 1 }), faturado('B-01', { nfDias: 2 }), faturado('C-01', { nfDias: 3 })];
  const { deps, vtex, db, logs } = await montar({ pedidos });
  await rodarRastreio({ agoraMs: AGORA, abrirMax: 2 }, deps);
  assert.match(logs.at(-1), /, 1 para abrir na próxima$/);
  const abertos = () => vtex.chamadas.filter((c) => !c.includes('?')).map((c) => c.split('/').pop());
  assert.deepEqual(abertos().sort(), ['A-01', 'B-01']);
  vtex.chamadas.length = 0;
  await rodarRastreio({ agoraMs: AGORA, abrirMax: 2 }, deps);
  assert.deepEqual(abertos(), ['C-01']);
  assert.equal((await db.prepare('SELECT COUNT(*) n FROM rastreio').first()).n, 3);
});

test('pedido já encontrado que some da Intelipost mantém os dados; só atualiza consultado', async () => {
  const pedidos = [faturado('E-01')];
  const mapa = { 'E-01': true };
  const { deps, db, intelipost } = await montar({ pedidos, mapa });
  await rodar(deps);
  const antes = (await linhas(db))[0];
  assert.notEqual(antes.situacao, 'fora');
  mapa['E-01'] = null;
  await db.prepare("UPDATE rastreio SET consultado = '2026-12-01T00:00:00.000Z', finalizado = NULL").run();
  await rodar(deps);
  const depois = (await linhas(db))[0];
  assert.equal(intelipost.chamadas.length, 2);
  assert.equal(depois.situacao, antes.situacao);
  assert.equal(depois.transportadora, antes.transportadora);
  assert.equal(depois.historico, antes.historico);
  assert.equal(depois.consultado, iso(AGORA));
});

test('linha de outra fonte (Raia) não é consultada na Intelipost nem regravada', async () => {
  const db = await criarD1Falso();
  const antigo = iso(AGORA - 5 * HORA);
  db.exec(`INSERT INTO rastreio (pedido_id, numero_mkt, situacao, encontrado, consultado, atualizado, nf_emissao, fonte, transportadora)
    VALUES ('RDM-1-01', 'RDM-1', 'transito', 1, '${antigo}', '${antigo}', '${iso(AGORA - DIA)}', 'raia', 'Total Express')`);
  const { deps, intelipost } = await montar({ db, pedidos: [faturado('RDM-1-01', { afiliado: 'RDM', salesChannel: '2' })], mapa: { 'RDM-1-01': true } });
  await rodar(deps);
  assert.ok(!intelipost.chamadas.some((c) => c[0] === 'RDM-1-01'));
  const [l] = await linhas(db);
  assert.equal(l.fonte, 'raia');
  assert.equal(l.transportadora, 'Total Express');
  assert.equal(l.atualizado, antigo);
});
