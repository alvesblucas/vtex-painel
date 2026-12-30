// Conciliação: fechamento mensal dos marketplaces (Marketplaces) e do frete por transportadora (Transportadoras).
// Resumo do mês, detalhe do canal ou da transportadora, conferência por linha ou por lista colada e Excel.
import { diasEntre, diaValido, hojeLocal, montarHash } from '../estado.js';
import { brl, dm, dma, esc, int, pill, quando } from '../ui.js';
import { bloco, cartoesEsqueleto, estrutura, htmlSubAbas, pintarFileira, semDados } from './comum.js';
import { abrirModal } from './modal.js';
import { abasDoExcel, situacaoTexto } from '../conciliacao-excel.js';
import { baixarXlsx, criarXlsx } from '../xlsx.js';

const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const LOTE = 100; // o servidor aceita corpo de até 10 KB
const VELHO_MS = 26 * 3_600_000; // a coleta roda duas vezes por dia
const CANCELADOS = 'Cancelados'; // item especial: lista dos cancelados do mês
const POR_PAGINA = 100;
const DIAS_MAX = 92; // mesmo limite do servidor
const LISTA_MAX = 3000;
const soma = (l, k) => l.reduce((s, x) => s + (x[k] ?? 0), 0);
const plural = (n, um, varios) => `${int(n)} ${n === 1 ? um : varios}`;

export const nomeMes = (mes) => `${MESES[Number(mes.slice(5)) - 1]} de ${mes.slice(0, 4)}`;
export function mesAnterior(mes) {
  const [a, m] = mes.split('-').map(Number);
  return m === 1 ? `${a - 1}-12` : `${a}-${String(m - 1).padStart(2, '0')}`;
}
const fimDoMes = (mes) => new Date(Date.UTC(Number(mes.slice(0, 4)), Number(mes.slice(5)), 0)).toISOString().slice(0, 10);
// O mês de abertura é o último fechado; a lista vai do mês atual até 12 meses para trás.
export function mesesDaLista(hoje, incluir = '') {
  const lista = [hoje.slice(0, 7)];
  while (lista.length < 13) lista.push(mesAnterior(lista.at(-1)));
  if (incluir && !lista.includes(incluir)) lista.push(incluir);
  return lista.sort().reverse();
}

// Período da tela: o personalizado da URL ou um mês inteiro (o último fechado, se a URL não disser).
export function periodoDaRota({ mes, ini, fim } = {}, hoje) {
  if (ini && fim && !erroPeriodo(ini, fim, hoje)) return { de: ini, ate: fim, rotulo: ini === fim ? dma(ini) : `${dma(ini)} a ${dma(fim)}`, arquivo: `${ini}-a-${fim}` };
  const m = mes && mes <= hoje.slice(0, 7) ? mes : mesAnterior(hoje.slice(0, 7));
  return { mes: m, de: `${m}-01`, ate: `${m}-31`, rotulo: nomeMes(m), arquivo: m };
}
export function erroPeriodo(de, ate, hoje) {
  if (!diaValido(de) || !diaValido(ate)) return 'Preencha as duas datas.';
  if (de > ate) return 'A data inicial é depois da final.';
  if (de > hoje) return 'A data inicial ainda não chegou.';
  return diasEntre(de, ate) > DIAS_MAX ? `Escolha um período de até ${DIAS_MAX} dias.` : '';
}

// Mesma regra de functions/_lib/numero-pedido.js (o navegador não alcança aquela pasta).
export const numeroDoPedido = (id) => String(id ?? '').trim().replace(/^[A-Z]{3}-(?=.)/i, '').replace(/_[A-Z]+$/i, '').replace(/-\d{2}$/, '').toUpperCase();

// Lista colada: separa por linha, espaço, vírgula ou ponto e vírgula; conta as repetições.
export function lerLista(texto) {
  const itens = String(texto).split(/[\s,;]+/).map((s) => s.replace(/^["'#]+|["']+$/g, '').replace(/^0+(?=\d+$)/, '')).filter(Boolean);
  const unicos = [...new Set(itens)];
  return { itens: unicos, repetidos: itens.length - unicos.length };
}

const notas = (l) => String(l.nf ?? '').split(', ').filter(Boolean);
const dataBase = (l, base) => (base === 'nota' ? l.nf_em : l.dia);

/**
 * Separa o que a lista achou. Só entra em `marcar` o pedido do período aberto, não cancelado, ainda não conferido e achado
 * por um número que aponta para um único pedido.
 */
export function classificarLista(itens, linhas, { de, ate, base }) {
  const r = { marcar: [], conferidos: [], outroMes: [], cancelados: [], ambiguos: [], semDados: [], naoAchados: [] };
  const vistos = new Set();
  for (const item of itens) {
    const n = numeroDoPedido(item);
    const achados = linhas.filter((l) => l.id === item || l.numero === item || l.numero === n || numeroDoPedido(l.id) === n || notas(l).includes(item));
    if (!achados.length) { r.naoAchados.push(item); continue; }
    if (achados.length > 1) { r.ambiguos.push(item); continue; }
    const [l] = achados;
    if (vistos.has(l.id)) continue; // a nota e o pedido da mesma venda na lista
    vistos.add(l.id);
    if (l.cancelado) r.cancelados.push(l);
    else if (!(dataBase(l, base) >= de && dataBase(l, base) <= ate)) r.outroMes.push(l);
    else if (l.conferido) r.conferidos.push(l);
    else if (l.sem_dados) r.semDados.push(l);
    else r.marcar.push(l);
  }
  return r;
}

const FILTROS = {
  todos: { rotulo: 'Todos', passa: () => true },
  faltam: { rotulo: 'Faltam conferir', passa: (l) => !l.conferido },
  cancelados: { rotulo: 'Cancelados depois de conferidos', passa: (l) => l.cancelado },
  conferidos: { rotulo: 'Conferidos', passa: (l) => l.conferido },
  mudaram: { rotulo: 'Mudaram depois de conferidos', passa: (l) => l.mudou },
  sem_nota: { rotulo: 'Sem nota', passa: (l) => !l.nf && !l.sem_dados },
  devolucao: { rotulo: 'Com devolução', passa: (l) => l.devolucao },
  obs: { rotulo: 'Com observação', passa: (l) => l.obs },
  diverge: { rotulo: 'Líquido não fecha', passa: (l) => l.diverge },
};
const normal = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
export function filtrarLinhas(linhas, { filtro = 'todos', busca = '' } = {}) {
  const t = normal(busca).trim();
  const passa = (FILTROS[filtro] ?? FILTROS.todos).passa;
  return linhas.filter((l) => passa(l) && (!t || [l.id, l.nf, l.motivo_devolucao, l.obs, l.transportadora].some((v) => normal(v).includes(t))));
}

const progresso = (feitos, total) => {
  const p = total ? Math.floor((feitos / total) * 100) : 0;
  return `<span class="conc-prog" role="img" aria-label="${p}% conferido"><i style="width:${p}%"></i></span><span class="muted">${int(feitos)}/${int(total)}</span>`;
};
const num = (v) => `<td class="num r">${v}</td>`;
const contagem = (n) => (n ? int(n) : '<span class="muted">0</span>');
const avisoMudou = (n) => (n ? `<div class="detalhe conc-alerta">${plural(n, 'mudou', 'mudaram')} depois</div>` : '');

export function tabelaMarketplaces(linhas, link) {
  const liquido = linhas.some((l) => l.com_liquido);
  const t = Object.fromEntries(['pedidos', 'produtos', 'frete', 'total', 'sem_nota', 'devolucoes', 'conferidos', 'liquido', 'com_liquido'].map((k) => [k, soma(linhas, k)]));
  const cel = (l) => (l.com_liquido
    ? `${esc(brl(l.liquido))}${l.com_liquido < l.pedidos ? `<div class="detalhe muted">${int(l.com_liquido)} de ${int(l.pedidos)} pedidos</div>` : ''}${l.divergem ? `<div class="detalhe conc-alerta">${plural(l.divergem, 'não fecha', 'não fecham')}</div>` : ''}`
    : '<span class="muted">—</span>');
  const linha = (l, nome, extra = '') => `<tr${extra}><td>${nome}</td>${num(int(l.pedidos))}${num(esc(brl(l.produtos)))}${num(esc(brl(l.frete)))}${num(esc(brl(l.total)))}${num(contagem(l.sem_nota))}${num(contagem(l.devolucoes))}${liquido ? num(cel(l)) : ''}<td class="num">${progresso(l.conferidos, l.pedidos)}${avisoMudou(l.mudaram)}</td></tr>`;
  return `<div class="tabela-wrap"><table class="tabela-despacho conc-tabela conc-resumo"><thead><tr><th scope="col">Canal</th><th scope="col" class="r">Pedidos</th><th scope="col" class="r">Produtos</th><th scope="col" class="r">Frete</th><th scope="col" class="r">Total</th><th scope="col" class="r">Sem nota</th><th scope="col" class="r">Devoluções</th>${liquido ? '<th scope="col" class="r">Líquido do canal</th>' : ''}<th scope="col">Conferidos</th></tr></thead>
    <tbody>${linhas.map((l) => linha(l, `<a href="${esc(link(l.nome))}">${esc(l.nome)}</a>`)).join('')}</tbody><tfoot>${linha(t, 'Total')}</tfoot></table></div>`;
}

export function tabelaTransportadoras(linhas, link) {
  const t = Object.fromEntries(['pedidos', 'frete', 'pedidos_site', 'frete_site', 'conferidos'].map((k) => [k, soma(linhas, k)]));
  const linha = (l, nome) => `<tr><td>${nome}${l.varias ? `<div class="detalhe conc-alerta">${plural(l.varias, 'pedido', 'pedidos')} com mais de uma transportadora</div>` : ''}</td>${num(int(l.pedidos - l.pedidos_site))}${num(esc(brl(l.frete - l.frete_site)))}${num(int(l.pedidos_site))}${num(esc(brl(l.frete_site)))}${num(int(l.pedidos))}${num(`<strong>${esc(brl(l.frete))}</strong>`)}<td class="num">${progresso(l.conferidos, l.pedidos)}${avisoMudou(l.mudaram)}</td></tr>`;
  return `<div class="tabela-wrap"><table class="tabela-despacho conc-tabela"><thead><tr><th scope="col">Transportadora</th><th scope="col" class="r">Pedidos mkt.</th><th scope="col" class="r">Frete mkt.</th><th scope="col" class="r">Pedidos site</th><th scope="col" class="r">Frete site</th><th scope="col" class="r">Pedidos</th><th scope="col" class="r">Frete cobrado</th><th scope="col">Conferidos</th></tr></thead>
    <tbody>${linhas.map((l) => linha(l, `<a href="${esc(link(l.nome))}">${esc(l.nome)}</a>`)).join('')}</tbody><tfoot>${linha(t, 'Total')}</tfoot></table></div>`;
}

const sem = (v) => brl(v).replace('R$ ', '');
const PILULA = { Cancelado: 'fora', Devolvido: 'erro', 'Devolução parcial ou sem valor': 'aviso', Faturado: 'ok', 'Sem nota': 'aviso' };
const TXT_DEV = { total: 'Devolvido', parcial: 'Devolução parcial', sem_valor: 'Devolução sem valor' };
function situacao(l) {
  if (l.sem_dados && !l.cancelado) return pill('fora', 'Sem dados da nota');
  const dev = l.devolucao ? `<div class="detalhe conc-motivo">${l.valor_devolvido ? `${esc(brl(l.valor_devolvido))} · ` : ''}${esc(l.motivo_devolucao || 'sem motivo escrito')}</div>` : '';
  const s = situacaoTexto(l);
  return `${pill(PILULA[s], l.cancelado ? s : TXT_DEV[l.devolucao] ?? s)}${dev}`;
}

export function linhaPedido(l, { visao, liquido, fuso, base }) {
  const marca = l.cancelado
    ? (l.mudou ? '<span class="conc-alerta">Cancelado depois de conferido</span><button type="button" class="btn-conferir" data-acao="desfazer">Ciente</button>' : '')
    : l.sem_dados ? '' : l.conferido
    ? `<span class="muted conferido-por">✓ ${esc(String(l.quem).split('@')[0])} · ${esc(dm(new Date(Date.parse(l.quando) + fuso * 3_600_000).toISOString().slice(0, 10)))}</span> <button type="button" class="btn-conferir" data-acao="desfazer">Desfazer</button>`
    : `${l.mudou ? '<span class="conc-alerta">Mudou depois de conferido</span>' : ''}<button type="button" class="btn-conferir" data-acao="conferir">Conferir</button>`;
  const valores = visao === 'marketplaces'
    ? `${num(esc(brl(l.produtos)))}${num(esc(brl(l.frete)))}${num(esc(brl(l.total)))}${liquido ? num(l.liquido == null ? '<span class="muted">—</span>' : `${esc(brl(l.liquido))}${l.diverge ? '<div class="detalhe conc-alerta">não fecha</div>' : ''}<div class="detalhe muted conc-desc">com. ${esc(sem(l.comissao))} · taxa ${esc(sem(l.taxa_frete))} · frete ${esc(sem(l.frete_canal))}</div>`) : ''}`
    : `<td>${esc(l.transportadora?.startsWith('vtex:') ? l.canal : l.transportadora || '—')}${l.varias ? '<div class="detalhe conc-alerta">mais de uma</div>' : ''}</td>${num(esc(brl(l.total)))}${num(`<strong>${esc(brl(l.frete))}</strong>`)}`;
  const dia = dataBase(l, base) ?? l.dia;
  return `<tr data-id="${esc(l.id)}"${l.conferido ? ' class="conferido"' : ''}>
    <td class="num">${esc(dm(dia))}</td><td>${esc(l.id)}${visao === 'transportadoras' ? `<div class="detalhe muted">${esc(l.canal)}</div>` : ''}</td><td class="num">${esc(l.nf || '—')}</td>${valores}
    <td>${situacao(l)}</td><td class="acao">${marca}<button type="button" class="btn-conferir" data-acao="obs" aria-label="${l.obs ? 'Editar observação' : 'Escrever observação'}">${l.obs ? 'Editar obs.' : 'Obs.'}</button>${l.obs ? `<div class="detalhe conc-obs">${esc(l.obs)}</div>` : ''}</td></tr>`;
}

// Frase da confirmação: quantidade e valor antes de gravar em lote.
export const textoLote = (linhas, visao) => `${plural(linhas.length, 'pedido', 'pedidos')}, ${brl(soma(linhas, visao === 'transportadoras' ? 'frete' : 'total'))}${visao === 'transportadoras' ? ' de frete' : ''}`;

export function resultadoLista(r, repetidos, visao) {
  const nomes = (l) => l.map((x) => (typeof x === 'string' ? x : `${x.nf || 'sem nota'} (${x.id})`)).join(', ');
  const grupo = (titulo, l) => (l.length ? `<details class="conc-grupo"><summary>${esc(titulo)}: <strong>${int(l.length)}</strong></summary><p>${esc(nomes(l))}</p></details>` : '');
  return `<p class="conc-achados"><strong>${esc(textoLote(r.marcar, visao))}</strong> para marcar como ${r.marcar.length === 1 ? 'conferido' : 'conferidos'}.</p>
    ${grupo('Não encontrados', r.naoAchados)}${grupo('De fora do período (não serão marcados)', r.outroMes)}${grupo('Cancelados (não serão marcados)', r.cancelados)}${grupo('Número com mais de um pedido (marque na linha)', r.ambiguos)}${grupo('Ainda sem os dados da nota (não serão marcados)', r.semDados)}${grupo('Já estavam conferidos', r.conferidos)}
    ${repetidos ? `<p class="muted">${plural(repetidos, 'número repetido', 'números repetidos')} na lista.</p>` : ''}`;
}

function cartoes(d, visao) {
  const l = d[visao];
  const pedidos = soma(l, 'pedidos');
  const feitos = soma(l, 'conferidos');
  const mudaram = soma(l, 'mudaram');
  const item = (rotulo, icone, chave, n, formatar, sub) => ({ rotulo, icone, valor: formatar(n), contagem: `conc-${visao}-${chave}`, numero: n, formatar, sub });
  const conferidos = item('Conferidos', 'conciliacao', 'conferidos', feitos, int, mudaram ? `${plural(mudaram, 'mudou', 'mudaram')} depois de conferido` : `faltam ${int(pedidos - feitos)}`);
  if (visao === 'transportadoras') {
    return [
      item('Frete cobrado', 'pedidos', 'frete', soma(l, 'frete'), brl, `em ${plural(pedidos, 'pedido', 'pedidos')}`),
      item('Marketplaces', 'vendas', 'frete-mkt', soma(l, 'frete') - soma(l, 'frete_site'), brl, plural(pedidos - soma(l, 'pedidos_site'), 'pedido', 'pedidos')),
      item('Site', 'vendas', 'frete-site', soma(l, 'frete_site'), brl, plural(soma(l, 'pedidos_site'), 'pedido', 'pedidos')), conferidos,
    ];
  }
  return [
    item('Total dos marketplaces', 'vendas', 'total', soma(l, 'total'), brl, `em ${plural(pedidos, 'pedido', 'pedidos')}`),
    item('Frete cobrado', 'pedidos', 'frete', soma(l, 'frete'), brl, 'dentro do total'),
    item('Devoluções', 'estoque', 'devolucoes', soma(l, 'devolucoes'), int, 'dentro do total; ver o motivo no canal'), conferidos,
  ];
}

export async function render(el, ctx) {
  ctx.aplicaveis([]);
  const { sub: visao, rota } = ctx;
  const fuso = Number.isFinite(ctx.eu?.fusoHoras) ? ctx.eu.fusoHoras : -3;
  const hoje = hojeLocal(fuso);
  if (ctx.eu?.verValores === false) {
    el.innerHTML = '<div class="view"><div class="estado">Esta aba mostra valores. Peça ao administrador para liberar.</div></div>';
    return;
  }
  const periodo = periodoDaRota(rota, hoje);
  const { mes } = periodo;
  const daApi = mes ? { mes } : { de: periodo.de, ate: periodo.ate };
  const base = rota.base ?? 'pedido';
  const item = rota.item ?? '';
  const verCancelados = visao === 'marketplaces' && item === CANCELADOS;
  const ouvir = (alvo, tipo, f) => alvo.addEventListener(tipo, f, { signal: ctx.signal }); // a estrutura pode ser reaproveitada
  const extras = (o = {}) => ({ ...(mes ? { mes } : { ini: periodo.de, fim: periodo.ate }), base, item, ...o });
  const link = (nome, sub = visao) => montarHash('conciliacao', ctx.filtros, sub, extras({ item: nome }));
  const subs = [{ id: 'marketplaces', rotulo: 'Marketplaces', href: link('', 'marketplaces') }, { id: 'transportadoras', rotulo: 'Transportadoras', href: link('', 'transportadoras') }];
  const { raiz } = estrutura(el, encodeURIComponent(`conciliacao-${visao}-${periodo.arquivo}-${base}-${item}`), `
    <div data-b="subabas">${htmlSubAbas('conciliacao', subs, visao)}</div>
    <div class="ferramentas-estoque">
      <label class="filtro-select"><span class="filtro-rotulo">Período</span><select data-b="mes"><option value=""${mes ? '' : ' selected'}>Personalizado…</option>${mesesDaLista(hoje, mes).map((m) => `<option value="${m}"${m === mes ? ' selected' : ''}>${esc(nomeMes(m))}</option>`).join('')}</select></label>
      <form class="conc-periodo" data-b="periodo"${mes ? ' hidden' : ''}>
        <input class="input" type="date" name="de" aria-label="De" max="${hoje}" value="${periodo.de}"> a
        <input class="input" type="date" name="ate" aria-label="Até" value="${mes && periodo.ate > hoje ? hoje : mes ? fimDoMes(mes) : periodo.ate}">
        <button type="submit" class="btn">Buscar</button><span class="erro-form" role="alert"></span>
      </form>
      <label class="filtro-select"><span class="filtro-rotulo">Pela data</span><select data-b="base"><option value="pedido">do pedido</option><option value="nota"${base === 'nota' ? ' selected' : ''}>da nota</option></select></label>
      <span class="sub muted" data-b="atualizado"></span>
      <button type="button" class="btn" data-b="colar">Conferir por lista</button>
      <button type="button" class="btn primario" data-b="excel">Baixar Excel</button>
    </div>
    <div data-b="avisos" class="conc-avisos" role="status"></div>
    ${item ? '' : `<section class="secao" aria-label="Resumo do período" data-b="cartoes">${cartoesEsqueleto(4, 's3')}</section>`}
    <section class="card secao">
      ${item ? `<div class="conc-topo"><a class="btn" href="${esc(link(''))}">← Voltar</a><h2>${esc(item)}</h2><span class="muted" data-b="soma"></span></div>
      <div class="ferramentas-estoque">
        <span class="campo-busca"><input class="input" type="search" data-b="busca" placeholder="Buscar pedido, nota ou motivo…" aria-label="Buscar na lista"></span>
        <label class="filtro-select"><span class="filtro-rotulo">Mostrar</span><select data-b="filtro">${Object.entries(FILTROS).filter(([k]) => visao === 'marketplaces' || k !== 'diverge').map(([k, f]) => `<option value="${k}">${esc(f.rotulo)}</option>`).join('')}</select></label>
        <button type="button" class="btn" data-b="todos" disabled>Conferir os filtrados</button>
      </div>` : ''}
      <div data-b="lista"></div>
      <p class="nota-site muted" data-b="nota"></p>
    </section>`, 'dados');
  const b = (k) => raiz.querySelector(`[data-b="${k}"]`);
  let resumo = null;
  let linhas = [];
  let pagina = 1;

  const paginas = async (o) => {
    const saida = [];
    for (let p = 1; ; p++) {
      const q = new URLSearchParams({ ...daApi, base, pagina: String(p), ...o });
      const r = await ctx.api(`/api/conciliacao/pedidos?${q}`);
      saida.push(...r.linhas);
      if (!r.mais) return saida;
    }
  };
  const linhasDoItem = () => paginas(verCancelados ? { visao, cancelados: '1' } : { visao, item });
  const lerResumo = async () => { resumo = await ctx.api(`/api/conciliacao?${new URLSearchParams({ ...daApi, base })}`); return resumo; };

  // Grava em lotes. Devolve quantos foram gravados; se um lote falhar, os anteriores valem e o erro diz quantos.
  const visto = (l) => [l.id, l.total, l.frete, l.devolucao, l.valor_devolvido];
  const gravar = async (itens, corpoDe) => {
    let feitos = 0;
    let ultimo = null;
    for (let i = 0; i < itens.length; i += LOTE) {
      try {
        ultimo = await ctx.api('/api/conciliacao/marcar', null, { metodo: 'POST', corpo: { visao, ...corpoDe(itens.slice(i, i + LOTE)) } });
        feitos += ultimo.gravados;
      } catch (e) {
        const err = new Error('lote');
        err.mensagem = `${e?.mensagem || 'Não foi possível gravar.'}${feitos ? ` ${plural(feitos, 'pedido foi gravado', 'pedidos foram gravados')} antes do erro.` : ''} Feche e tente de novo.`;
        throw err;
      }
    }
    return { feitos, ...ultimo };
  };

  // Avisos que valem também para o Excel: o que falta nos números.
  const avisosDosDados = (d, v) => {
    const a = [];
    const semDado = soma(d[v], 'sem_dados') + d.fora_sem_dados[v];
    if (d.em_andamento) a.push(mes ? `O mês de ${nomeMes(mes)} ainda está em andamento: os números mudam até o fim do mês.` : 'O período inclui o dia de hoje: os números ainda mudam.');
    if (semDado) a.push(`${plural(semDado, 'pedido ainda não tem', 'pedidos ainda não têm')} os dados da nota lidos${base === 'nota' ? ': o total pode estar incompleto' : ''}.`);
    if (d.fora_sem_nota && v === 'marketplaces') a.push(`${plural(d.fora_sem_nota, 'pedido feito', 'pedidos feitos')} no período ainda sem nota: não entram pela data da nota.`);
    for (const [k, nome] of [['pedidos', 'dos pedidos'], ['notas', 'das notas e devoluções'], ['canal', 'dos valores do canal']]) {
      const f = d.atualizado[k];
      const de = f?.ate ? `a última completa é de ${quando(f.ate, fuso)}` : 'ainda não houve uma completa';
      if (!f) { if (k !== 'canal') a.push(`A leitura ${nome} ainda não rodou.`); } else if (!f.ok) a.push(`A última leitura ${nome} teve falha; ${de}.`);
      else if (Date.now() - Date.parse(f.ate) > VELHO_MS) a.push(`A leitura ${nome} está atrasada; ${de}.`);
    }
    return a;
  };
  const pintarAvisos = (d) => {
    const a = avisosDosDados(d, visao);
    if (visao === 'transportadoras') a.unshift('Frete cobrado no pedido; não é o valor da fatura da transportadora.');
    const depois = d.cancelados_depois[visao].filter((x) => !item || x.nome === item);
    if (depois.length) a.unshift(`Cancelados depois de conferidos, já fora das somas: ${depois.map((x) => `${x.nome} (${int(x.pedidos)})`).join(', ')}. Abra ${item ? 'o filtro "Cancelados depois de conferidos"' : 'o canal ou a transportadora'} para dar ciência.`);
    b('avisos').innerHTML = a.map((t) => `<p>${esc(t)}</p>`).join('');
    b('atualizado').textContent = d.atualizado.pedidos?.ate ? `Dados de ${quando(d.atualizado.pedidos.ate, fuso)}` : '';
  };

  const visiveis = () => filtrarLinhas(linhas, { filtro: b('filtro').value, busca: b('busca').value });
  const paraConferir = (l) => l.filter((x) => !x.conferido && !x.cancelado && !x.sem_dados);
  const pintarDetalhe = () => {
    const lista = visiveis();
    const vivos = verCancelados ? lista : lista.filter((l) => !l.cancelado);
    const faltam = paraConferir(lista);
    const total = Math.max(1, Math.ceil(lista.length / POR_PAGINA));
    pagina = Math.min(pagina, total);
    b('soma').textContent = `${plural(vivos.length, 'pedido', 'pedidos')} · ${visao === 'transportadoras' ? 'frete ' : ''}${brl(soma(vivos, visao === 'transportadoras' ? 'frete' : 'total'))}${verCancelados ? '' : ` · ${int(vivos.filter((l) => l.conferido).length)} conferidos`}`;
    b('todos').disabled = !faltam.length;
    b('todos').textContent = faltam.length ? `Conferir ${lista.length === linhas.length ? 'todos' : 'os filtrados'} (${int(faltam.length)})` : 'Nada a conferir';
    if (!lista.length) { semDados(b('lista'), linhas.length ? 'Nada encontrado com esse filtro.' : 'Nenhum pedido no período.'); return; }
    const liquido = linhas.some((l) => l.liquido != null);
    const cab = visao === 'marketplaces'
      ? ['Data', 'Pedido', 'Nota', ['Produtos'], ['Frete'], ['Total'], ...(liquido ? [['Líquido']] : []), 'Situação', '']
      : ['Data', 'Pedido', 'Nota', 'Transportadora', ['Total do pedido'], ['Frete cobrado'], 'Situação', ''];
    b('lista').innerHTML = `<div class="tabela-wrap"><table class="tabela-despacho conc-tabela conc-detalhe"><thead><tr>${cab.map((c) => (Array.isArray(c) ? `<th scope="col" class="r">${c[0]}</th>` : `<th scope="col">${c}</th>`)).join('')}</tr></thead>
      <tbody>${lista.slice((pagina - 1) * POR_PAGINA, pagina * POR_PAGINA).map((l) => linhaPedido(l, { visao, liquido, fuso, base })).join('')}</tbody></table></div>
      ${total > 1 ? `<div class="tabela-pe"><span class="muted">Página ${pagina} de ${total}</span><span class="paginas"><button type="button" class="btn" data-pag="-1" aria-label="Página anterior"${pagina === 1 ? ' disabled' : ''}>‹</button> <button type="button" class="btn" data-pag="1" aria-label="Próxima página"${pagina === total ? ' disabled' : ''}>›</button></span></div>` : ''}`;
  };
  const pintarNota = () => {
    const c = resumo.cancelados;
    const partes = [];
    if (visao === 'marketplaces' && c.pedidos) partes.push(`${plural(c.pedidos, 'cancelado', 'cancelados')} (${brl(c.total)}) fora das somas.`);
    if (resumo.marketplaces.some((m) => m.com_liquido) && visao === 'marketplaces') partes.push('Líquido do canal: o que o próprio canal informa por pedido, já sem comissão, taxa e frete.');
    b('nota').textContent = partes.join(' ');
    if (visao === 'marketplaces' && c.pedidos && !item) b('nota').insertAdjacentHTML('afterbegin', `<a href="${esc(link(CANCELADOS))}">Ver cancelados</a> · `);
  };

  const carregar = async () => {
    const [d, l] = await Promise.all([lerResumo(), item ? linhasDoItem() : null]);
    return { d, l };
  };
  const pintar = ({ d, l }) => {
    pintarAvisos(d);
    if (item) { linhas = l; pintarDetalhe(); } else {
      pintarFileira(b('cartoes'), cartoes(d, visao), 's3');
      if (d[visao].length) b('lista').innerHTML = (visao === 'marketplaces' ? tabelaMarketplaces : tabelaTransportadoras)(d[visao], link);
      else semDados(b('lista'), 'Nenhum pedido no período.');
    }
    pintarNota();
  };
  const recarregar = async () => {
    const dados = await carregar();
    if (ctx.vivo()) pintar(dados);
  };

  // Caixa de confirmação antes de gravar em lote.
  const confirmar = (lista, gatilho) => {
    const caixa = document.createElement('div');
    caixa.className = 'modal-fundo';
    caixa.innerHTML = `<div class="dialogo conc-modal" role="dialog" aria-modal="true" aria-labelledby="conc-t"><h2 id="conc-t">Marcar como conferidos?</h2><p>${esc(textoLote(lista, visao))}.</p><p class="erro-form" role="alert"></p>
      <div class="dialogo-pe"><button type="button" class="btn" data-nao>Cancelar</button><button type="button" class="btn primario" data-sim>Marcar ${int(lista.length)}</button></div></div>`;
    ligarModal(caixa, gatilho, () => lista);
  };
  const ligarModal = (caixa, gatilho, listaDe) => {
    let gravando = false;
    const fechar = () => { if (!gravando) { ctx.signal.removeEventListener('abort', aoSair); fecharModal(); } };
    const aoSair = () => { gravando = false; fechar(); };
    const fecharModal = abrirModal(caixa, { aoEsc: fechar, voltar: gatilho });
    ctx.signal.addEventListener('abort', aoSair);
    caixa.querySelector('[data-nao]').addEventListener('click', fechar);
    caixa.querySelector('[data-sim]').addEventListener('click', async (ev) => {
      gravando = true;
      ev.target.disabled = true;
      ev.target.textContent = 'Gravando…';
      let erro = '';
      let mudaram = 0;
      const lista = listaDe();
      try { mudaram = lista.length - (await gravar(lista, (l) => ({ conferir: l.map(visto) }))).feitos; } catch (e) { erro = e.mensagem; }
      gravando = false;
      await recarregar().catch(() => { erro ||= 'Gravado, mas a tela não atualizou. Recarregue a página.'; });
      if (!erro && !mudaram) { fechar(); return; }
      // O que foi visto não vale mais: a pessoa fecha, vê os valores novos e confere de novo.
      caixa.querySelector('.erro-form').textContent = erro || `${plural(mudaram, 'pedido mudou', 'pedidos mudaram')} enquanto a tela estava aberta e não ${mudaram === 1 ? 'foi marcado' : 'foram marcados'}. Os valores já foram atualizados: feche e confira.`;
      ev.target.textContent = 'Marcar';
    });
    return fechar;
  };

  const abrirLista = (gatilho) => {
    const caixa = document.createElement('div');
    caixa.className = 'modal-fundo';
    caixa.innerHTML = `<div class="dialogo conc-modal" role="dialog" aria-modal="true" aria-labelledby="conc-t"><h2 id="conc-t">Conferir por lista</h2>
      <p class="muted">Cole as notas ou os pedidos do extrato ${visao === 'transportadoras' ? 'da transportadora' : 'do marketplace'}, um por linha. Vale para ${esc(periodo.rotulo)}, em ${visao === 'transportadoras' ? 'todas as transportadoras' : 'todos os canais'}.</p>
      <textarea class="input" rows="7" aria-label="Notas ou pedidos"></textarea><div data-r></div><p class="erro-form" role="alert"></p>
      <div class="dialogo-pe"><button type="button" class="btn" data-nao>Fechar</button><button type="button" class="btn" data-achar>Procurar</button><button type="button" class="btn primario" data-sim disabled>Marcar</button></div></div>`;
    let achados = [];
    ligarModal(caixa, gatilho, () => achados);
    const sim = caixa.querySelector('[data-sim]');
    const area = caixa.querySelector('textarea');
    const erro = caixa.querySelector('.erro-form');
    const achar = caixa.querySelector('[data-achar]');
    const limpar = () => { achados = []; sim.disabled = true; sim.textContent = 'Marcar'; caixa.querySelector('[data-r]').innerHTML = ''; erro.textContent = ''; };
    area.addEventListener('input', limpar); // lista mudou: o que foi achado antes não vale mais
    achar.addEventListener('click', async () => {
      limpar();
      const { itens, repetidos } = lerLista(area.value);
      const validos = itens.filter((i) => /^[\w./-]{1,60}$/.test(i));
      if (!itens.length) { erro.textContent = 'Cole pelo menos uma nota ou um pedido.'; return; }
      if (itens.length > LISTA_MAX) { erro.textContent = `Cole até ${int(LISTA_MAX)} números por vez.`; return; }
      achar.disabled = true;
      area.readOnly = true;
      try {
        const mapa = new Map();
        for (let i = 0; i < validos.length; i += LOTE) {
          const r = await ctx.api('/api/conciliacao/buscar', null, { metodo: 'POST', corpo: { visao, numeros: validos.slice(i, i + LOTE) } });
          r.linhas.forEach((l) => mapa.set(l.id, l));
        }
        const r = classificarLista(itens, [...mapa.values()], { ...periodo, base });
        achados = r.marcar;
        caixa.querySelector('[data-r]').innerHTML = resultadoLista(r, repetidos, visao);
        sim.disabled = !achados.length;
        sim.textContent = `Marcar ${int(achados.length)}`;
      } catch (e) {
        erro.textContent = e?.mensagem || 'Não foi possível procurar. Tente de novo.';
      }
      achar.disabled = false;
      area.readOnly = false;
    });
    area.focus();
  };

  ouvir(b('mes'), 'change', (ev) => {
    b('periodo').hidden = ev.target.value !== '';
    if (ev.target.value) ctx.irPara(extras({ ini: '', fim: '', mes: ev.target.value }));
    else b('periodo').elements.de.focus();
  });
  ouvir(b('periodo'), 'submit', (ev) => {
    ev.preventDefault();
    const { de, ate } = b('periodo').elements;
    const erro = erroPeriodo(de.value, ate.value, hoje);
    b('periodo').querySelector('.erro-form').textContent = erro;
    if (!erro) ctx.irPara(extras({ ini: de.value, fim: ate.value }));
  });
  ouvir(b('base'), 'change', (ev) => ctx.irPara(extras({ base: ev.target.value })));
  ouvir(b('colar'), 'click', (ev) => abrirLista(ev.currentTarget));
  ouvir(b('excel'), 'click', async (ev) => {
    const botao = ev.currentTarget;
    const rotulo = botao.textContent;
    botao.disabled = true;
    botao.textContent = 'Montando…';
    try {
      const [d, marketplaces, transportadoras, cancelados] = await Promise.all([
        lerResumo(), paginas({ visao: 'marketplaces' }), paginas({ visao: 'transportadoras' }), paginas({ visao: 'marketplaces', cancelados: '1' }),
      ]);
      const atualizado = d.atualizado.pedidos?.ate ? quando(d.atualizado.pedidos.ate, fuso) : 'data desconhecida';
      baixarXlsx(`conciliacao-${periodo.arquivo}${base === 'nota' ? '-data-da-nota' : ''}`, await criarXlsx(abasDoExcel({ titulo: `Conciliação de ${periodo.rotulo}`, base, atualizado, resumo: d, avisos: avisosDosDados(d, 'transportadoras').concat(avisosDosDados(d, 'marketplaces')).filter((x, i, l) => l.indexOf(x) === i), marketplaces, transportadoras, cancelados })));
      botao.textContent = rotulo;
    } catch {
      botao.textContent = 'Falhou. Baixar de novo';
    }
    botao.disabled = false;
  });
  if (item) {
    const repintar = () => { pagina = 1; pintarDetalhe(); };
    ouvir(b('busca'), 'input', repintar);
    ouvir(b('filtro'), 'change', repintar);
    ouvir(b('todos'), 'click', (ev) => confirmar(paraConferir(visiveis()), ev.currentTarget));
    ouvir(b('lista'), 'click', async (ev) => {
      const pag = ev.target.closest('[data-pag]');
      if (pag) { pagina += Number(pag.dataset.pag); pintarDetalhe(); b('lista').scrollIntoView({ block: 'start' }); return; }
      const botao = ev.target.closest('button[data-acao]');
      const tr = botao?.closest('tr');
      if (!botao || !tr) return;
      const { acao } = botao.dataset;
      const form = botao.closest('.form-pedido');
      const id = form ? form.dataset.id : tr.dataset.id;
      const l = linhas.find((x) => x.id === id);
      const fechar = () => raiz.querySelectorAll('tr.linha-form').forEach((f) => f.remove());
      if (acao === 'cancelar') { fechar(); return; }
      if (acao === 'obs') {
        fechar();
        tr.insertAdjacentHTML('afterend', `<tr class="linha-form"><td colspan="${tr.children.length}"><div class="form-pedido" data-id="${esc(id)}"><label class="obs">Observação (sem dados do cliente)<input class="input" type="text" maxlength="300" value="${esc(l.obs)}"></label>
          <button type="button" class="btn primario" data-acao="salvar">Salvar</button><button type="button" class="btn" data-acao="cancelar">Cancelar</button><span class="erro-form" role="alert"></span></div></td></tr>`);
        tr.nextElementSibling.querySelector('input').focus();
        return;
      }
      botao.disabled = true;
      try {
        if (acao === 'salvar') {
          const obs = form.querySelector('input').value.trim();
          l.obs = (await gravar([id], (ids) => ({ obs, ids }))).obs;
        } else {
          const conferido = acao === 'conferir';
          const r = await gravar([l], (x) => (conferido ? { conferir: x.map(visto) } : { desfazer: x.map((y) => y.id) }));
          // Mudou ou foi cancelado depois de a tela abrir: nada é gravado, relê e mostra o estado real.
          if (!r.feitos) {
            await recarregar();
            b('avisos').insertAdjacentHTML('afterbegin', `<p>${esc(`O pedido ${id} mudou enquanto a tela estava aberta e não foi marcado. Confira os valores novos.`)}</p>`);
            return;
          }
          if (l.cancelado) { await recarregar(); return; }
          Object.assign(l, { conferido: conferido ? 1 : 0, mudou: 0, quem: r.quem, quando: r.quando });
        }
        pintarDetalhe();
      } catch (e) {
        botao.disabled = false;
        const msg = form?.querySelector('.erro-form');
        if (msg) msg.textContent = e.mensagem;
        else { botao.textContent = 'Tente de novo'; botao.title = e.mensagem ?? ''; }
      }
    });
  }

  await bloco(b('lista'), ctx, { carregar, pintar, aoFalhar: () => { if (b('cartoes')) b('cartoes').innerHTML = ''; } });
}
