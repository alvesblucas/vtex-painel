import { test } from 'node:test';
import assert from 'node:assert/strict';
import { grupoTransportadora, linhaConciliacao, mascarar, numeroDoPedido, valoresDaRaia } from '../coletores/conciliacao-regras.mjs';

const cfg = { fusoHoras: -3, rastreio: { raia: { prefixo: 'RRR' } }, transportadoras: [['Azul', '^azul'], ['Total', '^total']] };
const saida = (n, courier, em, valor = 5000) => ({ type: 'Output', invoiceNumber: n, courier, issuanceDate: em, invoiceValue: valor });
const ped = (over = {}, packages = []) => ({ orderId: 'AAA-123456789-01', value: 5000, invoicedDate: '2026-12-05T10:00:00Z', packageAttachment: { packages }, ...over });

test('numeroDoPedido tira prefixo, -01 e _DBA e preserva o número da Amazon', () => {
  assert.equal(numeroDoPedido('AAA-1680285762305-01'), '1680285762305');
  assert.equal(numeroDoPedido('1680285762305-01'), '1680285762305');
  assert.equal(numeroDoPedido('ZZZ-701-0110255-7240225_DBA'), '701-0110255-7240225');
  assert.equal(numeroDoPedido('701-0110255-7240225'), '701-0110255-7240225');
  assert.equal(numeroDoPedido(' rrr-261201020213 '), '261201020213');
});

test('mascarar tira CPF, CNPJ, telefone e e-mail; código de atendimento fica', () => {
  assert.equal(mascarar('Solicitado cancelamento - CLI2026000194'), 'Solicitado cancelamento - CLI2026000194');
  for (const s of ['123.456.789-09', '12345678909', '12.345.678/0001-95', '(21) 99999-8888', '21999998888', 'a.b@exemplo.com', 'tel 21999998888'.slice(4), '123 456 789 00', '(11) 9 9999-9999', '99999-9999', '11.99999.8888', '+55 21 99999-8888']) {
    assert.equal(mascarar(`cancelou ${s} hoje`), 'cancelou *** hoje', s);
  }
  assert.equal(mascarar('CPF12345678900 e CNPJ.12345678000199'), 'CPF*** e CNPJ.***');
  for (const s of ['22361 - SEM RETORNO', '409924 - CLI2026000194 - voltou 12/12/2026', 'NF 409924 em 12/12']) assert.equal(mascarar(s), s);
  assert.equal(mascarar('x'.repeat(500)).length, 200);
});

test('grupo: regra da config, nome sem regra como veio, e entrega do canal separada', () => {
  assert.equal(grupoTransportadora({ orderId: 'AAA-1' }, 'AZUL EX 1', 'Loja A', cfg), 'Azul');
  assert.equal(grupoTransportadora({ orderId: 'AAA-1' }, 'Nova Transp', 'Loja A', cfg), 'Nova Transp');
  assert.equal(grupoTransportadora({ orderId: 'AAA-1' }, 'vtex:fob_1', 'Loja A', cfg), 'Entrega pelo canal · Loja A');
  assert.equal(grupoTransportadora({ orderId: 'RRR-1' }, 'Total Express', 'Raia', cfg), 'Entrega pelo canal · Raia');
  assert.equal(grupoTransportadora({ orderId: 'AAA-7_DBA' }, 'AZUL', 'Canal Z', cfg), 'Entrega pelo canal · Canal Z');
  assert.equal(grupoTransportadora({ orderId: 'AAA-7' }, 'CANAL Z ENTREGA', 'Canal Z', cfg), 'Entrega pelo canal · Canal Z');
  assert.equal(grupoTransportadora({ orderId: '1-01' }, null, 'Site', cfg), null);
});

test('linha: duas notas, data da primeira no fuso local, duas transportadoras', () => {
  const l = linhaConciliacao(ped({}, [saida('2', 'Total 02', '2027-01-02T10:00:00Z'), saida('1', 'AZUL EX', '2027-01-01T02:00:00Z')]), 'Loja A', cfg, 'agora');
  assert.equal(l.nf, '2, 1');
  assert.equal(l.nf_em, '2026-12-31');
  assert.equal(l.grupo, 'Total');
  assert.equal(l.varias_transportadoras, 1);
  assert.equal(l.devolucao, null);
  assert.equal(linhaConciliacao(ped({}, [saida('1', 'Total 01', '2026-12-05T12:00:00Z'), saida('2', 'Total 02', '2026-12-05T12:00:00Z')]), 'Loja A', cfg, 'x').varias_transportadoras, 0);
});

test('linha: sem nota não tem data; devolução total, parcial, sem valor e motivos juntos', () => {
  const s = linhaConciliacao(ped(), 'Loja A', cfg, 'agora');
  assert.deepEqual([s.nf, s.nf_em, s.devolucao, s.motivo_devolucao], [null, null, null, null]);
  const com = (...ent) => linhaConciliacao(ped({}, [saida('1', 'AZUL', '2026-12-05T12:00:00Z'), ...ent.map(([n, v]) => ({ type: 'Input', invoiceNumber: n, invoiceValue: v }))]), 'Loja A', cfg, 'x');
  const t = com(['cancelou', 3000], ['cancelou', 1000], ['resto', 1000]);
  assert.deepEqual([t.devolucao, t.valor_devolvido, t.motivo_devolucao, t.nf], ['total', 5000, 'cancelou · resto', '1']);
  assert.equal(com(['x', 100]).devolucao, 'parcial');
  assert.deepEqual([com(['sem valor', 0]).devolucao, com(['sem valor', 0]).motivo_devolucao], ['sem_valor', 'sem valor']);
});

const raia = (over = {}) => ({
  payments: { gross_amount: '51.10', net_amount: 20.86 }, shipping: { seller_shipping_cost: 23.6 },
  items: [{ product_fee: 1.57, freight_service_fee: 3.07 }, { product_fee: 2, freight_service_fee: 3.07 }], ...over,
});
test('valoresDaRaia: taxa do frete repetida por item entra uma vez só', () => {
  assert.deepEqual(valoresDaRaia(raia()), { bruto: 5110, comissao: 357, taxa_frete: 307, frete_canal: 2360, liquido: 2086, diverge: 0 });
});
test('valoresDaRaia: divergência marcada, líquido negativo aceito, sem valores devolve null', () => {
  assert.equal(valoresDaRaia(raia({ payments: { gross_amount: 51.1, net_amount: 51.1 } })).diverge, 1);
  const n = valoresDaRaia(raia({ payments: { gross_amount: 27, net_amount: -3.24 }, items: [{ product_fee: 3.57, freight_service_fee: 3.07 }] }));
  assert.deepEqual([n.liquido, n.diverge], [-324, 0]);
  assert.equal(valoresDaRaia({}), null);
});

test('nota sem zeros à esquerda, para casar com a lista colada', () => {
  assert.equal(linhaConciliacao(ped({}, [saida('000123', 'AZUL', '2026-12-05T12:00:00Z'), saida('0045', 'AZUL', '2026-12-05T12:00:00Z')]), 'Loja A', cfg, 'x').nf, '123, 45');
});
