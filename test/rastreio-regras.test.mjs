import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  SITUACOES, situacaoDe, envioDoPedido, semRecebedor, linhaDoEnvio, COLUNAS, atrasado, entregueComAtraso, escolherConsultas, linhaCompleta,
} from '../coletores/rastreio-regras.mjs';

const FIXTURE = JSON.parse(readFileSync(new URL('./fixtures/intelipost-pedido.json', import.meta.url), 'utf8'));
const AGORA = Date.parse('2026-05-26T15:00:00.000Z');
const AGORA_ISO = new Date(AGORA).toISOString();
const HORA = 3_600_000;
const DIA = 24 * HORA;
const BASE = { pedido_id: '1600000000001-01', numero_mkt: null, canal: 'Site', nf: '000400001', nf_emissao: '2026-05-21T03:00:00.000Z' };
const copia = () => structuredClone(FIXTURE.content);

test('situacaoDe mapeia os macro estados', () => {
  assert.equal(situacaoDe('NEW'), 'aguardando');
  assert.equal(situacaoDe('CREATED_AT_LOGISTIC_PROVIDER'), 'aguardando');
  assert.equal(situacaoDe('LABEL_CREATED'), 'aguardando');
  assert.equal(situacaoDe('READY_FOR_SHIPPING'), 'aguardando');
  assert.equal(situacaoDe('WAITING_FOR_DROP_OFF'), 'aguardando');
  assert.equal(situacaoDe('SHIPPED'), 'transito');
  assert.equal(situacaoDe('IN_TRANSIT'), 'transito');
  assert.equal(situacaoDe('TO_BE_DELIVERED'), 'saiu');
  assert.equal(situacaoDe('CLARIFY_DELIVERY_FAIL'), 'problema');
  assert.equal(situacaoDe('DELIVERY_FAILED'), 'problema');
  assert.equal(situacaoDe('CLARIFY_ADDRESS'), 'problema');
  assert.equal(situacaoDe('CLARIFY_LABEL_FAIL'), 'problema');
  assert.equal(situacaoDe('DELIVERED'), 'entregue');
  assert.equal(situacaoDe('CANCELLED'), 'cancelado');
  assert.equal(situacaoDe('XYZ'), 'transito');
  assert.equal(SITUACOES.fora, 'Não está na Intelipost');
  assert.equal(SITUACOES.pendente, 'Ainda não consultado');
});

test('linhaDoEnvio não leva dado pessoal', () => {
  const l = linhaDoEnvio(copia(), BASE, AGORA_ISO);
  const tudo = JSON.stringify(l);
  for (const s of ['Fulana', 'Teste', '00011122233', '99 9999-9999', 'RUA FALSA', 'fulana@exemplo.com', 'CIDADE FALSA']) {
    assert.ok(!tudo.includes(s), `vazou ${s}`);
  }
  assert.equal(l.pedido_id, '1600000000001-01');
  assert.equal(l.transportadora, 'Azul Cargo');
  assert.equal(l.metodo, 'Azul Cargo Standard');
  assert.equal(l.estado, 'DELIVERED');
  assert.equal(l.estado_rotulo, 'Entregue');
  assert.equal(l.situacao, 'entregue');
  assert.equal(l.entregue_em, '2026-05-25T12:05:23.000-03:00');
  assert.equal(l.previsao_original, '2026-05-21T23:59:00.000-03:00');
  assert.equal(l.ultimo_evento, 'Caxias do Sul - Entrega Realizada Normalmente');
  assert.equal(l.ultimo_evento_em, '2026-05-25T12:05:23.000-03:00');
  assert.match(l.link, /^https:\/\/status\.ondeestameupedido\.com\//);
  assert.match(l.comprovante, /^https:\/\/s3-storage\.intelipost\.com\.br\//);
  const hist = JSON.parse(l.historico);
  assert.equal(hist.length, 10);
  assert.deepEqual(Object.keys(hist[0]).sort(), ['em', 'estado', 'mensagem']);
  assert.equal(hist[0].em, '2026-05-25T12:05:23.000-03:00');
  assert.ok(hist.every((h) => typeof h.mensagem === 'string' && h.mensagem.length > 0), 'evento sem mensagem usa a descrição/estado');
  assert.equal(l.encontrado, 1);
  assert.equal(l.consultado, AGORA_ISO);
  assert.equal(l.finalizado, AGORA_ISO);
  assert.equal(l.atualizado, AGORA_ISO);
});

test('volume menos avançado manda na situação', () => {
  const c = copia();
  const v2 = structuredClone(c.shipment_order_volume_array[0]);
  v2.shipment_order_volume_state = 'IN_TRANSIT';
  v2.shipment_order_volume_state_localized = 'Em trânsito';
  v2.delivered = false;
  v2.delivered_date_iso = null;
  c.shipment_order_volume_array.push(v2);
  c.shipment_order_volume_state = 'IN_TRANSIT';
  const l = linhaDoEnvio(c, BASE, AGORA_ISO);
  assert.equal(l.situacao, 'transito');
  assert.equal(l.estado, 'IN_TRANSIT');
  assert.equal(l.finalizado, null);
  assert.equal(l.entregue_em, null);
});

test('atrasado: previsão atual, senão original; entregue nunca conta', () => {
  const base = { situacao: 'transito', previsao: null, previsao_original: null, entregue_em: null };
  assert.equal(atrasado({ ...base, previsao: new Date(AGORA - HORA).toISOString() }, AGORA), true);
  assert.equal(atrasado({ ...base, previsao: new Date(AGORA + HORA).toISOString(), previsao_original: new Date(AGORA - DIA).toISOString() }, AGORA), false);
  assert.equal(atrasado({ ...base, previsao_original: new Date(AGORA - HORA).toISOString() }, AGORA), true);
  assert.equal(atrasado(base, AGORA), false);
  const entregue = { situacao: 'entregue', previsao: null, previsao_original: '2026-05-21T23:59:00.000-03:00', entregue_em: '2026-05-25T12:05:23.000-03:00' };
  assert.equal(atrasado(entregue, AGORA), false);
  assert.equal(entregueComAtraso(entregue), true);
  assert.equal(entregueComAtraso({ ...entregue, entregue_em: '2026-05-21T10:00:00.000-03:00' }), false);
  assert.equal(entregueComAtraso({ ...entregue, previsao_original: null }), false);
  assert.equal(atrasado({ ...base, situacao: 'cancelado', previsao: new Date(AGORA - HORA).toISOString() }, AGORA), false);
});

test('escolherConsultas: novos primeiro, depois não finalizados mais antigos; respeita teto, 45 dias e não encontrado (2 h, 2 dias)', () => {
  const nf = (dias) => new Date(AGORA - dias * DIA).toISOString();
  const consultado = (horas) => new Date(AGORA - horas * HORA).toISOString();
  const linhas = [
    { pedido_id: 'velho', encontrado: 1, finalizado: null, nf_emissao: nf(3), consultado: consultado(5) },
    { pedido_id: 'recente', encontrado: 1, finalizado: null, nf_emissao: nf(3), consultado: consultado(1) },
    { pedido_id: 'final', encontrado: 1, finalizado: consultado(10), nf_emissao: nf(3), consultado: consultado(10) },
    { pedido_id: 'antigo46', encontrado: 1, finalizado: null, nf_emissao: nf(46), consultado: consultado(9) },
    { pedido_id: 'antigo44', encontrado: 1, finalizado: null, nf_emissao: nf(44), consultado: consultado(2) },
    { pedido_id: 'fora-1h', encontrado: 0, finalizado: null, nf_emissao: nf(1), consultado: consultado(1) },
    { pedido_id: 'fora-3h', encontrado: 0, finalizado: null, nf_emissao: nf(1), consultado: consultado(3) },
    { pedido_id: 'fora-3d', encontrado: 0, finalizado: null, nf_emissao: nf(3), consultado: consultado(30) },
  ];
  assert.deepEqual(escolherConsultas(linhas, ['n1', 'n2'], AGORA, 100), ['n1', 'n2', 'velho', 'fora-3h', 'antigo44', 'recente']);
  assert.deepEqual(escolherConsultas(linhas, ['n1', 'n2'], AGORA, 3), ['n1', 'n2', 'velho']);
});

test('envioDoPedido só aceita envio do próprio pedido (orderId ou número do marketplace)', () => {
  const a = { order_number: 'A-01' };
  const b = { order_number: '251003823', sales_order_number: '251003823' };
  assert.equal(envioDoPedido([a], ['Z-01']), null, 'NF de outro pedido não serve');
  assert.equal(envioDoPedido([a, b], ['Z-01', '251003823']), b);
  const z = { order_number: 'Z-01' };
  assert.equal(envioDoPedido(z, ['Z-01']), z);
  assert.equal(semRecebedor('Niteroi - Carga coletada'), 'Niteroi - Carga coletada', 'carga não é RG');
  assert.equal(envioDoPedido({ order_number: 'X' }, ['Z-01']), null);
  assert.equal(envioDoPedido({ order_number: 'X', sales_order_number: '00-Z-01' }, ['Z-01']), null);
});

test('linhaDoEnvio corta nome/documento de quem recebeu e só aceita links https', () => {
  const c = copia();
  const h = c.shipment_order_volume_array[0].shipment_order_volume_state_history_array[0];
  h.provider_message = 'Entrega realizada - Recebido por JOAO DA SILVA RG 1234567';
  c.tracking_url = 'javascript:alert(1)';
  h.attachments[0].url = 'http://inseguro.exemplo/x.png';
  const l = linhaDoEnvio(c, BASE, AGORA_ISO);
  assert.ok(!JSON.stringify(l).includes('JOAO'));
  assert.ok(!JSON.stringify(l).includes('1234567'));
  assert.equal(l.ultimo_evento, 'Entrega realizada - [recebedor omitido]');
  assert.equal(l.link, null);
  assert.equal(l.comprovante, null);
});

test('volume com problema na entrega manda na situação mesmo com outro em trânsito', () => {
  const c = copia();
  const v1 = c.shipment_order_volume_array[0];
  v1.shipment_order_volume_state = 'IN_TRANSIT';
  const v2 = structuredClone(v1);
  v2.shipment_order_volume_state = 'DELIVERY_FAILED';
  c.shipment_order_volume_array.push(v2);
  assert.equal(linhaDoEnvio(c, BASE, AGORA_ISO).situacao, 'problema');
});

test('atrasado usa a original quando a atual vem vazia', () => {
  assert.equal(atrasado({ situacao: 'transito', previsao: '', previsao_original: new Date(AGORA - HORA).toISOString() }, AGORA), true);
});

test('coletado_em: todos os volumes coletados, vale a maior data; algum sem coleta dá null', () => {
  const c = copia();
  const v1 = c.shipment_order_volume_array[0];
  const v2 = structuredClone(v1);
  c.shipment_order_volume_array.push(v2);
  v1.shipment_order_volume_state = 'IN_TRANSIT';
  v1.shipped_date_iso = '2026-12-08T10:00:00.000-03:00';
  v2.shipment_order_volume_state = 'IN_TRANSIT';
  v2.shipped_date_iso = null;
  v2.shipment_order_volume_state_history_array = [
    { shipment_order_volume_state: 'NEW', event_date_iso: '2026-12-08T08:00:00.000-03:00' },
    { shipment_order_volume_state: 'IN_TRANSIT', event_date_iso: '2026-12-08T11:30:00.000-03:00' },
  ];
  assert.equal(linhaDoEnvio(c, BASE, AGORA_ISO).coletado_em, '2026-12-08T14:30:00.000Z');
  v2.shipment_order_volume_state = 'READY_FOR_SHIPPING';
  v2.shipment_order_volume_state_history_array = [{ shipment_order_volume_state: 'NEW', event_date_iso: '2026-12-08T08:00:00.000-03:00' }];
  assert.equal(linhaDoEnvio(c, BASE, AGORA_ISO).coletado_em, null);
  assert.ok(COLUNAS.includes('coletado_em'));
});

test('linhaCompleta: fonte padrão intelipost, preserva a informada', () => {
  assert.equal(linhaCompleta({ pedido_id: 'x' }).fonte, 'intelipost');
  assert.equal(linhaCompleta({ pedido_id: 'x', fonte: 'raia' }).fonte, 'raia');
});
