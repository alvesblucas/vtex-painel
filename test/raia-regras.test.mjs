import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  localParaIso, eventosDe, coletadoDaRaia, situacaoDaRaia, linhaDaRaia, CANCELADO_STATUS,
} from '../coletores/raia-regras.mjs';

const LISTA = JSON.parse(readFileSync(new URL('./fixtures/raia-lista.json', import.meta.url), 'utf8')).result.data.map((d) => d.order);
const [SO_ETIQUETA, TRANSFERENCIA, COM_COLETA, SAIU, PROBLEMA, ENTREGUE] = LISTA;
const FUSO = -3;
const AGORA = '2026-12-10T15:00:00.000Z';
const BASE = { pedido_id: 'RDM-261208696461-01', canal: 'Raia', faturado: '2026-12-08T17:00:00.000Z' };
const linha = (o, anterior = null, link = null) => linhaDaRaia(o, { ...BASE, pedido_id: `RDM-${o.marketplace_number}-01` }, anterior, AGORA, FUSO, link);

test('localParaIso converte horário de Brasília para UTC; vazio, "-" e inválido -> null', () => {
  assert.equal(localParaIso('2026-12-09 07:59:26', FUSO), '2026-12-09T10:59:26.000Z');
  assert.equal(localParaIso('2026-12-21', FUSO), '2026-12-21T03:00:00.000Z');
  for (const x of ['', '-', null, undefined, 'xx']) assert.equal(localParaIso(x, FUSO), null);
});

test('eventosDe: sem duplicatas, do mais novo para o mais velho', () => {
  const ev = eventosDe(TRANSFERENCIA, FUSO);
  assert.equal(ev.length, 4);
  assert.equal(ev.filter((e) => e.estado === 'EM TRANSFERENCIA').length, 1);
  assert.deepEqual(ev.map((e) => e.em), [...ev.map((e) => e.em)].sort().reverse());
});

test('só etiqueta: não coletado e aguardando, mesmo em status 5', () => {
  const o = { ...SO_ETIQUETA, status: { code: 5, label: 'Em Transporte' } };
  const ev = eventosDe(o, FUSO);
  assert.equal(coletadoDaRaia(ev), null);
  assert.equal(situacaoDaRaia(o, ev, null), 'aguardando');
});

test('1º evento depois da etiqueta é a coleta; situação em trânsito', () => {
  const l = linha(TRANSFERENCIA);
  assert.equal(l.coletado_em, '2026-12-09T10:59:26.000Z');
  assert.equal(l.situacao, 'transito');
  assert.equal(JSON.parse(l.historico).length, 4);
});

test('COLETA REALIZADA vale mais que o 1º evento', () => {
  assert.equal(linha(COM_COLETA).coletado_em, '2026-12-09T12:10:00.000Z');
});

test('saiu para entrega, problema e entregue', () => {
  assert.equal(linha(SAIU).situacao, 'saiu');
  assert.equal(linha(PROBLEMA).situacao, 'problema');
  const e = linha(ENTREGUE);
  assert.equal(e.situacao, 'entregue');
  assert.equal(e.entregue_em, '2026-12-10T17:00:00.000Z');
  assert.equal(e.finalizado, AGORA);
});

test('cancelado pelos códigos 96, 97 e 98', () => {
  assert.deepEqual([...CANCELADO_STATUS].sort(), [96, 97, 98]);
  const o = { ...TRANSFERENCIA, status: { code: 97, label: 'Cancelado' } };
  const l = linha(o);
  assert.equal(l.situacao, 'cancelado');
  assert.equal(l.finalizado, AGORA);
});

test('linha sem dado pessoal, com fonte raia e campos do despacho', () => {
  const l = linha(TRANSFERENCIA, null, 'https://status.ondeestameupedido.com/tracking/x');
  const texto = JSON.stringify(l);
  for (const pii of ['Zeferino', '12345678909', 'Rua Falsa', '21999990000', 'exemplo.com']) assert.ok(!texto.includes(pii), pii);
  assert.equal(l.fonte, 'raia');
  assert.equal(l.numero_mkt, 'RDM-261208696461');
  assert.equal(l.pedido_id, 'RDM-261208696461-01');
  assert.equal(l.canal, 'Raia');
  assert.equal(l.nf_emissao, BASE.faturado);
  assert.equal(l.transportadora, 'Total Express');
  assert.equal(l.estado_rotulo, 'Em Transporte');
  assert.equal(l.previsao, '2026-12-22T02:59:59.000Z');
  assert.equal(l.link, 'https://status.ondeestameupedido.com/tracking/x');
  assert.equal(l.ultimo_evento, 'PROCESSAMENTO NA FILIAL');
  assert.equal(l.encontrado, 1);
  assert.equal(l.finalizado, null);
});

test('link só https; sem link novo, mantém o anterior', () => {
  assert.equal(linha(TRANSFERENCIA, null, 'http://inseguro/x').link, null);
  assert.equal(linha(TRANSFERENCIA, { link: 'https://a/b', previsao_original: null }).link, 'https://a/b');
});

test('previsão original: a primeira vista fica', () => {
  const l = linha(TRANSFERENCIA, { previsao_original: '2026-12-20T03:00:00.000Z', link: null });
  assert.equal(l.previsao_original, '2026-12-20T03:00:00.000Z');
  assert.equal(l.previsao, '2026-12-22T02:59:59.000Z');
  assert.equal(linha(TRANSFERENCIA).previsao_original, '2026-12-22T02:59:59.000Z');
});

test('finalizado anterior é mantido (a limpeza de 30 dias conta dele)', () => {
  const l = linha(ENTREGUE, { previsao_original: null, link: null, finalizado: '2026-12-01T00:00:00.000Z' });
  assert.equal(l.finalizado, '2026-12-01T00:00:00.000Z');
});

test('previsão só com data vale até o fim do dia local (entregar no dia não é atraso)', () => {
  const l = linha(TRANSFERENCIA);
  assert.equal(l.previsao, '2026-12-22T02:59:59.000Z');
  assert.equal(l.previsao_original, '2026-12-22T02:59:59.000Z');
});

test('histórico: estado também passa por semRecebedor', () => {
  const o = structuredClone(TRANSFERENCIA);
  o.shipping.status.push({ code: '999', date: '2026-12-10 10:00:00', label: 'ENTREGUE - RECEBIDO POR Zeferino RG 123' });
  const texto = linha(o).historico;
  assert.ok(!texto.includes('Zeferino'), texto);
});

test('empate de horário: desempata pelo código do evento (maior = mais novo)', () => {
  const o = structuredClone(TRANSFERENCIA);
  o.shipping.status = [
    { code: '23', date: '2026-12-09 07:59:26', label: 'PROCESSAMENTO NA FILIAL' },
    { code: '26', date: '2026-12-09 07:59:26', label: 'EM TRANSFERENCIA' },
    { code: '9', date: '2026-12-08 14:41:25', label: 'DESPACHADO' },
  ];
  assert.equal(eventosDe(o, FUSO)[0].estado, 'EM TRANSFERENCIA');
  o.shipping.status.reverse();
  assert.equal(eventosDe(o, FUSO)[0].estado, 'EM TRANSFERENCIA');
});

test('numero_mkt usa o prefixo informado na base', () => {
  const l = linhaDaRaia(TRANSFERENCIA, { ...BASE, numero_mkt: 'XYZ-261208696461' }, null, AGORA, FUSO);
  assert.equal(l.numero_mkt, 'XYZ-261208696461');
});
