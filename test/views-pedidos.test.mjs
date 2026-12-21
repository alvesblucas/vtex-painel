import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ROTULO_SITUACAO, mensagemVazia, rotuloAtualizado, itensCartoes, rotuloStatus, filtrarPorMarketplace, contarSituacoes, textoFaturado, linhaPedido, CABECALHO_LISTA, textoEtiqueta, linhaCasoSite, itemDuplicado, itensCartoesSite, textoAzul, mensagemVaziaSite, itensSubPedidos, itensCartoesRastreio, htmlResultadoRastreio, CABECALHO_RASTREIO, linhaRastreio, textoConsultado, OPCOES_SITUACAO_RASTREIO, htmlListaRastreio, htmlDetalheRastreio, filtrarRastreio } from '../public/js/views/pedidos.js';

const AGORA = Date.parse('2026-12-07T15:00:00Z');
const em = (min) => new Date(AGORA + min * 60000).toISOString();

test('rótulos de situação e fonte', () => {
  assert.deepEqual(ROTULO_SITUACAO, { atrasado: 'Atrasado', hoje: 'Vence hoje', amanha: 'Vence amanhã', no_prazo: 'No prazo', sem_regra: 'Sem regra', faturado: 'Aguardando coleta', faturado_atrasado: 'Faturado com atraso', coletado: 'Coletado', nao_coletado: 'Não coletado', levar_agencia: 'Levar à agência', levar_agencia_hoje: 'Levar à agência até 14h', nao_entregue_agencia: 'Não entregue na agência', na_agencia: 'Na agência', magalu_sem_dado: 'Sem dado da Magalu', be_em_entrega: 'Em entrega', be_aguardando_saida: 'Aguardando saída', be_saiu: 'Saiu para entrega', be_sem_baixa: 'Sem baixa', be_atrasado: 'Entrega atrasada', be_entregue: 'Entregue', devolvido: 'Devolvido', cancelado: 'Cancelado', aguardando_liberacao: 'Aguardando liberação' });
});

test('mensagemVazia: coleta ainda não concluída x lista realmente vazia', () => {
  assert.equal(mensagemVazia(null), 'Coleta de despacho ainda não concluída.');
  assert.equal(mensagemVazia(undefined), 'Coleta de despacho ainda não concluída.');
  assert.equal(mensagemVazia('2026-12-07T15:00:00Z'), 'Nenhum pedido de marketplace aguardando faturamento.');
});

test('rotuloAtualizado: hora se for hoje (dia local), data e hora se não', () => {
  assert.equal(rotuloAtualizado(null, AGORA, -3), '');
  assert.equal(rotuloAtualizado('2026-12-07T14:30:00Z', AGORA, -3), 'Atualizado às 11:30');
  assert.equal(rotuloAtualizado('2026-12-06T14:30:00Z', AGORA, -3), 'Atualizado em 06/12 às 11:30');
  // 02:00Z de 08/12 ainda é 07/12 23:00 no fuso local
  assert.equal(rotuloAtualizado('2026-12-08T02:00:00Z', Date.parse('2026-12-08T02:30:00Z'), -3), 'Atualizado às 23:00');
});

test('cartões: rótulo curto e subtítulo de chegada atrasada; sem dados mostra traço', () => {
  const lista = itensCartoes({ chegou_atrasado: 2 }, true);
  const c = lista.find((i) => i.contagem === 'desp-chegou_atrasado');
  assert.equal(c.rotulo, 'Chegada atrasada');
  assert.equal(c.sub, 'chegaram à VTEX horas após a compra');
  assert.equal(c.valor, '2');
  const vazio = itensCartoes({}, false);
  assert.ok(vazio.every((i) => i.valor === '—'));
});

test('rotuloStatus traduz e mantém desconhecido', () => {
  assert.equal(rotuloStatus('handling'), 'Em manuseio');
  assert.equal(rotuloStatus('ready-for-handling'), 'Pronto p/ manuseio');
  assert.equal(rotuloStatus('payment-approved'), 'Pagamento aprovado');
  assert.equal(rotuloStatus('invoiced'), 'Faturado');
  assert.equal(rotuloStatus('xyz-novo'), 'xyz-novo');
});

test('filtrarPorMarketplace e contarSituacoes', () => {
  const ps = [
    { marketplace: 'Amazon', situacao: 'hoje', chegou_atrasado: true },
    { marketplace: 'Raia', situacao: 'faturado', chegou_atrasado: false },
    { marketplace: 'Raia', situacao: 'faturado_atrasado', chegou_atrasado: false },
  ];
  assert.equal(filtrarPorMarketplace(ps, '').length, 3);
  assert.equal(filtrarPorMarketplace(ps, 'Raia').length, 2);
  assert.deepEqual(contarSituacoes(ps), { atrasado: 0, hoje: 1, amanha: 0, sem_regra: 0, chegou_atrasado: 1, faturado: 2, coletado: 0, nao_coletado: 0, nao_entregue_agencia: 0, levar_agencia_hoje: 0 });
});

test('cartões: Aguardando coleta no lugar de Sem regra', () => {
  const r = itensCartoes({ faturado: 3 }, true).map((i) => i.rotulo);
  assert.deepEqual(r, ['Atrasados', 'Vencem hoje', 'Vencem amanhã', 'Faturados', 'Chegada atrasada']);
  assert.equal(itensCartoes({ faturado: 3 }, true)[3].sub, 'aguardando coleta');
});

test('mensagemVazia com filtro ativo', () => {
  assert.equal(mensagemVazia('2026-12-07T15:00:00Z', 'Raia'), 'Nenhum pedido deste marketplace.');
});

test('textoFaturado: hora do faturamento (dia local); outro dia mostra a data', () => {
  const agora = Date.parse('2026-12-08T17:00:00Z'); // 14:00 BRT
  assert.equal(textoFaturado('2026-12-08T14:32:00Z', agora, -3), 'Faturado às 11:32');
  assert.equal(textoFaturado('2026-12-08T01:30:00Z', agora, -3), 'Faturado em 07/12 às 22:30');
  assert.equal(textoFaturado(null, agora, -3), 'Faturado');
});

test('lista compacta: 6 colunas, sem tempo restante e sem origem do prazo', () => {
  assert.deepEqual(CABECALHO_LISTA, ['Marketplace', 'Pedido', 'Compra', 'Prazo', 'Status', 'Situação']);
  const agora = Date.parse('2026-12-08T17:00:00Z');
  const aberto = linhaPedido({ marketplace: 'Panvel', pedido_id: 'PVL-1', compra: '2026-12-07T22:37:00Z', prazo: '2026-12-09T02:59:00Z', prazo_fonte: 'regra', status: 'handling', situacao: 'hoje', chegou_atrasado: false }, agora, -3);
  assert.equal((aberto.match(/<td/g) || []).length, 6);
  assert.doesNotMatch(aberto, /calculado|do marketplace|faltam/);
  assert.match(aberto, /08\/12 23:59/);
  assert.match(aberto, /Em manuseio/);
  const fat = linhaPedido({ marketplace: 'Raia', pedido_id: 'RDM-1', compra: '2026-12-07T22:37:00Z', prazo: '2026-12-09T02:59:00Z', prazo_fonte: 'regra', status: 'invoiced', situacao: 'faturado', faturado: '2026-12-08T14:32:00Z', chegou_atrasado: false }, agora, -3);
  assert.match(fat, /Faturado às 11:32/);
  assert.match(fat, /class="faturado"/);
});

test('etiqueta da Amazon na linha: liberada ou a partir de quando', () => {
  const agora = Date.parse('2026-11-16T20:00:00Z');
  assert.equal(textoEtiqueta({ libera: '2026-11-16T19:00:00.000Z', liberada: true }, -3, agora), 'Etiqueta liberada');
  assert.equal(textoEtiqueta({ libera: '2026-11-16T19:00:00.000Z', liberada: false }, -3, agora - 3 * 3600000), 'Etiqueta hoje às 16:00');
  assert.equal(textoEtiqueta({ libera: '2026-11-17T19:00:00.000Z', liberada: false }, -3, agora), 'Etiqueta amanhã às 16:00');
  assert.equal(textoEtiqueta({ libera: '2026-11-18T19:00:00.000Z', liberada: false }, -3, agora), 'Etiqueta 18/11 às 16:00');
  assert.equal(textoEtiqueta(null, -3, agora), '');
  const base = { marketplace: 'Amazon', pedido_id: 'MZN-1', compra: '2026-11-16T12:00:00Z', prazo: '2026-11-19T02:59:59Z', prazo_fonte: 'marketplace', status: 'handling', situacao: 'no_prazo', chegou_atrasado: false };
  const espera = linhaPedido({ ...base, etiqueta: { libera: '2026-11-17T19:00:00.000Z', liberada: false } }, agora, -3);
  assert.equal((espera.match(/<td/g) || []).length, 6);
  assert.match(espera, /Etiqueta amanhã às 16:00/);
  const ok = linhaPedido({ ...base, etiqueta: { libera: '2026-11-16T19:00:00.000Z', liberada: true } }, agora, -3);
  assert.match(ok, /st-ok[^]*Etiqueta liberada/);
  const outro = linhaPedido({ ...base, marketplace: 'Panvel', pedido_id: 'PVL-1', etiqueta: null }, agora, -3);
  assert.doesNotMatch(outro, /Etiqueta/);
});

const ADMIN = 'https://tfchmj.myvtex.com/admin/orders/';
const CASO = { tipo: 'travado', pedido_id: '1672001026661-01', etapa: 'handling', rotulo: 'Em manuseio (separação/NF)', horas: 6.2, desde: '2026-12-08T11:05:00.000Z', frete: null, chave: '1672001026661-01:handling', conferido: null };

test('linhaCasoSite: link só com admin, horas úteis, botão Conferido', () => {
  const l = linhaCasoSite(CASO, ADMIN, -3);
  assert.match(l, /href="https:\/\/tfchmj\.myvtex\.com\/admin\/orders\/1672001026661-01" target="_blank" rel="noopener"/);
  assert.match(l, /Em manuseio \(separação\/NF\)/);
  assert.match(l, /6,2h úteis/);
  assert.match(l, /08\/12 08:05/);
  assert.match(l, /data-chave="1672001026661-01:handling" data-conferido="true"[^>]*>Conferido</);
  assert.doesNotMatch(l, /class="conferido"/);
  assert.doesNotMatch(linhaCasoSite(CASO, null, -3), /href=/);
  const sem = linhaCasoSite({ ...CASO, tipo: 'sem_rastreio', etapa: 'invoiced', rotulo: 'Faturado sem rastreio', frete: 'Jadlog' }, ADMIN, -3);
  assert.match(sem, /Faturado sem rastreio \(Jadlog\)/);
});

test('linhaCasoSite conferido: Desfazer, quem e quando, classe conferido', () => {
  const l = linhaCasoSite({ ...CASO, conferido: { quem: 'gestao@exemplo.com', quando: '2026-12-08T17:10:00.000Z' } }, ADMIN, -3);
  assert.match(l, /class="conferido"/);
  assert.match(l, /Conferido por gestao às 14:10/);
  assert.match(l, /data-conferido="false"[^>]*>Desfazer</);
});

test('itemDuplicado: um link por pedido, diferença em horas e botão', () => {
  const d = itemDuplicado({ grupo: 'A-01+B-01+C-01', pedidos: ['A-01', 'B-01', 'C-01'], minutos: 180, chave: 'dup:A-01+B-01+C-01', conferido: null }, ADMIN);
  assert.equal((d.match(/<a /g) || []).length, 3);
  assert.match(d, /3h00 de diferença/);
  assert.match(d, /data-chave="dup:A-01\+B-01\+C-01"/);
  assert.match(itemDuplicado({ grupo: 'A+B', pedidos: ['A', 'B'], minutos: 45, chave: 'dup:A+B', conferido: null }, null), /45 min de diferença/);
});

test('textoAzul, mensagemVaziaSite e itensCartoesSite', () => {
  assert.equal(textoAzul(0), '');
  assert.equal(textoAzul(4), 'Azul Cargo: 4 faturado(s) sem rastreio na VTEX — o rastreio deles está na sub-aba Rastreio');
  assert.equal(mensagemVaziaSite(null), 'Coleta dos pedidos do site ainda não concluída.');
  assert.equal(mensagemVaziaSite('2026-12-08T15:00:00Z'), 'Nenhum pedido do site travado, sem rastreio ou duplicado.');
  const sem = itensCartoesSite({ travado: 2, sem_rastreio: 1, duplicado: 0 }, false);
  assert.deepEqual(sem.map((i) => [i.rotulo, i.valor]), [['Travados', '—'], ['Sem rastreio', '—'], ['Duplicados', '—']]);
  const com = itensCartoesSite({ travado: 2, sem_rastreio: 1, duplicado: 0 }, true);
  assert.deepEqual(com.map((i) => i.valor), ['2', '1', '0']);
});

test('itemDuplicado com conferido herdado: Desfazer usa a chave do grupo conferido', () => {
  const d = itemDuplicado({ grupo: 'B+C', pedidos: ['B', 'C'], minutos: 60, chave: 'dup:B+C', conferido: { quem: 'g@x.com', quando: '2026-12-08T17:10:00.000Z', chave: 'dup:A+B+C' } }, null, -3);
  assert.match(d, /data-chave="dup:A\+B\+C" data-conferido="false"/);
});

test('itensSubPedidos: Site = não conferidos, Marketplaces = atrasados + vencem hoje, Histórico sem número', () => {
  const itens = itensSubPedidos({ travado: 1, sem_rastreio: 2, duplicado: 1 }, { atrasado: 3, hoje: 2, amanha: 9 }, { atrasado: 2, problema: 1, transito: 40 });
  assert.deepEqual(itens, [
    { id: 'site', rotulo: 'Site', n: 4, alerta: true },
    { id: 'marketplaces', rotulo: 'Marketplaces', n: 5, alerta: true },
    { id: 'expedicao', rotulo: 'Expedição' },
    { id: 'rastreio', rotulo: 'Rastreio', n: 3, alerta: true },
    { id: 'historico', rotulo: 'Histórico dos marketplaces' },
  ]);
  assert.equal(itensSubPedidos(null, null, null)[3].n, undefined);
  const vazio = itensSubPedidos(null, null);
  assert.equal(vazio[0].n, undefined);
  assert.equal(vazio[1].n, undefined);
  assert.equal(itensSubPedidos({ travado: 0, sem_rastreio: 0, duplicado: 0 }, { atrasado: 0, hoje: 0 })[0].alerta, false);
});

test('itensCartoesRastreio: rótulos e traço sem coleta', () => {
  const c = { aguardando: 2, transito: 30, saiu: 4, atrasado: 1, problema: 0, entregues_hoje: 9 };
  assert.deepEqual(itensCartoesRastreio(c, true).map((x) => [x.rotulo, x.valor]), [
    ['Aguardando coleta', '2'], ['Em trânsito', '30'], ['Saiu para entrega', '4'], ['Atrasados', '1'], ['Problema na entrega', '0'], ['Entregues hoje', '9'],
  ]);
  assert.ok(itensCartoesRastreio(c, false).every((x) => x.valor === '—'));
  assert.deepEqual(CABECALHO_RASTREIO, ['Pedido', 'Canal', 'Transportadora', 'NF', 'Situação', 'Último evento', 'Previsão']);
});

test('htmlResultadoRastreio: escapa, mostra prazo, link de copiar e casos sem Intelipost', () => {
  const base = {
    pedido_id: 'PVL-1-01', canal: 'Panvel', transportadora: 'Azul Cargo', metodo: 'Azul Cargo Standard', nf: '000403581',
    situacao: 'transito', rotulo: 'Em trânsito', ultimo_evento: 'Campinas <script>x</script>', ultimo_evento_em: em(-60),
    previsao: em(60 * 24), atrasado: false, entregue_com_atraso: false, entregue_em: null,
    link: 'https://status.ondeestameupedido.com/tracking/abc', comprovante: null,
    historico: [{ em: em(-60), estado: 'Em trânsito', mensagem: 'Campinas' }], consultado: em(-10),
  };
  const h = htmlResultadoRastreio(base, -3);
  assert.ok(!h.includes('<script>'));
  assert.ok(h.includes('&lt;script&gt;'));
  assert.ok(h.includes('no prazo'));
  assert.match(h, /data-copiar="https:\/\/status\.ondeestameupedido\.com\/tracking\/abc"/);
  assert.ok(h.includes('Copiar link de rastreio'));
  assert.ok(h.includes('Histórico (1 evento)'));
  assert.ok(htmlResultadoRastreio({ ...base, atrasado: true }, -3).includes('atrasado'));
  const ent = htmlResultadoRastreio({ ...base, situacao: 'entregue', rotulo: 'Entregue', entregue_em: em(-30), entregue_com_atraso: true, comprovante: 'https://s3-storage.intelipost.com.br/x.png' }, -3);
  assert.ok(ent.includes('entregue com atraso'));
  assert.ok(ent.includes('Comprovante de entrega'));
  assert.ok(!htmlResultadoRastreio({ ...base, link: null }, -3).includes('data-copiar'));
  const fora = htmlResultadoRastreio({ ...base, situacao: 'fora', rotulo: 'Não está na Intelipost', transportadora: null, link: null, historico: [] }, -3);
  assert.ok(fora.includes('Não está na Intelipost'));
  assert.ok(!fora.includes('data-copiar'));
});

test('textoConsultado: hora se hoje, data se outro dia, aviso de sem atualização', () => {
  assert.equal(textoConsultado(em(-10), AGORA, -3), 'consultado às 11:50');
  assert.equal(textoConsultado(em(-60 * 26), AGORA, -3), 'consultado em 06/12 às 10:00');
  assert.equal(textoConsultado(em(-60 * 24 * 3), AGORA, -3, true), 'sem atualização há 3 dias');
  assert.equal(textoConsultado(null, AGORA, -3), 'ainda não consultado');
});

test('linhaRastreio: aguardando coleta mostra há quantas horas úteis', () => {
  const r = { pedido_id: 'A-01', canal: 'Site', transportadora: 'Azul Cargo', nf: '1', situacao: 'aguardando', rotulo: 'Aguardando coleta', ultimo_evento: null, previsao: null, atrasado: false, horas_uteis: 5.5 };
  assert.ok(linhaRastreio(r, -3).includes('faturado há 5,5h úteis'));
});

test('resultado "fora": canal com & escapado uma vez só', () => {
  const h = htmlResultadoRastreio({ pedido_id: 'X-01', canal: 'A & B', transportadora: null, nf: '1', situacao: 'fora', rotulo: 'Não está na Intelipost' }, -3);
  assert.ok(h.includes('A &amp; B'));
  assert.ok(!h.includes('&amp;amp;'));
});

test('itensSubPedidos: Rastreio usa alerta (atrasado ou problema sem contar 2x)', () => {
  const r = itensSubPedidos(null, null, { atrasado: 1, problema: 1, alerta: 1 }).find((i) => i.id === 'rastreio');
  assert.equal(r.n, 1);
});

test('filtro de situação tem "Ainda não consultado"', () => {
  assert.ok(OPCOES_SITUACAO_RASTREIO.some(([v, t]) => v === 'pendente' && t === 'Ainda não consultado'));
});

test('htmlListaRastreio mostra até o limite e oferece mostrar mais', () => {
  const r = (i) => ({ pedido_id: `P-${i}`, canal: 'Site', transportadora: 'Jadlog', nf: '1', situacao: 'transito', rotulo: 'Em trânsito', ultimo_evento: null, previsao: null, atrasado: false });
  const pedidos = Array.from({ length: 5 }, (_, i) => r(i));
  const h = htmlListaRastreio(pedidos, -3, 3);
  assert.equal((h.match(/<tr>/g) ?? []).length - 1, 3);
  assert.match(h, /data-mais-rastreio/);
  assert.match(h, /Mostrar mais \(2 restantes\)/);
  assert.ok(!htmlListaRastreio(pedidos, -3, 10).includes('data-mais-rastreio'));
});

test('linhaRastreio: número do pedido é botão que abre o detalhe', () => {
  const r = { pedido_id: 'A"-01', canal: 'Site', transportadora: 'Jadlog', nf: '1', situacao: 'transito', rotulo: 'Em trânsito', ultimo_evento: null, previsao: null, atrasado: false };
  const h = linhaRastreio(r, -3);
  assert.match(h, /<button type="button" class="link-pedido" data-detalhe-rastreio="A&quot;-01">A&quot;-01<\/button>/);
});

test('htmlDetalheRastreio: usa o resultado exato do pedido; sem ele, mensagem', () => {
  const base = { canal: 'Site', transportadora: 'Jadlog', nf: '1', situacao: 'transito', rotulo: 'Em trânsito', historico: [] };
  const res = [{ ...base, pedido_id: '1682-01' }, { ...base, pedido_id: '1682-02', transportadora: 'Correios' }];
  const h = htmlDetalheRastreio(res, '1682-02', -3);
  assert.match(h, /Pedido 1682-02/);
  assert.ok(h.includes('Correios'));
  assert.ok(!h.includes('Pedido 1682-01'));
  assert.equal(htmlDetalheRastreio(res, '9999-01', -3), '<p class="muted">Não foi possível carregar este pedido.</p>');
  assert.equal(htmlDetalheRastreio(undefined, '9999-01', -3), '<p class="muted">Não foi possível carregar este pedido.</p>');
});

test('Marketplaces: coletado e não coletado na linha, na contagem e no número da sub-aba', () => {
  const agora = Date.parse('2026-12-09T18:00:00Z');
  const base = { marketplace: 'Panvel', pedido_id: 'PVL-1-01', compra: '2026-12-08T12:00:00Z', prazo: '2026-12-09T20:00:00Z', status: 'invoiced', faturado: '2026-12-09T13:00:00Z' };
  const col = linhaPedido({ ...base, situacao: 'coletado', coletado_em: '2026-12-09T17:20:00Z' }, agora, -3);
  assert.match(col, /Coletado às 14:20/);
  assert.match(col, /st-ok[^>]*><i[^>]*><\/i>Coletado</);
  assert.match(linhaPedido({ ...base, situacao: 'coletado', coletado_em: null }, agora, -3), />Coletado</);
  const nc = linhaPedido({ ...base, situacao: 'nao_coletado' }, agora, -3);
  assert.match(nc, /st-erro[^>]*><i[^>]*><\/i>Não coletado</);
  assert.match(nc, /Faturado às 10:00/);
  const c = contarSituacoes([{ situacao: 'coletado' }, { situacao: 'nao_coletado' }, { situacao: 'faturado' }]);
  assert.equal(c.faturado, 2);
  assert.equal(c.coletado, 1);
  assert.equal(c.nao_coletado, 1);
  const mkt = itensSubPedidos(null, { atrasado: 1, hoje: 1, nao_coletado: 2 }).find((i) => i.id === 'marketplaces');
  assert.equal(mkt.n, 4);
});

test('Marketplaces: situações da Magalu (agência e retirada)', () => {
  assert.equal(ROTULO_SITUACAO.levar_agencia, 'Levar à agência');
  assert.equal(ROTULO_SITUACAO.levar_agencia_hoje, 'Levar à agência até 14h');
  assert.equal(ROTULO_SITUACAO.nao_entregue_agencia, 'Não entregue na agência');
  assert.equal(ROTULO_SITUACAO.na_agencia, 'Na agência');
  assert.equal(ROTULO_SITUACAO.magalu_sem_dado, 'Sem dado da Magalu');
  const agora = Date.parse('2026-12-11T17:30:00Z');
  const base = { marketplace: 'Magalu', pedido_id: 'MGZ-1', compra: '2026-12-10T19:00:00Z', prazo: '2026-12-11T17:00:00Z', status: 'invoiced', faturado: '2026-12-11T12:00:00Z' };
  assert.match(linhaPedido({ ...base, situacao: 'nao_entregue_agencia' }, agora, -3), /st-erro[^>]*><i[^>]*><\/i>Não entregue na agência</);
  assert.match(linhaPedido({ ...base, situacao: 'levar_agencia_hoje' }, agora, -3), /st-aviso[^>]*><i[^>]*><\/i>Levar à agência até 14h</);
  assert.match(linhaPedido({ ...base, situacao: 'levar_agencia' }, agora, -3), /st-ok[^>]*><i[^>]*><\/i>Levar à agência</);
  const ag = linhaPedido({ ...base, situacao: 'na_agencia', na_agencia_em: '2026-12-11T13:10:00Z' }, agora, -3);
  assert.match(ag, /Na agência às 10:10/);
  assert.match(ag, /class="faturado"/);
  assert.match(linhaPedido({ ...base, situacao: 'magalu_sem_dado' }, agora, -3), /st-fora[^>]*><i[^>]*><\/i>Sem dado da Magalu</);
  const c = contarSituacoes(['levar_agencia', 'levar_agencia_hoje', 'nao_entregue_agencia', 'na_agencia', 'magalu_sem_dado', 'coletado'].map((situacao) => ({ situacao })));
  assert.equal(c.faturado, 5);
  assert.equal(c.nao_entregue_agencia, 1);
  assert.equal(c.levar_agencia_hoje, 1);
  assert.equal(c.coletado, 1);
  const mkt = itensSubPedidos(null, { atrasado: 1, hoje: 0, nao_coletado: 1, nao_entregue_agencia: 2, levar_agencia_hoje: 1 }).find((i) => i.id === 'marketplaces');
  assert.equal(mkt.n, 5);
  assert.ok(!itensCartoes({ faturado: 1 }, true).some((i) => i.rotulo === 'Não entregue na agência'));
  const cart = itensCartoes({ nao_entregue_agencia: 2 }, true).find((i) => i.rotulo === 'Não entregue na agência');
  assert.equal(cart.numero, 2);
});

// ---------- Bisturi Express ----------
const BE = { pedido_id: 'B-01', canal: 'Site', transportadora: 'Bisturi Express NIT', nf: '1', situacao: 'transito', fonte: 'bisturi_express',
  ultimo_evento: null, ultimo_evento_em: null, previsao: em(-60 * 24), nf_emissao: '2026-12-05T13:10:00Z', atrasado: false, entregue_com_atraso: false };

test('linhaRastreio de Bisturi Express: pílulas pelas noites, sem a pílula extra', () => {
  const sem = linhaRastreio({ ...BE, be: 'sem_baixa', rotulo: 'Sem baixa' }, -3);
  assert.match(sem, /st-aviso"><i aria-hidden="true"><\/i>Sem baixa/);
  assert.ok(!sem.includes('>atrasado<'));
  const atr = linhaRastreio({ ...BE, be: 'atrasado', rotulo: 'Atrasado', atrasado: true }, -3);
  assert.match(atr, /st-erro"><i aria-hidden="true"><\/i>Atrasado/);
  assert.ok(!atr.includes('>atrasado<'));
  const emEnt = linhaRastreio({ ...BE, be: 'em_entrega', rotulo: 'Em entrega' }, -3);
  assert.match(emEnt, /st-fora"><i aria-hidden="true"><\/i>Em entrega/);
  assert.ok(emEnt.includes('faturado 05/12 10:10'));
  const saiu = linhaRastreio({ ...BE, situacao: 'saiu', be: 'saiu', rotulo: 'Saiu para entrega', coletado_em: '2026-12-07T11:46:00Z', ultimo_evento: 'Saiu para entrega', ultimo_evento_em: '2026-12-07T11:46:00Z' }, -3);
  assert.match(saiu, /st-ok"><i aria-hidden="true"><\/i>Saiu para entrega/);
  assert.ok(saiu.includes('saiu às 08:46'));
});

test('gaveta de Bisturi Express: baixa em vez de entregue no prazo; saída com a hora', () => {
  const ent = htmlResultadoRastreio({ ...BE, situacao: 'entregue', be: 'entregue', rotulo: 'Entregue', entregue_em: '2026-12-11T23:03:00Z',
    historico: [{ em: '2026-12-11T23:03:00Z', estado: 'entregue', mensagem: 'Baixa no Winthor' }], link: 'https://rastreamento.bisturi.com.br/#/tracking/1' }, -3);
  assert.ok(ent.includes('Baixa em 11/12'));
  assert.ok(ent.includes('A hora da entrega não vem do Winthor. Baixa vista em 11/12.'));
  assert.ok(!ent.includes('entregue no prazo'));
  const saiu = htmlResultadoRastreio({ ...BE, situacao: 'saiu', be: 'saiu', rotulo: 'Saiu para entrega', coletado_em: '2026-12-07T11:46:00Z', historico: [] }, -3);
  assert.ok(saiu.includes('Saiu para entrega em 07/12 08:46'));
  assert.ok(!saiu.includes('no prazo'));
});

test('filtro de situação e de transportadora com Bisturi Express', () => {
  assert.deepEqual(OPCOES_SITUACAO_RASTREIO.find(([v]) => v === 'sem_baixa'), ['sem_baixa', 'Sem baixa (Bisturi Express)']);
  const lista = [
    { pedido_id: 'a', situacao: 'transito', fonte: 'bisturi_express', be: 'sem_baixa', atrasado: false, transportadora: 'Bisturi Express NIT' },
    { pedido_id: 'b', situacao: 'transito', fonte: 'bisturi_express', be: 'atrasado', atrasado: true, transportadora: 'Bisturi Express SG' },
    { pedido_id: 'c', situacao: 'transito', fonte: 'intelipost', be: null, atrasado: true, transportadora: 'Azul Cargo' },
  ];
  const ids = (x) => x.map((p) => p.pedido_id);
  assert.deepEqual(ids(filtrarRastreio(lista, 'sem_baixa', '')), ['a']);
  assert.deepEqual(ids(filtrarRastreio(lista, 'atrasado', '')), ['b', 'c']);
  assert.deepEqual(ids(filtrarRastreio(lista, '', 'be')), ['a', 'b']);
  assert.deepEqual(ids(filtrarRastreio(lista, 'atrasado', 'Azul Cargo')), ['c']);
  assert.deepEqual(ids(filtrarRastreio(lista, '', '')), ['a', 'b', 'c']);
});

test('Marketplaces: situações da Bisturi Express', () => {
  assert.equal(ROTULO_SITUACAO.be_em_entrega, 'Em entrega');
  assert.equal(ROTULO_SITUACAO.be_sem_baixa, 'Sem baixa');
  assert.equal(ROTULO_SITUACAO.be_atrasado, 'Entrega atrasada');
  assert.equal(ROTULO_SITUACAO.be_entregue, 'Entregue');
  assert.equal(ROTULO_SITUACAO.be_aguardando_saida, 'Aguardando saída');
  assert.equal(ROTULO_SITUACAO.be_saiu, 'Saiu para entrega');
  const c = contarSituacoes([{ situacao: 'be_sem_baixa' }, { situacao: 'be_atrasado' }, { situacao: 'faturado' }]);
  assert.equal(c.faturado, 1);
  const agora = Date.parse('2026-12-12T12:00:00Z');
  const l = linhaPedido({ marketplace: 'Venâncio', pedido_id: 'VNC-1', compra: '2026-12-08T22:37:00Z', prazo: '2026-12-09T20:00:00Z', prazo_fonte: 'regra', status: 'invoiced', situacao: 'be_sem_baixa', faturado: '2026-12-09T15:00:00Z', chegou_atrasado: false }, agora, -3);
  assert.match(l, /st-aviso"><i aria-hidden="true"><\/i>Sem baixa/);
  assert.match(l, /class="faturado"/);
  const atr = linhaPedido({ marketplace: 'Venâncio', pedido_id: 'VNC-2', compra: '2026-12-08T22:37:00Z', prazo: '2026-12-09T20:00:00Z', prazo_fonte: 'regra', status: 'invoiced', situacao: 'be_atrasado', faturado: '2026-12-09T15:00:00Z', chegou_atrasado: false }, agora, -3);
  assert.match(atr, /st-erro"><i aria-hidden="true"><\/i>Entrega atrasada/);
});

test('devolução: Marketplaces mostra Devolvido esmaecido e fora da contagem; parcial ganha a marca', () => {
  const agora = Date.parse('2026-12-09T18:00:00Z');
  const base = { marketplace: 'Pague Menos', pedido_id: 'PGM-1-01', compra: '2026-12-08T12:00:00Z', prazo: '2026-12-09T20:00:00Z', status: 'invoiced', faturado: '2026-12-09T13:00:00Z' };
  const dv = linhaPedido({ ...base, situacao: 'devolvido', devolucao: 'total' }, agora, -3);
  assert.match(dv, /<tr class="faturado">/);
  assert.match(dv, /st-fora[^>]*><i[^>]*><\/i>Devolvido</);
  assert.ok(!dv.includes('devolução parcial'));
  const pa = linhaPedido({ ...base, situacao: 'nao_coletado', devolucao: 'parcial' }, agora, -3);
  assert.match(pa, /st-aviso[^>]*><i[^>]*><\/i>devolução parcial</);
  const c = contarSituacoes([{ situacao: 'devolvido' }, { situacao: 'faturado' }]);
  assert.equal(c.faturado, 1);
});

test('devolução: Rastreio com pílula Devolvido, marca parcial, filtro e card da busca', () => {
  const base = { canal: 'Pague Menos', transportadora: 'Total', nf: '402037', ultimo_evento: null, previsao: null, atrasado: false, historico: [] };
  const dv = { ...base, pedido_id: 'PGM-1', situacao: 'devolvido', rotulo: 'Devolvido', devolucao: 'total', be: null };
  const pa = { ...base, pedido_id: 'RDM-2', situacao: 'aguardando', rotulo: 'Aguardando coleta', devolucao: 'parcial', be: null };
  assert.match(linhaRastreio(dv, -3), /st-fora[^>]*><i[^>]*><\/i>Devolvido</);
  assert.match(linhaRastreio(pa, -3), /st-aviso[^>]*><i[^>]*><\/i>devolução parcial</);
  assert.ok(OPCOES_SITUACAO_RASTREIO.some(([v, t]) => v === 'devolvido' && t === 'Devolvidos'));
  assert.deepEqual(filtrarRastreio([dv, pa], 'devolvido', '').map((p) => p.pedido_id), ['PGM-1']);
  const card = htmlResultadoRastreio(dv, -3);
  assert.match(card, /nota de entrada/);
  assert.ok(!/sem atualização/.test(card));
});
