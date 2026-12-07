import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ROTULO_FONTE, ROTULO_SITUACAO, tempoRestante } from '../public/js/views/pedidos.js';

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
  assert.deepEqual(ROTULO_SITUACAO, { atrasado: 'Atrasado', hoje: 'Vence hoje', amanha: 'Vence amanhã', no_prazo: 'No prazo', sem_regra: 'Sem regra' });
  assert.deepEqual(ROTULO_FONTE, { marketplace: 'do marketplace', regra: 'calculado', sem_regra: 'sem regra' });
});
