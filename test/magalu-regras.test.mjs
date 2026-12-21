import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { estadoDoEvento, estadoDaEntrega, nfDaChave, linhaDaMagalu, ROTULOS } from '../coletores/magalu-regras.mjs';
import { COLUNAS } from '../coletores/rastreio-regras.mjs';

const AGORA = '2026-12-11T18:00:00.000Z';
const FX = JSON.parse(readFileSync(new URL('./fixtures/magalu-entregas.json', import.meta.url), 'utf8'));
const ent = (id) => structuredClone(FX.entregas.find((e) => e.id === id));
const hist = (id) => structuredClone(FX.historicos[id]);
const BASE = { pedido_id: 'MGZ-1000000000000001', canal: 'Magalu', faturado: '2026-12-11T12:52:54Z' };

test('estadoDoEvento reconhece os textos reais e as hipóteses', () => {
  const casos = {
    'Pedido Recebido em Loja': 'na_agencia',
    'Pedido na loja pronto para coleta do transportador': 'na_agencia',
    'O seu produto já foi coletado na loja parceira!': 'coletado',
    'Seu produto já esta com a transportadora responsável pela entrega : )': 'transito',
    'Saiu para entrega': 'saiu',
    'Seu produto está em rota de entrega.': 'saiu',
    'Seu pedido está a caminho da loja.': 'transito',
    'Seu produto foi entregue!': 'entregue',
    'Cancelado': 'ignorado',
    'O estorno foi autorizado.': 'ignorado',
    'Solicitação de Sensibilização': 'ignorado',
    'Pedido entregue': 'entregue',
    'Produto extraviado': 'problema',
    'Não foi possível entregar': 'problema',
    'Foi realizada a emissão da etiqueta de postagem disponibilizar ao transportador': 'etiqueta',
    'Nota fiscal emitida': 'faturado',
    'Pagamento Aprovado': 'ignorado',
  };
  for (const [texto, esperado] of Object.entries(casos)) assert.equal(estadoDoEvento(texto), esperado, texto);
  assert.equal(estadoDoEvento('Objeto em rota misteriosa'), null);
});

test('estadoDaEntrega: coletada na agência (d1)', () => {
  const r = estadoDaEntrega(ent('d1'), hist('d1'));
  assert.equal(r.estado, 'transito');
  assert.equal(r.situacao, 'transito');
  assert.equal(r.na_agencia_em, '2026-12-11T13:10:27Z');
  assert.equal(r.coletado_em, '2026-12-11T17:11:49Z');
  assert.deepEqual(r.semRegra, []);
});

test('estadoDaEntrega: na agência, sem coleta (d3)', () => {
  const r = estadoDaEntrega(ent('d3'), hist('d3'));
  assert.equal(r.estado, 'na_agencia');
  assert.equal(r.situacao, 'aguardando');
  assert.equal(r.na_agencia_em, '2026-12-11T15:23:44Z');
  assert.equal(r.coletado_em, null);
});

test('estadoDaEntrega: só etiqueta (d2), cancelada (d5), congelada e entregue pelo status', () => {
  const d2 = estadoDaEntrega(ent('d2'), hist('d2'));
  assert.equal(d2.estado, 'etiqueta');
  assert.equal(d2.situacao, 'aguardando');
  assert.equal(d2.na_agencia_em, null);
  assert.equal(estadoDaEntrega(ent('d5'), hist('d5')).situacao, 'cancelado');
  assert.equal(estadoDaEntrega({ ...ent('d2'), status: 'frozen' }, hist('d2')).situacao, 'problema');
  const ent1 = estadoDaEntrega({ ...ent('d1'), status: 'delivered', delivered_at: '2026-12-13T15:00:00Z' }, hist('d1'));
  assert.equal(ent1.situacao, 'entregue');
  assert.equal(ent1.entregue_em, '2026-12-13T15:00:00Z');
  assert.equal(ent1.coletado_em, '2026-12-11T17:11:49Z');
});

test('estadoDaEntrega: shipped sem evento de agência usa shipped_at', () => {
  const r = estadoDaEntrega(ent('d3'), hist('d2'));
  assert.equal(r.na_agencia_em, '2026-12-11T15:23:44Z');
  assert.equal(r.estado, 'na_agencia');
});

test('estadoDaEntrega: problema depois da coleta mantém a hora da coleta', () => {
  const eventos = [{ description: 'Produto extraviado', created_at: '2026-12-12T10:00:00Z' }, ...hist('d1')];
  const r = estadoDaEntrega(ent('d1'), eventos);
  assert.equal(r.situacao, 'problema');
  assert.equal(r.coletado_em, '2026-12-11T17:11:49Z');
});

test('estadoDaEntrega: evento sem regra vai para semRegra e não quebra', () => {
  const r = estadoDaEntrega(ent('d1'), hist('d1x'));
  assert.deepEqual(r.semRegra, ['Objeto em rota misteriosa']);
  assert.equal(r.estado, 'na_agencia');
});

test('nfDaChave tira o número da nota da chave de 44 dígitos', () => {
  assert.equal(nfDaChave('33261232561144000456550500004043541681751710'), '404354');
  assert.equal(nfDaChave('123'), null);
  assert.equal(nfDaChave(undefined), null);
});

test('linhaDaMagalu: entrega coletada vira linha completa, sem dado pessoal', () => {
  const l = linhaDaMagalu([ent('d1')], { d1: hist('d1') }, BASE, null, AGORA);
  assert.deepEqual(Object.keys(l), [...COLUNAS, 'na_agencia_em']);
  assert.equal(l.fonte, 'magalu');
  assert.equal(l.pedido_id, 'MGZ-1000000000000001');
  assert.equal(l.numero_mkt, 'LU-1000000000000001-1');
  assert.equal(l.transportadora, 'Magalu Entregas');
  assert.equal(l.metodo, 'Agência Magalu · Malha direta');
  assert.equal(l.nf, '404354');
  assert.equal(l.nf_emissao, '2026-12-11T12:52:54Z');
  assert.equal(l.link, 'https://rastreio.magalog.com.br/?code_id=MLG000000000001');
  assert.equal(l.codigo, 'MLG000000000001');
  assert.equal(l.previsao, '2026-12-18T02:59:59.000Z');
  assert.equal(l.previsao_original, '2026-12-18T02:59:59.000Z');
  assert.equal(l.situacao, 'transito');
  assert.equal(l.estado_rotulo, ROTULOS.transito);
  assert.equal(l.coletado_em, '2026-12-11T17:11:49Z');
  assert.equal(l.na_agencia_em, '2026-12-11T13:10:27Z');
  assert.equal(l.ultimo_evento, 'Seu produto já esta com a transportadora responsável pela entrega : )');
  assert.equal(l.ultimo_evento_em, '2026-12-11T17:13:44Z');
  assert.equal(l.finalizado, null);
  const h = JSON.parse(l.historico);
  assert.equal(h.length, 7);
  assert.deepEqual(h[0], { em: '2026-12-11T17:13:44Z', estado: 'transito', mensagem: 'Seu produto já esta com a transportadora responsável pela entrega : )' });
  assert.ok(!Object.keys(l).some((k) => /customer|recipient|address|document|name/i.test(k)));
});

test('linhaDaMagalu: histórico guarda no máximo 20 eventos', () => {
  const muitos = Array.from({ length: 30 }, (_, i) => ({ description: 'Nota fiscal emitida', created_at: new Date(Date.UTC(2026, 11, 11, 0, i)).toISOString() }));
  const l = linhaDaMagalu([ent('d2')], { d2: muitos }, BASE, null, AGORA);
  assert.equal(JSON.parse(l.historico).length, 20);
});

test('linhaDaMagalu: pedido com duas entregas só está na agência quando as duas estão', () => {
  const l = linhaDaMagalu([ent('d4b'), ent('d4a')], { d4a: hist('d4a'), d4b: hist('d4b') }, { ...BASE, pedido_id: 'MGZ-1000000000000004' }, null, AGORA);
  assert.equal(l.situacao, 'aguardando');
  assert.equal(l.na_agencia_em, null);
  assert.equal(l.numero_mkt, 'LU-1000000000000004-1');
  const ambas = linhaDaMagalu([ent('d4a'), { ...ent('d4b'), status: 'shipped', shipped_at: '2026-12-11T16:00:00Z' }],
    { d4a: hist('d4a'), d4b: [{ description: 'Pedido Recebido em Loja', created_at: '2026-12-11T16:00:00Z' }] }, BASE, null, AGORA);
  assert.equal(ambas.na_agencia_em, '2026-12-11T16:00:00Z');
});

test('linhaDaMagalu: mantém o anterior (finalizado, previsão original, coleta) e finaliza entregue/cancelado', () => {
  const anterior = { previsao_original: '2026-12-16T02:59:59.000Z', finalizado: null, coletado_em: '2026-12-11T17:00:00Z', na_agencia_em: '2026-12-11T13:00:00Z', historico: '[]' };
  const l = linhaDaMagalu([ent('d1')], { d1: hist('d1') }, BASE, anterior, AGORA);
  assert.equal(l.previsao_original, '2026-12-16T02:59:59.000Z');
  // Horas: vale o cálculo novo; o anterior só quando o novo não tem (ex.: histórico sumiu).
  assert.equal(l.coletado_em, '2026-12-11T17:11:49Z');
  assert.equal(l.na_agencia_em, '2026-12-11T13:10:27Z');
  const sem = linhaDaMagalu([{ ...ent('d1'), shipped_at: null }], { d1: [] }, BASE, anterior, AGORA);
  assert.equal(sem.coletado_em, '2026-12-11T17:00:00Z');
  assert.equal(sem.na_agencia_em, '2026-12-11T13:00:00Z');
  const canc = linhaDaMagalu([ent('d5')], { d5: hist('d5') }, BASE, null, AGORA);
  assert.equal(canc.situacao, 'cancelado');
  assert.equal(canc.finalizado, AGORA);
  const antes = linhaDaMagalu([ent('d5')], { d5: hist('d5') }, BASE, { finalizado: '2026-12-10T00:00:00Z' }, AGORA);
  assert.equal(antes.finalizado, '2026-12-10T00:00:00Z');
});

test('linhaDaMagalu: lista parcial não fixa a hora da agência para sempre', () => {
  // 1ª rodada só viu a -1 (na agência); a seguinte vê as duas e a -2 ainda não chegou: sem hora da agência.
  const parcial = linhaDaMagalu([ent('d4a')], { d4a: hist('d4a') }, BASE, null, AGORA);
  assert.ok(parcial.na_agencia_em);
  const completa = linhaDaMagalu([ent('d4a'), ent('d4b')], { d4a: hist('d4a'), d4b: hist('d4b') }, BASE, parcial, AGORA);
  assert.equal(completa.na_agencia_em, null);
});

test('linhaDaMagalu: entrega cancelada não segura a agência das outras', () => {
  const d4a = ent('d4a');
  const canc = { ...ent('d4b'), status: 'cancelled' };
  const l = linhaDaMagalu([d4a, canc], { d4a: hist('d4a'), d4b: [] }, BASE, null, AGORA);
  assert.equal(l.na_agencia_em, estadoDaEntrega(d4a, hist('d4a')).na_agencia_em);
  assert.notEqual(l.situacao, 'cancelado');
  const todas = linhaDaMagalu([{ ...d4a, status: 'cancelled' }, canc], { d4a: hist('d4a'), d4b: [] }, BASE, null, AGORA);
  assert.equal(todas.situacao, 'cancelado');
});

test('texto de evento não leva nome nem documento ao histórico nem ao log', () => {
  const evs = [
    { description: 'Entregue para Maria da Silva (RG 12.345.678-9)', created_at: '2026-12-12T15:00:00Z' },
    { description: 'Recebido por João Souza CPF 12345678900', created_at: '2026-12-12T14:00:00Z' },
    { description: 'Ocorrência 9876543 com o destinatário', created_at: '2026-12-12T13:00:00Z' },
    { description: 'Pedido na loja pronto para coleta do transportador', created_at: '2026-12-11T13:00:00Z' },
  ];
  const l = linhaDaMagalu([ent('d1')], { d1: evs }, BASE, null, AGORA);
  const textos = JSON.parse(l.historico).map((h) => h.mensagem);
  const tudo = textos.join(' | ') + ' | ' + l.ultimo_evento + ' | ' + estadoDaEntrega(ent('d1'), evs).semRegra.join(' | ');
  for (const proibido of ['Maria', 'Silva', 'João', 'Souza', '12.345', '12345678900', '9876543']) assert.ok(!tudo.includes(proibido), proibido);
  assert.equal(textos[0], 'Entregue para …');
  assert.ok(textos.includes('Pedido na loja pronto para coleta do transportador'));
  assert.equal(JSON.parse(l.historico)[0].estado, 'entregue');
});

test('linhaDaMagalu: link e código também no formato da listagem (shipping.tracking.url)', () => {
  const e = ent('d1');
  delete e.tracking_url;
  e.shipping.tracking = { url: 'https://rastreio.magalog.com.br/?code_id=MLG261220ABC' };
  const l = linhaDaMagalu([e], { d1: hist('d1') }, BASE, null, AGORA);
  assert.equal(l.link, 'https://rastreio.magalog.com.br/?code_id=MLG261220ABC');
  assert.equal(l.codigo, 'MLG261220ABC');
});

test('linhaDaMagalu: código de várias entregas sem repetir; sem link, null; link não http(s) ignorado', () => {
  const a = ent('d1'); a.code = 'LU-1-1'; a.tracking_url = 'https://rastreio.magalog.com.br/?code_id=MLGA';
  const b = ent('d1'); b.id = 'd1b'; b.code = 'LU-1-2'; delete b.tracking_url; b.shipping.tracking_url = 'https://rastreio.magalog.com.br/?code_id=MLGB';
  const c = ent('d1'); c.id = 'd1c'; c.code = 'LU-1-3'; c.tracking_url = 'https://rastreio.magalog.com.br/?code_id=MLGA';
  const l = linhaDaMagalu([a, b, c], { d1: hist('d1') }, BASE, null, AGORA);
  assert.equal(l.codigo, 'MLGA, MLGB');
  assert.equal(l.link, 'https://rastreio.magalog.com.br/?code_id=MLGA');
  const sem = ent('d1'); delete sem.tracking_url;
  const ls = linhaDaMagalu([sem], { d1: hist('d1') }, BASE, null, AGORA);
  assert.equal(ls.link, null); assert.equal(ls.codigo, null);
  const ruim = ent('d1'); ruim.tracking_url = 'javascript:alert(1)';
  assert.equal(linhaDaMagalu([ruim], { d1: hist('d1') }, BASE, null, AGORA).link, null);
});
