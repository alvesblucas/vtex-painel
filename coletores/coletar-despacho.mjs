// Coletor de despacho: pedidos de marketplace em aberto na OMS da VTEX -> D1 (despacho_aberto,
// despacho_historico, coletas), sem dado pessoal. Roda de hora em hora.
// Uso: node coletores/coletar-despacho.mjs --config <caminho> [--saida-novos <arquivo.md>]
import { writeFileSync, unlinkSync, mkdirSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { carregarConfig } from './config.mjs';
import { canalDe, diaLocal } from './pedidos-regras.mjs';
import { upsertSql, criarD1Rest, aplicarComRetentativa } from './d1.mjs';
import { criarVtex } from './vtex.mjs';
import { registrarColeta, limparErro } from './coletar-pedidos.mjs';
import { prazoDoPedido, situacao, chegouAtrasado, camposDoPedido } from './despacho-regras.mjs';

const DIA_MS = 86_400_000;
const HORA_MS = 3_600_000;
const PARALELO = 5;
const PAGINAS = 30;

export const STATUS_ABERTOS = [
  'order-created', 'order-accepted', 'on-order-completed', 'payment-pending',
  'waiting-for-order-authorization', 'approve-payment', 'payment-approved', 'window-to-cancel',
  'ready-for-handling', 'start-handling', 'handling', 'waiting-for-seller-decision',
  'waiting-for-sellers-confirmation', 'waiting-ffmt-authorization',
];

export function ehMarketplace(resumoOuPedido, cfg) {
  const id = resumoOuPedido?.affiliateId;
  return Boolean(id) && cfg.afiliados?.[id] !== 'Site';
}

export function casosNovos(linha, avisado) {
  const ja = new Set(String(avisado ?? '').split(',').filter(Boolean));
  const atuais = [];
  if (linha.situacao === 'hoje' || linha.situacao === 'atrasado') atuais.push(linha.situacao);
  if (linha.chegou_atrasado) atuais.push('chegada');
  if (linha.situacao === 'sem_regra') atuais.push('sem_regra');
  return atuais.filter((f) => !ja.has(f));
}

const iso = (ms) => new Date(ms).toISOString();

async function listar(vtex, extra, mensagemGrande) {
  const saida = [];
  for (let pagina = 1; pagina <= PAGINAS; pagina++) {
    const q = new URLSearchParams({ ...extra, per_page: '100', page: String(pagina) });
    const r = await vtex.get(`/api/oms/pvt/orders?${q}`);
    if ((r?.paging?.pages ?? 0) > PAGINAS) throw new Error(mensagemGrande);
    saida.push(...(r?.list ?? []));
    if (!r || pagina >= (r.paging?.pages ?? 0)) break;
  }
  return [...new Map(saida.map((o) => [o.orderId, o])).values()];
}

async function abrir(vtex, lista) {
  const abertos = [];
  let proximo = 0;
  async function trabalhador() {
    while (proximo < lista.length) {
      const resumo = lista[proximo++];
      const pedido = await vtex.get(`/api/oms/pvt/orders/${resumo.orderId}`);
      if (!pedido?.orderId) throw new Error('pedido vazio na resposta da OMS');
      abertos.push(pedido);
    }
  }
  await Promise.all(Array.from({ length: PARALELO }, trabalhador));
  return abertos;
}

function calcular(pedido, cfg, feriados, agoraMs) {
  const c = camposDoPedido(pedido);
  const compra = c.compraMarketplace ?? c.criado;
  const regra = cfg.despacho.marketplaces[c.afiliado] ?? null;
  const { prazo, fonte } = prazoDoPedido({
    compraIso: compra, prazoMarketplaceIso: c.prazoMarketplace, regra, fusoHoras: cfg.fusoHoras, feriados,
  });
  return { c, compra, prazo, fonte, situacao: situacao(prazo, agoraMs, cfg.fusoHoras) };
}

export async function rodarDespacho({ agoraMs, segredos = [] }, deps) {
  const { vtex, d1, cfg, aplicar, feriados, log = console.log } = deps;
  const quando = iso(agoraMs);
  try {
    const desde30 = agoraMs - 30 * DIA_MS;
    const anos = [...new Set([new Date(desde30).getUTCFullYear(), new Date(agoraMs).getUTCFullYear(), new Date(agoraMs).getUTCFullYear() + 1])];
    let setFeriados;
    try {
      setFeriados = await feriados(anos);
    } catch {
      setFeriados = new Set();
      log('Aviso: feriados indisponíveis; contando como dia útil.');
    }

    const resumos = (await listar(vtex, {
      f_creationDate: `creationDate:[${iso(desde30)} TO ${quando}]`,
      f_status: STATUS_ABERTOS.join(','),
    }, 'mais de 3.000 pedidos em aberto; listagem incompleta')).filter((o) => ehMarketplace(o, cfg));
    const pedidos = await abrir(vtex, resumos);

    const anteriores = new Map(
      (await d1.consulta('SELECT pedido_id, avisado FROM despacho_aberto')).map((r) => [r.pedido_id, r.avisado ?? '']),
    );
    const linhas = [];
    const novos = [];
    for (const p of pedidos) {
      const { c, compra, prazo, fonte, situacao: sit } = calcular(p, cfg, setFeriados, agoraMs);
      const atrasou = chegouAtrasado(c.compraMarketplace, c.criado, cfg.despacho.chegadaAtrasadaHoras);
      const marketplace = canalDe(p, cfg);
      const parcial = { situacao: sit, chegou_atrasado: atrasou ? 1 : 0 };
      const anterior = anteriores.get(c.id) ?? '';
      const flags = casosNovos(parcial, anterior);
      const avisado = [...new Set([...anterior.split(',').filter(Boolean), ...casosNovos(parcial, '')])].join(',');
      linhas.push({
        pedido_id: c.id, marketplace, compra, chegou_vtex: c.criado, prazo, prazo_fonte: fonte,
        status: c.status, chegou_atrasado: parcial.chegou_atrasado, avisado, atualizado: quando,
      });
      if (flags.length) novos.push({ pedido_id: c.id, marketplace, prazo, situacao: sit, flags });
    }

    const { ultimo_ok: ultimoOk } = (await d1.consulta("SELECT ultimo_ok FROM coletas WHERE fonte = 'despacho'"))[0] ?? {};
    const desde = ultimoOk ? Date.parse(ultimoOk) - 2 * HORA_MS : agoraMs - 7 * DIA_MS;
    const faturadosResumo = (await listar(vtex, {
      f_invoicedDate: `invoicedDate:[${iso(desde)} TO ${quando}]`,
    }, 'mais de 3.000 pedidos faturados; listagem incompleta')).filter((o) => ehMarketplace(o, cfg));
    const historico = [];
    for (const p of await abrir(vtex, faturadosResumo)) {
      const { c, compra, prazo, fonte } = calcular(p, cfg, setFeriados, agoraMs);
      if (!c.faturado) continue;
      historico.push({
        pedido_id: c.id, marketplace: canalDe(p, cfg), dia: diaLocal(c.faturado, cfg.fusoHoras), compra,
        chegou_vtex: c.criado, prazo, prazo_fonte: fonte, faturado: c.faturado,
        folga_min: prazo ? Math.round((Date.parse(prazo) - Date.parse(c.faturado)) / 60000) : null,
      });
    }

    const partes = ['DELETE FROM despacho_aberto'];
    if (linhas.length) partes.push(upsertSql('despacho_aberto', linhas, ['pedido_id']));
    if (historico.length) partes.push(upsertSql('despacho_historico', historico, ['pedido_id']));
    await aplicar(`${partes.join(';\n')};\n`);

    await registrarColeta(d1, { fonte: 'despacho', quando, ok: 1, registros: linhas.length, erro: null });
    log(`Despacho: ${linhas.length} em aberto, ${historico.length} faturados, ${novos.length} casos novos`);
    return { abertos: linhas.length, faturados: historico.length, novos };
  } catch (e) {
    try {
      await registrarColeta(d1, { fonte: 'despacho', quando, ok: 0, registros: 0, erro: limparErro(e, segredos) });
    } catch (e2) {
      log(`Não foi possível registrar a falha: ${limparErro(e2, segredos)}`);
    }
    throw e;
  }
}

// ---------- feriados ----------
export function criarFeriados(cfg, { fetch: f = globalThis.fetch } = {}) {
  return async (anos) => {
    if (cfg.despacho.feriados !== 'brasilapi') return new Set();
    const dias = new Set();
    for (const ano of anos) {
      const r = await f(`https://brasilapi.com.br/api/feriados/v1/${ano}`, { signal: AbortSignal.timeout(10_000) });
      if (!r.ok) throw new Error(`BrasilAPI ${ano} -> ${r.status}`);
      for (const h of await r.json()) dias.add(h.date);
    }
    return dias;
  };
}

// ---------- CLI ----------
const USO = 'Uso: node coletores/coletar-despacho.mjs --config <caminho> [--saida-novos <arquivo.md>]';

export function lerArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 2) {
    const nome = argv[i]?.replace(/^--/, '');
    if (!['config', 'saida-novos'].includes(nome) || argv[i + 1] === undefined) throw new Error(USO);
    args[nome] = argv[i + 1];
  }
  if (!args.config) throw new Error('Falta --config <caminho>');
  return args;
}

export function tabelaNovos(novos, fusoHoras) {
  const linhas = ['| Marketplace | Pedido | Prazo (local) | Situação |', '| --- | --- | --- | --- |'];
  for (const n of novos) {
    const prazo = n.prazo
      ? new Date(Date.parse(n.prazo) + fusoHoras * HORA_MS).toISOString().slice(0, 16).replace('T', ' ')
      : '-';
    linhas.push(`| ${n.marketplace} | ${n.pedido_id} | ${prazo} | ${n.situacao} |`);
  }
  return `${linhas.join('\n')}\n`;
}

function pastaTemporaria() {
  const t = tmpdir();
  if (!/[\s"&|<>^%]/.test(t)) return t;
  const local = resolve('.tmp');
  mkdirSync(local, { recursive: true });
  return local;
}

function criarAplicar(banco) {
  return async (sql) => {
    const caminho = join(pastaTemporaria(), `painel-${Date.now()}-${process.pid}.sql`);
    writeFileSync(caminho, sql, 'utf8');
    try {
      await aplicarComRetentativa(caminho, banco);
    } finally {
      try { unlinkSync(caminho); } catch { /* arquivo já removido */ }
    }
  };
}

async function principal() {
  const args = lerArgs(process.argv.slice(2));
  const cfg = carregarConfig(args.config);
  const env = process.env;
  const segredos = [env.VTEX_APP_KEY, env.VTEX_APP_TOKEN, env.CF_API_TOKEN];
  env.CLOUDFLARE_API_TOKEN ??= env.CF_API_TOKEN;
  env.CLOUDFLARE_ACCOUNT_ID ??= env.CF_ACCOUNT_ID;
  const d1 = criarD1Rest({ accountId: env.CF_ACCOUNT_ID, databaseId: env.CF_D1_ID, token: env.CF_API_TOKEN });
  try {
    const r = await rodarDespacho({ agoraMs: Date.now(), segredos }, {
      vtex: criarVtex({ conta: env.VTEX_CONTA, appKey: env.VTEX_APP_KEY, appToken: env.VTEX_APP_TOKEN }),
      d1,
      cfg,
      aplicar: criarAplicar(env.D1_NOME || 'painel'),
      feriados: criarFeriados(cfg),
      log: console.log,
    });
    if (args['saida-novos'] && r.novos.length) writeFileSync(args['saida-novos'], tabelaNovos(r.novos, cfg.fusoHoras), 'utf8');
    if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `novos=${r.novos.length}\n`);
  } catch (e) {
    console.error(`Falhou: ${limparErro(e, segredos)}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  principal().catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
}
