import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ehDiaUtil, proximoDiaUtil, prazoDoPedido, situacao, chegouAtrasado, camposDoPedido, faturadoVisivel, situacaoFaturado, coletaDoFaturado, liberacaoEtiqueta, etiquetaDoPedido, notaETransportadora,
} from '../coletores/despacho-regras.mjs';

const R1 = { diasUteis: 1 };
const R14 = { diasUteis: 1, horaLimite: '14:00' };
const p = (compraIso, regra, extra = {}) => prazoDoPedido({
  compraIso, prazoMarketplaceIso: null, regra, fusoHoras: -3, feriados: new Set(), ...extra,
});

test('ehDiaUtil e proximoDiaUtil', () => {
  const f = new Set(['2026-12-25']);
  assert.equal(ehDiaUtil('2026-12-07', f), true);
  assert.equal(ehDiaUtil('2026-12-05', f), false);
  assert.equal(ehDiaUtil('2026-12-06', f), false);
  assert.equal(ehDiaUtil('2026-12-25', f), false);
  assert.equal(proximoDiaUtil('2026-12-04', f), '2026-12-07');
  assert.equal(proximoDiaUtil('2026-12-24', f), '2026-12-28');
});

test('quarta 10h → quinta 23:59:59', () => assert.deepEqual(p('2026-12-09T13:00:00Z', R1), { prazo: '2026-12-11T02:59:59.000Z', fonte: 'regra' }));
test('sexta 23h → segunda', () => assert.equal(p('2026-12-12T02:00:00Z', R1).prazo, '2026-12-15T02:59:59.000Z'));
test('sábado → terça', () => assert.equal(p('2026-12-05T17:11:00Z', R1).prazo, '2026-12-09T02:59:59.000Z'));
test('domingo → terça', () => assert.equal(p('2026-12-06T13:48:00Z', R1).prazo, '2026-12-09T02:59:59.000Z'));
test('hora-limite: terça 13h → quarta 14:00', () => assert.equal(p('2026-12-08T16:00:00Z', R14).prazo, '2026-12-09T17:00:00.000Z'));
test('hora-limite: terça 15h → quinta 14:00', () => assert.equal(p('2026-12-08T18:00:00Z', R14).prazo, '2026-12-10T17:00:00.000Z'));
test('horaLimiteEmpurra false: terça 15h → quarta 14:00', () => assert.equal(p('2026-12-08T18:00:00Z', { ...R14, horaLimiteEmpurra: false }).prazo, '2026-12-09T17:00:00.000Z'));
test('feriado não conta: quinta 24/12 → segunda 28/12', () => assert.equal(p('2026-12-24T13:00:00Z', R1, { feriados: new Set(['2026-12-25']) }).prazo, '2026-12-29T02:59:59.000Z'));
test('campo do marketplace vence a regra', () => assert.deepEqual(p('2026-12-07T14:08:25Z', R1, { prazoMarketplaceIso: '2026-12-09T02:59:59Z' }), { prazo: '2026-12-09T02:59:59.000Z', fonte: 'marketplace' }));
test('prazoDoPedido sem regra', () => assert.deepEqual(p('2026-12-07T14:00:00Z', null), { prazo: null, fonte: 'sem_regra' }));
test('campo inválido usa a regra', () => {
  const c = camposDoPedido({ orderId: 'X', affiliateId: 'AAA', creationDate: '2026-12-07T14:00:00Z', status: 'handling', customData: { customApps: [{ fields: { marketplaceLatestShipDate: 'lixo' } }] } });
  assert.equal(c.prazoMarketplace, null);
});

test('situacao', () => {
  const agora = Date.parse('2026-12-08T15:00:00Z'); // terça 12h local
  assert.equal(situacao('2026-12-08T14:00:00Z', agora, -3), 'atrasado');
  assert.equal(situacao('2026-12-09T02:59:59Z', agora, -3), 'hoje');
  assert.equal(situacao('2026-12-10T02:59:59Z', agora, -3), 'amanha');
  assert.equal(situacao('2026-12-11T02:59:59Z', agora, -3), 'no_prazo');
  assert.equal(situacao(null, agora, -3), 'sem_regra');
});

test('chegouAtrasado', () => {
  assert.equal(chegouAtrasado('2026-12-05T17:11:10Z', '2026-12-07T13:23:26Z', 2), true);
  assert.equal(chegouAtrasado('2026-12-07T14:08:25Z', '2026-12-07T14:12:37Z', 2), false);
  assert.equal(chegouAtrasado(null, '2026-12-07T14:12:37Z', 2), false);
});

test('camposDoPedido lê as datas do marketplace em qualquer customApp', () => {
  const c = camposDoPedido({
    orderId: 'X-1', affiliateId: 'BBB', creationDate: '2026-12-07T14:00:00Z', status: 'invoiced', invoicedDate: '2026-12-08T10:00:00Z',
    customData: { customApps: [{ fields: { outro: '1' } }, { fields: { marketplaceCreationDate: '2026-12-07T13:00:00Z', marketplaceLatestShipDate: '2026-12-09T02:59:59Z' } }] },
  });
  assert.equal(c.compraMarketplace, '2026-12-07T13:00:00.000Z');
  assert.equal(c.prazoMarketplace, '2026-12-09T02:59:59.000Z');
  assert.equal(c.faturado, '2026-12-08T10:00:00.000Z');
  assert.equal(c.criado, '2026-12-07T14:00:00.000Z');
});

test('camposDoPedido não lê dados do cliente', () => {
  const pessoais = ['Fulana Ficticia', '00011122233', 'fulana@exemplo.invalid', '+5500999990000', 'Rua Inexistente 123'];
  const c = camposDoPedido({
    orderId: 'X-2', affiliateId: 'CCC', creationDate: '2026-12-07T14:00:00Z', status: 'handling',
    clientProfileData: { firstName: 'Fulana', lastName: 'Ficticia', document: pessoais[1], email: pessoais[2], phone: pessoais[3] },
    shippingData: { address: { street: pessoais[4], receiverName: pessoais[0] } },
  });
  assert.deepEqual(Object.keys(c), ['id', 'afiliado', 'criado', 'compraMarketplace', 'prazoMarketplace', 'status', 'autorizado', 'faturado']);
  const json = JSON.stringify(c);
  for (const v of pessoais) assert.ok(!json.includes(v), v);
});

test('faturadoVisivel: até o fim do dia do prazo (dia local)', () => {
  const agora = Date.parse('2026-12-08T15:00:00Z'); // 12:00 BRT
  assert.equal(faturadoVisivel('2026-12-09T02:59:59Z', '2026-12-08T13:00:00Z', agora, -3), true); // prazo 08/12 23:59
  assert.equal(faturadoVisivel('2026-12-08T02:59:59Z', '2026-12-07T20:00:00Z', agora, -3), false); // prazo 07/12
  assert.equal(faturadoVisivel('2026-12-10T17:00:00Z', '2026-12-07T20:00:00Z', agora, -3), true); // faturou antes, prazo 10/12
});

test('faturadoVisivel: faturado depois do prazo fica até o fim do dia do faturamento', () => {
  const agora = Date.parse('2026-12-08T15:00:00Z');
  assert.equal(faturadoVisivel('2026-12-07T17:00:00Z', '2026-12-08T12:00:00Z', agora, -3), true);
});

test('faturadoVisivel: sem prazo usa o dia do faturamento; virada UTC conta no dia local', () => {
  assert.equal(faturadoVisivel(null, '2026-12-08T01:30:00Z', Date.parse('2026-12-08T15:00:00Z'), -3), false); // 07/12 22:30 BRT
  assert.equal(faturadoVisivel(null, '2026-12-08T01:30:00Z', Date.parse('2026-12-08T02:00:00Z'), -3), true);
});

test('situacaoFaturado', () => {
  assert.equal(situacaoFaturado('2026-12-09T02:59:59Z', '2026-12-08T13:00:00Z'), 'faturado');
  assert.equal(situacaoFaturado('2026-12-08T17:00:00Z', '2026-12-08T18:00:00Z'), 'faturado_atrasado');
  assert.equal(situacaoFaturado(null, '2026-12-08T18:00:00Z'), 'faturado');
});

test('etiqueta da Amazon: libera às 16h (Brasília) do dia anterior à data de envio, em dia corrido', () => {
  // envio terça 17/11 23:59 local -> etiqueta segunda 16/11 16:00 local (19:00Z)
  assert.equal(liberacaoEtiqueta('2026-11-18T02:59:59.000Z', -3), '2026-11-16T19:00:00.000Z');
  // envio segunda 16/11 -> domingo 15/11 às 16h (dia corrido, como na conversa com o Assistente do vendedor)
  assert.equal(liberacaoEtiqueta('2026-11-17T02:59:59.000Z', -3), '2026-11-15T19:00:00.000Z');
  // envio às 10h local também conta pelo dia local
  assert.equal(liberacaoEtiqueta('2026-11-19T13:00:00.000Z', -3), '2026-11-18T19:00:00.000Z');
  assert.equal(liberacaoEtiqueta(null, -3), null);
});

test('etiquetaDoPedido: só pedido Amazon (MZN-) com prazo; liberada a partir das 16h da véspera', () => {
  const prazo = '2026-11-18T02:59:59.000Z';
  const antes = Date.parse('2026-11-16T18:59:00.000Z');
  const depois = Date.parse('2026-11-16T19:00:00.000Z');
  assert.deepEqual(etiquetaDoPedido({ pedido_id: 'MZN-701-1_DBA', prazo }, antes, -3), { libera: '2026-11-16T19:00:00.000Z', liberada: false });
  assert.deepEqual(etiquetaDoPedido({ pedido_id: 'MZN-701-1_DBA', prazo }, depois, -3), { libera: '2026-11-16T19:00:00.000Z', liberada: true });
  assert.equal(etiquetaDoPedido({ pedido_id: 'RDM-1', prazo }, depois, -3), null);
  assert.equal(etiquetaDoPedido({ pedido_id: 'MZN-701-2_DBA', prazo: null }, depois, -3), null);
});

test('coletaDoFaturado: coletado, aguardando, não coletado e sem rastreio', () => {
  const agora = Date.parse('2026-12-09T15:00:00Z');
  const hoje = { prazo: '2026-12-10T02:59:59Z', faturado: '2026-12-09T13:00:00Z' }; // prazo 09/12
  const passou = { prazo: '2026-12-08T02:59:59Z', faturado: '2026-12-07T13:00:00Z' }; // prazo 07/12
  assert.deepEqual(coletaDoFaturado({ ...hoje, ras_situacao: 'transito', coletado_em: '2026-12-09T14:00:00Z' }, agora, -3), { situacao: 'coletado', visivel: true });
  assert.deepEqual(coletaDoFaturado({ ...passou, ras_situacao: 'entregue', coletado_em: null }, agora, -3), { situacao: 'coletado', visivel: false });
  assert.deepEqual(coletaDoFaturado({ ...hoje, ras_situacao: 'aguardando' }, agora, -3), { situacao: 'faturado', visivel: true });
  assert.deepEqual(coletaDoFaturado({ ...passou, ras_situacao: 'aguardando' }, agora, -3), { situacao: 'nao_coletado', visivel: true });
  for (const ras of [null, 'pendente', 'fora', 'cancelado']) {
    assert.deepEqual(coletaDoFaturado({ ...passou, ras_situacao: ras }, agora, -3), { situacao: 'faturado', visivel: false }, String(ras));
  }
});

// ---------- Magalu: agência (Bisturi leva até 14h) e retirada (Magalu) ----------
import { alvoDaAgencia, fimDaJanelaRetirada, magaluFresca, AVISO_AGENCIA_MIN } from '../coletores/despacho-regras.mjs';

const br = (dia, hora) => Date.parse(`${dia}T${hora}:00-03:00`); // horário de Brasília
const MGZ = { prazo: '2026-12-11T17:00:00.000Z', faturado: '2026-12-11T12:00:00.000Z', fonte: 'magalu', ras_situacao: 'aguardando', na_agencia_em: null, coletado_em: null }; // sex 11/12 14:00
const fresca = { magaluFresca: true };
const sit = (p, ms, op = fresca) => coletaDoFaturado(p, ms, -3, op);

test('Magalu: aviso às 13h e alerta às 14h enquanto a agência não recebe', () => {
  assert.equal(AVISO_AGENCIA_MIN, 60);
  assert.deepEqual(sit(MGZ, br('2026-12-11', '12:59')), { situacao: 'levar_agencia', visivel: true });
  assert.deepEqual(sit(MGZ, br('2026-12-11', '13:00')), { situacao: 'levar_agencia_hoje', visivel: true });
  assert.deepEqual(sit(MGZ, br('2026-12-11', '13:59')), { situacao: 'levar_agencia_hoje', visivel: true });
  assert.deepEqual(sit(MGZ, br('2026-12-11', '14:00')), { situacao: 'nao_entregue_agencia', visivel: true });
  assert.deepEqual(sit(MGZ, br('2026-12-15', '10:00')), { situacao: 'nao_entregue_agencia', visivel: true });
});

test('Magalu: faturado depois do prazo leva o alvo para o próximo dia útil às 14h', () => {
  const tarde = { ...MGZ, faturado: '2026-12-11T18:00:00.000Z' }; // sex 15:00
  assert.equal(alvoDaAgencia(tarde.prazo, tarde.faturado, -3), '2026-12-14T17:00:00.000Z'); // seg 14/12 14:00
  assert.equal(alvoDaAgencia(MGZ.prazo, MGZ.faturado, -3), MGZ.prazo);
  assert.equal(sit(tarde, br('2026-12-11', '16:00')).situacao, 'levar_agencia');
  assert.equal(sit(tarde, br('2026-12-14', '13:00')).situacao, 'levar_agencia_hoje');
  assert.equal(sit(tarde, br('2026-12-14', '14:00')).situacao, 'nao_entregue_agencia');
  const feriado = new Set(['2026-12-14']);
  assert.equal(alvoDaAgencia(tarde.prazo, tarde.faturado, -3, feriado), '2026-12-15T17:00:00.000Z');
});

test('Magalu: na agência até a retirada do dia (ou do próximo dia útil se chegou depois das 14h)', () => {
  const cedo = { ...MGZ, na_agencia_em: '2026-12-11T13:10:00.000Z' }; // sex 10:10
  assert.equal(fimDaJanelaRetirada(cedo.na_agencia_em, -3), '2026-12-12T02:59:59.999Z');
  assert.deepEqual(sit(cedo, br('2026-12-11', '23:59')), { situacao: 'na_agencia', visivel: true });
  assert.deepEqual(sit(cedo, br('2026-12-12', '00:00')), { situacao: 'nao_coletado', visivel: true });
  const tarde = { ...MGZ, na_agencia_em: '2026-12-11T18:00:00.000Z' }; // sex 15:00
  assert.equal(fimDaJanelaRetirada(tarde.na_agencia_em, -3), '2026-12-15T02:59:59.999Z'); // fim de seg 14/12
  assert.equal(sit(tarde, br('2026-12-14', '23:59')).situacao, 'na_agencia');
  assert.equal(sit(tarde, br('2026-12-15', '00:00')).situacao, 'nao_coletado');
  const sabado = '2026-12-12T13:00:00.000Z'; // sáb 10:00: dia não útil
  assert.equal(fimDaJanelaRetirada(sabado, -3), '2026-12-15T02:59:59.999Z');
});

test('Magalu: coletado e cancelado', () => {
  const col = { ...MGZ, ras_situacao: 'transito', na_agencia_em: '2026-12-11T13:10:00.000Z', coletado_em: '2026-12-11T17:11:00.000Z' };
  assert.deepEqual(sit(col, br('2026-12-11', '15:00')), { situacao: 'coletado', visivel: true });
  assert.deepEqual(sit(col, br('2026-12-13', '15:00')), { situacao: 'coletado', visivel: false });
  assert.deepEqual(sit({ ...MGZ, ras_situacao: 'cancelado' }, br('2026-12-13', '10:00')), { situacao: 'cancelado', visivel: false });
});

test('Magalu: dado velho troca os alertas por "sem dado"', () => {
  const velho = { magaluFresca: false };
  assert.equal(sit(MGZ, br('2026-12-11', '12:00'), velho).situacao, 'levar_agencia');
  assert.equal(sit(MGZ, br('2026-12-11', '13:30'), velho).situacao, 'magalu_sem_dado');
  assert.equal(sit(MGZ, br('2026-12-11', '15:00'), velho).situacao, 'magalu_sem_dado');
  const ag = { ...MGZ, na_agencia_em: '2026-12-11T13:10:00.000Z' };
  assert.equal(sit(ag, br('2026-12-11', '20:00'), velho).situacao, 'na_agencia');
  assert.equal(sit(ag, br('2026-12-12', '09:00'), velho).situacao, 'magalu_sem_dado');
  // Sem opções (como as outras fontes chamam): dado tratado como velho.
  assert.equal(coletaDoFaturado(MGZ, br('2026-12-11', '15:00'), -3).situacao, 'magalu_sem_dado');
});

test('magaluFresca conta só minutos de expediente', () => {
  const exp = { dias: [1, 2, 3, 4, 5], inicio: '08:00', fim: '18:00' };
  const sex1807 = new Date(br('2026-12-11', '18:07')).toISOString();
  assert.equal(magaluFresca(sex1807, br('2026-12-14', '08:30'), exp, -3), true);
  assert.equal(magaluFresca(sex1807, br('2026-12-14', '10:30'), exp, -3), false);
  assert.equal(magaluFresca(new Date(br('2026-12-10', '10:00')).toISOString(), br('2026-12-11', '10:00'), exp, -3), false);
  assert.equal(magaluFresca(null, br('2026-12-11', '10:00'), exp, -3), false);
  const agora = br('2026-12-11', '10:00');
  assert.equal(magaluFresca(new Date(agora - 119 * 60000).toISOString(), agora, undefined, -3), true);
  assert.equal(magaluFresca(new Date(agora - 121 * 60000).toISOString(), agora, undefined, -3), false);
  assert.equal(magaluFresca(new Date(agora - 30 * 86400000).toISOString(), agora, exp, -3), false);
});

test('coletaDoFaturado da Bisturi Express: situação pelas noites, antes do "coletado"', () => {
  const agora = Date.parse('2026-12-12T12:00:00Z');
  const be = { fonte: 'bisturi_express', ras_situacao: 'transito', ras_estado: 'em_entrega', previsao: '2026-12-11T02:59:59Z',
    nf_emissao: '2026-12-09T15:00:00Z', faturado: '2026-12-09T15:00:00Z', prazo: '2026-12-09T20:00:00Z', noites_sem_baixa: 0 };
  assert.deepEqual(coletaDoFaturado(be, agora, -3), { situacao: 'be_em_entrega', visivel: false });
  assert.deepEqual(coletaDoFaturado({ ...be, prazo: '2026-12-12T20:00:00Z' }, agora, -3), { situacao: 'be_em_entrega', visivel: true });
  assert.deepEqual(coletaDoFaturado({ ...be, noites_sem_baixa: 1 }, agora, -3), { situacao: 'be_sem_baixa', visivel: true });
  assert.deepEqual(coletaDoFaturado({ ...be, noites_sem_baixa: 2 }, agora, -3), { situacao: 'be_atrasado', visivel: true });
  assert.deepEqual(coletaDoFaturado({ ...be, ras_situacao: 'entregue' }, agora, -3), { situacao: 'be_entregue', visivel: false });
  assert.deepEqual(coletaDoFaturado({ ...be, ras_estado: 'aguardando_saida' }, agora, -3), { situacao: 'be_aguardando_saida', visivel: false });
  assert.deepEqual(coletaDoFaturado({ ...be, ras_situacao: 'saiu', ras_estado: 'saiu', coletado_em: '2026-12-12T11:00:00Z' }, agora, -3), { situacao: 'be_saiu', visivel: false });
  const cancelado = { ...be, ras_situacao: 'cancelado', prazo: '2026-12-12T20:00:00Z' };
  assert.deepEqual(coletaDoFaturado(cancelado, agora, -3), coletaDoFaturado({ ...cancelado, fonte: 'intelipost' }, agora, -3));
});

test('coletaDoFaturado: devolução total vira devolvido sem forçar visível; parcial segue a regra normal', () => {
  const agora = Date.parse('2026-12-09T15:00:00Z');
  const hoje = { prazo: '2026-12-10T02:59:59Z', faturado: '2026-12-09T13:00:00Z' };
  const passou = { prazo: '2026-12-08T02:59:59Z', faturado: '2026-12-07T13:00:00Z' };
  assert.deepEqual(coletaDoFaturado({ ...hoje, ras_situacao: 'aguardando', devolucao: 'total' }, agora, -3), { situacao: 'devolvido', visivel: true });
  assert.deepEqual(coletaDoFaturado({ ...passou, ras_situacao: 'aguardando', devolucao: 'total' }, agora, -3), { situacao: 'devolvido', visivel: false });
  assert.deepEqual(coletaDoFaturado({ ...passou, fonte: 'bisturi_express', ras_situacao: 'transito', ras_estado: 'em_entrega', noites_sem_baixa: 3, previsao: passou.prazo, nf_emissao: passou.faturado, devolucao: 'total' }, agora, -3),
    { situacao: 'devolvido', visivel: false });
  assert.deepEqual(coletaDoFaturado({ ...passou, ras_situacao: 'aguardando', devolucao: 'parcial' }, agora, -3), { situacao: 'nao_coletado', visivel: true });
});

test('notaETransportadora: nota de saída e courier do pacote', () => {
  const p = { packageAttachment: { packages: [{ type: 'Output', invoiceNumber: '404968', courier: 'ECTBR' }] } };
  assert.deepEqual(notaETransportadora(p), { nf: '404968', transportadora: 'ECTBR', rastreio_codigo: null, rastreio_link: null });
});

test('notaETransportadora: ignora nota de entrada', () => {
  const p = { packageAttachment: { packages: [
    { type: 'Output', invoiceNumber: '404968', courier: 'X' }, { type: 'Input', invoiceNumber: '9001', courier: 'X' }] } };
  assert.equal(notaETransportadora(p).nf, '404968');
});

test('notaETransportadora: duas notas de saída separadas por vírgula, sem repetir', () => {
  const p = { packageAttachment: { packages: [
    { invoiceNumber: '404968', courier: 'X' }, { invoiceNumber: '404970', courier: 'X' }, { invoiceNumber: '404968' }] } };
  assert.equal(notaETransportadora(p).nf, '404968, 404970');
});

test('notaETransportadora: sem courier usa deliveryCompany; sem nada, nulos', () => {
  const p = { packageAttachment: { packages: [{ invoiceNumber: '1' }] },
    shippingData: { logisticsInfo: [{ deliveryCompany: 'Transp Y' }] } };
  assert.equal(notaETransportadora(p).transportadora, 'Transp Y');
  assert.deepEqual(notaETransportadora({}), { nf: null, transportadora: null, rastreio_codigo: null, rastreio_link: null });
});

test('notaETransportadora: rastreio do pacote de saída (código distinto, link http)', () => {
  const url = 'http://rastreamento.bisturi.com.br/#/tracking/69343894';
  const p = { packageAttachment: { packages: [
    { type: 'Output', invoiceNumber: '1', trackingNumber: '69343894', trackingUrl: url },
    { type: 'Output', trackingNumber: ' 69343894 ' }, { type: 'Input', trackingNumber: 'X9', trackingUrl: 'https://x.y/z' }] } };
  const r = notaETransportadora(p);
  assert.equal(r.rastreio_codigo, '69343894');
  assert.equal(r.rastreio_link, url);
});

test('notaETransportadora: sem rastreio ou "-" = null; link não http = null; dois códigos', () => {
  const p = { packageAttachment: { packages: [{ trackingNumber: '-', trackingUrl: 'javascript:alert(1)' }, { trackingNumber: '' }] } };
  assert.equal(notaETransportadora(p).rastreio_codigo, null);
  assert.equal(notaETransportadora(p).rastreio_link, null);
  const dois = { packageAttachment: { packages: [{ trackingNumber: 'A' }, { trackingNumber: 'B', trackingUrl: 'https://t.co/B' }] } };
  assert.equal(notaETransportadora(dois).rastreio_codigo, 'A, B');
  assert.equal(notaETransportadora(dois).rastreio_link, 'https://t.co/B');
});

test('coletaDoFaturado: Amazon cancelada vira "cancelado"; cancelado de outra fonte segue como antes', () => {
  const agora = Date.parse('2026-12-09T15:00:00Z');
  const passou = { prazo: '2026-12-08T02:59:59Z', faturado: '2026-12-07T13:00:00Z' };
  assert.deepEqual(coletaDoFaturado({ ...passou, fonte: 'amazon', ras_situacao: 'cancelado' }, agora, -3), { situacao: 'cancelado', visivel: false });
  assert.deepEqual(coletaDoFaturado({ ...passou, fonte: 'intelipost', ras_situacao: 'cancelado' }, agora, -3), { situacao: 'faturado', visivel: false });
});

test('coletaDoFaturado: cancelado na Raia e na Magalu também vira "cancelado"; Bisturi Express não', () => {
  const agora = Date.parse('2026-12-09T15:00:00Z');
  const passou = { prazo: '2026-12-08T02:59:59Z', faturado: '2026-12-07T13:00:00Z' };
  for (const fonte of ['raia', 'magalu']) {
    assert.equal(coletaDoFaturado({ ...passou, fonte, ras_situacao: 'cancelado' }, agora, -3).situacao, 'cancelado', fonte);
  }
  assert.notEqual(coletaDoFaturado({ ...passou, fonte: 'bisturi_express', ras_situacao: 'cancelado' }, agora, -3).situacao, 'cancelado');
});

test('situacaoDoAberto e inicioDoPrazo (liberação do canal)', async () => {
  const { situacaoDoAberto, inicioDoPrazo } = await import('../coletores/despacho-regras.mjs');
  const agora = Date.parse('2026-12-21T15:00:00Z');
  assert.equal(situacaoDoAberto({ status: 'waiting-ffmt-authorization', prazo: '2026-12-19T02:59:59.000Z' }, agora, -3), 'aguardando_liberacao');
  assert.equal(situacaoDoAberto({ status: 'handling', prazo: '2026-12-19T02:59:59.000Z' }, agora, -3), 'atrasado');
  assert.equal(inicioDoPrazo('2026-12-17T15:00:00Z', '2026-12-17T15:08:00Z'), '2026-12-17T15:00:00Z');
  assert.equal(inicioDoPrazo('2026-12-17T15:00:00Z', '2026-12-18T09:00:00Z'), '2026-12-18T09:00:00Z');
  assert.equal(inicioDoPrazo('2026-12-17T15:00:00Z', null), '2026-12-17T15:00:00Z');
});
