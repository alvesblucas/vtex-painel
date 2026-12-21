import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { situacaoDoPacote, estadoDoPedido, linhaDaAmazon, ROTULOS } from '../coletores/amazon-regras.mjs';
import { COLUNAS } from '../coletores/rastreio-regras.mjs';

const AGORA = '2026-12-10T15:00:00.000Z';
const BASE = { pedido_id: 'MZN-701-0000000-0000001_DBA', canal: 'Amazon', faturado: '2026-12-10T10:51:15.636Z' };
const PEDIDOS = JSON.parse(readFileSync(new URL('./fixtures/amazon-pedidos.json', import.meta.url), 'utf8')).orders;
const ped = (n) => structuredClone(PEDIDOS[n - 1]);
const pac = (detailedStatus, status = 'IN_TRANSIT') => ({ packageStatus: { status, detailedStatus } });

test('situacaoDoPacote mapeia cada detailedStatus', () => {
  const grupos = {
    aguardando: ['PENDING_SCHEDULE', 'PENDING_PICK_UP', 'PENDING_DROP_OFF', 'PENDING_CARRIER_SCAN', 'LABEL_CANCELLED'],
    transito: ['PICKED_UP', 'DROPPED_OFF', 'AT_ORIGIN_FC', 'AT_DESTINATION_FC'],
    saiu: ['OUT_FOR_DELIVERY'],
    entregue: ['DELIVERED'],
    problema: ['REJECTED_BY_BUYER', 'UNDELIVERABLE', 'RETURNING_TO_SELLER', 'RETURNED_TO_SELLER', 'LOST', 'DAMAGED'],
  };
  for (const [sit, lista] of Object.entries(grupos)) for (const d of lista) assert.equal(situacaoDoPacote(pac(d)), sit, d);
});

test('detailedStatus desconhecido cai no status', () => {
  assert.equal(situacaoDoPacote(pac('XYZ', 'IN_TRANSIT')), 'transito');
  assert.equal(situacaoDoPacote(pac(undefined, 'PENDING')), 'aguardando');
  assert.equal(situacaoDoPacote(pac('XYZ', 'SHIPPED')), 'transito');
  assert.equal(situacaoDoPacote(pac('XYZ', 'DELIVERED')), 'entregue');
  assert.equal(situacaoDoPacote(pac('XYZ', 'CANCELLED')), 'cancelado');
  assert.equal(situacaoDoPacote(pac('XYZ', 'UNDELIVERABLE')), 'problema');
  assert.equal(situacaoDoPacote({}), 'aguardando');
});

test('estadoDoPedido: cancelado, sem pacote e vários pacotes', () => {
  assert.deepEqual(estadoDoPedido(ped(5)), { estado: 'CANCELLED', situacao: 'cancelado', pacote: null });
  const sem = ped(1); delete sem.packages;
  const e = estadoDoPedido(sem);
  assert.equal(e.estado, 'SEM_PACOTE'); assert.equal(e.situacao, 'aguardando');
  const dois = ped(1); dois.packages = [pac('DELIVERED', 'DELIVERED'), pac('LOST', 'UNDELIVERABLE')];
  assert.equal(estadoDoPedido(dois).situacao, 'problema'); assert.equal(estadoDoPedido(dois).estado, 'LOST');
  const meio = ped(1); meio.packages = [pac('PICKED_UP'), pac('PENDING_PICK_UP', 'PENDING')];
  assert.equal(estadoDoPedido(meio).situacao, 'aguardando');
});

test('linhaDaAmazon do aguardando', () => {
  const l = linhaDaAmazon(ped(1), BASE, null, AGORA);
  assert.equal(l.fonte, 'amazon'); assert.equal(l.numero_mkt, '701-0000000-0000001'); assert.equal(l.canal, 'Amazon');
  assert.equal(l.nf, null); assert.equal(l.nf_emissao, BASE.faturado); assert.equal(l.transportadora, 'Amazon');
  assert.equal(l.metodo, 'Std EZ National · TBR000000001');
  assert.equal(l.estado, 'PENDING_PICK_UP'); assert.equal(l.estado_rotulo, 'Aguardando coleta'); assert.equal(l.situacao, 'aguardando');
  assert.equal(l.coletado_em, null); assert.equal(l.previsao, '2026-12-19T02:59:59Z'); assert.equal(l.previsao_original, '2026-12-19T02:59:59Z');
  assert.equal(l.link, 'https://sellercentral.amazon.com.br/orders-v3/order/701-0000000-0000001'); assert.equal(l.codigo, 'TBR000000001');
  assert.equal(l.finalizado, null); assert.equal(l.encontrado, 1); assert.equal(l.consultado, AGORA);
  assert.deepEqual(JSON.parse(l.historico), [{ em: '2026-12-10T10:56:12.821Z', estado: 'PENDING_PICK_UP', mensagem: 'Aguardando coleta' }]);
});

test('coletado_em = lastUpdatedTime quando acabou de ser coletado', () => {
  const l = linhaDaAmazon(ped(2), BASE, null, AGORA);
  assert.equal(l.coletado_em, '2026-12-09T18:18:00.265Z'); assert.equal(l.situacao, 'transito');
});

test('coletado_em = agora quando já passou da coleta', () => {
  const l = linhaDaAmazon(ped(3), BASE, null, AGORA);
  assert.equal(l.coletado_em, AGORA); assert.equal(l.situacao, 'saiu');
});

test('problema visto pela primeira vez conta como coletado', () => {
  const l = linhaDaAmazon(ped(6), BASE, null, AGORA);
  assert.equal(l.coletado_em, AGORA); assert.equal(l.situacao, 'problema'); assert.equal(l.estado_rotulo, 'Extraviado');
});

test('lastUpdatedTime no futuro não é usado', () => {
  const o = ped(2); o.lastUpdatedTime = '2026-12-10T16:00:00.000Z';
  assert.equal(linhaDaAmazon(o, BASE, null, AGORA).coletado_em, AGORA);
});

test('entregue', () => {
  const l = linhaDaAmazon(ped(4), BASE, null, AGORA);
  assert.equal(l.entregue_em, '2026-12-10T13:30:00.000Z'); assert.equal(l.finalizado, AGORA); assert.equal(l.coletado_em, AGORA);
  assert.equal(l.situacao, 'entregue');
});

test('cancelado', () => {
  const l = linhaDaAmazon(ped(5), BASE, null, AGORA);
  assert.equal(l.situacao, 'cancelado'); assert.equal(l.coletado_em, null); assert.equal(l.finalizado, AGORA); assert.equal(l.metodo, null);
  assert.equal(l.estado_rotulo, ROTULOS.CANCELLED);
});

test('mantém o anterior', () => {
  const item = { em: 'E0', estado: 'PICKED_UP', mensagem: 'Coletado' };
  const anterior = { coletado_em: 'X', entregue_em: null, previsao_original: 'P0', finalizado: null, estado: 'PICKED_UP', ultimo_evento_em: 'E0', historico: JSON.stringify([item]) };
  const l = linhaDaAmazon(ped(2), BASE, anterior, AGORA);
  assert.equal(l.coletado_em, 'X'); assert.equal(l.previsao_original, 'P0'); assert.equal(l.ultimo_evento_em, 'E0');
  assert.deepEqual(JSON.parse(l.historico), [item]);
});

test('acumula histórico na mudança', () => {
  const item = { em: 'E0', estado: 'PICKED_UP', mensagem: 'Coletado' };
  const anterior = { coletado_em: 'X', estado: 'PICKED_UP', ultimo_evento_em: 'E0', historico: JSON.stringify([item]) };
  const l = linhaDaAmazon(ped(3), BASE, anterior, AGORA);
  const h = JSON.parse(l.historico);
  assert.equal(h.length, 2);
  assert.deepEqual(h[0], { em: '2026-12-10T12:00:00.000Z', estado: 'OUT_FOR_DELIVERY', mensagem: 'Saiu para entrega' });
  assert.equal(l.ultimo_evento_em, '2026-12-10T12:00:00.000Z');
});

test('histórico fica com 20 itens', () => {
  const itens = Array.from({ length: 20 }, (_, i) => ({ em: `E${i}`, estado: 'AT_ORIGIN_FC', mensagem: 'x' }));
  const l = linhaDaAmazon(ped(3), BASE, { estado: 'AT_ORIGIN_FC', historico: JSON.stringify(itens) }, AGORA);
  const h = JSON.parse(l.historico);
  assert.equal(h.length, 20); assert.equal(h[0].estado, 'OUT_FOR_DELIVERY'); assert.equal(h.at(-1).em, 'E18');
});

test('transportadora diferente de AMZBR aparece como veio', () => {
  const o = ped(2); o.packages[0].carrier = 'CORREIOS';
  assert.equal(linhaDaAmazon(o, BASE, null, AGORA).transportadora, 'CORREIOS');
});

test('linha não tem campo de dado pessoal', () => {
  assert.deepEqual(Object.keys(linhaDaAmazon(ped(1), BASE, null, AGORA)).sort(), [...COLUNAS].sort());
});

test('mudança descoberta pela conferência não fica antes da consulta anterior', () => {
  const o = ped(1); o.packages[0].packageStatus = { status: 'IN_TRANSIT', detailedStatus: 'PICKED_UP' }; // lastUpdatedTime 10:56
  const anterior = { estado: 'PENDING_PICK_UP', consultado: '2026-12-10T14:00:00.000Z', historico: '[]' };
  const l = linhaDaAmazon(o, BASE, anterior, AGORA);
  assert.equal(l.coletado_em, '2026-12-10T14:00:00.000Z');
  assert.equal(l.ultimo_evento_em, '2026-12-10T14:00:00.000Z');
});

test('pedido sem DBA (Total Express): SHIPPED usa a hora da confirmação do envio', () => {
  const o = ped(1);
  o.packages = [{ carrier: 'Total Express', shippingService: 'Total Expresso', packageStatus: { status: 'SHIPPED' } }];
  o.lastUpdatedTime = '2026-12-09T14:40:07.167Z';
  const l = linhaDaAmazon(o, { ...BASE, pedido_id: 'MZN-701-0052837-1344225' }, null, AGORA);
  assert.equal(l.situacao, 'transito');
  assert.equal(l.coletado_em, '2026-12-09T14:40:07.167Z');
  assert.equal(l.transportadora, 'Total Express');
  assert.equal(l.pedido_id, 'MZN-701-0052837-1344225');
});

test('codigo: trackingNumber distintos de todos os pacotes; sem pacote, null; link da Seller Central sempre', () => {
  const dois = ped(1);
  dois.packages = [{ ...dois.packages[0], trackingNumber: 'TBR1' }, { ...dois.packages[0], trackingNumber: 'TBR2' }, { ...dois.packages[0], trackingNumber: 'TBR1' }];
  assert.equal(linhaDaAmazon(dois, BASE, null, AGORA).codigo, 'TBR1, TBR2');
  const sem = ped(1); delete sem.packages;
  const l = linhaDaAmazon(sem, BASE, null, AGORA);
  assert.equal(l.codigo, null);
  assert.equal(l.link, 'https://sellercentral.amazon.com.br/orders-v3/order/701-0000000-0000001');
  const semId = ped(1); delete semId.orderId;
  assert.equal(linhaDaAmazon(semId, BASE, null, AGORA).link, null);
});

test('COLUNAS do rastreio inclui codigo', () => {
  assert.ok(COLUNAS.includes('codigo'));
});
