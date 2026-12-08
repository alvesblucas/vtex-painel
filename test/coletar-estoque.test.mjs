import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rodarEstoque, importarEstoque, lerArgs, criarBusca } from '../coletores/coletar-estoque.mjs';
import { criarD1Falso } from './d1-falso.mjs';

const AGORA = Date.parse('2026-12-08T10:30:00.000Z'); // 07:30 em Brasília
const DIA = 86_400_000;

const prod = (id, { disponivel = false, preco = 10 } = {}) => ({
  productId: id, productName: `Produto ${id}`, brand: 'Marca', link: `https://loja/p${id}/p`, categories: ['/Dep/Sub/'],
  items: [{ referenceId: [{ Value: `R${id}` }], ean: `789${id}`, sellers: [{ commertialOffer: { Price: preco, AvailableQuantity: disponivel ? 5 : 0 } }] }],
});

// Loja falsa: departamentos 1 e 2; `zerados` = ids sem estoque (ordem = mais vendidos); `existem` = catálogo.
function lojaFalsa({ zerados, existem = null, total = null, cortarDep2 = false, semTotal = false, arvoreVazia = false }) {
  const chamadas = [];
  const dep = (id) => (Number(id) % 2 ? '1' : '2');
  return {
    chamadas,
    async buscar(caminho) {
      chamadas.push(caminho);
      const u = new URL(caminho, 'http://falso');
      if (u.pathname.endsWith('/category/tree/1')) return { json: arvoreVazia ? [] : [{ id: 1 }, { id: 2 }], recursos: 0 };
      const fqs = u.searchParams.getAll('fq');
      const de = Number(u.searchParams.get('_from'));
      const ate = Number(u.searchParams.get('_to'));
      let lista;
      const porId = fqs.find((f) => f.startsWith('productId:'));
      if (porId) {
        const id = porId.slice(10);
        const ex = existem ?? zerados;
        lista = ex.includes(id) || !existem ? [prod(id, { disponivel: !zerados.includes(id) })] : [];
        if (existem && !existem.includes(id)) lista = [];
      } else {
        const c = fqs.find((f) => f.startsWith('C:'));
        lista = zerados.map((id) => prod(id)).filter((p) => !c || c === `C:/${dep(p.productId)}/`);
        if (c === 'C:/2/' && cortarDep2) lista = [];
      }
      if (porId) return { json: lista, recursos: lista.length };
      return { json: lista.slice(de, ate + 1), recursos: semTotal ? null : (total ?? zerados.length) };
    },
  };
}

async function montar(loja, db) {
  db ??= await criarD1Falso();
  const logs = [];
  const deps = {
    buscar: loja.buscar,
    d1: { consulta: (s, p = []) => db.prepare(s).bind(...p).all().then((r) => r.results) },
    aplicar: async (sql) => { db.exec(sql); },
    log: (m) => logs.push(m),
  };
  return { db, deps, logs };
}
const todas = async (db, sql) => (await db.prepare(sql).all()).results.map((r) => ({ ...r }));
const ids = (n, de = 1) => Array.from({ length: n }, (_, i) => String(de + i));

test('primeira coleta grava registro (limite inferior), top e coleta ok', async () => {
  const { db, deps, logs } = await montar(lojaFalsa({ zerados: ids(5) }));
  const r = await rodarEstoque({ agoraMs: AGORA }, deps);
  assert.deepEqual(r, { semEstoque: 5, top: 5, voltaram: 0 });
  const reg = await todas(db, 'SELECT * FROM estoque_zerados ORDER BY produto_id');
  assert.equal(reg.length, 5);
  assert.deepEqual(reg[0], { produto_id: '1', desde: '2026-12-08', desde_minimo: 1 });
  const top = await todas(db, 'SELECT * FROM estoque_top ORDER BY posicao');
  assert.equal(top[0].produto_id, '1');
  assert.equal(top[0].preco, 1000);
  const [c] = await todas(db, "SELECT ok, registros FROM coletas WHERE fonte = 'estoque'");
  assert.deepEqual(c, { ok: 1, registros: 5 });
  assert.deepEqual(await todas(db, 'SELECT dia, total, novos FROM estoque_dia'), [{ dia: '2026-12-08', total: 5, novos: 5 }]);
  assert.deepEqual(logs, ['Estoque: 5 sem estoque, 5 no top, 0 voltaram']);
});

test('top limitado a 200 e na ordem da busca', async () => {
  const { db, deps } = await montar(lojaFalsa({ zerados: ids(230) }));
  await rodarEstoque({ agoraMs: AGORA }, deps);
  const [{ n }] = await todas(db, 'SELECT COUNT(*) AS n FROM estoque_top');
  assert.equal(n, 200);
});

test('coleta seguinte mantém desde, novo entra sem limite inferior, quem saiu do top vira voltou', async () => {
  const { db, deps } = await montar(lojaFalsa({ zerados: ['1', '2', '3'] }));
  await rodarEstoque({ agoraMs: AGORA }, deps);
  const loja2 = lojaFalsa({ zerados: ['1', '3', '4'] });
  await rodarEstoque({ agoraMs: AGORA + DIA }, { ...deps, buscar: loja2.buscar });
  const reg = Object.fromEntries((await todas(db, 'SELECT * FROM estoque_zerados')).map((r) => [r.produto_id, r]));
  assert.equal(reg['1'].desde, '2026-12-08');
  assert.deepEqual(reg['4'], { produto_id: '4', desde: '2026-12-09', desde_minimo: 0 });
  assert.equal(reg['2'], undefined);
  const volt = await todas(db, 'SELECT produto_id, voltou, tinha_pedido FROM estoque_voltaram');
  assert.deepEqual(volt, [{ produto_id: '2', voltou: '2026-12-09', tinha_pedido: 0 }]);
});

async function comPedido(db, id) {
  await db.prepare('INSERT INTO compras_pedidos (produto_id, previsao, obs, quem, quando, nome, marca, ref, url) VALUES (?,?,?,?,?,?,?,?,?)')
    .bind(id, '2026-12-20', '', 'compras@exemplo.com', '2026-12-08T11:00:00.000Z', `Produto ${id}`, 'Marca', `R${id}`, 'u').run();
}

test('pedido feito: produto que voltou disponível sai do pedido e vira voltou com tinha_pedido', async () => {
  const { db, deps } = await montar(lojaFalsa({ zerados: ['1', '2'] }));
  await rodarEstoque({ agoraMs: AGORA }, deps);
  await comPedido(db, '2');
  await rodarEstoque({ agoraMs: AGORA + DIA }, { ...deps, buscar: lojaFalsa({ zerados: ['1'], existem: ['1', '2'] }).buscar });
  assert.deepEqual(await todas(db, 'SELECT produto_id FROM compras_pedidos'), []);
  assert.deepEqual(await todas(db, 'SELECT produto_id, tinha_pedido, previsao FROM estoque_voltaram'),
    [{ produto_id: '2', tinha_pedido: 1, previsao: '2026-12-20' }]);
});

test('pedido feito: produto que sumiu do catálogo fica, marcado fora do site, e não vira voltou', async () => {
  const { db, deps } = await montar(lojaFalsa({ zerados: ['1', '2'] }));
  await rodarEstoque({ agoraMs: AGORA }, deps);
  await comPedido(db, '2');
  await rodarEstoque({ agoraMs: AGORA + DIA }, { ...deps, buscar: lojaFalsa({ zerados: ['1'], existem: ['1'] }).buscar });
  assert.deepEqual(await todas(db, 'SELECT produto_id, fora_do_site FROM compras_pedidos'), [{ produto_id: '2', fora_do_site: 1 }]);
  assert.deepEqual(await todas(db, 'SELECT produto_id FROM estoque_voltaram'), []);
});

test('pedido de produto ainda sem estoque fica e limpa fora_do_site', async () => {
  const { db, deps } = await montar(lojaFalsa({ zerados: ['1', '2'] }));
  await rodarEstoque({ agoraMs: AGORA }, deps);
  await comPedido(db, '2');
  await db.prepare('UPDATE compras_pedidos SET fora_do_site = 1').run();
  await rodarEstoque({ agoraMs: AGORA + DIA }, deps);
  assert.deepEqual(await todas(db, 'SELECT produto_id, fora_do_site FROM compras_pedidos'), [{ produto_id: '2', fora_do_site: 0 }]);
});

test('resposta parcial (< 90%): falha sem gravar nada e registra coleta ok=0', async () => {
  const { db, deps } = await montar(lojaFalsa({ zerados: ['1', '3'] }));
  await rodarEstoque({ agoraMs: AGORA }, deps);
  const loja = lojaFalsa({ zerados: ids(10), cortarDep2: true });
  await assert.rejects(rodarEstoque({ agoraMs: AGORA + DIA }, { ...deps, buscar: loja.buscar }), /5 de 10/);
  assert.equal((await todas(db, 'SELECT * FROM estoque_zerados')).length, 2);
  const [c] = await todas(db, "SELECT ok FROM coletas WHERE fonte = 'estoque'");
  assert.equal(c.ok, 0);
});

test('duas coletas no mesmo dia: novos não dobra e desde não muda', async () => {
  const { db, deps } = await montar(lojaFalsa({ zerados: ['1'] }));
  await rodarEstoque({ agoraMs: AGORA - 5 * DIA }, deps);
  await rodarEstoque({ agoraMs: AGORA }, { ...deps, buscar: lojaFalsa({ zerados: ['1', '2'] }).buscar });
  await rodarEstoque({ agoraMs: AGORA + 5 * 3_600_000 }, { ...deps, buscar: lojaFalsa({ zerados: ['1', '2', '3'] }).buscar });
  const dia = await todas(db, "SELECT total, novos FROM estoque_dia WHERE dia = '2026-12-08'");
  assert.deepEqual(dia, [{ total: 3, novos: 2 }]);
  const reg = await todas(db, "SELECT desde FROM estoque_zerados WHERE produto_id = '2'");
  assert.equal(reg[0].desde, '2026-12-08');
});

test('voltaram com mais de 14 dias são apagados', async () => {
  const { db, deps } = await montar(lojaFalsa({ zerados: ['1'] }));
  await db.prepare("INSERT INTO estoque_voltaram (produto_id, voltou) VALUES ('velho', '2026-11-20'), ('novo', '2026-11-30')").run();
  await rodarEstoque({ agoraMs: AGORA }, deps);
  assert.deepEqual((await todas(db, 'SELECT produto_id FROM estoque_voltaram')).map((r) => r.produto_id), ['novo']);
});

test('importação: desde dos itens do top que seguem sem estoque, com limite inferior do "ou antes"', async () => {
  const { db, deps } = await montar(lojaFalsa({ zerados: ['1', '2', '3'] }));
  await rodarEstoque({ agoraMs: AGORA }, deps);
  const painel = { listas: { 'top-sem-estoque': { itens: [
    { id: '1', sem_estoque_desde: '2026-10-26 ou antes' },
    { id: '2', sem_estoque_desde: '2026-11-30' },
    { id: '9', sem_estoque_desde: '2026-11-01' },
  ] } } };
  const n = await importarEstoque(painel, deps);
  assert.equal(n, 2);
  const reg = Object.fromEntries((await todas(db, 'SELECT * FROM estoque_zerados')).map((r) => [r.produto_id, r]));
  assert.deepEqual(reg['1'], { produto_id: '1', desde: '2026-10-26', desde_minimo: 1 });
  assert.deepEqual(reg['2'], { produto_id: '2', desde: '2026-11-30', desde_minimo: 0 });
  assert.equal(reg['3'].desde, '2026-12-08');
  assert.equal(reg['9'], undefined);
});

test('lerArgs', () => {
  assert.deepEqual(lerArgs(['--config', 'c.json']), { config: 'c.json' });
  assert.deepEqual(lerArgs(['--config', 'c.json', '--importar', 'p.json']), { config: 'c.json', importar: 'p.json' });
  assert.throws(() => lerArgs([]), /Uso/);
});

test('criarBusca: lê o total do header resources, tenta de novo no 5xx e não repete 4xx', async () => {
  let n = 0;
  const respostas = [{ ok: false, status: 503 }, { ok: true, json: async () => [1], headers: new Headers({ resources: '0-49/2705' }) }];
  const buscar = criarBusca('https://loja', { fetch: async () => respostas[n++], esperar: async () => {} });
  assert.deepEqual(await buscar('/x'), { json: [1], recursos: 2705 });
  const nao = criarBusca('https://loja', { fetch: async () => ({ ok: false, status: 404 }), esperar: async () => {} });
  await assert.rejects(nao('/y'), /404/);
});

test('sem o total da busca (header ausente): falha sem gravar', async () => {
  const { db, deps } = await montar(lojaFalsa({ zerados: ['1', '3'] }));
  await rodarEstoque({ agoraMs: AGORA }, deps);
  await assert.rejects(rodarEstoque({ agoraMs: AGORA + DIA }, { ...deps, buscar: lojaFalsa({ zerados: ['1'], semTotal: true }).buscar }), /total/);
  assert.equal((await todas(db, 'SELECT * FROM estoque_zerados')).length, 2);
});

test('busca vazia (árvore vazia ou total 0) com registro anterior: falha sem apagar o histórico', async () => {
  const { db, deps } = await montar(lojaFalsa({ zerados: ['1', '3'] }));
  await rodarEstoque({ agoraMs: AGORA }, deps);
  await assert.rejects(rodarEstoque({ agoraMs: AGORA + DIA }, { ...deps, buscar: lojaFalsa({ zerados: ['1', '3'], arvoreVazia: true }).buscar }), /nenhum/i);
  await assert.rejects(rodarEstoque({ agoraMs: AGORA + DIA }, { ...deps, buscar: lojaFalsa({ zerados: [] }).buscar }), /nenhum/i);
  assert.equal((await todas(db, 'SELECT * FROM estoque_zerados')).length, 2);
  assert.equal((await todas(db, 'SELECT * FROM estoque_voltaram')).length, 0);
});

test('produto do top anterior que sumiu do catálogo não aparece como voltou', async () => {
  const { db, deps } = await montar(lojaFalsa({ zerados: ['1', '2', '3'] }));
  await rodarEstoque({ agoraMs: AGORA }, deps);
  await rodarEstoque({ agoraMs: AGORA + DIA }, { ...deps, buscar: lojaFalsa({ zerados: ['1'], existem: ['1', '2'] }).buscar });
  assert.deepEqual((await todas(db, 'SELECT produto_id FROM estoque_voltaram')).map((r) => r.produto_id), ['2']);
});
