// Shell do painel: quem sou eu → menu com as abas permitidas → rota pelo hash → view da aba.
import { api } from './api.js';
import { montarBarra } from './barra-filtros.js';
import { trocarTela } from './movimento.js';
import { LISTAS, ROTULOS_ABAS, comLista, hojeLocal, lerHash, montarHash, textoSelo } from './estado.js';
import { gruposVisiveis, icone } from './icones.js';
import { avisoDados, carregando, dadosAte, erroCartao, esc, iniciais, pronto, rodapeHtml } from './ui.js';

const ABAS = ROTULOS_ABAS;
const ADMIN = { usuarios: 'Usuários e permissões' };
const IMPLEMENTADAS = new Set(['visao', 'vendas', 'clientes', 'estoque', 'pedidos', 'conciliacao', 'usuarios']);
const ABAS_COM_FILTRO = ['visao', 'vendas', 'clientes', 'pedidos'];
const LEGADO = '/legado/';
// Linha abaixo do título de cada aba (vazio = sem subtítulo).
const SUBTITULOS = {
  visao: 'Resumo das abas e o que precisa de atenção',
  vendas: 'Faturamento, origens, marcas e produtos',
  clientes: 'Novos × recorrentes',
  estoque: 'Mais vendidos sem estoque no site e o que já foi pedido ao fornecedor',
  pedidos: 'Pedidos do site travados ou duplicados, o prazo dos marketplaces e o rastreio das entregas',
  conciliacao: 'Fechamento do mês dos marketplaces e do frete por transportadora',
  usuarios: 'Pessoas, perfis e histórico de mudanças',
};

const raiz = document.getElementById('app');
let eu = null;
let opcoes = null;
let rota = null;
let aplicaveisAtuais = null;
let controle = null;
let el = {};

const fuso = () => (Number.isFinite(eu?.fusoHoras) ? eu.fusoHoras : -3);
const hoje = () => hojeLocal(fuso());
const rotuloDe = (aba) => ABAS[aba] ?? ADMIN[aba] ?? aba;

function permitidas() {
  const lista = Object.keys(ABAS).filter((a) => eu.abas.includes(a));
  if (eu.admin) lista.push('usuarios');
  return lista;
}

function irPara(aba, filtros, sub) {
  const h = montarHash(aba, filtros, sub);
  if (h !== window.location.hash) window.location.hash = h;
}

// ---------- telas fora do shell ----------

function telaSimples(html) {
  raiz.removeAttribute('aria-busy');
  raiz.className = 'app app-simples';
  raiz.innerHTML = `<main class="cartao-central" id="conteudo" tabindex="-1">${html}${rodapeHtml()}</main>`;
}

async function semAcesso() {
  try {
    const mod = await import('./views/sem-acesso.js');
    telaSimples('');
    const main = raiz.querySelector('main');
    mod.render(main, { eu, api });
    main.insertAdjacentHTML('beforeend', rodapeHtml()); // a view reescreve o main inteiro
  } catch {
    telaSimples(`<span class="selo selo-aviso">Sem acesso</span>
      <strong>Você ainda não tem acesso. Peça ao administrador.</strong>
      <span class="muted">Entrou como <span class="num">${esc(eu.email)}</span></span>`);
  }
}

function falhaInicial(e) {
  telaSimples(`<span class="selo selo-erro">Erro</span>
    <strong>Não foi possível abrir o painel</strong>
    <span class="muted">${esc(e?.mensagem || 'Falha inesperada.')}</span>
    <button type="button" class="btn" data-recarregar>Tentar de novo</button>`);
  raiz.querySelector('[data-recarregar]').addEventListener('click', () => window.location.reload());
}

// ---------- shell ----------

function montarShell() {
  const loja = eu.loja?.nome || 'Painel';
  const link = (a) => `<li><a href="#${a}" data-aba="${a}">${icone(a)}
      <span class="menu-rotulo">${esc(rotuloDe(a))}</span>${IMPLEMENTADAS.has(a) ? '' : '<span class="selo">em breve</span>'}${SELOS[a] ? `<span class="selo-num" data-selo="${a}" hidden></span>` : ''}</a></li>`;
  const grupos = gruposVisiveis(permitidas()).map((g) => `<div class="menu-sep" id="grupo-${g.id}">${esc(g.titulo)}</div>
        <ul class="menu" aria-labelledby="grupo-${g.id}">${g.abas.map(link).join('')}</ul>`).join('');
  const perfil = `${eu.superAdmin ? 'Super admin' : eu.perfil || '—'}${eu.admin && !eu.superAdmin ? ' · admin' : ''}`;
  const ate = dadosAte(eu.coletas, fuso());
  raiz.removeAttribute('aria-busy');
  raiz.className = 'app';
  raiz.innerHTML = `
    <aside class="lateral" id="menu" aria-label="Menu">
      <div class="marca"><i class="marca-ponto" aria-hidden="true"></i><span>${esc(loja)}</span></div>
      <nav>${grupos}
        <div class="menu-sep"></div>
        <ul class="menu"><li><a href="${LEGADO}">${icone('legado')}<span class="menu-rotulo">Relatórios antigos</span><span class="menu-externo" aria-hidden="true">↗</span></a></li></ul>
      </nav>
      <div class="lateral-pe">
        <span class="avatar" aria-hidden="true">${esc(iniciais(eu.nome, eu.email))}</span>
        <span class="lateral-eu">
          <span class="lateral-nome" title="${esc(eu.nome || eu.email)}">${esc(eu.nome || eu.email)}</span>
          <span class="lateral-perfil">${esc(perfil)}</span>
        </span>
      </div>
    </aside>
    <button type="button" class="veu" aria-label="Fechar menu" tabindex="-1"></button>
    <div class="principal">
      <header class="topo">
        <button type="button" class="btn-menu" aria-label="Abrir menu" aria-expanded="false" aria-controls="menu">☰</button>
        <div class="topo-cabeca">
          <span class="sobrelinha">Painel${ate ? ` · dados até ${ate}` : ''}</span>
          <h1 class="topo-titulo" id="titulo"></h1>
          <p class="topo-sub" id="subtitulo" hidden></p>
        </div>
      </header>
      <div class="barra-filtros" id="filtros" hidden></div>
      <div class="avisos" id="avisos" hidden></div>
      <main class="conteudo" id="conteudo" tabindex="-1"></main>
      ${rodapeHtml()}
    </div>`;
  el = {
    menu: raiz.querySelector('.lateral'),
    botaoMenu: raiz.querySelector('.btn-menu'),
    titulo: raiz.querySelector('#titulo'),
    subtitulo: raiz.querySelector('#subtitulo'),
    filtros: raiz.querySelector('#filtros'),
    avisos: raiz.querySelector('#avisos'),
    conteudo: raiz.querySelector('#conteudo'),
  };
  const alternarMenu = (abrir) => {
    document.body.classList.toggle('menu-aberto', abrir);
    el.botaoMenu.setAttribute('aria-expanded', String(abrir));
    if (abrir) el.menu.querySelector('a')?.focus();
  };
  el.botaoMenu.addEventListener('click', () => alternarMenu(!document.body.classList.contains('menu-aberto')));
  raiz.querySelector('.veu').addEventListener('click', () => alternarMenu(false));
  el.menu.addEventListener('click', (ev) => {
    if (ev.target.closest('a')) alternarMenu(false);
  });
  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && document.body.classList.contains('menu-aberto')) {
      alternarMenu(false);
      el.botaoMenu.focus();
    }
  });
  avisoDados(el.avisos, eu.coletas ?? [], eu.agenda ?? {}, { fusoHoras: fuso() });
}

// Números no menu: Pedidos = casos do site não conferidos; Estoque = mais vendidos sem estoque que faltam pedir.
// Erro ou zero = sem selo, sem aviso.
const SELO_MS = 5 * 60_000;
const SELOS = {
  pedidos: ['/api/pedidos/site/contagem', 'caso(s) do site para conferir'],
  estoque: ['/api/estoque/contagem', 'produto(s) sem estoque para pedir'],
};
async function atualizarSelo() {
  await Promise.all(Object.entries(SELOS).map(async ([aba, [caminho, rotulo]]) => {
    const selo = raiz.querySelector(`[data-selo="${aba}"]`);
    if (!selo || !eu?.abas?.includes(aba)) return;
    let texto = '';
    try {
      texto = textoSelo((await api(caminho))?.total);
    } catch {
      texto = '';
    }
    selo.textContent = texto;
    selo.hidden = !texto;
    selo.setAttribute('aria-label', texto ? `${texto} ${rotulo}` : '');
  }));
}

// Remontar a barra fecha um popover aberto: só remonta quando algo que ela mostra mudou.
let chaveBarra = null;

function desenharBarra() {
  if (!aplicaveisAtuais?.size) {
    chaveBarra = null;
    el.filtros.hidden = true;
    el.filtros._desmontar?.();
    el.filtros.replaceChildren();
    return;
  }
  const chave = [montarHash('', rota.filtros), [...aplicaveisAtuais].sort().join(','), hoje(), opcoes ? 1 : 0].join('|');
  if (chave === chaveBarra) return;
  chaveBarra = chave;
  el.filtros.hidden = false;
  montarBarra(el.filtros, {
    filtros: rota.filtros,
    opcoes,
    aplicaveis: aplicaveisAtuais,
    hoje: hoje(),
    aoMudar: (f) => irPara(rota.aba, f, rota.sub),
  });
}

// Módulos das views já carregados. As abas de dados são pré-carregadas depois do shell para que a troca
// de aba (síncrona, dentro da View Transition) já pinte o esqueleto delas com os nomes do morph dos KPIs.
const views = new Map();
const PRECARREGAR = ['visao', 'vendas', 'clientes'];

function precarregarViews() {
  for (const aba of PRECARREGAR) {
    if (!eu.abas.includes(aba) || views.has(aba)) continue;
    import(`./views/${aba}.js`).then((mod) => views.set(aba, mod), () => {}); // falha: carrega na hora, como antes
  }
}

async function carregarView(aba) {
  if (!IMPLEMENTADAS.has(aba)) return import('./views/em-breve.js');
  if (views.has(aba)) return views.get(aba);
  try {
    const mod = await import(`./views/${aba}.js`);
    views.set(aba, mod);
    return mod;
  } catch {
    return import('./views/em-breve.js');
  }
}

async function rotear() {
  const lido = lerHash(window.location.hash, hoje());
  const lista = permitidas();
  if (!lista.length) {
    el.titulo.textContent = 'Sem abas';
    el.conteudo.innerHTML = '<div class="estado-grande"><strong>Nenhuma aba liberada para você</strong><span class="muted">Peça ao administrador</span></div>';
    return;
  }
  if (!lista.includes(lido.aba)) {
    window.location.replace(montarHash(lista[0], lido.filtros));
    return;
  }
  const canonico = montarHash(lido.aba, lido.filtros, lido.sub, lido);
  if (canonico !== window.location.hash) window.history.replaceState(null, '', canonico);

  const primeira = !rota;
  const trocouAba = rota?.aba !== lido.aba;
  rota = lido;
  if (trocouAba) {
    aplicaveisAtuais = null;
    atualizarSelo();
  }

  controle?.abort();
  controle = new AbortController();
  const meu = controle;

  const ctx = {
    eu,
    aba: rota.aba,
    sub: rota.sub,
    rota,
    irPara: (extras) => {
      const h = montarHash(rota.aba, rota.filtros, rota.sub, extras);
      if (h !== window.location.hash) window.location.hash = h;
    },
    rotulo: rotuloDe(rota.aba),
    filtros: rota.filtros,
    opcoes,
    // Chamadas da view já levam o sinal da rota: resposta de rota antiga é abortada e nunca pinta.
    api: (caminho, filtros, opcoesApi) => api(caminho, filtros, { signal: meu.signal, ...opcoesApi }),
    signal: meu.signal,
    vivo: () => !meu.signal.aborted,
    atualizarSelo,
    aplicarFiltro(chave, valor) {
      if (!LISTAS.includes(chave) || rota.filtros[chave].includes(valor)) return;
      const novo = comLista(rota.filtros, chave, [...rota.filtros[chave], valor], opcoes?.cidades);
      if (novo) irPara(rota.aba, novo, rota.sub);
    },
    aplicaveis(conjunto) {
      if (meu !== controle) return;
      aplicaveisAtuais = new Set(conjunto);
      desenharBarra();
    },
  };

  // Troca de aba: título, menu e #conteudo (já no carregando) mudam numa View Transition.
  // A callback é síncrona e nunca espera a API: a transição captura a tela nova já montada, em geral
  // com o esqueleto da view (ou o carregando genérico, se o módulo da aba ainda não chegou).
  // Se o módulo da aba já está carregado e tem esqueleto(), a tela nova nasce com a estrutura
  // da view (e os view-transition-name dos KPIs): é isso que faz o morph entre as abas acontecer.
  let comEsqueleto = false;
  const pintarTela = () => {
    if (meu !== controle) return; // uma rota mais nova já pintou
    el.titulo.textContent = rotuloDe(rota.aba);
    el.subtitulo.textContent = SUBTITULOS[rota.aba] ?? '';
    el.subtitulo.hidden = !el.subtitulo.textContent;
    document.title = `${rotuloDe(rota.aba)} · ${eu.loja?.nome || 'Painel'}`;
    raiz.querySelectorAll('.menu a[data-aba]').forEach((a) => {
      if (a.dataset.aba === rota.aba) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    });
    desenharBarra();
    if (!trocouAba) return;
    el.conteudo.replaceChildren();
    const esqueleto = views.get(rota.aba)?.esqueleto;
    if (typeof esqueleto === 'function') {
      try {
        esqueleto(el.conteudo, ctx);
        comEsqueleto = true;
        return;
      } catch {
        el.conteudo.replaceChildren(); // esqueleto falhou: cai no carregando genérico
      }
    }
    carregando(el.conteudo);
  };

  let telaTrocada;
  if (trocouAba) {
    // 1ª tela: não há de onde transicionar.
    telaTrocada = primeira ? pintarTela() : trocarTela(pintarTela);
    window.scrollTo(0, 0);
  } else pintarTela();
  try {
    // A view só pinta depois que a troca limpou #conteudo (senão o carregando apagaria a view).
    const [mod] = await Promise.all([carregarView(rota.aba), telaTrocada]);
    if (meu !== controle) return;
    pronto(el.conteudo);
    // O carregando genérico sai; o esqueleto da view fica, e render() reaproveita a estrutura.
    if (trocouAba && !comEsqueleto) el.conteudo.replaceChildren();
    await mod.render(el.conteudo, ctx);
  } catch (e) {
    if (e?.name === 'AbortError' || meu !== controle) return;
    erroCartao(el.conteudo, e?.mensagem || 'Não foi possível abrir esta aba.', () => rotear());
  }
}

async function carregarOpcoes() {
  if (!ABAS_COM_FILTRO.some((a) => eu.abas.includes(a))) return;
  try {
    opcoes = await api('/api/opcoes');
  } catch {
    opcoes = null; // a barra continua funcionando com os valores já escolhidos
  }
  if (aplicaveisAtuais) desenharBarra();
}

async function iniciar() {
  try {
    eu = await api('/api/eu');
  } catch (e) {
    falhaInicial(e);
    return;
  }
  if (!eu.ativo) {
    semAcesso();
    return;
  }
  montarShell();
  setInterval(atualizarSelo, SELO_MS);
  window.addEventListener('hashchange', rotear);
  carregarOpcoes();
  rotear();
  precarregarViews();
}

// O link "pular para o conteúdo" não pode mexer no hash (o hash é a rota).
document.querySelector('.pular')?.addEventListener('click', (ev) => {
  ev.preventDefault();
  document.getElementById('conteudo')?.focus();
});

iniciar();
