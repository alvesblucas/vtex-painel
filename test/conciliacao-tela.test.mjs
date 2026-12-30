import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as t from '../public/js/views/conciliacao.js';
import { numeroDoPedido } from '../functions/_lib/numero-pedido.js';

const l = (id, over = {}) => ({ id, numero: numeroDoPedido(id), dia: '2026-12-10', nf_em: '2026-12-11', canal: 'Loja A', nf: '10', produtos: 100, frete: 20, total: 120, cancelado: 0, conferido: 0, mudou: 0, obs: '', devolucao: null, liquido: null, ...over });

test('meses: abre no último fechado, vira o ano e inclui o mês do link antigo', () => {
  assert.equal(t.mesAnterior('2027-01'), '2026-12');
  assert.equal(t.nomeMes('2026-03'), 'março de 2026');
  const m = t.mesesDaLista('2027-01-05', '2025-02');
  assert.deepEqual([m[0], m[12], m[13]], ['2027-01', '2026-01', '2025-02']);
});

test('a regra do número é a mesma na tela e no servidor', () => {
  for (const id of ['AAA-168-01', 'ZZZ-701-0110255-7240225_DBA', '168-01', '168', ' x ', 'rrr-2']) assert.equal(t.numeroDoPedido(id), numeroDoPedido(id), id);
});

test('lista colada: separa, tira aspas e # e conta repetidos', () => {
  assert.deepEqual(t.lerLista(' 0010\r\n11;12, "13"\t#14\n10\n\n'), { itens: ['10', '11', '12', '13', '14'], repetidos: 1 });
});

test('classificar: marca só o do mês, vivo, não conferido e sem ambiguidade; nota e pedido juntos contam uma vez', () => {
  const linhas = [l('AAA-1-01'), l('AAA-2', { nf: '20, 21' }), l('AAA-3', { nf: '30', cancelado: 1 }), l('AAA-4', { nf: '40', dia: '2026-11-30', nf_em: '2026-12-01' }), l('AAA-5', { nf: '50', conferido: 1 }), l('AAA-6', { nf: '60' }), l('BBB-7', { nf: '60' })];
  const r = t.classificarLista(['10', 'AAA-1-01', '21', '30', '40', '50', '60', '99', '2'], linhas, { de: '2026-12-01', ate: '2026-12-31', base: 'pedido' });
  const ids = (k) => r[k].map((x) => x.id ?? x);
  assert.deepEqual([ids('marcar'), ids('cancelados'), ids('outroMes'), ids('conferidos'), ids('ambiguos'), ids('naoAchados')], [['AAA-1-01', 'AAA-2'], ['AAA-3'], ['AAA-4'], ['AAA-5'], ['60'], ['99']]);
  assert.deepEqual(t.classificarLista(['40'], linhas, { de: '2026-12-01', ate: '2026-12-31', base: 'nota' }).marcar.map((x) => x.id), ['AAA-4']);
});

test('filtros e busca sem acento', () => {
  const linhas = [l('A'), l('B', { conferido: 1 }), l('C', { nf: null }), l('D', { devolucao: 'total', motivo_devolucao: 'Não quis' }), l('E', { mudou: 1 })];
  const f = (filtro, busca) => t.filtrarLinhas(linhas, { filtro, busca }).map((x) => x.id).join('');
  assert.deepEqual([f('todos'), f('faltam'), f('conferidos'), f('mudaram'), f('sem_nota'), f('devolucao'), f('todos', 'nao quis')], ['ABCDE', 'ACDE', 'B', 'E', 'C', 'D', 'D']);
});

test('linha: textos escapados, líquido vazio não é zero, negativo aparece, desfazer só no conferido', () => {
  const o = { visao: 'marketplaces', liquido: true, fuso: -3, base: 'pedido' };
  const h = t.linhaPedido(l('A', { devolucao: 'total', valor_devolvido: 120, motivo_devolucao: '<b>x</b>', obs: '<i>' }), o);
  assert.ok(!h.includes('<b>x') && h.includes('&lt;b&gt;x') && h.includes('&lt;i&gt;') && h.includes('Devolvido') && h.includes('—'));
  assert.match(t.linhaPedido(l('A', { liquido: -324 }), o), /-3,24/);
  assert.match(t.linhaPedido(l('A', { conferido: 1, quem: 'ana@exemplo.com', quando: '2027-01-05T01:00:00Z' }), o), /✓ ana · 04\/01.*Desfazer/s);
  const sd = t.linhaPedido(l('A', { sem_dados: 1, nf: null }), o);
  assert.ok(sd.includes('Sem dados da nota') && !sd.includes('data-acao="conferir"'));
  assert.match(t.linhaPedido(l('A', { cancelado: 1, mudou: 1 }), o), /Cancelado depois de conferido.*Ciente/s);
  assert.doesNotMatch(t.linhaPedido(l('A', { transportadora: 'vtex:fob_1' }), { ...o, visao: 'transportadoras' }), /vtex:/);
});

test('resumos: totais, coluna do líquido só quando existe, link do canal escapado', () => {
  const m = (nome, over = {}) => ({ nome, pedidos: 2, produtos: 200, frete: 40, total: 240, sem_nota: 0, devolucoes: 0, conferidos: 1, mudaram: 0, com_liquido: 0, liquido: null, divergem: 0, ...over });
  const h = t.tabelaMarketplaces([m('A&B'), m('C', { com_liquido: 1, liquido: 90 })], (n) => `#x?item=${encodeURIComponent(n)}`);
  assert.ok(h.includes('A&amp;B') && h.includes('Líquido do canal') && h.includes('1 de 2 pedidos') && h.includes('R$ 4,80'));
  assert.ok(!t.tabelaMarketplaces([m('A')], () => '#').includes('Líquido'));
  assert.match(t.tabelaTransportadoras([{ ...m('T'), pedidos_site: 1, frete_site: 10, varias: 1 }], () => '#'), /1 pedido com mais de uma transportadora/);
  assert.equal(t.textoLote([l('A'), l('B')], 'transportadoras'), '2 pedidos, R$ 0,40 de frete');
});

test('período personalizado: rota, rótulo, limites e lista colada só dentro das datas', () => {
  const H = '2026-12-30';
  assert.deepEqual(t.periodoDaRota({ ini: '2026-12-10', fim: '2026-12-15' }, H), { de: '2026-12-10', ate: '2026-12-15', rotulo: '10/12/2026 a 15/12/2026', arquivo: '2026-12-10-a-2026-12-15' });
  assert.equal(t.periodoDaRota({ ini: '2026-01-01', fim: '2026-12-15' }, H).mes, '2026-11');
  assert.equal(t.periodoDaRota({}, H).rotulo, 'novembro de 2026');
  assert.equal(t.erroPeriodo('2026-10-01', '2026-12-31', H), '');
  assert.match(t.erroPeriodo('2026-09-30', '2026-12-31', H), /92 dias/);
  for (const [de, ate] of [['', '2026-12-01'], ['2026-12-02', '2026-12-01'], ['2027-01-02', '2027-01-03']]) assert.ok(t.erroPeriodo(de, ate, H));
  const r = t.classificarLista(['10', '11'], [l('A', { dia: '2026-12-15' }), l('B', { nf: '11', dia: '2026-12-16' })], { de: '2026-12-10', ate: '2026-12-15', base: 'pedido' });
  assert.deepEqual([r.marcar.map((x) => x.id), r.outroMes.map((x) => x.id)], [['A'], ['B']]);
});
