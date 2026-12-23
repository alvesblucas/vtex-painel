import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ETAPAS, linhaDoAberto, rastreioDoFaturado, linhaDoFaturado, ordenar, contarEtapas } from '../coletores/expedicao-regras.mjs';

const AGORA = Date.parse('2026-12-15T15:00:00Z'); // terça 12:00 local
const FUSO = -3;
const HOJE_FIM = '2026-12-16T02:59:59.000Z'; // fim de 15/12 local
const ONTEM_FIM = '2026-12-15T02:59:59.000Z'; // fim de 14/12 local
const AMANHA_FIM = '2026-12-17T02:59:59.000Z';

const aberto = (extra = {}) => ({
  pedido_id: 'A-1', marketplace: 'Raia', compra: '2026-12-14T13:00:00Z', prazo: HOJE_FIM, prazo_fonte: 'regra',
  status: 'handling', chegou_atrasado: false, ...extra,
});
const faturado = (extra = {}) => ({
  pedido_id: 'F-1', marketplace: 'Raia', compra: '2026-12-14T13:00:00Z', prazo: HOJE_FIM, prazo_fonte: 'regra',
  faturado: '2026-12-15T12:00:00Z', fonte: 'raia', ras_situacao: 'aguardando', ras_estado: null,
  coletado_em: null, na_agencia_em: null, nf: '404968', transportadora: 'ECTBR', devolucao: null, ...extra,
});
const fat = (extra, opcoes = {}) => linhaDoFaturado(faturado(extra), AGORA, FUSO, opcoes);

test('ETAPAS na ordem da tela', () => {
  assert.deepEqual(ETAPAS, ['a_faturar', 'aguardando', 'despachado']);
});

test('aberto vira A faturar com tom pelo prazo', () => {
  const l = linhaDoAberto(aberto(), AGORA, FUSO);
  assert.equal(l.etapa, 'a_faturar');
  assert.equal(l.status, 'A faturar');
  assert.equal(l.tom, 'amarelo');
  assert.equal(l.alerta, false);
  assert.deepEqual(l.desde, { tipo: 'entrou', em: '2026-12-14T13:00:00Z' });
  assert.equal(l.nf, null);
  assert.equal(l.prazo, HOJE_FIM);
  assert.equal(linhaDoAberto(aberto({ prazo: AMANHA_FIM }), AGORA, FUSO).tom, 'neutro');
});

test('aberto vencido é vermelho e alerta; chegou atrasado também é alerta', () => {
  const v = linhaDoAberto(aberto({ prazo: ONTEM_FIM }), AGORA, FUSO);
  assert.equal(v.tom, 'vermelho');
  assert.equal(v.alerta, true);
  assert.equal(linhaDoAberto(aberto({ prazo: AMANHA_FIM, chegou_atrasado: true }), AGORA, FUSO).alerta, true);
});

test('aberto da Amazon leva a etiqueta pela regra da véspera às 16h', () => {
  const l = linhaDoAberto(aberto({ pedido_id: 'MZN-1_DBA', marketplace: 'Amazon', prazo: AMANHA_FIM }), AGORA, FUSO);
  assert.equal(l.etiqueta.libera, '2026-12-15T19:00:00.000Z');
  assert.equal(l.etiqueta.liberada, false);
  assert.equal(linhaDoAberto(aberto(), AGORA, FUSO).etiqueta, null);
});

test('faturado aguardando coleta no prazo', () => {
  const l = fat();
  assert.equal(l.etapa, 'aguardando');
  assert.equal(l.status, 'Aguardando coleta');
  assert.equal(l.tom, 'amarelo');
  assert.deepEqual(l.desde, { tipo: 'faturado', em: '2026-12-15T12:00:00Z' });
  assert.equal(l.nf, '404968');
  assert.equal(l.transportadora, 'ECTBR');
});

test('faturado vencido não some', () => {
  // prazo ontem, faturado ontem, sem coleta: na aba Marketplaces sairia da lista
  const l = fat({ prazo: ONTEM_FIM, faturado: '2026-12-14T18:00:00Z' });
  assert.equal(l.etapa, 'aguardando');
  assert.equal(l.tom, 'vermelho');
  assert.equal(l.alerta, true);
  const semRastreio = fat({ prazo: ONTEM_FIM, faturado: '2026-12-14T18:00:00Z', ras_situacao: null, fonte: null });
  assert.equal(semRastreio.etapa, 'aguardando');
});

test('despachado hoje pelo dia local', () => {
  const l = fat({ prazo: ONTEM_FIM, faturado: '2026-12-14T18:00:00Z', coletado_em: '2026-12-15T03:30:00Z', ras_situacao: 'transito' });
  assert.equal(l.etapa, 'despachado');
  assert.equal(l.status, 'Despachado');
  assert.equal(l.tom, 'neutro');
  assert.equal(l.alerta, false);
  assert.deepEqual(l.desde, { tipo: 'saiu', em: '2026-12-15T03:30:00Z' });
});

test('saiu ontem fica fora; coletado sem data também', () => {
  assert.equal(fat({ coletado_em: '2026-12-15T02:30:00Z', ras_situacao: 'transito' }), null); // 23:30 de 14/12 local
  assert.equal(fat({ ras_situacao: 'transito' }), null);
});

test('Magalu: levar à agência; na agência hoje = despachado pelo na_agencia_em', () => {
  const m = { marketplace: 'Magalu', fonte: 'magalu', ras_situacao: 'aguardando', prazo: AMANHA_FIM };
  const levar = fat(m, { magaluFresca: true });
  assert.equal(levar.etapa, 'aguardando');
  assert.equal(levar.status, 'Levar à agência');
  const hoje = fat({ ...m, prazo: '2026-12-15T17:00:00.000Z' }, { magaluFresca: true }); // 14h de hoje
  assert.equal(hoje.status, 'Levar à agência');
  assert.equal(hoje.magalu14h, true);
  assert.equal(hoje.tom, 'amarelo');
  const na = fat({ ...m, na_agencia_em: '2026-12-15T13:10:00Z' }, { magaluFresca: true });
  assert.equal(na.etapa, 'despachado');
  assert.deepEqual(na.desde, { tipo: 'saiu', em: '2026-12-15T13:10:00Z' });
  assert.equal(fat({ ...m, na_agencia_em: '2026-12-14T13:10:00Z' }, { magaluFresca: true }), null);
  // alvo às 12:30 local: já na hora do aviso; com dado velho da Magalu vira "sem dado" (alerta)
  const semDado = fat({ ...m, prazo: '2026-12-15T15:30:00.000Z' }, { magaluFresca: false });
  assert.equal(semDado.status, 'Levar à agência');
  assert.equal(semDado.alerta, true);
});

test('Amazon: Levar à postagem; sem etiqueta e cancelada são alerta', () => {
  const a = { pedido_id: 'MZN-2_DBA', marketplace: 'Amazon', fonte: 'amazon', prazo: AMANHA_FIM };
  const postagem = fat({ ...a, ras_estado: 'PENDING_DROP_OFF' });
  assert.equal(postagem.status, 'Levar à postagem');
  assert.equal(postagem.etapa, 'aguardando');
  const sem = fat({ ...a, ras_estado: 'SEM_PACOTE' });
  assert.deepEqual(sem.etiqueta, { problema: 'sem etiqueta' });
  assert.equal(sem.alerta, true);
  assert.deepEqual(fat({ ...a, ras_estado: 'LABEL_CANCELLED' }).etiqueta, { problema: 'cancelada' });
  // O pacote existe desde a entrada do pedido: não prova etiqueta. Vale a regra da véspera às 16h.
  assert.deepEqual(fat({ ...a, ras_estado: 'PENDING_PICK_UP' }).etiqueta, { libera: '2026-12-15T19:00:00.000Z', liberada: false });
  assert.deepEqual(fat({ ...a, ras_estado: 'PENDING_DROP_OFF', prazo: '2026-12-22T02:59:59.000Z' }).etiqueta,
    { libera: '2026-12-20T19:00:00.000Z', liberada: false }); // prazo 21/12 -> libera 20/12 às 16h
  assert.equal(fat({ ...a, ras_estado: 'PENDING_PICK_UP', prazo: HOJE_FIM }).etiqueta.liberada, true);
});

test('faturado sem prazo = Sem despacho, alerta, prazo null', () => {
  const l = fat({ prazo: null });
  assert.equal(l.status, 'Sem despacho');
  assert.equal(l.etapa, 'aguardando');
  assert.equal(l.alerta, true);
  assert.equal(l.tom, 'vermelho');
  assert.equal(l.prazo, null);
});

test('Bisturi Express: aguardando_saida fica; em_entrega sem hora, sem_baixa, atrasado e entregue ficam fora', () => {
  const be = { marketplace: 'Venâncio', fonte: 'bisturi_express', ras_situacao: 'transito' };
  const ag = fat({ ...be, ras_estado: 'aguardando_saida' });
  assert.equal(ag.etapa, 'aguardando');
  assert.equal(ag.status, 'Aguardando saída');
  assert.equal(fat({ ...be, ras_estado: 'em_entrega' }), null);
  assert.equal(fat({ ...be, ras_situacao: 'entregue', ras_estado: 'entregue' }), null);
  assert.equal(fat({ ...be, noites_sem_baixa: 1, nf_emissao: '2026-12-14T12:00:00Z' }), null);
  assert.equal(fat({ ...be, noites_sem_baixa: 2, nf_emissao: '2026-12-13T12:00:00Z' }), null);
  const saiu = fat({ ...be, ras_situacao: 'saiu', ras_estado: 'saiu', coletado_em: '2026-12-15T11:46:00Z' });
  assert.equal(saiu.etapa, 'despachado');
});

test('devolução total fora; parcial mantém marca', () => {
  assert.equal(fat({ devolucao: 'total' }), null);
  assert.equal(fat({ devolucao: 'parcial' }).devolucao, 'parcial');
  assert.equal(fat().devolucao, null);
});

test('ordenar: vermelhos, amarelos, neutros por prazo; despachados por último, mais recente primeiro', () => {
  const linhas = [
    fat({ pedido_id: 'D-1', coletado_em: '2026-12-15T11:00:00Z', ras_situacao: 'transito' }),
    linhaDoAberto(aberto({ pedido_id: 'N-2', prazo: '2026-12-18T02:59:59.000Z' }), AGORA, FUSO),
    fat({ pedido_id: 'D-2', coletado_em: '2026-12-15T13:00:00Z', ras_situacao: 'transito' }),
    linhaDoAberto(aberto({ pedido_id: 'N-1', prazo: AMANHA_FIM }), AGORA, FUSO),
    fat({ pedido_id: 'Y-1' }),
    fat({ pedido_id: 'R-1', prazo: null }),
    linhaDoAberto(aberto({ pedido_id: 'R-2', prazo: ONTEM_FIM }), AGORA, FUSO),
  ];
  assert.deepEqual(ordenar(linhas).map((l) => l.pedido_id), ['R-1', 'R-2', 'Y-1', 'N-1', 'N-2', 'D-2', 'D-1']);
});

test('contarEtapas: pendentes = a_faturar + aguardando; alertas contados', () => {
  const linhas = [
    linhaDoAberto(aberto({ pedido_id: 'A' }), AGORA, FUSO),
    linhaDoAberto(aberto({ pedido_id: 'B', prazo: ONTEM_FIM }), AGORA, FUSO),
    fat({ pedido_id: 'C' }),
    fat({ pedido_id: 'D', coletado_em: '2026-12-15T11:00:00Z', ras_situacao: 'transito' }),
  ];
  assert.deepEqual(contarEtapas(linhas), { pendentes: 3, a_faturar: 2, aguardando: 1, despachado: 1, alertas: 1 });
});

test('Bisturi Express aguardando saída não some depois de uma noite sem baixa', () => {
  const be = { marketplace: 'Venâncio', fonte: 'bisturi_express', ras_situacao: 'transito', ras_estado: 'aguardando_saida', nf_emissao: '2026-12-14T18:00:00Z' };
  const uma = fat({ ...be, noites_sem_baixa: 1 });
  assert.equal(uma?.etapa, 'aguardando');
  assert.equal(uma.status, 'Aguardando saída');
  assert.equal(uma.alerta, true);
  const duas = fat({ ...be, noites_sem_baixa: 2, nf_emissao: '2026-12-13T18:00:00Z' });
  assert.equal(duas?.status, 'Aguardando saída');
  assert.equal(duas.alerta, true);
  assert.equal(fat({ ...be, noites_sem_baixa: 0 }).alerta, false);
});

test('Amazon cancelada: fica na tela como "Cancelado", sem alerta e fora das contagens', () => {
  const l = fat({ pedido_id: 'MZN-701-1_DBA', marketplace: 'Amazon', fonte: 'amazon', ras_situacao: 'cancelado', ras_estado: 'CANCELLED', prazo: ONTEM_FIM });
  assert.equal(l.etapa, 'cancelado');
  assert.equal(l.status, 'Cancelado');
  assert.equal(l.tom, 'neutro');
  assert.equal(l.alerta, false);
  assert.equal(l.etiqueta, null);
  const pend = fat({ pedido_id: 'F-2', prazo: ONTEM_FIM });
  assert.deepEqual(contarEtapas([l, pend]), { pendentes: 1, a_faturar: 0, aguardando: 1, despachado: 0, alertas: 1 });
  // depois dos pendentes, antes dos despachados
  const desp = fat({ pedido_id: 'F-3', coletado_em: '2026-12-15T13:00:00Z' });
  assert.deepEqual(ordenar([desp, l, pend]).map((x) => x.pedido_id), ['F-2', 'MZN-701-1_DBA', 'F-3']);
  // cancelado de outra fonte (Intelipost) segue aguardando coleta
  assert.equal(fat({ fonte: 'intelipost', ras_situacao: 'cancelado' }).etapa, 'aguardando');
});

test('Amazon sem _DBA (Total Express) não tem etiqueta da Amazon', () => {
  const a = { pedido_id: 'MZN-701-0052837-1344225', marketplace: 'Amazon', fonte: 'amazon', prazo: AMANHA_FIM };
  assert.equal(linhaDoAberto(aberto(a), AGORA, FUSO).etiqueta, null);
  assert.equal(fat(a).etiqueta, null);
  assert.equal(fat({ ...a, ras_estado: 'SEM_PACOTE' }).etiqueta, null);
  assert.equal(fat({ ...a, ras_estado: 'SEM_PACOTE' }).alerta, false);
});

test('Raia com status de cancelamento (98) aparece como "Cancelado"', () => {
  const l = fat({ pedido_id: 'RDM-261207948635', fonte: 'raia', ras_situacao: 'cancelado', ras_estado: '98', prazo: ONTEM_FIM });
  assert.equal(l.etapa, 'cancelado');
  assert.equal(l.alerta, false);
});

test('Amazon "sem etiqueta" só vira alerta 1 h depois da nota (a Amazon leva uns minutos para gerar)', () => {
  const a = { pedido_id: 'MZN-702-6909499-2261012_DBA', marketplace: 'Amazon', fonte: 'amazon', prazo: AMANHA_FIM, ras_estado: 'SEM_PACOTE' };
  const recente = fat({ ...a, faturado: '2026-12-15T14:40:00Z' }); // 20 min antes de AGORA
  assert.equal(recente.alerta, false);
  assert.equal(recente.etiqueta?.problema, undefined);
  const velho = fat({ ...a, faturado: '2026-12-15T13:30:00Z' }); // 1h30 antes
  assert.deepEqual(velho.etiqueta, { problema: 'sem etiqueta' });
  assert.equal(velho.alerta, true);
});

test('Raia: 50 = Sem etiqueta (alerta); 4, 53 e 5 sem coleta = Etiqueta emitida', () => {
  // Sequência do Portal RD: 3 aguardando faturamento -> 50 aguardando etiqueta -> 4/53 aguardando coleta/envio -> 5.
  const sem = fat({ ras_estado: '50', prazo: AMANHA_FIM });
  assert.deepEqual(sem.etiqueta, { problema: 'sem etiqueta' });
  assert.equal(sem.alerta, true);
  for (const estado of ['4', '53', '5']) {
    const l = fat({ ras_estado: estado, prazo: AMANHA_FIM });
    assert.deepEqual(l.etiqueta, { emitida: true }, estado);
    assert.equal(l.alerta, false, estado);
  }
  assert.equal(fat({ ras_estado: '3' }).etiqueta, null);
  assert.equal(fat({ ras_estado: '6x' }).etiqueta, null);
  assert.equal(fat({ fonte: null, ras_estado: null }).etiqueta, null);
});

test('Magalu: faturado = Sem etiqueta; etiqueta = Etiqueta emitida', () => {
  const m = { pedido_id: 'MGZ-1', marketplace: 'Magalu', fonte: 'magalu', prazo: AMANHA_FIM };
  assert.deepEqual(fat({ ...m, ras_estado: 'faturado' }, { magaluFresca: true }).etiqueta, { problema: 'sem etiqueta' });
  assert.deepEqual(fat({ ...m, ras_estado: 'etiqueta' }, { magaluFresca: true }).etiqueta, { emitida: true });
});

test('sem etiqueta de Raia e Magalu só vira alerta 1 h depois da nota', () => {
  const raia = fat({ ras_estado: '50', prazo: AMANHA_FIM, faturado: '2026-12-15T14:30:00Z' });
  assert.equal(raia.etiqueta, null);
  assert.equal(raia.alerta, false);
  const m = { pedido_id: 'MGZ-2', marketplace: 'Magalu', fonte: 'magalu', prazo: AMANHA_FIM, faturado: '2026-12-15T14:30:00Z' };
  assert.equal(fat({ ...m, ras_estado: 'faturado' }, { magaluFresca: true }).etiqueta, null);
});

test('rastreio: código e link da VTEX; sem código, link do canal; link só http(s)', () => {
  const url = 'https://status.ondeestameupedido.com/x/1';
  assert.deepEqual(fat({ rastreio_codigo: 'AB1', rastreio_link: url }).rastreio, { codigo: 'AB1', link: url });
  assert.deepEqual(fat({ rastreio_codigo: null, rastreio_link: null, ras_link: url }).rastreio, { codigo: null, link: url });
  assert.deepEqual(fat({ rastreio_codigo: 'AB1', rastreio_link: null, ras_link: url }).rastreio, { codigo: 'AB1', link: url });
  assert.deepEqual(fat({ rastreio_codigo: 'AB1', rastreio_link: 'javascript:alert(1)' }).rastreio, { codigo: 'AB1', link: null });
  assert.equal(fat({ rastreio_codigo: null, rastreio_link: 'ftp://x', ras_link: '  ' }).rastreio, null);
  assert.equal(fat({}).rastreio, null);
});

test('rastreio: a faturar não tem; despachado hoje mantém', () => {
  assert.equal(linhaDoAberto(aberto(), AGORA, FUSO).rastreio, null);
  const d = fat({ coletado_em: '2026-12-15T14:00:00Z', rastreio_codigo: 'AB1', rastreio_link: null });
  assert.equal(d.etapa, 'despachado');
  assert.deepEqual(d.rastreio, { codigo: 'AB1', link: null });
});

test('rastreio: sem código da VTEX usa o código do canal (Amazon)', () => {
  const sc = 'https://sellercentral.amazon.com.br/orders-v3/order/701-1';
  assert.deepEqual(fat({ rastreio_codigo: null, ras_codigo: 'TBR1', ras_link: sc }).rastreio, { codigo: 'TBR1', link: sc });
  assert.deepEqual(fat({ rastreio_codigo: 'VTEX1', ras_codigo: 'TBR1' }).rastreio, { codigo: 'VTEX1', link: null });
});

test('aguardando liberação: cinza, sem prazo, sem alerta, fora das contagens e depois dos demais', () => {
  const l = linhaDoAberto(aberto({ pedido_id: 'PVL-1', status: 'waiting-ffmt-authorization', prazo: ONTEM_FIM, chegou_atrasado: true }), AGORA, FUSO);
  assert.equal(l.status, 'Aguardando liberação');
  assert.equal(l.liberacao, true);
  assert.equal(l.tom, 'neutro');
  assert.equal(l.alerta, false);
  assert.equal(l.prazo, null);
  assert.equal(l.etapa, 'a_faturar');
  const normal = linhaDoAberto(aberto({ pedido_id: 'A-2', prazo: AMANHA_FIM }), AGORA, FUSO);
  assert.deepEqual(ordenar([l, normal]).map((x) => x.pedido_id), ['A-2', 'PVL-1']);
  const c = contarEtapas([l, normal]);
  assert.equal(c.a_faturar, 1);
  assert.equal(c.pendentes, 1);
  assert.equal(c.alertas, 0);
});

test('rastreio: entrega do canal (Amazon DBA, Raia) ignora o pacote da VTEX que só repete a NF', () => {
  const loja = 'http://rastreamento.loja.com.br/#/tracking/408080';
  const falso = { nf: '408080', rastreio_codigo: '408080', rastreio_link: loja };
  const sc = 'https://sellercentral.amazon.com.br/orders-v3/order/1';
  const dba = { ...falso, pedido_id: 'MZN-1_DBA' };
  assert.deepEqual(rastreioDoFaturado({ ...dba, fonte: 'amazon', ras_codigo: 'TBR1', ras_link: sc }), { codigo: 'TBR1', link: sc });
  assert.equal(rastreioDoFaturado({ ...dba, fonte: null }), null);
  const raia = { ...falso, pedido_id: 'RDM-1', fonte: 'raia' };
  assert.deepEqual(rastreioDoFaturado({ ...raia, ras_link: 'https://t.x/1' }), { codigo: null, link: 'https://t.x/1' });
  assert.equal(rastreioDoFaturado(raia), null);
  // Link de verdade na VTEX continua valendo; na entrega da loja, a NF é mesmo o código.
  assert.deepEqual(rastreioDoFaturado({ ...raia, rastreio_codigo: null, rastreio_link: 'https://t.x/2' }), { codigo: null, link: 'https://t.x/2' });
  assert.deepEqual(rastreioDoFaturado({ ...falso, pedido_id: 'VNC-1', fonte: 'bisturi_express' }), { codigo: '408080', link: loja });
});

test('transportadora: nome da doca da VTEX (vtex:fob_…) dá lugar à do canal', () => {
  const doca = 'vtex:fob_1e6b1ee';
  assert.equal(fat({ pedido_id: 'MZN-1_DBA', transportadora: doca, ras_transportadora: 'Amazon' }).transportadora, 'Amazon');
  assert.equal(fat({ pedido_id: 'MZN-1_DBA', transportadora: doca, ras_transportadora: null }).transportadora, 'Amazon');
  assert.equal(fat({ pedido_id: 'RDM-1', fonte: 'raia', transportadora: doca, ras_transportadora: 'Total Express' }).transportadora, 'Total Express');
  assert.equal(fat({ pedido_id: 'RDM-1', transportadora: doca }).transportadora, null);
  assert.equal(fat({ transportadora: 'BISTURI EXPRESS RJ', ras_transportadora: 'Outra' }).transportadora, 'BISTURI EXPRESS RJ');
});
