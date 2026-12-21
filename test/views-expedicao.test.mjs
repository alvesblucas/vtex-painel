import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  filtrar, textoDesde, textoPrazo, textoEtiquetaExp, apelidoTransportadora, htmlTabela, htmlQuadros, CABECALHO,
  paginar, modoTvDaUrl, POR_PAGINA, TROCA_MS, RECARGA_MS, CONFERE_MS,
} from '../public/js/views/expedicao.js';

const AGORA = Date.parse('2026-12-15T15:00:00Z'); // 12:00 local
const FUSO = -3;
const linha = (extra = {}) => ({
  pedido_id: 'A-1', marketplace: 'Raia', nf: null, transportadora: null, etapa: 'a_faturar', status: 'A faturar',
  tom: 'neutro', alerta: false, desde: { tipo: 'entrou', em: '2026-12-15T12:12:00Z' }, prazo: '2026-12-17T02:59:59.000Z',
  magalu14h: false, etiqueta: null, rastreio: null, devolucao: null, ...extra,
});

test('filtrar por etapa, marketplace e alerta', () => {
  const ls = [
    linha({ pedido_id: 'A' }),
    linha({ pedido_id: 'B', etapa: 'aguardando', marketplace: 'Amazon', alerta: true }),
    linha({ pedido_id: 'C', etapa: 'despachado' }),
  ];
  const ids = (f) => filtrar(ls, f).map((l) => l.pedido_id);
  assert.deepEqual(ids({}), ['A', 'B', 'C']);
  assert.deepEqual(ids({ etapa: 'pendentes' }), ['A', 'B']);
  assert.deepEqual(ids({ etapa: 'despachado' }), ['C']);
  assert.deepEqual(ids({ marketplace: 'Amazon' }), ['B']);
  assert.deepEqual(ids({ soAlerta: true }), ['B']);
});

test('busca por pedido ou por uma das NFs, sem diferenciar maiúsculas', () => {
  const ls = [linha({ pedido_id: 'MZN-701-8318449', nf: '404968, 404970' }), linha({ pedido_id: 'RDM-2612', nf: '500001' })];
  const ids = (busca) => filtrar(ls, { busca }).map((l) => l.pedido_id);
  assert.deepEqual(ids('404970'), ['MZN-701-8318449']);
  assert.deepEqual(ids('mzn-701'), ['MZN-701-8318449']);
  assert.deepEqual(ids('  rdm '), ['RDM-2612']);
  assert.deepEqual(ids(''), ['MZN-701-8318449', 'RDM-2612']);
});

test('textoDesde', () => {
  assert.equal(textoDesde(linha(), AGORA, FUSO), 'Entrou hoje 09:12');
  assert.equal(textoDesde(linha({ desde: { tipo: 'entrou', em: '2026-12-14T12:12:00Z' } }), AGORA, FUSO), 'Entrou 14/12 09:12');
  assert.equal(textoDesde(linha({ desde: { tipo: 'faturado', em: '2026-12-15T13:05:00Z' } }), AGORA, FUSO), 'Faturado hoje 10:05');
  assert.equal(textoDesde(linha({ desde: { tipo: 'faturado', em: '2026-12-14T13:05:00Z' } }), AGORA, FUSO), 'Faturado 14/12');
  assert.equal(textoDesde(linha({ desde: { tipo: 'saiu', em: '2026-12-15T14:40:00Z' } }), AGORA, FUSO), 'Saiu às 11:40');
});

test('textoPrazo', () => {
  assert.equal(textoPrazo(linha({ prazo: '2026-12-15T02:59:59.000Z' }), AGORA, FUSO), 'Vencido 14/12');
  assert.equal(textoPrazo(linha({ prazo: '2026-12-16T02:59:59.000Z' }), AGORA, FUSO), 'Hoje');
  assert.equal(textoPrazo(linha({ prazo: '2026-12-15T17:00:00.000Z', magalu14h: true }), AGORA, FUSO), 'Hoje até 14h');
  assert.equal(textoPrazo(linha(), AGORA, FUSO), 'Amanhã');
  assert.equal(textoPrazo(linha({ prazo: '2026-12-19T02:59:59.000Z' }), AGORA, FUSO), '18/12');
  assert.equal(textoPrazo(linha({ prazo: null }), AGORA, FUSO), '—');
  assert.equal(textoPrazo(linha({ etapa: 'despachado' }), AGORA, FUSO), '—');
});

test('textoEtiquetaExp: liberada, a partir de quando, problema; vazio sem etiqueta', () => {
  assert.equal(textoEtiquetaExp(null, AGORA, FUSO), '');
  assert.equal(textoEtiquetaExp({ libera: '2026-12-14T19:00:00.000Z', liberada: true }, AGORA, FUSO), 'Etiqueta liberada');
  assert.equal(textoEtiquetaExp({ libera: '2026-12-15T19:00:00.000Z', liberada: false }, AGORA, FUSO), 'Etiqueta hoje às 16:00');
  assert.equal(textoEtiquetaExp({ problema: 'sem etiqueta' }, AGORA, FUSO), 'Sem etiqueta');
  assert.equal(textoEtiquetaExp({ problema: 'cancelada' }, AGORA, FUSO), 'Etiqueta cancelada');
  assert.equal(textoEtiquetaExp({ emitida: true }, AGORA, FUSO), 'Etiqueta emitida');
});

test('etiqueta emitida na tabela com a classe de ok', () => {
  const html = htmlTabela([linha({ etiqueta: { emitida: true } })], AGORA, FUSO);
  assert.match(html, /<td class="exp-et-ok">Etiqueta emitida<\/td>/);
});

test('apelidoTransportadora', () => {
  assert.equal(apelidoTransportadora('ECTBR'), 'Correios');
  assert.equal(apelidoTransportadora('Transp Y'), 'Transp Y');
  assert.equal(apelidoTransportadora(null), '—');
});

test('htmlTabela: 9 colunas na ordem, escapa HTML, só o prazo tem tom', () => {
  assert.deepEqual(CABECALHO, ['Pedido', 'NF', 'Canal', 'Transp.', 'Status', 'Etiqueta', 'Rastreio', 'Desde', 'Prazo de envio']);
  const html = htmlTabela([
    linha({ pedido_id: '<b>X</b>', tom: 'vermelho', prazo: '2026-12-15T02:59:59.000Z', alerta: true }),
    linha({ pedido_id: 'Y', devolucao: 'parcial' }),
  ], AGORA, FUSO);
  for (const c of CABECALHO) assert.ok(html.includes(`>${c}</th>`), c);
  assert.ok(html.includes('&lt;b&gt;X&lt;/b&gt;'));
  assert.ok(!html.includes('<b>X</b>'));
  assert.equal((html.match(/class="exp-vermelho"/g) ?? []).length, 1);
  assert.equal((html.match(/exp-tom-vermelho/g) ?? []).length, 1);
  assert.ok(html.includes('devolução parcial'));
});

test('htmlTabela vazia mostra a mensagem', () => {
  assert.ok(htmlTabela([], AGORA, FUSO, 'Nada aqui.').includes('Nada aqui.'));
});

test('htmlQuadros: 4 botões com número e aria-pressed no atual', () => {
  const html = htmlQuadros({ pendentes: 5, a_faturar: 3, aguardando: 2, despachado: 7, alertas: 1 }, 'aguardando');
  for (const t of ['Pendentes', 'A faturar', 'Aguardando coleta', 'Despachados hoje']) assert.ok(html.includes(t), t);
  assert.equal((html.match(/<button/g) ?? []).length, 4);
  assert.equal((html.match(/aria-pressed="true"/g) ?? []).length, 1);
  assert.ok(/data-etapa="aguardando"[^>]*aria-pressed="true"/.test(html));
  assert.ok(html.includes('>7<'));
});

test('paginar: 40 linhas em páginas de 15', () => {
  const ls = Array.from({ length: 40 }, (_, i) => i);
  assert.deepEqual(paginar(ls, 3), { itens: ls.slice(30), pagina: 3, total: 3 });
  assert.deepEqual(paginar(ls, 1).itens, ls.slice(0, 15));
  assert.equal(POR_PAGINA, 15);
  assert.equal(TROCA_MS, 15000);
  assert.equal(RECARGA_MS, 300000);
  assert.equal(CONFERE_MS, 60000);
});

test('paginar: página fora do intervalo volta à 1', () => {
  const ls = Array.from({ length: 40 }, (_, i) => i);
  assert.equal(paginar(ls, 4).pagina, 1);
  assert.equal(paginar(ls, 0).pagina, 1);
  assert.deepEqual(paginar(ls, 4).itens, ls.slice(0, 15));
});

test('paginar lista vazia', () => {
  assert.deepEqual(paginar([], 1), { itens: [], pagina: 1, total: 1 });
  assert.deepEqual(paginar([], 5), { itens: [], pagina: 1, total: 1 });
});

test('modoTvDaUrl', () => {
  assert.equal(modoTvDaUrl('#pedidos/expedicao?tv=1'), true);
  assert.equal(modoTvDaUrl('#pedidos/expedicao'), false);
  assert.equal(modoTvDaUrl('#pedidos/expedicao?tv=0'), false);
  assert.equal(modoTvDaUrl(''), false);
});

test('cancelado aparece em Pendentes e em Aguardando coleta, esmaecido', () => {
  const c = linha({ pedido_id: 'C', etapa: 'cancelado', status: 'Cancelado', tom: 'neutro' });
  const ls = [linha({ pedido_id: 'A', etapa: 'aguardando' }), c, linha({ pedido_id: 'D', etapa: 'despachado' })];
  assert.deepEqual(filtrar(ls, { etapa: 'pendentes' }).map((l) => l.pedido_id), ['A', 'C']);
  assert.deepEqual(filtrar(ls, { etapa: 'aguardando' }).map((l) => l.pedido_id), ['A', 'C']);
  assert.deepEqual(filtrar(ls, { etapa: 'aguardando', soAlerta: true }).map((l) => l.pedido_id), []);
  const html = htmlTabela([c], Date.now(), -3, '');
  assert.match(html, /<tr class="exp-cancelado">/);
  assert.match(html, /exp-st-cancelado">Cancelado</);
});

test('rastreio no PC: código com link, só link vira "Ver rastreio", sem dado "—"', () => {
  const url = 'https://t.co/a?b=1&c="x"';
  const html = htmlTabela([
    linha({ pedido_id: 'C', rastreio: { codigo: 'AB1', link: url } }),
    linha({ pedido_id: 'L', rastreio: { codigo: null, link: 'https://t.co/z' } }),
    linha({ pedido_id: 'S', rastreio: { codigo: 'SO1', link: null } }),
    linha({ pedido_id: 'N' }),
  ], AGORA, FUSO);
  assert.ok(html.includes('<td class="exp-ras"><a href="https://t.co/a?b=1&amp;c=&quot;x&quot;" target="_blank" rel="noopener noreferrer">AB1</a></td>'));
  assert.ok(html.includes('<td class="exp-ras"><a href="https://t.co/z" target="_blank" rel="noopener noreferrer">Ver rastreio</a></td>'));
  assert.ok(html.includes('<td class="exp-ras">SO1</td>'));
  assert.equal((html.match(/<td class="exp-ras">—<\/td>/g) ?? []).length, 1);
});

test('rastreio na TV: só o código, sem link; só link vira "—"', () => {
  const html = htmlTabela([
    linha({ pedido_id: 'C', rastreio: { codigo: 'AB1', link: 'https://t.co/a' } }),
    linha({ pedido_id: 'L', rastreio: { codigo: null, link: 'https://t.co/z' } }),
  ], AGORA, FUSO, '', { tv: true });
  assert.ok(!html.includes('<a '));
  assert.ok(html.includes('<td class="exp-ras">AB1</td>'));
  assert.ok(html.includes('<td class="exp-ras">—</td>'));
});
