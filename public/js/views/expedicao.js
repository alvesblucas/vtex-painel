// Pedidos › Expedição: cada pedido de marketplace que ainda depende do estoque (a faturar -> aguardando coleta) e os
// despachados hoje, para a TV ou o PC do estoque. Os dados vêm prontos de /api/pedidos/expedicao; filtro, busca e
// páginas ficam no navegador.
import { esc, int, pill, quando } from '../ui.js';
import { bloco } from './comum.js';
import { textoEtiqueta, rotuloAtualizado } from './pedidos.js';

export const CABECALHO = ['Pedido', 'NF', 'Canal', 'Transp.', 'Status', 'Etiqueta', 'Desde', 'Prazo de envio'];
export const RECARGA_MS = 300_000;
const QUADROS = [['pendentes', 'Pendentes'], ['a_faturar', 'A faturar'], ['aguardando', 'Aguardando coleta'], ['despachado', 'Despachados hoje']];
const APELIDOS = { ECTBR: 'Correios' };

const diaLocal = (ms, fuso) => new Date(ms + fuso * 3_600_000).toISOString().slice(0, 10);
const hora = (iso, fuso) => quando(iso, fuso).slice(-5);
const data = (iso, fuso) => quando(iso, fuso).slice(0, 5);

export function filtrar(linhas, { etapa = '', marketplace = '', busca = '', soAlerta = false } = {}) {
  const q = busca.trim().toLowerCase();
  return linhas.filter((l) => {
    if (etapa === 'pendentes' ? l.etapa === 'despachado' : etapa && l.etapa !== etapa) return false;
    if (marketplace && l.marketplace !== marketplace) return false;
    if (soAlerta && !l.alerta) return false;
    if (q && !String(l.pedido_id).toLowerCase().includes(q) && !String(l.nf ?? '').split(',').some((n) => n.trim().includes(q))) return false;
    return true;
  });
}

export function textoDesde(l, agoraMs, fuso) {
  const em = l.desde?.em;
  if (!em || Number.isNaN(Date.parse(em))) return '—';
  if (l.desde.tipo === 'saiu') return `Saiu às ${hora(em, fuso)}`;
  const hoje = diaLocal(Date.parse(em), fuso) === diaLocal(agoraMs, fuso);
  if (l.desde.tipo === 'faturado') return hoje ? `Faturado hoje ${hora(em, fuso)}` : `Faturado ${data(em, fuso)}`;
  return `Entrou ${hoje ? 'hoje' : data(em, fuso)} ${hora(em, fuso)}`;
}

export function textoPrazo(l, agoraMs, fuso) {
  if (l.etapa === 'despachado' || !l.prazo || Number.isNaN(Date.parse(l.prazo))) return '—';
  const p = Date.parse(l.prazo);
  if (p < agoraMs) return `Vencido ${data(l.prazo, fuso)}`;
  const dia = diaLocal(p, fuso);
  if (dia === diaLocal(agoraMs, fuso)) return l.magalu14h ? 'Hoje até 14h' : 'Hoje';
  if (dia === diaLocal(agoraMs + 86_400_000, fuso)) return 'Amanhã';
  return data(l.prazo, fuso);
}

export function textoEtiquetaExp(etiqueta, agoraMs, fuso) {
  if (!etiqueta) return '';
  if (etiqueta.problema === 'sem etiqueta') return 'Sem etiqueta';
  if (etiqueta.problema) return 'Etiqueta cancelada';
  return textoEtiqueta(etiqueta, fuso, agoraMs);
}

export const apelidoTransportadora = (nome) => (nome ? APELIDOS[nome] ?? nome : '—');

const classeEtiqueta = (e) => (e?.problema ? 'exp-et-problema' : e?.liberada ? 'exp-et-ok' : 'exp-et');
const classeStatus = (l) => (l.status === 'Sem despacho' ? 'exp-st-alerta' : `exp-st-${l.etapa}`);

function linhaHtml(l, agoraMs, fuso) {
  const parcial = l.devolucao === 'parcial' ? ` ${pill('aviso', 'devolução parcial')}` : '';
  return `<tr${l.tom === 'vermelho' && l.etapa !== 'despachado' ? ' class="exp-vermelho"' : ''}>
    <td class="exp-pedido">${esc(l.pedido_id)}${parcial}</td>
    <td>${esc(l.nf ?? '—')}</td>
    <td>${esc(l.marketplace)}</td>
    <td>${esc(apelidoTransportadora(l.transportadora))}</td>
    <td><span class="exp-st ${classeStatus(l)}">${esc(l.status)}</span></td>
    <td class="${classeEtiqueta(l.etiqueta)}">${esc(textoEtiquetaExp(l.etiqueta, agoraMs, fuso))}</td>
    <td>${esc(textoDesde(l, agoraMs, fuso))}</td>
    <td class="exp-prazo exp-tom-${l.etapa === 'despachado' ? 'neutro' : l.tom}">${esc(textoPrazo(l, agoraMs, fuso))}</td>
  </tr>`;
}

export function htmlTabela(linhas, agoraMs, fuso, vazio = 'Nenhum pedido.') {
  if (!linhas.length) return `<p class="muted exp-vazio">${esc(vazio)}</p>`;
  return `<div class="tabela-wrap"><table class="exp-tabela">
    <thead><tr>${CABECALHO.map((c) => `<th scope="col">${esc(c)}</th>`).join('')}</tr></thead>
    <tbody>${linhas.map((l) => linhaHtml(l, agoraMs, fuso)).join('')}</tbody>
  </table></div>`;
}

export function htmlQuadros(contagem, etapaAtual) {
  return QUADROS.map(([id, rotulo]) => `<button type="button" class="exp-quadro" data-etapa="${id}" aria-pressed="${id === etapaAtual}">
    <span class="exp-quadro-n">${int(contagem?.[id] ?? 0)}</span><span class="exp-quadro-r">${esc(rotulo)}</span></button>`).join('');
}

const htmlChips = (nomes, atual) => ['', ...nomes].map((n) => `<button type="button" class="exp-chip" data-mkt="${esc(n)}" aria-pressed="${n === atual}">${esc(n || 'Todos')}</button>`).join('');

function vazioDe(dados, filtros) {
  if (!dados.atualizado) return 'Coleta de despacho ainda não concluída.';
  return filtros.etapa || filtros.marketplace || filtros.busca || filtros.soAlerta ? 'Nenhum pedido com estes filtros.' : 'Nenhum pedido pendente.';
}

// Monta a sub-aba em `el`. Devolve a promessa da 1ª carga (para o render da aba esperar).
export function montar(el, ctx, fuso) {
  el.innerHTML = `
    <section class="card secao exp" aria-labelledby="t-exp">
      <div class="card-head"><h2 id="t-exp">Expedição</h2><span class="sub" data-e="atualizado"></span></div>
      <div class="exp-quadros" data-e="quadros"></div>
      <div class="exp-barra">
        <div class="exp-chips" data-e="chips" aria-label="Marketplace"></div>
        <label class="exp-busca"><span>Buscar pedido ou NF</span><input type="search" data-e="busca" autocomplete="off"></label>
        <label class="exp-alerta"><input type="checkbox" data-e="alerta"> Só com alerta</label>
      </div>
      <div data-e="lista"></div>
    </section>`;
  const e = (k) => el.querySelector(`[data-e="${k}"]`);
  const filtros = { etapa: 'pendentes', marketplace: '', busca: '', soAlerta: false };
  let dados = null;
  const pintar = () => {
    if (!dados) return;
    const agora = Date.now();
    const linhas = dados.linhas ?? [];
    e('quadros').innerHTML = htmlQuadros(dados.contagem ?? {}, filtros.etapa);
    const nomes = [...new Set(linhas.map((l) => l.marketplace))].sort((x, y) => x.localeCompare(y, 'pt-BR'));
    if (filtros.marketplace && !nomes.includes(filtros.marketplace)) filtros.marketplace = '';
    e('chips').innerHTML = htmlChips(nomes, filtros.marketplace);
    e('atualizado').textContent = rotuloAtualizado(dados.atualizado, agora, fuso);
    e('lista').innerHTML = htmlTabela(filtrar(linhas, filtros), agora, fuso, vazioDe(dados, filtros));
  };
  e('quadros').addEventListener('click', (ev) => {
    const b = ev.target.closest('button[data-etapa]');
    if (!b) return;
    filtros.etapa = b.dataset.etapa;
    pintar();
  });
  e('chips').addEventListener('click', (ev) => {
    const b = ev.target.closest('button[data-mkt]');
    if (!b) return;
    filtros.marketplace = b.dataset.mkt;
    pintar();
  });
  e('busca').addEventListener('input', (ev) => { filtros.busca = ev.target.value; pintar(); });
  e('alerta').addEventListener('change', (ev) => { filtros.soAlerta = ev.target.checked; pintar(); });

  const carregar = () => ctx.api('/api/pedidos/expedicao');
  const timer = setInterval(async () => {
    if (!ctx.vivo()) { clearInterval(timer); return; }
    try {
      const d = await carregar();
      if (ctx.vivo()) { dados = d; pintar(); }
    } catch { /* mantém a última lista; tenta de novo na próxima */ }
  }, RECARGA_MS);
  return bloco(e('lista'), ctx, { carregar, pintar: (d) => { dados = d; pintar(); } });
}
