// Pedidos de marketplace: o que falta faturar (prazo de despacho) e o histórico de prazo por marketplace.
import { esc, int, num1, pill, quando } from '../ui.js';
import { bloco, cartoesEsqueleto, estrutura, pintarFileira, semDados } from './comum.js';

export const ROTULO_SITUACAO = { atrasado: 'Atrasado', hoje: 'Vence hoje', amanha: 'Vence amanhã', no_prazo: 'No prazo', sem_regra: 'Sem regra' };
export const ROTULO_FONTE = { marketplace: 'do marketplace', regra: 'calculado', sem_regra: 'sem regra' };
const PILULA = { atrasado: 'erro', sem_regra: 'erro', hoje: 'aviso' }; // as demais: neutra (fora)

// Tempo até o prazo (ou desde que passou), arredondado para baixo em minutos.
export function tempoRestante(prazoIso, agoraMs) {
  const prazo = Date.parse(prazoIso ?? '');
  if (!prazoIso || Number.isNaN(prazo)) return '—';
  const atrasado = prazo < agoraMs;
  const min = Math.floor(Math.abs(prazo - agoraMs) / 60000);
  const d = Math.floor(min / 1440);
  const h = Math.floor((min % 1440) / 60);
  const m = min % 60;
  let t;
  if (d > 0) t = `${d} d${h ? ` ${h} h` : ''}`;
  else if (h > 0) t = `${h} h${!atrasado && m ? ` ${m} min` : ''}`;
  else t = `${m} min`;
  return `${atrasado ? 'atrasado há' : 'faltam'} ${t}`;
}

// Texto do estado vazio: sem coleta concluída ainda não dá para dizer que não há pedidos.
export function mensagemVazia(atualizado) {
  return atualizado ? 'Nenhum pedido de marketplace aguardando faturamento.' : 'Coleta de despacho ainda não concluída.';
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
      <div class="card-head"><h2 id="t-falta">Falta faturar</h2><span class="sub" data-b="atualizado"></span></div>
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
  await Promise.all([
    bloco(b('cartoes'), ctx, { carregar: obter, pintar: (d) => pintarCartoes(b('cartoes'), d.contagem ?? {}, Boolean(d.atualizado)) }),
    bloco(b('lista'), ctx, {
      carregar: obter,
      pintar: (d) => {
        b('atualizado').textContent = rotuloAtualizado(d.atualizado, Date.now(), fuso);
        pintarLista(b('lista'), d.pedidos ?? [], fuso, mensagemVazia(d.atualizado));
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
    item('Sem regra', 'sem_regra', 'prazo não definido'),
    item('Chegada atrasada', 'chegou_atrasado', 'chegaram à VTEX horas após a compra'),
  ];
}

function pintarCartoes(el, c, temColeta) {
  pintarFileira(el, itensCartoes(c, temColeta), 'c5');
}

function pintarLista(el, pedidos, fuso, vazio) {
  if (!pedidos.length) {
    semDados(el, vazio);
    return;
  }
  const agora = Date.now();
  const corpo = pedidos.map((p) => {
    const sit = p.situacao;
    const selo = p.chegou_atrasado ? ' <span class="pill st-aviso"><i aria-hidden="true"></i>chegou atrasado</span>' : '';
    return `<tr>
      <td>${esc(p.marketplace)}</td>
      <td class="num">${esc(p.pedido_id)}</td>
      <td class="num">${esc(quando(p.compra, fuso))}</td>
      <td class="num">${esc(quando(p.prazo, fuso))} <span class="muted">${esc(ROTULO_FONTE[p.prazo_fonte] ?? '')}</span></td>
      <td>${esc(tempoRestante(p.prazo, agora))}</td>
      <td>${esc(p.status)}</td>
      <td>${pill(PILULA[sit] ?? 'fora', ROTULO_SITUACAO[sit] ?? sit)}${selo}</td>
    </tr>`;
  }).join('');
  el.innerHTML = `<div class="tabela-wrap"><table>
    <thead><tr><th scope="col">Marketplace</th><th scope="col">Pedido</th><th scope="col">Compra</th><th scope="col">Prazo</th>
      <th scope="col">Tempo restante</th><th scope="col">Status VTEX</th><th scope="col">Situação</th></tr></thead>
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
  el.innerHTML = `<div class="tabela-wrap"><table>
    <thead><tr><th scope="col">Marketplace</th><th scope="col" class="r">Pedidos</th><th scope="col" class="r">Mediana até faturar (h)</th>
      <th scope="col" class="r">% nas últimas 2 h</th><th scope="col" class="r">% atrasados</th></tr></thead>
    <tbody>${corpo}</tbody></table></div>`;
}
