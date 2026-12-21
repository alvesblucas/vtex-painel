// Pedidos › Expedição: cada pedido de marketplace que ainda depende do estoque (a faturar -> aguardando coleta) e os
// despachados hoje, para a TV ou o PC do estoque. Os dados vêm prontos de /api/pedidos/expedicao; filtro, busca e
// páginas ficam no navegador.
import { esc, int, pill, quando } from '../ui.js';
import { bloco } from './comum.js';
import { lerHash, montarHash } from '../estado.js';
import { textoEtiqueta, rotuloAtualizado } from './pedidos.js';

export const CABECALHO = ['Pedido', 'NF', 'Canal', 'Transp.', 'Status', 'Etiqueta', 'Rastreio', 'Desde', 'Prazo de envio'];
export const RECARGA_MS = 300_000; // relê a lista inteira no máximo a cada 5 min (prazos recalculados)
export const CONFERE_MS = 60_000; // a cada 1 min pergunta se houve coleta nova (1 linha lida no banco)
const QUADROS = [['pendentes', 'Pendentes'], ['a_faturar', 'A faturar'], ['aguardando', 'Aguardando coleta'], ['despachado', 'Despachados hoje']];
const APELIDOS = { ECTBR: 'Correios' };

const diaLocal = (ms, fuso) => new Date(ms + fuso * 3_600_000).toISOString().slice(0, 10);
const hora = (iso, fuso) => quando(iso, fuso).slice(-5);
const data = (iso, fuso) => quando(iso, fuso).slice(0, 5);

export function filtrar(linhas, { etapa = '', marketplace = '', busca = '', soAlerta = false } = {}) {
  const q = busca.trim().toLowerCase();
  return linhas.filter((l) => {
    // Cancelado (Amazon) aparece junto dos que aguardam coleta, para o estoque não enviar.
    const e = l.etapa === 'cancelado' ? 'aguardando' : l.etapa;
    if (etapa === 'pendentes' ? e === 'despachado' : etapa && e !== etapa) return false;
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
  if (etiqueta.emitida) return 'Etiqueta emitida';
  return textoEtiqueta(etiqueta, fuso, agoraMs);
}

export const apelidoTransportadora = (nome) => (nome ? APELIDOS[nome] ?? nome : '—');

const classeEtiqueta = (e) => (e?.problema ? 'exp-et-problema' : e?.emitida || e?.liberada ? 'exp-et-ok' : 'exp-et');
const classeStatus = (l) => (l.liberacao ? 'exp-st-liberacao' : l.status === 'Sem despacho' ? 'exp-st-alerta' : `exp-st-${l.etapa}`);

// Rastreio: no PC o código (ou "Ver rastreio", sem código) abre o link em outra aba; na TV só o código. O link já
// chega só http(s) (expedicao-regras.mjs) e vai escapado no atributo.
export function celulaRastreio(r, tv = false) {
  const texto = r?.codigo ?? (!tv && r?.link ? 'Ver rastreio' : '—');
  if (tv || !r?.link) return esc(texto);
  return `<a href="${esc(r.link)}" target="_blank" rel="noopener noreferrer">${esc(texto)}</a>`;
}

function linhaHtml(l, agoraMs, fuso, tv) {
  const parcial = l.devolucao === 'parcial' ? ` ${pill('aviso', 'devolução parcial')}` : '';
  const classe = l.etapa === 'cancelado' ? 'exp-cancelado' : l.liberacao ? 'exp-liberacao' : l.tom === 'vermelho' && l.etapa !== 'despachado' ? 'exp-vermelho' : '';
  return `<tr${classe ? ` class="${classe}"` : ''}>
    <td class="exp-pedido">${esc(l.pedido_id)}${parcial}</td>
    <td>${esc(l.nf ?? '—')}</td>
    <td>${esc(l.marketplace)}</td>
    <td>${esc(apelidoTransportadora(l.transportadora))}</td>
    <td><span class="exp-st ${classeStatus(l)}">${esc(l.status)}</span></td>
    <td class="${classeEtiqueta(l.etiqueta)}">${esc(textoEtiquetaExp(l.etiqueta, agoraMs, fuso))}</td>
    <td class="exp-ras">${celulaRastreio(l.rastreio, tv)}</td>
    <td>${esc(textoDesde(l, agoraMs, fuso))}</td>
    <td class="exp-prazo exp-tom-${l.etapa === 'despachado' ? 'neutro' : l.tom}">${esc(textoPrazo(l, agoraMs, fuso))}</td>
  </tr>`;
}

export function htmlTabela(linhas, agoraMs, fuso, vazio = 'Nenhum pedido.', { tv = false } = {}) {
  if (!linhas.length) return `<p class="muted exp-vazio">${esc(vazio)}</p>`;
  return `<div class="tabela-wrap"><table class="exp-tabela">
    <thead><tr>${CABECALHO.map((c) => `<th scope="col">${esc(c)}</th>`).join('')}</tr></thead>
    <tbody>${linhas.map((l) => linhaHtml(l, agoraMs, fuso, tv)).join('')}</tbody>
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

export const POR_PAGINA = 15;
export const TROCA_MS = 15_000;

// Página fora do intervalo volta à 1; lista vazia é "página 1 de 1".
export function paginar(linhas, pagina, porPagina = POR_PAGINA) {
  const total = Math.max(1, Math.ceil(linhas.length / porPagina));
  const p = Number.isInteger(pagina) && pagina >= 1 && pagina <= total ? pagina : 1;
  return { itens: linhas.slice((p - 1) * porPagina, p * porPagina), pagina: p, total };
}

export function modoTvDaUrl(hash) {
  const texto = String(hash ?? '');
  const i = texto.indexOf('?');
  return i >= 0 && new URLSearchParams(texto.slice(i + 1)).get('tv') === '1';
}

const ROTULO_ETAPA = Object.fromEntries(QUADROS);

// Monta a sub-aba em `el`. Devolve a promessa da 1ª carga (para o render da aba esperar).
export function montar(el, ctx, fuso) {
  el.innerHTML = `
    <section class="card secao exp" aria-labelledby="t-exp">
      <div class="card-head">
        <h2 id="t-exp">Expedição <span class="exp-tv-filtro" data-e="tv-filtro"></span></h2>
        <span class="sub" data-e="atualizado"></span>
        <button type="button" class="exp-btn-tv" data-e="tv">Modo TV</button>
      </div>
      <div class="exp-quadros" data-e="quadros"></div>
      <div class="exp-barra">
        <div class="exp-chips" data-e="chips" aria-label="Marketplace"></div>
        <label class="exp-busca"><span>Buscar pedido ou NF</span><input type="search" data-e="busca" autocomplete="off"></label>
        <label class="exp-alerta"><input type="checkbox" data-e="alerta"> Só com alerta</label>
      </div>
      <div data-e="lista"></div>
      <div class="exp-paginas" data-e="paginas"></div>
    </section>`;
  const e = (k) => el.querySelector(`[data-e="${k}"]`);
  // Etapa, marketplace, alerta e Modo TV vêm da URL e voltam para ela (a TV reabre no mesmo filtro).
  const lido = lerHash(window.location.hash);
  const filtros = { etapa: lido.etapa ?? 'pendentes', marketplace: lido.mkt ?? '', busca: '', soAlerta: Boolean(lido.alerta) };
  e('alerta').checked = filtros.soAlerta;
  let dados = null;
  let pagina = 1;
  let tv = false;
  let timerTv = null;

  const pintar = () => {
    if (!dados) return;
    const agora = Date.now();
    const linhas = dados.linhas ?? [];
    e('quadros').innerHTML = htmlQuadros(dados.contagem ?? {}, filtros.etapa);
    const nomes = [...new Set(linhas.map((l) => l.marketplace))].sort((x, y) => x.localeCompare(y, 'pt-BR'));
    if (filtros.marketplace && !nomes.includes(filtros.marketplace)) filtros.marketplace = '';
    e('chips').innerHTML = htmlChips(nomes, filtros.marketplace);
    e('atualizado').textContent = rotuloAtualizado(dados.atualizado, agora, fuso);
    const pg = paginar(filtrar(linhas, filtros), pagina);
    pagina = pg.pagina;
    e('lista').innerHTML = htmlTabela(pg.itens, agora, fuso, vazioDe(dados, filtros), { tv });
    e('paginas').innerHTML = pg.total > 1 || tv
      ? `<button type="button" data-pg="-1" aria-label="Página anterior"${tv ? ' hidden' : ''}>‹</button>
         <span>Página ${pg.pagina} de ${pg.total}</span>
         <button type="button" data-pg="1" aria-label="Próxima página"${tv ? ' hidden' : ''}>›</button>`
      : '';
    e('tv-filtro').textContent = tv ? `· ${ROTULO_ETAPA[filtros.etapa] ?? ''}${filtros.marketplace ? ` · ${filtros.marketplace}` : ''}${filtros.soAlerta ? ' · só com alerta' : ''}` : '';
  };
  const gravarUrl = () => {
    const h = montarHash('pedidos', lerHash(window.location.hash).filtros, 'expedicao',
      { etapa: filtros.etapa, mkt: filtros.marketplace, alerta: filtros.soAlerta, tv });
    if (h !== window.location.hash) window.history.replaceState(null, '', h);
  };
  const mudar = (fn) => { fn(); pagina = 1; gravarUrl(); pintar(); };
  e('quadros').addEventListener('click', (ev) => {
    const b = ev.target.closest('button[data-etapa]');
    if (b) mudar(() => { filtros.etapa = b.dataset.etapa; });
  });
  e('chips').addEventListener('click', (ev) => {
    const b = ev.target.closest('button[data-mkt]');
    if (b) mudar(() => { filtros.marketplace = b.dataset.mkt; });
  });
  e('busca').addEventListener('input', (ev) => mudar(() => { filtros.busca = ev.target.value; }));
  e('alerta').addEventListener('change', (ev) => mudar(() => { filtros.soAlerta = ev.target.checked; }));
  e('paginas').addEventListener('click', (ev) => {
    const b = ev.target.closest('button[data-pg]');
    if (!b) return;
    pagina += Number(b.dataset.pg);
    if (pagina < 1) pagina = paginar(filtrar(dados?.linhas ?? [], filtros), 1).total;
    pintar();
  });

  // ---------- Modo TV ----------
  const aoTecla = (ev) => { if (ev.key === 'Escape') sairTv(); };
  const aoTelaCheia = () => { if (!document.fullscreenElement && tv) sairTv(); };
  function entrarTv({ telaCheia }) {
    tv = true;
    document.body.classList.add('exp-tv');
    e('tv').textContent = 'Sair do modo TV';
    gravarUrl();
    if (telaCheia) document.documentElement.requestFullscreen?.().catch(() => {});
    document.addEventListener('keydown', aoTecla);
    document.addEventListener('fullscreenchange', aoTelaCheia);
    clearInterval(timerTv);
    timerTv = setInterval(() => {
      if (!ctx.vivo()) { sairTv(); return; }
      pagina += 1; // passou do fim: paginar volta à 1
      pintar();
    }, TROCA_MS);
    pintar();
  }
  function sairTv() {
    if (!tv) return;
    tv = false;
    clearInterval(timerTv);
    document.body.classList.remove('exp-tv');
    document.removeEventListener('keydown', aoTecla);
    document.removeEventListener('fullscreenchange', aoTelaCheia);
    if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
    if (ctx.vivo()) {
      e('tv').textContent = 'Modo TV';
      gravarUrl();
      pagina = 1;
      pintar();
    }
  }
  e('tv').addEventListener('click', () => (tv ? sairTv() : entrarTv({ telaCheia: true })));
  if (modoTvDaUrl(window.location.hash)) entrarTv({ telaCheia: false }); // tela cheia exige um clique

  let lidoEm = Date.now();
  const carregar = async () => { const d = await ctx.api('/api/pedidos/expedicao'); lidoEm = Date.now(); return d; };
  const timer = setInterval(async () => {
    if (!ctx.vivo()) { clearInterval(timer); sairTv(); return; }
    try {
      const desde = Date.now() - lidoEm < RECARGA_MS && dados?.atualizado
        ? `?desde=${encodeURIComponent(dados.atualizado)}` : '';
      const d = await ctx.api(`/api/pedidos/expedicao${desde}`);
      if (d?.mudou === false) { if (ctx.vivo()) pintar(); return; }
      lidoEm = Date.now();
      if (ctx.vivo()) { dados = d; pintar(); }
    } catch { /* mantém a última lista; tenta de novo na próxima */ }
  }, CONFERE_MS);
  return bloco(e('lista'), ctx, { carregar, pintar: (d) => { dados = d; pintar(); } });
}
