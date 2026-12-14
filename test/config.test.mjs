import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { carregarConfig, validarConfig } from '../coletores/config.mjs';
import { ABAS } from '../functions/_lib/abas.js';

const exemplo = () => JSON.parse(readFileSync(new URL('../config.exemplo.json', import.meta.url), 'utf8'));

test('config.exemplo.json valida', () => {
  const c = carregarConfig(new URL('../config.exemplo.json', import.meta.url).pathname.replace(/^\/(\w:)/, '$1'));
  assert.equal(c.loja.nome, 'Minha Loja');
  assert.equal(c.afiliados.GSM, 'Site');
});

test('falta fusoHoras -> erro menciona fusoHoras', () => {
  const o = exemplo(); delete o.fusoHoras;
  assert.throws(() => validarConfig(o), /fusoHoras/);
});

test('regex inválida -> erro com nome da origem', () => {
  const o = exemplo(); o.origens.push(['Quebrada', '(abc']);
  assert.throws(() => validarConfig(o), /Quebrada/);
});

test('aba fora de ABAS -> erro', () => {
  const o = exemplo(); o.abas = ['visao', 'inexistente'];
  assert.throws(() => validarConfig(o), /inexistente/);
});

test('padrões aplicados sem mutar a entrada', () => {
  const o = { loja: { nome: 'X' }, fusoHoras: -3, origens: [] };
  const c = validarConfig(o);
  assert.deepEqual(c.faturamento.statusExcluidos, ['canceled']);
  assert.equal(c.canalSite, '1');
  assert.deepEqual(c.afiliados, {});
  assert.deepEqual(c.abas, ABAS);
  assert.equal(o.canalSite, undefined);
});

test('lista todos os problemas de uma vez', () => {
  assert.throws(() => validarConfig({}), (e) => /loja\.nome/.test(e.message) && /fusoHoras/.test(e.message) && /origens/.test(e.message));
});

test('JSON inválido -> erro menciona o caminho', () => {
  assert.throws(() => carregarConfig('nao-existe.json'), /nao-existe\.json/);
});

const PADRAO_DESPACHO = { marketplaces: {}, chegadaAtrasadaHoras: 2, feriados: 'brasilapi' };

test('despacho padrão quando ausente', () => {
  const o = exemplo(); delete o.despacho;
  assert.deepEqual(validarConfig(o).despacho, PADRAO_DESPACHO);
});

test('despacho válido preservado com horaLimiteEmpurra padrão true', () => {
  const o = exemplo();
  o.despacho = { marketplaces: { AAA: { diasUteis: 1, horaLimite: '14:00' } } };
  assert.deepEqual(validarConfig(o).despacho, {
    ...PADRAO_DESPACHO,
    marketplaces: { AAA: { diasUteis: 1, horaLimite: '14:00', horaLimiteEmpurra: true } },
  });
});

test('despacho: diasUteis inválido -> erro com caminho', () => {
  for (const d of [-1, 1.5, '1', null]) {
    const o = exemplo(); o.despacho = { marketplaces: { AAA: { diasUteis: d } } };
    assert.throws(() => validarConfig(o), /despacho\.marketplaces\.AAA\.diasUteis/);
  }
});

test('despacho: horaLimite inválida -> erro com caminho', () => {
  for (const h of ['25:00', '8h', '12:60', 14]) {
    const o = exemplo(); o.despacho = { marketplaces: { AAA: { diasUteis: 1, horaLimite: h } } };
    assert.throws(() => validarConfig(o), /despacho\.marketplaces\.AAA\.horaLimite/);
  }
});

test('despacho: feriados inválido -> erro', () => {
  const o = exemplo(); o.despacho = { feriados: 'x' };
  assert.throws(() => validarConfig(o), /despacho\.feriados/);
});

test('despacho: afiliado do site -> erro', () => {
  const o = exemplo(); o.despacho = { marketplaces: { GSM: { diasUteis: 1 } } };
  assert.throws(() => validarConfig(o), /despacho\.marketplaces\.GSM: afiliado do site/);
});

test('agenda.despacho.expediente válido preservado', () => {
  const o = exemplo();
  o.agenda.despacho = { horasMax: 2, expediente: { dias: [1, 2, 3], inicio: '08:00', fim: '18:00' } };
  assert.deepEqual(validarConfig(o).agenda.despacho.expediente, { dias: [1, 2, 3], inicio: '08:00', fim: '18:00' });
});

test('agenda.despacho.expediente inválido -> erro', () => {
  for (const e of [{ dias: [7], inicio: '08:00', fim: '18:00' }, { dias: [1], inicio: '8h', fim: '18:00' },
    { dias: [], inicio: '08:00', fim: '18:00' }, { dias: [1], inicio: '18:00', fim: '08:00' }, { dias: [1], inicio: '08:00', fim: '08:00' }]) {
    const o = exemplo(); o.agenda.despacho = { horasMax: 2, expediente: e };
    assert.throws(() => validarConfig(o), /agenda\.despacho\.expediente/);
  }
});

test('estoque.host: opcional; quando dado, precisa ser https', () => {
  const o = exemplo();
  assert.equal(validarConfig(o).estoque, undefined);
  o.estoque = { host: 'https://loja.exemplo.com/' };
  assert.deepEqual(validarConfig(o).estoque, { host: 'https://loja.exemplo.com' });
  o.estoque = { host: 'http://loja.exemplo.com' };
  assert.throws(() => validarConfig(o), /estoque\.host/);
});

test('rastreio.semIntelipost: lista de códigos preservada; outro tipo -> erro', () => {
  const o = exemplo();
  o.rastreio = { semIntelipost: ['MZN', 'RDM'] };
  assert.deepEqual(validarConfig(o).rastreio, { semIntelipost: ['MZN', 'RDM'] });
  o.rastreio = { semIntelipost: 'MZN' };
  assert.throws(() => validarConfig(o), /rastreio\.semIntelipost: deve ser lista de códigos de afiliado/);
  delete o.rastreio;
  assert.equal(validarConfig(o).rastreio, undefined);
});

test('rastreio.raia: prefixo e status padrão; inválido -> erro', () => {
  const o = exemplo();
  o.rastreio = { semIntelipost: ['RDM'], raia: { prefixo: 'RDM' } };
  assert.deepEqual(validarConfig(o).rastreio, { semIntelipost: ['RDM'], raia: { prefixo: 'RDM', status: [50, 53, 5, 6, 96, 97, 98] } });
  o.rastreio.raia = { prefixo: 'RDM', status: [5, 6] };
  assert.deepEqual(validarConfig(o).rastreio.raia, { prefixo: 'RDM', status: [5, 6] });
  for (const raia of [{ prefixo: '' }, { prefixo: 'R D' }, { prefixo: 'RDM', status: ['5'] }, { prefixo: 'RDM', status: [] }, 'RDM']) {
    o.rastreio.raia = raia;
    assert.throws(() => validarConfig(o), /rastreio\.raia/);
  }
});

test('rastreio.amazon: marketplaceId padrão, próprio, inválido e ausente', () => {
  const o = exemplo();
  o.rastreio = { semIntelipost: ['MZN'], amazon: {} };
  assert.deepEqual(validarConfig(o).rastreio.amazon, { marketplaceId: 'A2Q3Y263D00KWC' });
  o.rastreio.amazon = { marketplaceId: 'ATVPDKIKX0DER' };
  assert.deepEqual(validarConfig(o).rastreio.amazon, { marketplaceId: 'ATVPDKIKX0DER' });
  for (const amazon of ['x', { marketplaceId: 3 }, { marketplaceId: 'a b' }]) {
    o.rastreio.amazon = amazon;
    assert.throws(() => validarConfig(o), /rastreio\.amazon:/);
  }
  delete o.rastreio.amazon;
  assert.equal('amazon' in validarConfig(o).rastreio, false);
});

test('rastreio.magalu: prefixo obrigatório, inválido e ausente', () => {
  const o = exemplo();
  o.rastreio = { semIntelipost: ['MGZ'], magalu: { prefixo: 'MGZ' } };
  assert.deepEqual(validarConfig(o).rastreio.magalu, { prefixo: 'MGZ' });
  for (const magalu of ['x', {}, { prefixo: 3 }, { prefixo: 'MG Z' }]) {
    o.rastreio.magalu = magalu;
    assert.throws(() => validarConfig(o), /rastreio\.magalu:/);
  }
  delete o.rastreio.magalu;
  assert.equal('magalu' in validarConfig(o).rastreio, false);
});

test('rastreio.bisturiExpress: objeto, tetos opcionais e ausente', () => {
  const o = exemplo();
  o.rastreio = { semIntelipost: [], bisturiExpress: {} };
  assert.deepEqual(validarConfig(o).rastreio.bisturiExpress, {});
  o.rastreio.bisturiExpress = { abrirMax: 50, releituraMax: 100 };
  assert.deepEqual(validarConfig(o).rastreio.bisturiExpress, { abrirMax: 50, releituraMax: 100 });
  for (const be of ['x', { abrirMax: 0 }, { abrirMax: 'x' }, { releituraMax: 1.5 }]) {
    o.rastreio.bisturiExpress = be;
    assert.throws(() => validarConfig(o), /rastreio\.bisturiExpress:/);
  }
  delete o.rastreio.bisturiExpress;
  assert.equal('bisturiExpress' in validarConfig(o).rastreio, false);
});

test('rastreio.bisturiExpress.api: base https, tetos opcionais', () => {
  const o = exemplo();
  o.rastreio = { semIntelipost: [], bisturiExpress: { api: { base: 'https://api.exemplo.com.br' } } };
  assert.deepEqual(validarConfig(o).rastreio.bisturiExpress.api, { base: 'https://api.exemplo.com.br' });
  o.rastreio.bisturiExpress.api = { base: 'https://api.exemplo.com.br', porRodada: 10, intervaloMs: 3000 };
  assert.deepEqual(validarConfig(o).rastreio.bisturiExpress.api, { base: 'https://api.exemplo.com.br', porRodada: 10, intervaloMs: 3000 });
  for (const api of ['x', {}, { base: 'http://api.exemplo.com.br' }, { base: 'https://a.b', porRodada: 0 }, { base: 'https://a.b', intervaloMs: -1 }, { base: 'https://a.b', porRodada: 31 }, { base: 'https://a.b', intervaloMs: 999 }]) {
    o.rastreio.bisturiExpress.api = api;
    assert.throws(() => validarConfig(o), /rastreio\.bisturiExpress\.api:/);
  }
});
