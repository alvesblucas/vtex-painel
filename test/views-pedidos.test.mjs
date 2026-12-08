import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ROTULO_FONTE, ROTULO_SITUACAO, tempoRestante, mensagemVazia, rotuloAtualizado, itensCartoes, rotuloStatus, filtrarPorMarketplace, contarSituacoes, textoFaturado } from '../public/js/views/pedidos.js';

const AGORA = Date.parse('2026-12-07T15:00:00Z');
const em = (min) => new Date(AGORA + min * 60000).toISOString();

test('tempoRestante: faltam horas e minutos', () => {
  assert.equal(tempoRestante(em(200), AGORA), 'faltam 3 h 20 min');
  assert.equal(tempoRestante(em(180), AGORA), 'faltam 3 h');
  assert.equal(tempoRestante(em(45), AGORA), 'faltam 45 min');
});

test('tempoRestante: 24 h ou mais usa dias e horas', () => {
  assert.equal(tempoRestante(em(28 * 60), AGORA), 'faltam 1 d 4 h');
  assert.equal(tempoRestante(em(48 * 60), AGORA), 'faltam 2 d');
});

test('tempoRestante: atrasado', () => {
  assert.equal(tempoRestante(em(-125), AGORA), 'atrasado há 2 h');
  assert.equal(tempoRestante(em(-27 * 60), AGORA), 'atrasado há 1 d 3 h');
  assert.equal(tempoRestante(em(-45), AGORA), 'atrasado há 45 min');
  assert.equal(tempoRestante(em(-48 * 60), AGORA), 'atrasado há 2 d');
});

test('tempoRestante: sem prazo ou inválido', () => {
  assert.equal(tempoRestante(null, AGORA), '—');
  assert.equal(tempoRestante('lixo', AGORA), '—');
});

test('rótulos de situação e fonte', () => {
  assert.deepEqual(ROTULO_SITUACAO, { atrasado: 'Atrasado', hoje: 'Vence hoje', amanha: 'Vence amanhã', no_prazo: 'No prazo', sem_regra: 'Sem regra', faturado: 'Aguardando coleta', faturado_atrasado: 'Faturado com atraso' });
  assert.deepEqual(ROTULO_FONTE, { marketplace: 'do marketplace', regra: 'calculado', sem_regra: 'sem regra' });
});

test('mensagemVazia: coleta ainda não concluída x lista realmente vazia', () => {
  assert.equal(mensagemVazia(null), 'Coleta de despacho ainda não concluída.');
  assert.equal(mensagemVazia(undefined), 'Coleta de despacho ainda não concluída.');
  assert.equal(mensagemVazia('2026-12-07T15:00:00Z'), 'Nenhum pedido de marketplace aguardando faturamento.');
});

test('rotuloAtualizado: hora se for hoje (dia local), data e hora se não', () => {
  assert.equal(rotuloAtualizado(null, AGORA, -3), '');
  assert.equal(rotuloAtualizado('2026-12-07T14:30:00Z', AGORA, -3), 'Atualizado às 11:30');
  assert.equal(rotuloAtualizado('2026-12-06T14:30:00Z', AGORA, -3), 'Atualizado em 06/12 às 11:30');
  // 02:00Z de 08/12 ainda é 07/12 23:00 no fuso local
  assert.equal(rotuloAtualizado('2026-12-08T02:00:00Z', Date.parse('2026-12-08T02:30:00Z'), -3), 'Atualizado às 23:00');
});

test('cartões: rótulo curto e subtítulo de chegada atrasada; sem dados mostra traço', () => {
  const lista = itensCartoes({ chegou_atrasado: 2 }, true);
  const c = lista.find((i) => i.contagem === 'desp-chegou_atrasado');
  assert.equal(c.rotulo, 'Chegada atrasada');
  assert.equal(c.sub, 'chegaram à VTEX horas após a compra');
  assert.equal(c.valor, '2');
  const vazio = itensCartoes({}, false);
  assert.ok(vazio.every((i) => i.valor === '—'));
});

test('rotuloStatus traduz e mantém desconhecido', () => {
  assert.equal(rotuloStatus('handling'), 'Em manuseio');
  assert.equal(rotuloStatus('ready-for-handling'), 'Pronto p/ manuseio');
  assert.equal(rotuloStatus('payment-approved'), 'Pagamento aprovado');
  assert.equal(rotuloStatus('invoiced'), 'Faturado');
  assert.equal(rotuloStatus('xyz-novo'), 'xyz-novo');
});

test('filtrarPorMarketplace e contarSituacoes', () => {
  const ps = [
    { marketplace: 'Amazon', situacao: 'hoje', chegou_atrasado: true },
    { marketplace: 'Raia', situacao: 'faturado', chegou_atrasado: false },
    { marketplace: 'Raia', situacao: 'faturado_atrasado', chegou_atrasado: false },
  ];
  assert.equal(filtrarPorMarketplace(ps, '').length, 3);
  assert.equal(filtrarPorMarketplace(ps, 'Raia').length, 2);
  assert.deepEqual(contarSituacoes(ps), { atrasado: 0, hoje: 1, amanha: 0, sem_regra: 0, chegou_atrasado: 1, faturado: 2 });
});

test('cartões: Aguardando coleta no lugar de Sem regra', () => {
  const r = itensCartoes({ faturado: 3 }, true).map((i) => i.rotulo);
  assert.deepEqual(r, ['Atrasados', 'Vencem hoje', 'Vencem amanhã', 'Faturados', 'Chegada atrasada']);
  assert.equal(itensCartoes({ faturado: 3 }, true)[3].sub, 'aguardando coleta');
});

test('mensagemVazia com filtro ativo', () => {
  assert.equal(mensagemVazia('2026-12-07T15:00:00Z', 'Raia'), 'Nenhum pedido deste marketplace.');
});

test('textoFaturado: hora do faturamento (dia local); outro dia mostra a data', () => {
  const agora = Date.parse('2026-12-08T17:00:00Z'); // 14:00 BRT
  assert.equal(textoFaturado('2026-12-08T14:32:00Z', agora, -3), 'faturado às 11:32');
  assert.equal(textoFaturado('2026-12-08T01:30:00Z', agora, -3), 'faturado em 07/12 às 22:30');
  assert.equal(textoFaturado(null, agora, -3), '—');
});
