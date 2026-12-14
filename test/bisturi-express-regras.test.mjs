import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  ehBisturiExpress, baixaDoPedido, nomeTransportadora, noiteDaReleitura, diaDeReferencia, houveLote, avancarNoites,
  situacaoBE, baixaDoUltimoLote, linhaBE, ROTULOS_BE, HORA_RELEITURA, JANELA_ALERTA_DIAS,
} from '../coletores/bisturi-express-regras.mjs';
import { COLUNAS } from '../coletores/rastreio-regras.mjs';

const FX = JSON.parse(readFileSync(new URL('./fixtures/be-pedidos.json', import.meta.url), 'utf8'));
const p = (id) => structuredClone(FX.pedidos.find((x) => x.orderId === id));
const F = -3;
const AGORA = '2026-12-12T12:00:00.000Z';
const ms = (s) => Date.parse(s);

test('constantes e rótulos', () => {
  assert.equal(HORA_RELEITURA, '20:30');
  assert.equal(JANELA_ALERTA_DIAS, 15);
  assert.deepEqual(ROTULOS_BE, {
    em_entrega: 'Em entrega', aguardando_saida: 'Aguardando saída', saiu: 'Saiu para entrega', sem_baixa: 'Sem baixa',
    atrasado: 'Atrasado', entregue: 'Entregue', cancelado: 'Cancelado',
  });
});

test('ehBisturiExpress: entrega BE (com ou sem retirada junto); retirada pura e transportadora não', () => {
  for (const id of ['p1', 'p2', 'p5', 'p6', 'p7', 'p8']) assert.equal(ehBisturiExpress(p(id)), true, id);
  for (const id of ['p3', 'p4']) assert.equal(ehBisturiExpress(p(id)), false, id);
  assert.equal(ehBisturiExpress({ orderId: 'x' }), false);
});

test('baixaDoPedido: createDate do lote; todos os pacotes; deliveredDate de reserva', () => {
  assert.equal(baixaDoPedido(p('p1')), '2026-12-10T23:03:00Z');
  assert.equal(baixaDoPedido(p('p2')), null);
  const dois = p('p1');
  dois.packageAttachment.packages.push({ ...p('p2').packageAttachment.packages[0] });
  assert.equal(baixaDoPedido(dois), null);
  const semData = p('p1');
  delete semData.packageAttachment.packages[0].courierStatus.data;
  assert.equal(baixaDoPedido(semData), '2026-12-10T19:00:00Z');
});

test('nomeTransportadora', () => {
  assert.equal(nomeTransportadora('BISTURI EXPRESS NIT'), 'Bisturi Express NIT');
  assert.equal(nomeTransportadora(''), 'Bisturi Express');
  assert.equal(nomeTransportadora(null), 'Bisturi Express');
});

test('noiteDaReleitura: hoje a partir das 20:30 locais, senão ontem', () => {
  assert.equal(noiteDaReleitura(ms('2026-12-10T23:29:00Z'), F), '2026-12-09');
  assert.equal(noiteDaReleitura(ms('2026-12-10T23:30:00Z'), F), '2026-12-10');
  assert.equal(noiteDaReleitura(ms('2026-12-11T11:00:00Z'), F), '2026-12-10');
});

test('diaDeReferencia: o mais tarde entre previsão e faturamento', () => {
  assert.equal(diaDeReferencia({ previsao: '2026-12-11T02:59:59Z', nf_emissao: '2026-12-09T15:00:00Z' }, F), '2026-12-10');
  assert.equal(diaDeReferencia({ previsao: '2026-12-08T15:00:00Z', nf_emissao: '2026-12-09T12:00:00Z' }, F), '2026-12-09');
  assert.equal(diaDeReferencia({ previsao: null, nf_emissao: null }, F), null);
});

test('houveLote: alguma baixa no dia local', () => {
  assert.equal(houveLote(['2026-12-10T23:03:00Z'], '2026-12-10', F), true);
  assert.equal(houveLote(['2026-12-10T02:00:00Z'], '2026-12-10', F), false);
  assert.equal(houveLote([], '2026-12-10', F), false);
});

test('avancarNoites: só com lote e referência já alcançada', () => {
  const l = { noites_sem_baixa: 0, previsao: '2026-12-11T02:59:59Z', nf_emissao: '2026-12-09T15:00:00Z' };
  assert.equal(avancarNoites(l, '2026-12-10', true, F), 1);
  assert.equal(avancarNoites(l, '2026-12-10', false, F), 0);
  assert.equal(avancarNoites(l, '2026-12-09', true, F), 0);
  assert.equal(avancarNoites({ ...l, noites_sem_baixa: null }, '2026-12-10', true, F), 1);
});

test('situacaoBE: noites, estados da API e janela de 15 dias', () => {
  const l = (o) => ({ situacao: 'transito', estado: 'em_entrega', previsao: '2026-12-11T02:59:59Z', nf_emissao: '2026-12-09T15:00:00Z', ...o });
  const a = ms(AGORA);
  assert.equal(situacaoBE(l({ noites_sem_baixa: 0 }), a, F), 'em_entrega');
  assert.equal(situacaoBE(l({ noites_sem_baixa: null }), a, F), 'em_entrega');
  assert.equal(situacaoBE(l({ noites_sem_baixa: 1 }), a, F), 'sem_baixa');
  assert.equal(situacaoBE(l({ noites_sem_baixa: 3 }), a, F), 'atrasado');
  assert.equal(situacaoBE(l({ noites_sem_baixa: 0, estado: 'aguardando_saida' }), a, F), 'aguardando_saida');
  assert.equal(situacaoBE(l({ noites_sem_baixa: 0, situacao: 'saiu', estado: 'saiu' }), a, F), 'saiu');
  assert.equal(situacaoBE(l({ noites_sem_baixa: 2, situacao: 'saiu', estado: 'saiu' }), a, F), 'atrasado');
  assert.equal(situacaoBE(l({ situacao: 'entregue', noites_sem_baixa: 2 }), a, F), 'entregue');
  assert.equal(situacaoBE(l({ situacao: 'cancelado' }), a, F), 'cancelado');
  const hoje14 = ms('2026-12-14T15:00:00Z');
  assert.equal(situacaoBE(l({ noites_sem_baixa: 3, previsao: '2026-11-20T15:00:00Z', nf_emissao: '2026-11-19T15:00:00Z' }), hoje14, F), 'em_entrega');
  assert.equal(situacaoBE(l({ noites_sem_baixa: 3, previsao: '2026-11-30T15:00:00Z', nf_emissao: '2026-11-29T15:00:00Z' }), hoje14, F), 'atrasado');
});

test('baixaDoUltimoLote: a baixa é da noite da releitura atual', () => {
  assert.equal(baixaDoUltimoLote('2026-12-10T23:03:00Z', ms('2026-12-11T11:00:00Z'), F), true);
  assert.equal(baixaDoUltimoLote('2026-12-10T23:03:00Z', ms('2026-12-11T23:40:00Z'), F), false);
  assert.equal(baixaDoUltimoLote(null, ms('2026-12-11T11:00:00Z'), F), false);
});

test('linhaBE de pedido entregue', () => {
  const l = linhaBE(p('p1'), { canal: 'Venâncio' }, null, AGORA);
  assert.equal(l.pedido_id, 'p1');
  assert.equal(l.numero_mkt, 'VNC-p1');
  assert.equal(l.canal, 'Venâncio');
  assert.equal(l.transportadora, 'Bisturi Express NIT');
  assert.equal(l.metodo, 'Bisturi Express NIT');
  assert.equal(l.nf, '403300');
  assert.equal(l.nf_emissao, '2026-12-09T13:00:00.000Z');
  assert.equal(l.link, 'https://rastreamento.bisturi.com.br/#/tracking/69343894');
  assert.equal(l.estado, 'entregue');
  assert.equal(l.estado_rotulo, 'Entregue');
  assert.equal(l.situacao, 'entregue');
  assert.equal(l.entregue_em, '2026-12-10T23:03:00Z');
  assert.equal(l.historico, JSON.stringify([{ em: '2026-12-10T23:03:00Z', estado: 'entregue', mensagem: 'Baixa no Winthor' }]));
  assert.equal(l.ultimo_evento, 'Baixa no Winthor');
  assert.equal(l.ultimo_evento_em, '2026-12-10T23:03:00Z');
  assert.equal(l.finalizado, AGORA);
  assert.equal(l.fonte, 'bisturi_express');
  assert.equal(l.noites_sem_baixa, 0);
  assert.equal(l.coletado_em, null);
  assert.equal(l.na_agencia_em, null);
  assert.equal(l.encontrado, 1);
  assert.equal(l.consultado, AGORA);
  for (const c of COLUNAS) assert.ok(c in l, `falta ${c}`);
  assert.ok(!Object.keys(l).some((k) => /customer|address|document|name|phone/i.test(k)));
});

test('linhaBE de pedido em entrega, previsão maior e anterior', () => {
  const l = linhaBE(p('p2'), { canal: 'Site' }, null, AGORA);
  assert.equal(l.estado, 'em_entrega');
  assert.equal(l.estado_rotulo, 'Em entrega');
  assert.equal(l.situacao, 'transito');
  assert.equal(l.previsao, '2026-12-11T02:59:59.000Z');
  assert.equal(l.previsao_original, '2026-12-11T02:59:59.000Z');
  assert.equal(l.historico, '[]');
  assert.equal(l.ultimo_evento, null);
  assert.equal(l.finalizado, null);
  assert.equal(linhaBE(p('p8'), { canal: 'Site' }, null, AGORA).previsao, '2026-12-12T19:00:00.000Z');
  assert.equal(linhaBE(p('p8'), { canal: 'Site' }, null, AGORA).metodo, 'Bisturi Express Plus + Bisturi Express NIT');
  const comAnterior = linhaBE(p('p2'), { canal: 'Site' }, { previsao_original: '2026-12-10T02:59:59.000Z', noites_sem_baixa: 2, finalizado: null }, AGORA);
  assert.equal(comAnterior.previsao_original, '2026-12-10T02:59:59.000Z');
  assert.equal(comAnterior.noites_sem_baixa, 2);
});

test('linhaBE de cancelado e link de outro host', () => {
  const l = linhaBE(p('p6'), { canal: 'Site' }, null, AGORA);
  assert.equal(l.estado, 'cancelado');
  assert.equal(l.situacao, 'cancelado');
  assert.equal(l.finalizado, AGORA);
  const outro = p('p2');
  outro.packageAttachment.packages[0].trackingUrl = 'http://exemplo.com/x';
  assert.equal(linhaBE(outro, { canal: 'Site' }, null, AGORA).link, null);
});
