// Estoque para o Compras: os mais vendidos sem estoque que faltam pedir (Comprar), o que já foi pedido ao
// fornecedor com a previsão de chegada (Pedido feito) e o que voltou (Voltaram ao estoque). Planilha por sub-aba.
import { hojeLocal } from '../estado.js';
import { baixarCsv, brl, csvTexto, dm, esc, int, pill } from '../ui.js';
import { bloco, cartoesEsqueleto, estrutura, htmlSubAbas, pintarFileira, semDados } from './comum.js';
import { rotuloAtualizado } from './pedidos.js';

const DIA_MS = 86_400_000;
const somarDias = (dia, n) => new Date(Date.parse(`${dia}T00:00:00Z`) + n * DIA_MS).toISOString().slice(0, 10);
const diaLocalDe = (iso, fuso) => new Date(Date.parse(iso) + fuso * 3_600_000).toISOString().slice(0, 10);
const normalizar = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const plural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;

export function filtrar(lista, { busca = '', marca = '', categoria = '' } = {}) {
  const termo = normalizar(busca).trim();
  return lista.filter((i) => (!marca || i.marca === marca)
    && (!categoria || i.categoria === categoria)
    && (!termo || [i.nome, i.ref, i.ean].some((v) => normalizar(v).includes(termo))));
}

export const classeDias = (d) => (d >= 30 ? 'dias erro' : d >= 7 ? 'dias aviso' : 'dias');

const linkProduto = (i) => (i.url
  ? `<a href="${esc(i.url)}" target="_blank" rel="noopener noreferrer">${esc(i.nome)}</a>`
  : esc(i.nome));
const detalhe = (...partes) => `<div class="muted detalhe">${esc(partes.filter(Boolean).join(' · '))}</div>`;

export function linhaComprar(i) {
  return `<tr data-linha="${esc(i.produto_id)}">
      <td class="num muted">${esc(i.posicao)}</td>
      <td>${linkProduto(i)}${detalhe(i.marca, i.categoria)}</td>
      <td>${esc(i.ref || '—')}${i.ean ? `<div class="muted detalhe">${esc(i.ean)}</div>` : ''}</td>
      <td class="num">${esc(brl(i.preco))}</td>
      <td class="num"><span class="${classeDias(i.dias)}">${esc(i.texto_dias ?? '—')}</span></td>
      <td class="acao"><button type="button" class="btn-conferir" data-acao="abrir" data-id="${esc(i.produto_id)}">Marcar pedido feito</button></td>
    </tr>`;
}

// Formulário na própria linha (marcar ou editar): previsão obrigatória, observação curta opcional.
export function formPedido(i, hoje) {
  return `<tr class="linha-form" data-form="${esc(i.produto_id)}"><td colspan="6">
      <div class="form-pedido">
        <label>Previsão de chegada<input class="input" type="date" name="previsao" required min="${somarDias(hoje, -7)}" max="${somarDias(hoje, 365)}" value="${esc(i.previsao ?? '')}"></label>
        <label class="obs">Observação (opcional)<input class="input" type="text" name="obs" maxlength="200" placeholder="Nº do pedido ou fornecedor" value="${esc(i.obs ?? '')}"></label>
        <button type="button" class="btn btn-prim" data-acao="salvar" data-id="${esc(i.produto_id)}">Salvar pedido feito</button>
        <button type="button" class="btn" data-acao="cancelar">Cancelar</button>
        <span class="erro-form" role="alert"></span>
      </div></td></tr>`;
}

export function textoSituacao(p) {
  if (p.situacao === 'atrasado') return `Atrasado ${plural(p.dias_situacao, 'dia', 'dias')}`;
  if (p.situacao === 'chega') return p.dias_situacao === 0 ? 'Chega hoje' : `Chega em ${plural(p.dias_situacao, 'dia', 'dias')}`;
  return 'No prazo';
}
const PILULA = { atrasado: 'erro', chega: 'aviso', no_prazo: 'ok' };

export function linhaPedidoFeito(p, fuso = -3) {
  const quem = String(p.quem ?? '').split('@')[0];
  const sem = p.fora_do_site ? 'fora do site' : p.texto_dias ? `sem estoque há ${p.texto_dias}` : '';
  return `<tr data-linha="${esc(p.produto_id)}">
      <td>${linkProduto(p)}${detalhe(p.ref && `ref ${p.ref}`, p.marca, sem)}</td>
      <td>${esc(quem)} · ${esc(dm(diaLocalDe(p.quando, fuso)))}${p.obs ? `<div class="muted detalhe">${esc(p.obs)}</div>` : ''}</td>
      <td class="num">${esc(dm(p.previsao))}</td>
      <td>${pill(PILULA[p.situacao] ?? 'fora', textoSituacao(p))}</td>
      <td class="acao"><button type="button" class="btn-conferir" data-acao="editar" data-id="${esc(p.produto_id)}">Editar</button><button type="button" class="btn-conferir" data-acao="desfazer" data-id="${esc(p.produto_id)}">Desfazer</button></td>
    </tr>`;
}

export function linhaVoltou(v) {
  const pedido = v.tinha_pedido ? `pedido feito${v.previsao ? ` (previsão ${dm(v.previsao)})` : ''}` : '';
  return `<tr>
      <td>${linkProduto(v)}${detalhe(v.ref && `ref ${v.ref}`, v.marca)}</td>
      <td class="num">${esc(dm(v.voltou))}</td>
      <td>${pedido ? pill('ok', pedido) : '<span class="muted">—</span>'}</td>
    </tr>`;
}

export function itensCartoesEstoque(c, temColeta) {
  const item = (rotulo, k, sub) => (temColeta
    ? { rotulo, icone: 'estoque', valor: int(c[k] ?? 0), contagem: `estoque-${k}`, numero: c[k] ?? 0, formatar: int, sub }
    : { rotulo, icone: 'estoque', valor: '—', contagem: `estoque-${k}`, sub });
  const atrasados = c.atrasados ?? 0;
  return [
    item('Falta pedir', 'falta_pedir', 'dos 200 mais vendidos'),
    item('Zerados há +30 dias', 'zerados_30', 'sem pedido feito'),
    item('Pedido feito', 'pedido_feito', temColeta && atrasados ? `${atrasados} com chegada atrasada` : 'aguardando chegada'),
    item('Voltaram ao estoque', 'voltaram_7', 'nos últimos 7 dias'),
  ];
}

export function itensSubEstoque(contagem) {
  return [
    { id: 'comprar', rotulo: 'Comprar', n: contagem?.comprar, alerta: true },
    { id: 'pedido-feito', rotulo: 'Pedido feito', n: contagem?.pedido_feito },
    { id: 'voltaram', rotulo: 'Voltaram ao estoque', n: contagem?.voltaram },
  ];
}

export const COLUNAS_CSV = {
  comprar: [
    { titulo: '#', chave: 'posicao', formato: 'int' },
    { titulo: 'Produto', chave: 'nome' },
    { titulo: 'Marca', chave: 'marca' },
    { titulo: 'Categoria', chave: 'categoria' },
    { titulo: 'Ref', chave: 'ref' },
    { titulo: 'EAN', chave: 'ean' },
    { titulo: 'Preço', chave: 'preco', formato: 'brl' },
    { titulo: 'Sem estoque há', chave: 'texto_dias' },
    { titulo: 'Link', chave: 'url' },
  ],
  'pedido-feito': [
    { titulo: 'Produto', chave: 'nome' },
    { titulo: 'Marca', chave: 'marca' },
    { titulo: 'Ref', chave: 'ref' },
    { titulo: 'Previsão de chegada', chave: 'previsao', formato: 'data' },
    { titulo: 'Situação', chave: 'situacao_texto' },
    { titulo: 'Pedido por', chave: 'quem' },
    { titulo: 'Observação', chave: 'obs' },
    { titulo: 'Sem estoque há', chave: 'texto_dias' },
    { titulo: 'Link', chave: 'url' },
  ],
  voltaram: [
    { titulo: 'Produto', chave: 'nome' },
    { titulo: 'Marca', chave: 'marca' },
    { titulo: 'Ref', chave: 'ref' },
    { titulo: 'Voltou em', chave: 'voltou', formato: 'data' },
    { titulo: 'Tinha pedido feito', chave: 'tinha_pedido_texto' },
    { titulo: 'Previsão', chave: 'previsao', formato: 'data' },
    { titulo: 'Link', chave: 'url' },
  ],
};

const CABECALHOS = {
  comprar: ['#', 'Produto', 'Ref / EAN', 'Preço', 'Sem estoque há', ''],
  'pedido-feito': ['Produto', 'Pedido por', 'Previsão', 'Situação', ''],
  voltaram: ['Produto', 'Voltou em', 'Pedido feito'],
};
const VAZIOS = {
  comprar: 'Nenhum dos mais vendidos falta pedir.',
  'pedido-feito': 'Nenhum pedido feito aguardando chegada.',
  voltaram: 'Nada voltou ao estoque nos últimos 14 dias.',
};
const LISTA_DE = { comprar: 'comprar', 'pedido-feito': 'pedidos', voltaram: 'voltaram' };
const SUBS = ['comprar', 'pedido-feito', 'voltaram'];

const opcoes = (valores, rotulo) => `<option value="">${esc(rotulo)}</option>${[...new Set(valores.filter(Boolean))]
  .sort((a, b) => a.localeCompare(b, 'pt-BR')).map((v) => `<option value="${esc(v)}">${esc(v)}</option>`).join('')}`;

export async function render(el, ctx) {
  const sub = SUBS.includes(ctx.sub) ? ctx.sub : 'comprar';
  ctx.aplicaveis([]);
  const fuso = Number.isFinite(ctx.eu?.fusoHoras) ? ctx.eu.fusoHoras : -3;
  const filtrosLocais = sub === 'comprar'
    ? `<label class="filtro-select"><span class="filtro-rotulo">Marca</span><select data-b="marca" aria-label="Filtrar por marca"></select></label>
       <label class="filtro-select"><span class="filtro-rotulo">Categoria</span><select data-b="categoria" aria-label="Filtrar por categoria"></select></label>`
    : '';
  const { raiz } = estrutura(el, `estoque-${sub}`, `
    <div data-b="subabas">${htmlSubAbas('estoque', itensSubEstoque(null), sub, ctx.filtros)}</div>
    ${sub === 'comprar' ? `<section class="secao" aria-label="Resumo" data-b="cartoes">${cartoesEsqueleto(4, 's3')}</section>` : ''}
    <section class="card secao">
      <div class="ferramentas-estoque">
        <span class="campo-busca"><input class="input" type="search" data-b="busca" placeholder="Buscar por nome, ref ou EAN…" aria-label="Buscar produto"></span>
        ${filtrosLocais}
        <span class="sub" data-b="atualizado"></span>
        <button type="button" class="btn" data-b="planilha" disabled>Baixar planilha</button>
      </div>
      <div data-b="lista"></div>
    </section>`, 'dados');
  const b = (k) => raiz.querySelector(`[data-b="${k}"]`);
  let dados = null;
  let pedido = null;
  const obter = () => {
    pedido ??= ctx.api('/api/estoque').catch((e) => {
      pedido = null;
      throw e;
    });
    return pedido;
  };
  const hoje = () => hojeLocal(fuso);
  const filtroAtual = () => ({ busca: b('busca').value, marca: b('marca')?.value ?? '', categoria: b('categoria')?.value ?? '' });
  const listaAtual = () => filtrar(dados?.[LISTA_DE[sub]] ?? [], filtroAtual());

  const pintarLista = () => {
    if (!dados) return;
    const lista = listaAtual();
    const alvo = b('lista');
    if (!lista.length) {
      const filtrado = (dados[LISTA_DE[sub]] ?? []).length > 0;
      semDados(alvo, !dados.atualizado ? 'Coleta do estoque ainda não concluída.' : filtrado ? 'Nada encontrado com esse filtro.' : VAZIOS[sub]);
      return;
    }
    const linha = sub === 'comprar' ? linhaComprar : sub === 'pedido-feito' ? (p) => linhaPedidoFeito(p, fuso) : linhaVoltou;
    alvo.innerHTML = `<div class="tabela-wrap"><table class="tabela-despacho tabela-estoque">
      <thead><tr>${CABECALHOS[sub].map((c) => `<th scope="col">${c}</th>`).join('')}</tr></thead>
      <tbody>${lista.map(linha).join('')}</tbody></table></div>`;
  };
  const pintarTudo = (d) => {
    dados = d;
    b('subabas').innerHTML = htmlSubAbas('estoque', itensSubEstoque(d.contagem), sub, ctx.filtros);
    if (sub === 'comprar') {
      pintarFileira(b('cartoes'), itensCartoesEstoque(d.cartoes ?? {}, Boolean(d.atualizado)), 's3');
      const marca = b('marca').value;
      const categoria = b('categoria').value;
      b('marca').innerHTML = opcoes((d.comprar ?? []).map((i) => i.marca), 'Todas');
      b('categoria').innerHTML = opcoes((d.comprar ?? []).map((i) => i.categoria), 'Todas');
      b('marca').value = [...b('marca').options].some((o) => o.value === marca) ? marca : '';
      b('categoria').value = [...b('categoria').options].some((o) => o.value === categoria) ? categoria : '';
    }
    b('atualizado').textContent = rotuloAtualizado(d.atualizado, Date.now(), fuso);
    b('planilha').disabled = false;
    pintarLista();
  };

  b('busca').addEventListener('input', pintarLista);
  b('marca')?.addEventListener('change', pintarLista);
  b('categoria')?.addEventListener('change', pintarLista);
  b('planilha').addEventListener('click', () => {
    const linhas = listaAtual().map((i) => ({
      ...i,
      situacao_texto: i.situacao ? textoSituacao(i) : '',
      tinha_pedido_texto: i.tinha_pedido ? 'Sim' : 'Não',
    }));
    baixarCsv(`estoque-${sub}-${hoje()}`, csvTexto(COLUNAS_CSV[sub], linhas));
  });

  // Ações nas linhas: abrir/editar o formulário, salvar, cancelar, desfazer. Depois de gravar, relê e repinta.
  const recarregar = async () => {
    pedido = null;
    pintarTudo(await obter());
    ctx.atualizarSelo?.();
  };
  b('lista').addEventListener('click', async (ev) => {
    const botao = ev.target.closest('button[data-acao]');
    if (!botao || !dados) return;
    const { acao, id } = botao.dataset;
    const fechar = () => raiz.querySelectorAll('tr.linha-form').forEach((f) => f.remove());
    if (acao === 'cancelar') return fechar();
    if (acao === 'abrir' || acao === 'editar') {
      fechar();
      const item = (acao === 'abrir' ? dados.comprar : dados.pedidos).find((i) => i.produto_id === id);
      const tr = botao.closest('tr');
      if (!item || !tr) return;
      tr.insertAdjacentHTML('afterend', formPedido(item, hoje()));
      tr.nextElementSibling.querySelector('input[name="previsao"]').focus();
      return;
    }
    botao.disabled = true;
    try {
      if (acao === 'salvar') {
        const form = botao.closest('.form-pedido');
        const previsao = form.querySelector('input[name="previsao"]');
        if (!previsao.value || !previsao.checkValidity()) {
          form.querySelector('.erro-form').textContent = 'Informe uma previsão de chegada válida.';
          botao.disabled = false;
          return;
        }
        await ctx.api('/api/estoque/pedido', null, { metodo: 'POST', corpo: { produto_id: id, previsao: previsao.value, obs: form.querySelector('input[name="obs"]').value, pedido: true } });
      } else if (acao === 'desfazer') {
        await ctx.api('/api/estoque/pedido', null, { metodo: 'POST', corpo: { produto_id: id, pedido: false } });
      }
      await recarregar();
    } catch (e) {
      botao.disabled = false;
      const msg = botao.closest('.form-pedido')?.querySelector('.erro-form');
      if (msg) msg.textContent = e?.mensagem || 'Não foi possível salvar. Tente de novo.';
      else botao.textContent = 'Tente de novo';
    }
  });

  await Promise.all([
    sub === 'comprar' ? bloco(b('cartoes'), ctx, {
      carregar: obter,
      pintar: (d) => pintarFileira(b('cartoes'), itensCartoesEstoque(d.cartoes ?? {}, Boolean(d.atualizado)), 's3'),
    }) : null,
    bloco(b('lista'), ctx, {
      carregar: obter,
      pintar: pintarTudo,
      aoFalhar: () => { if (sub === 'comprar') pintarFileira(b('cartoes'), itensCartoesEstoque({}, false), 's3'); },
    }),
  ]);
}
