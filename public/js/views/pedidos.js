// Pedidos de marketplace: o que falta faturar (prazo de despacho) e o histórico de prazo por marketplace.
import { esc, int, num1, pill, quando } from '../ui.js';
import { bloco, cartoesEsqueleto, estrutura, pintarFileira, semDados } from './comum.js';

export const ROTULO_SITUACAO = {
  atrasado: 'Atrasado', hoje: 'Vence hoje', amanha: 'Vence amanhã', no_prazo: 'No prazo', sem_regra: 'Sem regra',
  faturado: 'Aguardando coleta', faturado_atrasado: 'Faturado com atraso',
};
const PILULA = { atrasado: 'erro', sem_regra: 'erro', hoje: 'aviso', faturado: 'ok', faturado_atrasado: 'aviso' }; // as demais: neutra (fora)
const FATURADO = new Set(['faturado', 'faturado_atrasado']);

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
  const c = { atrasado: 0, hoje: 0, amanha: 0, sem_regra: 0, chegou_atrasado: 0, faturado: 0 };
  for (const p of pedidos) {
    if (FATURADO.has(p.situacao)) c.faturado++;
    else if (p.situacao in c) c[p.situacao]++;
    if (p.chegou_atrasado) c.chegou_atrasado++;
  }
  return c;
}

// Status dos faturados com a hora da nota ("Faturado às HH:MM"; outro dia leva a data).
export function textoFaturado(faturadoIso, agoraMs, fuso) {
  const ms = Date.parse(faturadoIso ?? '');
  if (Number.isNaN(ms)) return 'Faturado';
  const [data, hora] = quando(faturadoIso, fuso).split(' ');
  const dia = (x) => new Date(x + fuso * 3600000).toISOString().slice(0, 10);
  return dia(ms) === dia(agoraMs) ? `Faturado às ${hora}` : `Faturado em ${data} às ${hora}`;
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

export async function render(el, ctx) {
  ctx.aplicaveis(['periodo']);
  const { raiz } = estrutura(el, 'pedidos', `
    <section class="secao" aria-label="Resumo" data-b="cartoes">${cartoesEsqueleto(5, 'c5')}</section>
    <section class="card secao" aria-labelledby="t-falta">
      <div class="card-head"><h2 id="t-falta">Falta faturar e aguardando coleta</h2>
        <div class="card-head-acoes"><label class="filtro-select"><span class="filtro-rotulo">Marketplace</span>
          <select data-b="mkt" aria-label="Filtrar por marketplace"><option value="">Todos</option></select></label>
          <span class="sub" data-b="atualizado"></span></div></div>
      <div data-b="lista"></div>
    </section>
    <section class="card secao" aria-labelledby="t-hist">
      <div class="card-head"><h2 id="t-hist">Histórico por marketplace</h2></div>
      <div data-b="historico"></div>
    </section>`, 'dados');
  const b = (k) => raiz.querySelector(`[data-b="${k}"]`);
  // Uma consulta alimenta cartões e tabela; se falhar, "Tentar de novo" refaz.
  let pedido = null;
  const obter = () => {
    pedido ??= ctx.api('/api/pedidos/despacho').catch((e) => {
      pedido = null;
      throw e;
    });
    return pedido;
  };
  const fuso = Number.isFinite(ctx.eu?.fusoHoras) ? ctx.eu.fusoHoras : -3;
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
  await Promise.all([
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
    bloco(b('historico'), ctx, {
      carregar: () => ctx.api('/api/pedidos/despacho/historico', ctx.filtros),
      pintar: (d) => pintarHistorico(b('historico'), d.marketplaces ?? []),
    }),
  ]);
}

// Sem coleta concluída não há contagem confiável: mostra '—' em vez de zeros.
export function itensCartoes(c, temColeta) {
  const item = (rotulo, k, sub) => (temColeta
    ? { rotulo, icone: 'pedidos', valor: int(c[k] ?? 0), contagem: `desp-${k}`, numero: c[k] ?? 0, formatar: int, sub }
    : { rotulo, icone: 'pedidos', valor: '—', contagem: `desp-${k}`, sub });
  return [
    item('Atrasados', 'atrasado', 'prazo já passou'),
    item('Vencem hoje', 'hoje', 'ainda dá tempo'),
    item('Vencem amanhã', 'amanha', 'próximo dia'),
    item('Faturados', 'faturado', 'aguardando coleta'),
    item('Chegada atrasada', 'chegou_atrasado', 'chegaram à VTEX horas após a compra'),
  ];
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
      <td class="st">${esc(faturado ? textoFaturado(p.faturado, agora, fuso) : rotuloStatus(p.status))}</td>
      <td>${pill(PILULA[sit] ?? 'fora', ROTULO_SITUACAO[sit] ?? sit)}${selo}${etq}</td>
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
