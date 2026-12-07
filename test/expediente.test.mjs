import test from 'node:test';
import assert from 'node:assert/strict';
import { dentroDoExpediente } from '../public/js/expediente.js';

// 2026-11-14 é sábado; fuso -3 (horário local = UTC-3).
const sab = (hhmmLocal) => {
  const [h, m] = hhmmLocal.split(':').map(Number);
  return Date.UTC(2026, 10, 14, h + 3, m);
};

test('sem expediente sempre dentro', () => {
  assert.equal(dentroDoExpediente(undefined, sab('03:00'), -3), true);
  assert.equal(dentroDoExpediente(null, sab('23:00'), -3), true);
});

test('sábado 12h dentro e 14h fora (fim 13:00)', () => {
  const exp = { dias: [1, 2, 3, 4, 5, 6], inicio: '08:00', fim: '13:00' };
  assert.equal(dentroDoExpediente(exp, sab('12:00'), -3), true);
  assert.equal(dentroDoExpediente(exp, sab('14:00'), -3), false);
  assert.equal(dentroDoExpediente(exp, sab('13:00'), -3), false); // fim exclusivo
  assert.equal(dentroDoExpediente(exp, sab('08:00'), -3), true); // início inclusivo
});

test('sábado 14h dentro quando fim 18:00', () => {
  const exp = { dias: [1, 2, 3, 4, 5, 6], inicio: '08:00', fim: '18:00' };
  assert.equal(dentroDoExpediente(exp, sab('14:00'), -3), true);
});

test('domingo fora', () => {
  const exp = { dias: [1, 2, 3, 4, 5, 6], inicio: '08:00', fim: '18:00' };
  const dom = Date.UTC(2026, 10, 15, 15, 0); // dom 12:00 local
  assert.equal(dentroDoExpediente(exp, dom, -3), false);
});

test('usa o dia local, não o UTC', () => {
  const exp = { dias: [6], inicio: '00:00', fim: '23:59' };
  // dom 02:00 UTC = sáb 23:00 local
  assert.equal(dentroDoExpediente(exp, Date.UTC(2026, 10, 15, 2, 0), -3), true);
});

test('expediente inválido é tratado como ausente (true) e nunca lança', () => {
  const invalidos = [
    {},
    { inicio: '08:00', fim: '18:00' },
    { dias: [], inicio: '08:00', fim: '18:00' },
    { dias: [1], inicio: 'x', fim: '18:00' },
    { dias: [1], inicio: '08:00', fim: '25:00' },
    { dias: [1], inicio: '18:00', fim: '08:00' },
    { dias: [1], inicio: '08:00', fim: '08:00' },
    { dias: [7], inicio: '08:00', fim: '18:00' },
    { dias: 'x', inicio: '08:00', fim: '18:00' },
    'texto',
  ];
  for (const e of invalidos) assert.equal(dentroDoExpediente(e, sab('03:00'), -3), true, JSON.stringify(e));
});
