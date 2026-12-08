// Testes das regras dos pedidos do site (portados de bisturi-automacoes/scripts/pedidos-regras.test.mjs).
import test from 'node:test'
import assert from 'node:assert/strict'

import { horasUteis, assinaturaItens, duplicados, travado, tipoFrete, semRastreio, chaveCaso } from '../coletores/travados-regras.mjs'

// Horário de Brasília (UTC-3) para milissegundos.
const brt = (s) => Date.parse(`${s}:00-03:00`)
const h = (a, b, feriados) => horasUteis(brt(a), brt(b), feriados)

test('horasUteis: dentro do mesmo dia útil', () => {
  assert.equal(h('2026-10-29T09:00', '2026-10-29T12:30'), 3.5) // quinta
})

test('horasUteis: fora do expediente não conta', () => {
  assert.equal(h('2026-10-29T18:30', '2026-10-30T07:59'), 0)
  assert.equal(h('2026-10-29T17:00', '2026-10-30T10:00'), 3) // 1h na quinta + 2h na sexta
})

test('horasUteis: sábado só 9h às 13h, domingo nada', () => {
  assert.equal(h('2026-10-31T08:00', '2026-10-31T14:00'), 4) // sábado
  assert.equal(h('2026-11-01T08:00', '2026-11-01T18:00'), 0) // domingo
  assert.equal(h('2026-10-30T17:00', '2026-11-02T09:00'), 1 + 4 + 1) // sex 17h → seg 9h
})

test('horasUteis: feriado não conta', () => {
  assert.equal(h('2026-11-02T08:00', '2026-11-02T18:00', new Set(['2026-11-02'])), 0)
  assert.equal(h('2026-11-02T08:00', '2026-11-02T18:00'), 10)
})

test('horasUteis: fim antes do início dá 0', () => {
  assert.equal(h('2026-10-29T12:00', '2026-10-29T09:00'), 0)
})

const pedido = (id, cliente, quando, itens, status = 'invoiced') => ({
  orderId: id,
  status,
  creationDate: new Date(brt(quando)).toISOString(),
  clientProfileData: { email: `${cliente}@x.com`, document: cliente === 'ana' ? '12345678901' : '' },
  items: itens.map(([id, quantity]) => ({ id, quantity })),
})

test('assinaturaItens: ordem dos itens não importa, quantidade importa', () => {
  assert.equal(assinaturaItens(pedido('1', 'a', '2026-10-29T09:00', [['2', 1], ['1', 3]])), '1x3,2x1')
  assert.notEqual(
    assinaturaItens(pedido('1', 'a', '2026-10-29T09:00', [['1', 1]])),
    assinaturaItens(pedido('2', 'a', '2026-10-29T09:00', [['1', 2]]))
  )
})

test('duplicados: mesmo cliente, mesmos itens, menos de 24h, nenhum cancelado', () => {
  const lista = [
    pedido('A-01', 'ana', '2026-10-28T10:00', [['1', 2]]),
    pedido('A-02', 'ana', '2026-10-29T09:59', [['1', 2]]), // 23h59 depois: duplicado
    pedido('A-03', 'ana', '2026-10-30T11:00', [['1', 2]]), // 25h depois do A-02: não
    pedido('B-01', 'bia', '2026-10-29T10:00', [['1', 2]]), // outra cliente
    pedido('C-01', 'caio', '2026-10-29T10:00', [['5', 1]]),
    pedido('C-02', 'caio', '2026-10-29T10:05', [['5', 1]], 'canceled'), // cancelado: não
    pedido('D-01', 'duda', '2026-10-29T10:00', [['5', 1]]),
    pedido('D-02', 'duda', '2026-10-29T10:05', [['5', 1], ['6', 1]]), // itens diferentes: não
  ]
  assert.deepEqual(duplicados(lista), [['A-01', 'A-02']])
})

test('duplicados: três iguais viram um grupo só', () => {
  const lista = ['10:00', '10:01', '10:02'].map((t, i) => pedido(`E-0${i}`, 'eva', `2026-10-29T${t}`, [['1', 1]]))
  assert.deepEqual(duplicados(lista), [['E-00', 'E-01', 'E-02']])
})

const aberto = (status, ultima, extra = {}) => ({ orderId: 'P-01', status, lastChange: new Date(brt(ultima)).toISOString(), ...extra })
const agora = brt('2026-10-29T15:00') // quinta

test('travado: 1h útil nas etapas de integração', () => {
  assert.deepEqual(travado(aberto('ready-for-handling', '2026-10-29T13:30'), agora), { orderId: 'P-01', etapa: 'ready-for-handling', horas: 1.5 })
  assert.equal(travado(aberto('payment-approved', '2026-10-29T14:00'), agora), null) // exatamente 1h: ainda não
  assert.equal(travado(aberto('payment-approved', '2026-10-29T13:55'), agora).horas, 1.08)
})

test('travado: 6h úteis em manuseio', () => {
  assert.equal(travado(aberto('handling', '2026-10-29T09:30'), agora), null) // 5,5h
  assert.equal(travado(aberto('handling', '2026-10-29T08:30'), agora).horas, 6.5)
})

const frete = (sla, canal = 'delivery') => ({ shippingData: { logisticsInfo: [{ selectedSla: sla, selectedDeliveryChannel: canal }] } })

test('tipoFrete: própria, Azul e transportadora', () => {
  assert.equal(tipoFrete(frete('Bisturi Express NIT')), 'propria')
  assert.equal(tipoFrete(frete('Retirada em Loja Física (2)', 'pickup-in-point')), 'propria')
  assert.equal(tipoFrete(frete('AZUL CARGO EX')), 'azul')
  assert.equal(tipoFrete(frete('Correios Sedex')), 'transportadora')
})

const faturado = (sla, nf, rastreio = '') => ({
  orderId: 'F-01',
  status: 'invoiced',
  ...frete(sla),
  packageAttachment: { packages: [{ issuanceDate: new Date(brt(nf)).toISOString(), trackingNumber: rastreio }] },
})

test('semRastreio: transportadora há mais de 3h úteis da NF', () => {
  assert.deepEqual(semRastreio(faturado('Correios Sedex', '2026-10-29T10:00'), agora), { orderId: 'F-01', etapa: 'invoiced', horas: 5, frete: 'Correios Sedex' })
  assert.equal(semRastreio(faturado('Correios Sedex', '2026-10-29T10:00', 'BR123'), agora), null)
  assert.equal(semRastreio(faturado('Correios Sedex', '2026-10-29T13:00'), agora), null)
  assert.equal(semRastreio(faturado('Bisturi Express SG', '2026-10-28T10:00'), agora), null)
  assert.equal(semRastreio(faturado('AZUL CARGO EX', '2026-10-28T10:00'), agora), null) // Azul vai só na contagem
})

test('chaveCaso: etapa no travado, grupo no duplicado', () => {
  assert.equal(chaveCaso({ tipo: 'travado', pedido_id: '1-01', etapa: 'handling' }), '1-01:handling')
  assert.equal(chaveCaso({ tipo: 'sem_rastreio', pedido_id: '2-01', etapa: 'invoiced' }), '2-01:invoiced')
  assert.equal(chaveCaso({ tipo: 'duplicado', pedido_id: '3-01', grupo: '3-01+4-01' }), 'dup:3-01+4-01')
})
