import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inflateRawSync, crc32 as crcNode } from 'node:zlib';
import { colunaLetra, crc32, criarXlsx, nomeAba, serialData } from '../public/js/xlsx.js';
import { abasDoExcel } from '../public/js/conciliacao-excel.js';

// Lê o zip pelo diretório central, conferindo tamanho e CRC.
export function abrirZip(bytes) {
  const b = Buffer.from(bytes);
  const fim = b.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
  const saida = {};
  let p = b.readUInt32LE(fim + 16);
  for (let i = 0; i < b.readUInt16LE(fim + 10); i++) {
    const nome = b.toString('utf8', p + 46, p + 46 + b.readUInt16LE(p + 28));
    const local = b.readUInt32LE(p + 42);
    assert.equal(b.readUInt32LE(local), 0x04034b50);
    const ini = local + 30 + b.readUInt16LE(local + 26);
    const dados = inflateRawSync(b.subarray(ini, ini + b.readUInt32LE(p + 20)));
    assert.equal(dados.length, b.readUInt32LE(p + 24));
    assert.equal(crcNode(dados), b.readUInt32LE(p + 16));
    saida[nome] = dados.toString('utf8');
    p += 46 + b.readUInt16LE(p + 28);
  }
  assert.equal(p, fim);
  return saida;
}

test('letras, datas, crc e nomes de aba', () => {
  assert.deepEqual([0, 25, 26, 701, 702].map(colunaLetra), ['A', 'Z', 'AA', 'ZZ', 'AAA']);
  assert.equal(serialData('2026-12-01'), 46357);
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
  const u = new Set();
  assert.equal(nomeAba('Loja A/B', u), 'Loja A-B');
  assert.equal(nomeAba('loja a-b', u), 'loja a-b (2)');
  assert.equal(nomeAba('x'.repeat(40), u).length, 31);
});

test('arquivo: dinheiro como número, data como data, nota e "=" como texto, controle removido', async () => {
  const z = abrirZip(await criarXlsx([{ nome: 'A & B', notas: ['Título'], colunas: [
    { titulo: 'V', chave: 'v', tipo: 'dinheiro' }, { titulo: 'D', chave: 'd', tipo: 'data' }, { titulo: 'N', chave: 'n' }, { titulo: 'T', chave: 't' }],
  linhas: [{ v: -324, d: '2026-12-01', n: '0400922', t: '=1+1 <b>\u0001' }, { v: null, d: null, n: null, t: '' }], total: { v: -324 } }]));
  const s = z['xl/worksheets/sheet1.xml'];
  assert.match(s, /<c r="A4" s="2"><v>-3\.24<\/v>/);
  assert.match(s, /<c r="B4" s="3"><v>46357<\/v>/);
  assert.match(s, /t="inlineStr"><is><t xml:space="preserve">0400922</);
  assert.match(s, />=1\+1 &lt;b&gt;</);
  assert.match(s, /<row r="5"><\/row>/);
  assert.match(s, /<autoFilter ref="A3:D5"\/>/);
  assert.doesNotMatch(s, /<f>/);
  assert.match(z['xl/workbook.xml'], /name="A &amp; B"/);
});

test('Excel da conciliação: abas, valores do canal só onde há, e soma vazia não vira zero', () => {
  const l = (id, canal, over = {}) => ({ id, canal, dia: '2026-12-01', nf: '1', produtos: 100, frete: 20, total: 120, conferido: 0, mudou: 0, obs: '', liquido: null, ...over });
  const mk = [l('A1', 'Loja A', { liquido: -5, comissao: 10, conferido: 1 }), l('A2', 'Loja A', { devolucao: 'total', motivo_devolucao: 'cancelou' }), l('B1', 'Loja B')];
  const r = (nome, over = {}) => ({ nome, pedidos: 1, produtos: 100, frete: 20, total: 120, sem_nota: 0, devolucoes: 0, conferidos: 0, com_liquido: 0, liquido: null, ...over });
  const abas = abasDoExcel({ titulo: 'T', base: 'pedido', atualizado: 'hoje', resumo: { marketplaces: [r('Loja A', { com_liquido: 1, liquido: -5 }), r('Loja B')], transportadoras: [r('Azul', { pedidos: 3, pedidos_site: 1, frete: 60, frete_site: 20 })] },
    marketplaces: mk, transportadoras: [...mk.map((x) => ({ ...x, conferido: 0, obs: 'f' })), l('S1', 'Site')], cancelados: [l('C1', 'Loja A', { cancelado: 1 })] });
  assert.deepEqual(abas.map((a) => [a.nome, a.linhas.length]), [['Resumo', 2], ['Transportadoras', 1], ['Todos', 3], ['Loja A', 2], ['Loja B', 1], ['Cancelados', 1]]);
  const titulos = (n) => abas[n].colunas.map((c) => c.titulo);
  assert.ok(titulos(3).includes('Líquido do canal (R$)') && !titulos(4).includes('Líquido do canal (R$)'));
  assert.equal(abas[0].total.liquido, -5);
  assert.equal(abas[4].total.liquido, null);
  assert.deepEqual([abas[1].linhas[0].pedidos_mkt, abas[1].linhas[0].frete_mkt], [2, 40]);
  assert.deepEqual([abas[2].linhas[0].repasse, abas[2].linhas[0].frete_conf, abas[2].linhas[1].situacao, abas[5].linhas[0].situacao], ['Sim', 'Não', 'Devolvido', 'Cancelado']);
});
