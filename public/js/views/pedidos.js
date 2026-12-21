// Pedidos: os do site travados, sem rastreio ou duplicados (com Conferido), o que falta faturar dos
// marketplaces (prazo de despacho), o rastreio da Intelipost (busca do atendimento + lista da logística) e o
// histórico de prazo por marketplace.
import { esc, int, num1, pill, quando } from '../ui.js';
import { bloco, cartoesEsqueleto, estrutura, htmlSubAbas, pintarFileira, semDados } from './comum.js';
import { gavetaLeitura } from './modal.js';
import { montar as montarExpedicao } from './expedicao.js';

export const ROTULO_SITUACAO = {
  atrasado: 'Atrasado', hoje: 'Vence hoje', amanha: 'Vence amanhã', no_prazo: 'No prazo', sem_regra: 'Sem regra',
  faturado: 'Aguardando coleta', faturado_atrasado: 'Faturado com atraso', coletado: 'Coletado', nao_coletado: 'Não coletado',
  // Magalu: a Bisturi leva à agência até as 14h (aviso às 13h); a Magalu retira lá.
  levar_agencia: 'Levar à agência', levar_agencia_hoje: 'Levar à agência até 14h', nao_entregue_agencia: 'Não entregue na agência',
  na_agencia: 'Na agência', magalu_sem_dado: 'Sem dado da Magalu',
  // Bisturi Express (entrega própria): pelas noites sem baixa do Winthor; "Entrega atrasada" para não confundir com o
  // atraso do faturamento.
  be_em_entrega: 'Em entrega', be_aguardando_saida: 'Aguardando saída', be_saiu: 'Saiu para entrega', be_sem_baixa: 'Sem baixa',
  be_atrasado: 'Entrega atrasada', be_entregue: 'Entregue',
  // Devolução total depois de faturar (nota de entrada na VTEX): não vai sair, fica esmaecido e fora das contagens.
  devolvido: 'Devolvido',
  // Cancelado na Amazon depois de faturar: não vai sair, fica esmaecido e fora das contagens.
  cancelado: 'Cancelado',
  // Canal ainda não liberou (pagamento não confirmado): sem prazo nem alerta até a liberação.
  aguardando_liberacao: 'Aguardando liberação',
};
const PILULA = { atrasado: 'erro', sem_regra: 'erro', hoje: 'aviso', faturado: 'ok', faturado_atrasado: 'aviso', coletado: 'ok', nao_coletado: 'erro',
  levar_agencia: 'ok', levar_agencia_hoje: 'aviso', nao_entregue_agencia: 'erro', na_agencia: 'ok',
  be_aguardando_saida: 'aviso', be_saiu: 'ok', be_sem_baixa: 'aviso', be_atrasado: 'erro', be_entregue: 'ok' }; // as demais: neutra (fora)
// Faturados (linha esmaecida, status com a hora da nota); os que aguardam coleta contam no cartão Faturados.
const MAGALU = ['levar_agencia', 'levar_agencia_hoje', 'nao_entregue_agencia', 'na_agencia', 'magalu_sem_dado'];
const BISTURI_EXPRESS = ['be_em_entrega', 'be_aguardando_saida', 'be_saiu', 'be_sem_baixa', 'be_atrasado', 'be_entregue'];
const FATURADO = new Set(['faturado', 'faturado_atrasado', 'coletado', 'nao_coletado', 'devolvido', 'cancelado', ...MAGALU, ...BISTURI_EXPRESS]);
// Devolução parcial: o resto da mercadoria ainda sai; só marca a linha.
const marcaParcial = (p) => (p.devolucao === 'parcial' ? ` ${pill('aviso', 'devolução parcial')}` : '');
const AGUARDA_COLETA = new Set(['faturado', 'faturado_atrasado', 'nao_coletado', ...MAGALU]);
const A_PARTE = new Set(['coletado', 'nao_coletado', 'nao_entregue_agencia', 'levar_agencia_hoje']); // contam também à parte

// Status da OMS em português; código desconhecido aparece cru.
export const ROTULO_STATUS = {
  'order-created': 'Pedido criado', 'order-accepted': 'Pedido aceito', 'on-order-completed': 'Pedido concluído',
  'payment-pending': 'Pagamento pendente', 'waiting-for-order-authorization': 'Aguardando autorização',
  'approve-payment': 'Aprovando pagamento', 'payment-approved': 'Pagamento aprovado', 'window-to-cancel': 'Janela de cancelamento',
  'ready-for-handling': 'Pronto p/ manuseio', 'start-handling': 'Iniciando manuseio', handling: 'Em manuseio',
  'waiting-for-seller-decision': 'Aguardando vendedor', 'waiting-for-sellers-confirmation': 'Aguardando confirmação',
  'waiting-ffmt-authorization': 'Aguardando autorização de envio', invoiced: 'Faturado',
};
export const rotuloStatus = (codigo) => ROTULO_STATUS[codigo] ?? String(codigo ?? '');

export const filtrarPorMarketplace = (pedidos, marketplace) => (marketplace ? pedidos.filter((p) => p.marketplace === marketplace) : pedidos);

// Mesma contagem da API, refeita no navegador depois do filtro.
export function contarSituacoes(pedidos) {
  const c = { atrasado: 0, hoje: 0, amanha: 0, sem_regra: 0, chegou_atrasado: 0, faturado: 0, coletado: 0, nao_coletado: 0, nao_entregue_agencia: 0, levar_agencia_hoje: 0 };
  for (const p of pedidos) {
    if (AGUARDA_COLETA.has(p.situacao)) c.faturado++;
    if (A_PARTE.has(p.situacao)) c[p.situacao]++;
    else if (!FATURADO.has(p.situacao) && p.situacao in c) c[p.situacao]++;
    if (p.chegou_atrasado) c.chegou_atrasado++;
  }
  return c;
}

// Status dos faturados com a hora da nota ("Faturado às HH:MM"; outro dia leva a data).
export function textoFaturado(faturadoIso, agoraMs, fuso, verbo = 'Faturado') {
  const ms = Date.parse(faturadoIso ?? '');
  if (Number.isNaN(ms)) return verbo;
  const [data, hora] = quando(faturadoIso, fuso).split(' ');
  const dia = (x) => new Date(x + fuso * 3600000).toISOString().slice(0, 10);
  return dia(ms) === dia(agoraMs) ? `${verbo} às ${hora}` : `${verbo} em ${data} às ${hora}`;
}

// Etiqueta da Amazon (só pedidos em aberto): já dá para imprimir ou a partir de quando.
// "hoje"/"amanhã" pelo dia local; outro dia leva a data.
export function textoEtiqueta(etiqueta, fuso, agoraMs = Date.now()) {
  if (!etiqueta?.libera) return '';
  if (etiqueta.liberada) return 'Etiqueta liberada';
  const [data, hora] = quando(etiqueta.libera, fuso).split(' ');
  const dia = (ms) => new Date(ms + fuso * 3600000).toISOString().slice(0, 10);
  const lib = dia(Date.parse(etiqueta.libera));
  const quandoTxt = lib === dia(agoraMs) ? 'hoje' : lib === dia(agoraMs + 86400000) ? 'amanhã' : data;
  return `Etiqueta ${quandoTxt} às ${hora}`;
}

// Texto do estado vazio: sem coleta concluída ainda não dá para dizer que não há pedidos.
export function mensagemVazia(atualizado, marketplace = '') {
  if (!atualizado) return 'Coleta de despacho ainda não concluída.';
  return marketplace ? 'Nenhum pedido deste marketplace.' : 'Nenhum pedido de marketplace aguardando faturamento.';
}

// "Atualizado às HH:MM" se a coleta é de hoje (dia local); senão "Atualizado em dd/mm às HH:MM".
export function rotuloAtualizado(atualizado, agoraMs, fuso) {
  if (!atualizado || Number.isNaN(Date.parse(atualizado))) return '';
  const hora = quando(atualizado, fuso).slice(-5);
  const dia = (ms) => new Date(ms + fuso * 3600000).toISOString().slice(0, 10);
  if (dia(Date.parse(atualizado)) === dia(agoraMs)) return `Atualizado às ${hora}`;
  return `Atualizado em ${quando(atualizado, fuso).slice(0, 5)} às ${hora}`;
}

// ---------- pedidos do site (travados, sem rastreio, duplicados) ----------
const linkPedido = (id, admin) => (admin
  ? `<a href="${esc(admin + id)}" target="_blank" rel="noopener">${esc(id)} ↗</a>`
  : esc(id));
const horasUteisTxt = (h) => (h == null ? '—' : `${num1(h)}h úteis`);
const duracaoTxt = (min) => (min < 60 ? `${min} min` : `${Math.floor(min / 60)}h${String(min % 60).padStart(2, '0')}`);

// Botão do Conferido; conferido mostra quem (antes do @) e a hora.
function botaoConferido(chave, conferido, fuso) {
  if (!conferido) return `<button type="button" class="btn-conferir" data-chave="${esc(chave)}" data-conferido="true">Conferido</button>`;
  const quem = String(conferido.quem ?? '').split('@')[0];
  return `<span class="muted conferido-por">Conferido por ${esc(quem)} às ${esc(quando(conferido.quando, fuso).slice(-5))}</span>
    <button type="button" class="btn-conferir" data-chave="${esc(conferido.chave ?? chave)}" data-conferido="false">Desfazer</button>`;
}

export function linhaCasoSite(c, admin, fuso = -3) {
  const caso = c.frete ? `${c.rotulo} (${c.frete})` : c.rotulo;
  return `<tr${c.conferido ? ' class="conferido"' : ''}>
      <td class="num">${linkPedido(c.pedido_id, admin)}</td>
      <td>${esc(caso)}</td>
      <td class="num">${esc(horasUteisTxt(c.horas))}</td>
      <td class="num">${esc(quando(c.desde, fuso))}</td>
      <td class="acao">${botaoConferido(c.chave, c.conferido, fuso)}</td>
    </tr>`;
}

export function itemDuplicado(d, admin, fuso = -3) {
  const links = d.pedidos.map((id) => linkPedido(id, admin)).join(' e ');
  return `<li${d.conferido ? ' class="conferido"' : ''}><span>${links} — ${esc(duracaoTxt(d.minutos ?? 0))} de diferença</span>
    <span class="acao">${botaoConferido(d.chave, d.conferido, fuso)}</span></li>`;
}

export const textoAzul = (n) => (n > 0 ? `Azul Cargo: ${n} faturado(s) sem rastreio na VTEX — o rastreio deles está na sub-aba Rastreio` : '');
const linkAzul = (texto) => `<p class="muted nota-site">${esc(texto)} · <a href="#pedidos/rastreio">Abrir Rastreio</a></p>`;

export const mensagemVaziaSite = (atualizado) => (atualizado
  ? 'Nenhum pedido do site travado, sem rastreio ou duplicado.'
  : 'Coleta dos pedidos do site ainda não concluída.');

export function itensCartoesSite(c, temColeta) {
  const item = (rotulo, k, sub) => (temColeta
    ? { rotulo, icone: 'pedidos', valor: int(c[k] ?? 0), contagem: `site-${k}`, numero: c[k] ?? 0, formatar: int, sub }
    : { rotulo, icone: 'pedidos', valor: '—', contagem: `site-${k}`, sub });
  return [
    item('Travados', 'travado', 'integração ou manuseio'),
    item('Sem rastreio', 'sem_rastreio', 'faturados por transportadora'),
    item('Duplicados', 'duplicado', 'mesmo cliente e itens em 24h'),
  ];
}

export const CABECALHO_SITE = ['Pedido', 'Caso', 'Parado há', 'Desde', ''];

function pintarSite(el, d, fuso) {
  const temCasos = d.casos?.length || d.duplicados?.length;
  const azul = textoAzul(d.azul ?? 0);
  if (!temCasos) {
    semDados(el, mensagemVaziaSite(d.atualizado));
    if (azul) el.insertAdjacentHTML('beforeend', linkAzul(azul));
    return;
  }
  const tabela = d.casos.length
    ? `<div class="tabela-wrap"><table class="tabela-despacho tabela-site">
      <thead><tr>${CABECALHO_SITE.map((c) => `<th scope="col">${c}</th>`).join('')}</tr></thead>
      <tbody>${d.casos.map((c) => linhaCasoSite(c, d.admin, fuso)).join('')}</tbody></table></div>`
    : '';
  const dups = d.duplicados.length
    ? `<h3 class="sub-site">Possíveis duplicados <span class="muted">(confira antes de cancelar)</span></h3>
      <ul class="lista-dup">${d.duplicados.map((x) => itemDuplicado(x, d.admin, fuso)).join('')}</ul>`
    : '';
  el.innerHTML = `${tabela}${dups}${azul ? linkAzul(azul) : ''}`;
}

// Números das sub-abas: Site = casos do site não conferidos; Marketplaces = atrasados + vencem hoje + não coletados
// + não entregues na agência + levar à agência até 14h (Magalu);
// Rastreio = atrasados + problema na entrega.
export function itensSubPedidos(contagemSite, contagemDespacho, contagemRastreio = null) {
  const nSite = contagemSite ? (contagemSite.travado ?? 0) + (contagemSite.sem_rastreio ?? 0) + (contagemSite.duplicado ?? 0) : undefined;
  const nMkt = contagemDespacho ? (contagemDespacho.atrasado ?? 0) + (contagemDespacho.hoje ?? 0) + (contagemDespacho.nao_coletado ?? 0)
    + (contagemDespacho.nao_entregue_agencia ?? 0) + (contagemDespacho.levar_agencia_hoje ?? 0) : undefined;
  const nRas = contagemRastreio ? (contagemRastreio.alerta ?? (contagemRastreio.atrasado ?? 0) + (contagemRastreio.problema ?? 0)) : undefined;
  return [
    { id: 'site', rotulo: 'Site', n: nSite, alerta: nSite > 0 },
    { id: 'marketplaces', rotulo: 'Marketplaces', n: nMkt, alerta: nMkt > 0 },
    { id: 'expedicao', rotulo: 'Expedição' },
    { id: 'rastreio', rotulo: 'Rastreio', n: nRas, alerta: nRas > 0 },
    { id: 'historico', rotulo: 'Histórico dos marketplaces' },
  ];
}

const PAINEIS = {
  site: `
    <section class="card secao" aria-labelledby="t-site">
      <div class="card-head"><h2 id="t-site">Pedidos do site</h2><span class="sub" data-b="site-atualizado"></span></div>
      <div data-b="site-cartoes">${cartoesEsqueleto(3, 's4')}</div>
      <div data-b="site"></div>
    </section>`,
  marketplaces: `
    <section class="secao" aria-label="Resumo" data-b="cartoes">${cartoesEsqueleto(5, 'c5')}</section>
    <section class="card secao" aria-labelledby="t-falta">
      <div class="card-head"><h2 id="t-falta">Falta faturar e aguardando coleta</h2>
        <div class="card-head-acoes"><label class="filtro-select"><span class="filtro-rotulo">Marketplace</span>
          <select data-b="mkt" aria-label="Filtrar por marketplace"><option value="">Todos</option></select></label>
          <span class="sub" data-b="atualizado"></span></div></div>
      <div data-b="lista"></div>
    </section>`,
  rastreio: `
    <section class="card secao" aria-labelledby="t-busca">
      <div class="card-head"><h2 id="t-busca">Onde está o pedido?</h2></div>
      <form class="busca-rastreio" data-b="busca" role="search">
        <input type="search" name="q" data-b="q" placeholder="Nº do pedido ou da nota fiscal" aria-label="Número do pedido ou da nota fiscal" autocomplete="off" minlength="4">
        <button type="submit">Buscar</button>
      </form>
      <div data-b="resultado" aria-live="polite"></div>
    </section>
    <section class="secao" aria-label="Resumo do rastreio" data-b="ras-cartoes">${cartoesEsqueleto(6, 'c6')}</section>
    <section class="card secao" aria-labelledby="t-ras">
      <div class="card-head"><h2 id="t-ras">Pedidos em acompanhamento</h2>
        <div class="card-head-acoes">
          <label class="filtro-select"><span class="filtro-rotulo">Situação</span>
            <select data-b="ras-sit" aria-label="Filtrar por situação"><option value="">Todas</option></select></label>
          <label class="filtro-select"><span class="filtro-rotulo">Transportadora</span>
            <select data-b="ras-transp" aria-label="Filtrar por transportadora"><option value="">Todas</option></select></label>
          <span class="sub" data-b="ras-atualizado"></span></div></div>
      <div data-b="ras-lista"></div>
    </section>`,
  expedicao: '<div data-b="expedicao"></div>',
  historico: `
    <section class="card secao" aria-labelledby="t-hist">
      <div class="card-head"><h2 id="t-hist">Histórico por marketplace</h2></div>
      <div data-b="historico"></div>
    </section>`,
};

export async function render(el, ctx) {
  const sub = PAINEIS[ctx.sub] ? ctx.sub : 'site';
  ctx.aplicaveis(sub === 'historico' ? ['periodo'] : []);
  const { raiz } = estrutura(el, `pedidos-${sub}`, `
    <div data-b="subabas">${htmlSubAbas('pedidos', itensSubPedidos(null, null), sub, ctx.filtros)}</div>
    ${PAINEIS[sub]}`, 'dados');
  const b = (k) => raiz.querySelector(`[data-b="${k}"]`);
  const fuso = Number.isFinite(ctx.eu?.fusoHoras) ? ctx.eu.fusoHoras : -3;
  // Site e despacho são lidos sempre (alimentam os números das sub-abas); cada um uma vez por pintura.
  const memo = (caminho) => {
    let p = null;
    return () => {
      p ??= ctx.api(caminho).catch((e) => {
        p = null;
        throw e;
      });
      return p;
    };
  };
  let obterSite = memo('/api/pedidos/site');
  const obter = memo('/api/pedidos/despacho');
  const obterRastreio = memo('/api/pedidos/rastreio');
  let contSite = null;
  let contMkt = null;
  let contRas = null;
  const pintarSubAbas = () => { b('subabas').innerHTML = htmlSubAbas('pedidos', itensSubPedidos(contSite, contMkt, contRas), sub, ctx.filtros); };
  const numeros = Promise.all([
    obterSite().then((d) => { contSite = d.contagem ?? null; }, () => {}),
    obter().then((d) => { contMkt = d.contagem ?? contarSituacoes(d.pedidos ?? []); }, () => {}),
    obterRastreio().then((d) => { contRas = d.contagem ?? null; }, () => {}),
  ]).then(() => { if (ctx.vivo()) pintarSubAbas(); });

  const tarefas = [numeros];
  if (sub === 'site') {
    const pintarParteSite = (d) => {
      pintarFileira(b('site-cartoes'), itensCartoesSite(d.contagem ?? {}, Boolean(d.atualizado)), 's4');
      b('site-atualizado').textContent = rotuloAtualizado(d.atualizado, Date.now(), fuso);
      pintarSite(b('site'), d, fuso);
    };
    b('site').addEventListener('click', async (ev) => {
      const botao = ev.target.closest('button[data-chave]');
      if (!botao) return;
      botao.disabled = true;
      try {
        await ctx.api('/api/pedidos/site/conferido', null, { metodo: 'POST', corpo: { chave: botao.dataset.chave, conferido: botao.dataset.conferido === 'true' } });
        obterSite = memo('/api/pedidos/site');
        const d = await obterSite();
        pintarParteSite(d);
        contSite = d.contagem ?? null;
        pintarSubAbas();
        ctx.atualizarSelo?.();
      } catch {
        botao.disabled = false;
        botao.textContent = 'Tente de novo';
      }
    });
    tarefas.push(bloco(b('site'), ctx, {
      carregar: () => obterSite(),
      pintar: pintarParteSite,
      // Falhou: os cartões saem do carregando e mostram '—'; o erro e o "Tentar de novo" ficam na lista.
      aoFalhar: () => pintarFileira(b('site-cartoes'), itensCartoesSite({}, false), 's4'),
    }));
  }
  if (sub === 'marketplaces') {
    // Filtro por marketplace só no navegador: repinta cartões e lista com a resposta já carregada.
    const sel = b('mkt');
    let dados = null;
    const repintar = () => {
      if (!dados) return;
      const lista = filtrarPorMarketplace(dados.pedidos ?? [], sel.value);
      pintarCartoes(b('cartoes'), contarSituacoes(lista), Boolean(dados.atualizado));
      pintarLista(b('lista'), lista, fuso, mensagemVazia(dados.atualizado, sel.value));
    };
    sel.addEventListener('change', repintar);
    const preencherFiltro = (pedidos) => {
      const atual = sel.value;
      const nomes = [...new Set(pedidos.map((p) => p.marketplace))].sort((x, y) => x.localeCompare(y, 'pt-BR'));
      sel.innerHTML = `<option value="">Todos</option>${nomes.map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join('')}`;
      sel.value = nomes.includes(atual) ? atual : '';
    };
    tarefas.push(
      bloco(b('cartoes'), ctx, {
        carregar: obter,
        pintar: (d) => pintarCartoes(b('cartoes'), contarSituacoes(filtrarPorMarketplace(d.pedidos ?? [], sel.value)), Boolean(d.atualizado)),
      }),
      bloco(b('lista'), ctx, {
        carregar: obter,
        pintar: (d) => {
          dados = d;
          preencherFiltro(d.pedidos ?? []);
          b('atualizado').textContent = rotuloAtualizado(d.atualizado, Date.now(), fuso);
          repintar();
        },
      }),
    );
  }
  if (sub === 'rastreio') {
    const selSit = b('ras-sit');
    const selTransp = b('ras-transp');
    let dados = null;
    const repintar = () => {
      if (!dados) return;
      const lista = filtrarRastreio(dados.pedidos ?? [], selSit.value, selTransp.value);
      pintarListaRastreio(b('ras-lista'), lista, fuso, dados.atualizado);
    };
    selSit.addEventListener('change', repintar);
    selTransp.addEventListener('change', repintar);
    b('busca').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const q = b('q').value.trim();
      const alvo = b('resultado');
      if (q.length < 4) {
        alvo.innerHTML = '<p class="muted">Digite ao menos 4 caracteres do número do pedido ou da nota.</p>';
        return;
      }
      alvo.innerHTML = '<p class="muted">Buscando…</p>';
      try {
        const d = await ctx.api(`/api/pedidos/rastreio?q=${encodeURIComponent(q)}`);
        alvo.innerHTML = d.resultados?.length
          ? d.resultados.map((r) => htmlResultadoRastreio(r, fuso)).join('')
          : '<p class="muted">Nenhum pedido encontrado. A busca cobre os faturados dos últimos 15 dias (entregues ficam 30 dias).</p>';
      } catch {
        alvo.innerHTML = '<p class="muted">Não foi possível buscar agora. Tente de novo.</p>';
      }
    });
    const copiar = async (ev) => {
      const botao = ev.target.closest('button[data-copiar]');
      if (!botao) return;
      try {
        await navigator.clipboard.writeText(botao.dataset.copiar);
        botao.textContent = 'Link copiado';
      } catch {
        botao.textContent = 'Não deu para copiar';
      }
    };
    raiz.addEventListener('click', copiar);
    // Clique no número do pedido da lista: gaveta com o mesmo conteúdo da busca.
    b('ras-lista').addEventListener('click', async (ev) => {
      const gatilho = ev.target.closest('button[data-detalhe-rastreio]');
      if (!gatilho) return;
      const id = gatilho.dataset.detalheRastreio;
      const g = gavetaLeitura({ titulo: `Pedido ${id}`, gatilho, signal: ctx.signal, html: '<p class="muted">Carregando…</p>' });
      g.corpo.addEventListener('click', copiar);
      let html;
      try {
        const d = await ctx.api(`/api/pedidos/rastreio?q=${encodeURIComponent(id)}`);
        html = htmlDetalheRastreio(d.resultados, id, fuso);
      } catch {
        html = htmlDetalheRastreio(null, id, fuso);
      }
      if (g.aberta()) g.corpo.innerHTML = html;
    });
    tarefas.push(bloco(b('ras-lista'), ctx, {
      carregar: () => obterRastreio(),
      pintar: (d) => {
        dados = d;
        pintarFileira(b('ras-cartoes'), itensCartoesRastreio(d.contagem ?? {}, Boolean(d.atualizado)), 'c6');
        b('ras-atualizado').textContent = rotuloAtualizado(d.atualizado, Date.now(), fuso);
        selSit.innerHTML = `<option value="">Todas</option>${OPCOES_SITUACAO_RASTREIO.map(([v, t]) => `<option value="${v}">${esc(t)}</option>`).join('')}`;
        const nomes = [...new Set((d.pedidos ?? []).map((p) => p.transportadora).filter(Boolean))].sort((x, y) => x.localeCompare(y, 'pt-BR'));
        const temBE = (d.pedidos ?? []).some((p) => p.fonte === FONTE_BE);
        selTransp.innerHTML = `<option value="">Todas</option>${temBE ? '<option value="be">Bisturi Express (todas)</option>' : ''}${nomes.map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join('')}`;
        repintar();
      },
      aoFalhar: () => pintarFileira(b('ras-cartoes'), itensCartoesRastreio({}, false), 'c6'),
    }));
  }
  if (sub === 'expedicao') tarefas.push(montarExpedicao(b('expedicao'), ctx, fuso));
  if (sub === 'historico') {
    tarefas.push(bloco(b('historico'), ctx, {
      carregar: () => ctx.api('/api/pedidos/despacho/historico', ctx.filtros),
      pintar: (d) => pintarHistorico(b('historico'), d.marketplaces ?? []),
    }));
  }
  await Promise.all(tarefas);
}

// Sem coleta concluída não há contagem confiável: mostra '—' em vez de zeros.
export function itensCartoes(c, temColeta) {
  const item = (rotulo, k, sub) => (temColeta
    ? { rotulo, icone: 'pedidos', valor: int(c[k] ?? 0), contagem: `desp-${k}`, numero: c[k] ?? 0, formatar: int, sub }
    : { rotulo, icone: 'pedidos', valor: '—', contagem: `desp-${k}`, sub });
  const itens = [
    item('Atrasados', 'atrasado', 'prazo já passou'),
    item('Vencem hoje', 'hoje', 'ainda dá tempo'),
    item('Vencem amanhã', 'amanha', 'próximo dia'),
    item('Faturados', 'faturado', 'aguardando coleta'),
    item('Chegada atrasada', 'chegou_atrasado', 'chegaram à VTEX horas após a compra'),
  ];
  // Magalu: o cartão só aparece quando há pacote que não chegou à agência até as 14h.
  if (temColeta && (c.nao_entregue_agencia ?? 0) > 0) itens.push(item('Não entregue na agência', 'nao_entregue_agencia', 'Magalu: levar até as 14h'));
  return itens;
}

function pintarCartoes(el, c, temColeta) {
  pintarFileira(el, itensCartoes(c, temColeta), 'c5');
}

export const CABECALHO_LISTA = ['Marketplace', 'Pedido', 'Compra', 'Prazo', 'Status', 'Situação'];

// Uma linha da lista (compacta: sem tempo restante nem origem do prazo, para a Situação caber sem rolar).
export function linhaPedido(p, agora, fuso) {
  const sit = p.situacao;
  const faturado = FATURADO.has(sit);
  const selo = p.chegou_atrasado ? ' <span class="pill st-aviso"><i aria-hidden="true"></i>chegou atrasado</span>' : '';
  const etq = !faturado && p.etiqueta ? ` ${pill(p.etiqueta.liberada ? 'ok' : 'fora', textoEtiqueta(p.etiqueta, fuso, agora))}` : '';
  return `<tr${faturado ? ' class="faturado"' : ''}>
      <td>${esc(p.marketplace)}</td>
      <td class="num">${esc(p.pedido_id)}</td>
      <td class="num">${esc(quando(p.compra, fuso))}</td>
      <td class="num">${esc(quando(p.prazo, fuso))}</td>
      <td class="st">${esc(sit === 'coletado' ? textoFaturado(p.coletado_em, agora, fuso, 'Coletado') : sit === 'na_agencia' ? textoFaturado(p.na_agencia_em, agora, fuso, 'Na agência') : faturado ? textoFaturado(p.faturado, agora, fuso) : rotuloStatus(p.status))}</td>
      <td>${pill(PILULA[sit] ?? 'fora', ROTULO_SITUACAO[sit] ?? sit)}${marcaParcial(p)}${selo}${etq}</td>
    </tr>`;
}

function pintarLista(el, pedidos, fuso, vazio) {
  if (!pedidos.length) {
    semDados(el, vazio);
    return;
  }
  const agora = Date.now();
  const corpo = pedidos.map((p) => linhaPedido(p, agora, fuso)).join('');
  el.innerHTML = `<div class="tabela-wrap"><table class="tabela-despacho">
    <thead><tr>${CABECALHO_LISTA.map((c) => `<th scope="col">${c}</th>`).join('')}</tr></thead>
    <tbody>${corpo}</tbody></table></div>`;
}

const pctTxt = (n) => (n == null ? '—' : `${num1(n)}%`);

function pintarHistorico(el, marketplaces) {
  if (!marketplaces.length) {
    semDados(el, 'Sem pedidos faturados no período.');
    return;
  }
  const corpo = marketplaces.map((m) => `<tr>
    <td>${esc(m.marketplace)}</td>
    <td class="r num">${int(m.pedidos)}</td>
    <td class="r num">${num1(m.medianaHoras)}</td>
    <td class="r num">${pctTxt(m.pctUltimas2h)}</td>
    <td class="r num">${pctTxt(m.pctAtrasados)}</td>
  </tr>`).join('');
  el.innerHTML = `<div class="tabela-wrap"><table class="tabela-despacho">
    <thead><tr><th scope="col">Marketplace</th><th scope="col" class="r">Pedidos</th><th scope="col" class="r">Mediana até faturar (h)</th>
      <th scope="col" class="r">% nas últimas 2 h</th><th scope="col" class="r">% atrasados</th></tr></thead>
    <tbody>${corpo}</tbody></table></div>`;
}

// ---------- rastreio da Intelipost ----------
const PILULA_RASTREIO = { aguardando: 'aviso', saiu: 'ok', problema: 'erro', entregue: 'ok' }; // as demais: neutra (fora)
// Bisturi Express (entrega própria): a pílula segue as noites sem baixa, não a previsão.
const PILULA_BE = { em_entrega: 'fora', aguardando_saida: 'fora', saiu: 'ok', sem_baixa: 'aviso', atrasado: 'erro', entregue: 'ok', cancelado: 'fora' };
const FONTE_BE = 'bisturi_express';
const EVENTO_BAIXA = 'Baixa no Winthor';
const horaDe = (iso, fuso) => quando(iso, fuso).slice(6);
const diaDe = (iso, fuso) => quando(iso, fuso).slice(0, 5);

// Filtros da lista: "atrasado" pelo atraso já calculado (inclui a Bisturi Express), "sem_baixa" pela situação BE e a
// transportadora "be" junta todas as Bisturi Express.
export function filtrarRastreio(pedidos, situacao, transportadora) {
  const porSituacao = (p) => !situacao || (situacao === 'atrasado' ? p.atrasado : situacao === 'sem_baixa' ? p.be === 'sem_baixa' : p.situacao === situacao);
  const porTransp = (p) => !transportadora || (transportadora === 'be' ? p.fonte === FONTE_BE : p.transportadora === transportadora);
  return pedidos.filter((p) => porSituacao(p) && porTransp(p));
}

export function itensCartoesRastreio(c, temColeta) {
  const item = (rotulo, k, sub) => (temColeta
    ? { rotulo, icone: 'pedidos', valor: int(c[k] ?? 0), contagem: `ras-${k}`, numero: c[k] ?? 0, formatar: int, sub }
    : { rotulo, icone: 'pedidos', valor: '—', contagem: `ras-${k}`, sub });
  return [
    item('Aguardando coleta', 'aguardando', 'faturados que a transportadora não levou'),
    item('Em trânsito', 'transito', 'a caminho'),
    item('Saiu para entrega', 'saiu', 'com o entregador'),
    item('Atrasados', 'atrasado', 'previsão já passou'),
    item('Problema na entrega', 'problema', 'falha ou endereço a averiguar'),
    item('Entregues hoje', 'entregues_hoje', 'entrega confirmada hoje'),
  ];
}

export const CABECALHO_RASTREIO = ['Pedido', 'Canal', 'Transportadora', 'NF', 'Situação', 'Último evento', 'Previsão'];

const prazoTxt = (r) => (r.situacao === 'entregue'
  ? (r.entregue_com_atraso ? 'entregue com atraso' : 'entregue no prazo')
  : r.atrasado ? 'atrasado' : r.previsao ? 'no prazo' : '');

function pilulasRastreio(r) {
  if (r.be) return `${pill(PILULA_BE[r.be] ?? 'fora', r.rotulo)}${marcaParcial(r)}`;
  const atraso = r.atrasado ? ` ${pill('erro', 'atrasado')}` : r.entregue_com_atraso ? ` ${pill('aviso', 'entregue com atraso')}` : '';
  return `${pill(PILULA_RASTREIO[r.situacao] ?? 'fora', r.rotulo)}${atraso}${marcaParcial(r)}`;
}

// Quando o pedido foi consultado na Intelipost: hora se hoje, data se outro dia; parado há 1 dia ou mais (e ainda não
// entregue) vira aviso de "sem atualização".
export function textoConsultado(consultadoIso, agoraMs, fuso, emAndamento = false) {
  const ms = Date.parse(consultadoIso ?? '');
  if (Number.isNaN(ms)) return 'ainda não consultado';
  const dias = Math.floor((agoraMs - ms) / 86400000);
  if (emAndamento && dias >= 1) return `sem atualização há ${dias} dia${dias === 1 ? '' : 's'}`;
  const [data, hora] = quando(consultadoIso, fuso).split(' ');
  const dia = (x) => new Date(x + fuso * 3600000).toISOString().slice(0, 10);
  return dia(ms) === dia(agoraMs) ? `consultado às ${hora}` : `consultado em ${data} às ${hora}`;
}

export function linhaRastreio(r, fuso) {
  const evento = r.be === 'saiu' && r.coletado_em ? `saiu às ${horaDe(r.coletado_em, fuso)}`
    : r.be && !r.ultimo_evento && r.nf_emissao ? `faturado ${quando(r.nf_emissao, fuso)}`
    : r.situacao === 'aguardando' && r.horas_uteis != null
    ? `faturado há ${num1(r.horas_uteis)}h úteis`
    : r.ultimo_evento ? `${r.ultimo_evento} (${quando(r.ultimo_evento_em, fuso)})` : '—';
  return `<tr>
      <td class="num"><button type="button" class="link-pedido" data-detalhe-rastreio="${esc(r.pedido_id)}">${esc(r.pedido_id)}</button></td>
      <td>${esc(r.canal ?? '')}</td>
      <td>${esc(r.transportadora ?? '—')}</td>
      <td class="num">${esc(r.nf ?? '—')}</td>
      <td>${pilulasRastreio(r)}</td>
      <td>${esc(evento)}</td>
      <td class="num">${esc(r.previsao ? quando(r.previsao, fuso).slice(0, 5) : '—')}</td>
    </tr>`;
}

export const OPCOES_SITUACAO_RASTREIO = [['aguardando', 'Aguardando coleta'], ['pendente', 'Ainda não consultado'], ['transito', 'Em trânsito'],
  ['saiu', 'Saiu para entrega'], ['atrasado', 'Atrasados'], ['problema', 'Problema na entrega'], ['entregue', 'Entregues hoje'],
  ['fora', 'Não está na Intelipost'], ['sem_baixa', 'Sem baixa (Bisturi Express)'], ['devolvido', 'Devolvidos']];

const LOTE_RASTREIO = 100;

// Tabela com os primeiros `limite` pedidos e um botão para mostrar mais (a lista pode passar de mil linhas).
export function htmlListaRastreio(pedidos, fuso, limite = LOTE_RASTREIO) {
  const resto = pedidos.length - limite;
  const mais = resto > 0
    ? `<p class="mais-rastreio"><button type="button" class="btn-copiar" data-mais-rastreio>Mostrar mais (${resto} restantes)</button></p>` : '';
  return `<div class="tabela-wrap"><table class="tabela-despacho tabela-rastreio">
    <thead><tr>${CABECALHO_RASTREIO.map((c) => `<th scope="col">${c}</th>`).join('')}</tr></thead>
    <tbody>${pedidos.slice(0, limite).map((r) => linhaRastreio(r, fuso)).join('')}</tbody></table></div>${mais}`;
}

function pintarListaRastreio(el, pedidos, fuso, atualizado, limite = LOTE_RASTREIO) {
  if (!pedidos.length) {
    semDados(el, atualizado ? 'Nenhum pedido nesta situação.' : 'Coleta do rastreio ainda não concluída.');
    return;
  }
  el.innerHTML = htmlListaRastreio(pedidos, fuso, limite);
  el.querySelector('[data-mais-rastreio]')?.addEventListener('click', () => pintarListaRastreio(el, pedidos, fuso, atualizado, limite + LOTE_RASTREIO));
}

// Detalhe na gaveta: a busca por prefixo pode trazer -01 e -02; vale só o pedido exato clicado.
export function htmlDetalheRastreio(resultados, pedidoId, fuso) {
  const r = (resultados ?? []).find((x) => x.pedido_id === pedidoId);
  return r ? htmlResultadoRastreio(r, fuso) : '<p class="muted">Não foi possível carregar este pedido.</p>';
}

// Resultado da busca do atendimento: situação, último evento, previsão, link para o cliente e histórico.
export function htmlResultadoRastreio(r, fuso) {
  const partes = [r.canal, r.transportadora, r.nf ? `NF ${r.nf}` : null].filter(Boolean).map(esc).join(' · ');
  if (r.situacao === 'fora') {
    return `<article class="resultado-rastreio"><h3>Pedido ${esc(r.pedido_id)}</h3><p class="muted">${partes}</p>
      <p>${pill('fora', r.rotulo)} Esse pedido não está na Intelipost (entrega do marketplace ou ainda não enviado). Confira no portal do marketplace.</p></article>`;
  }
  if (r.situacao === 'devolvido') {
    return `<article class="resultado-rastreio"><h3>Pedido ${esc(r.pedido_id)}</h3><p class="muted">${partes}</p>
      <p>${pill('fora', r.rotulo)} A VTEX registrou a devolução do pedido inteiro (nota de entrada). Ele não vai sair.</p></article>`;
  }
  const evento = r.ultimo_evento ? `${esc(r.ultimo_evento)} <span class="muted">(${esc(quando(r.ultimo_evento_em, fuso))})</span>` : '<span class="muted">sem eventos ainda</span>';
  const baixa = r.be ? (r.historico ?? []).find((h) => h.mensagem === EVENTO_BAIXA) : null;
  const prev = r.be === 'entregue' && baixa
    ? `Baixa em ${esc(diaDe(baixa.em, fuso))} · <span class="muted">A hora da entrega não vem do Winthor. Baixa vista em ${esc(diaDe(baixa.em, fuso))}.</span>`
    : r.be === 'entregue' ? `Entregue em ${esc(diaDe(r.entregue_em, fuso))}`
    : r.be === 'saiu' && r.coletado_em ? `Saiu para entrega em ${esc(quando(r.coletado_em, fuso))}`
    : r.be ? `Previsão: ${esc(r.previsao ? quando(r.previsao, fuso).slice(0, 5) : '—')}`
    : r.situacao === 'entregue'
    ? `Entregue em ${esc(quando(r.entregue_em, fuso))} · ${esc(prazoTxt(r))}`
    : `Previsão: ${esc(r.previsao ? quando(r.previsao, fuso).slice(0, 5) : '—')}${prazoTxt(r) ? ` · ${esc(prazoTxt(r))}` : ''}`;
  const copiar = r.link ? `<button type="button" class="btn-copiar" data-copiar="${esc(r.link)}">Copiar link de rastreio</button>` : '';
  const comprovante = r.comprovante ? ` · <a href="${esc(r.comprovante)}" target="_blank" rel="noopener">Comprovante de entrega ↗</a>` : '';
  const hist = r.historico ?? [];
  const historico = hist.length
    ? `<details><summary>Histórico (${hist.length} evento${hist.length === 1 ? '' : 's'})</summary><ol class="hist-rastreio">${hist.map((h) => `<li><span class="num">${esc(quando(h.em, fuso))}</span> ${esc(h.mensagem || h.estado)}</li>`).join('')}</ol></details>`
    : '';
  return `<article class="resultado-rastreio">
    <h3>Pedido ${esc(r.pedido_id)}</h3>
    <p class="muted">${partes}${r.metodo ? ` · ${esc(r.metodo)}` : ''}</p>
    <p>${pilulasRastreio(r)} ${evento}</p>
    <p>${prev}${comprovante}</p>
    <p>${copiar} <span class="muted">${esc(textoConsultado(r.consultado, Date.now(), fuso, !['entregue', 'cancelado'].includes(r.situacao)))}</span></p>
    ${historico}
  </article>`;
}
