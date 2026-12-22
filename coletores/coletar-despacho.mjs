// Coletor de despacho: pedidos de marketplace em aberto na OMS da VTEX -> D1 (despacho_aberto,
// despacho_historico, coletas), sem dado pessoal. Roda de hora em hora.
// Uso: node coletores/coletar-despacho.mjs --config <caminho> [--saida-novos <arquivo.md>]
import { writeFileSync, unlinkSync, mkdirSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { carregarConfig } from './config.mjs';
import { canalDe, diaLocal } from './pedidos-regras.mjs';
import { upsertSql, sqlValor, criarD1Rest, aplicarComRetentativa } from './d1.mjs';
import { criarVtex } from './vtex.mjs';
import { registrarColeta, limparErro } from './coletar-pedidos.mjs';
import { prazoDoPedido, situacao, chegouAtrasado, camposDoPedido, notaETransportadora, AGUARDA_LIBERACAO, inicioDoPrazo } from './despacho-regras.mjs';
import { conferirDevolucoes } from './devolucoes.mjs';

const DIA_MS = 86_400_000;
const HORA_MS = 3_600_000;
const PARALELO = 5;
const PAGINAS = 30;
// NF de faturados já gravados sem ela (antes da migração 0015 ou detalhe indisponível): até tantos por rodada.
const COMPLETAR_NF_MAX = 100;
// Mesma janela da tela da Expedição (JANELA_DIAS em functions/api/pedidos/expedicao.js).
const COMPLETAR_NF_DIAS = 15;
const COMPLETAR_RASTREIO_DIAS = 3;
// Devoluções: a consulta lê milhares de linhas, então roda a cada meia hora (folga de 2 min para a rodada não escorregar).
const DEVOLUCOES_MIN = 30;
const FONTE_DEVOLUCOES = 'interno:devolucoes';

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

// mensagemGrande null: listagem com mais de PAGINAS páginas devolve null em vez de lançar.
async function listar(vtex, extra, mensagemGrande) {
  const saida = [];
  for (let pagina = 1; pagina <= PAGINAS; pagina++) {
    const q = new URLSearchParams({ ...extra, per_page: '100', page: String(pagina) });
    const r = await vtex.get(`/api/oms/pvt/orders?${q}`);
    if ((r?.paging?.pages ?? 0) > PAGINAS) {
      if (mensagemGrande === null) return null;
      throw new Error(mensagemGrande);
    }
    saida.push(...(r?.list ?? []));
    if (!r || pagina >= (r.paging?.pages ?? 0)) break;
  }
  return [...new Map(saida.map((o) => [o.orderId, o])).values()];
}

// Abre o detalhe de cada pedido. Erro por pedido não derruba a coleta: com `usarResumo`, o resumo da
// listagem substitui o detalhe (se tiver creationDate); sem ele, o pedido é pulado. Só número e motivo curto no log.
async function abrir(vtex, lista, { usarResumo, stats, log }) {
  const abertos = [];
  let proximo = 0;
  async function trabalhador() {
    while (proximo < lista.length) {
      const resumo = lista[proximo++];
      stats.tentativas++;
      try {
        const pedido = await vtex.get(`/api/oms/pvt/orders/${resumo.orderId}`);
        if (!pedido?.orderId) throw new Error('pedido vazio na resposta da OMS');
        if (!pedido.creationDate) throw new Error('pedido sem creationDate');
        abertos.push(pedido);
      } catch (e) {
        stats.falhas++;
        const motivo = String(e?.message ?? e).split('\n')[0].replace(/https?:\/\/\S+/g, '').slice(0, 80);
        if (usarResumo && resumo.creationDate) {
          log(`Aviso: detalhe do pedido ${resumo.orderId} indisponível (${motivo}); usando o resumo da listagem.`);
          abertos.push({
            orderId: resumo.orderId, affiliateId: resumo.affiliateId, creationDate: resumo.creationDate,
            status: resumo.status, salesChannel: resumo.salesChannel,
          });
        } else {
          log(`Aviso: pedido ${resumo.orderId} pulado (${motivo}).`);
        }
      }
    }
  }
  await Promise.all(Array.from({ length: PARALELO }, trabalhador));
  return abertos;
}

function calcular(pedido, cfg, feriados, agoraMs) {
  const c = camposDoPedido(pedido);
  const compra = c.compraMarketplace ?? c.criado;
  // Ainda não liberado pelo canal: sem prazo (e sem caso novo) até a liberação; liberado tarde, conta dali.
  if (AGUARDA_LIBERACAO.has(c.status)) return { c, compra, prazo: null, fonte: 'liberacao', situacao: 'aguardando_liberacao' };
  const regra = cfg.despacho.marketplaces[c.afiliado] ?? null;
  const { prazo, fonte } = prazoDoPedido({
    compraIso: inicioDoPrazo(compra, c.autorizado), prazoMarketplaceIso: c.prazoMarketplace, regra, fusoHoras: cfg.fusoHoras, feriados,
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
    const stats = { tentativas: 0, falhas: 0 };
    const pedidos = await abrir(vtex, resumos, { usarResumo: true, stats, log });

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
      // Aguardando liberação: zera os avisos, para o atraso depois da liberação voltar a avisar.
      const anterior = sit === 'aguardando_liberacao' ? '' : anteriores.get(c.id) ?? '';
      const flags = casosNovos(parcial, anterior);
      const avisado = [...new Set([...anterior.split(',').filter(Boolean), ...casosNovos(parcial, '')])].join(',');
      linhas.push({
        pedido_id: c.id, marketplace, compra, chegou_vtex: c.criado, prazo, prazo_fonte: fonte,
        status: c.status, chegou_atrasado: parcial.chegou_atrasado, avisado, atualizado: quando,
      });
      if (flags.length) novos.push({ pedido_id: c.id, marketplace, prazo, situacao: sit, flags });
    }

    const { ultimo_ok: ultimoOk } = (await d1.consulta("SELECT ultimo_ok FROM coletas WHERE fonte = 'despacho'"))[0] ?? {};
    const desde = ultimoOk
      ? Math.max(Date.parse(ultimoOk) - 2 * HORA_MS, agoraMs - 3 * DIA_MS)
      : agoraMs - 2 * DIA_MS;
    const faturadosLista = await listar(vtex, {
      f_invoicedDate: `invoicedDate:[${iso(desde)} TO ${quando}]`,
    }, null);
    const historico = [];
    if (faturadosLista === null) {
      log('Aviso: histórico com mais de 3.000 pedidos faturados; pulado nesta execução.');
    } else {
      const faturadosResumo = faturadosLista.filter((o) => ehMarketplace(o, cfg));
      for (const p of await abrir(vtex, faturadosResumo, { usarResumo: false, stats, log })) {
        const { c, compra, prazo, fonte } = calcular(p, cfg, setFeriados, agoraMs);
        if (!c.faturado) continue;
        historico.push({
          pedido_id: c.id, marketplace: canalDe(p, cfg), dia: diaLocal(c.faturado, cfg.fusoHoras), compra,
          chegou_vtex: c.criado, prazo, prazo_fonte: fonte, faturado: c.faturado,
          folga_min: prazo ? Math.round((Date.parse(prazo) - Date.parse(c.faturado)) / 60000) : null,
          ...notaETransportadora(p),
        });
      }
    }
    if (stats.tentativas > 0 && stats.falhas > stats.tentativas / 2) {
      throw new Error(`${stats.falhas} de ${stats.tentativas} detalhes de pedido falharam`);
    }

    // Completa NF/transportadora do histórico recente sem elas, e o rastreio de quem ainda não saiu (o código pode chegar
    // depois da nota, ex.: etiqueta da Raia gerada mais tarde). Primeiro os que ainda não saíram (estão na tela da
    // Expedição), depois os mais recentes. Quem está sem NF vem antes do rastreio, e o rastreio só é procurado nos
    // faturados dos últimos 3 dias (canal que nunca manda código não fica relido 15 dias nem toma a vez da NF).
    // Falhas contadas à parte: não derrubam a coleta.
    const noHistorico = new Set(historico.map((h) => h.pedido_id));
    // h primeiro filtra só pelo histórico (sem ler o rastreio de cada pedido dos 15 dias).
    const semNf = (await d1.consulta(`WITH h AS MATERIALIZED (
        SELECT pedido_id, nf, faturado FROM despacho_historico
        WHERE dia >= ? AND (nf IS NULL OR (rastreio_codigo IS NULL AND faturado >= ?))
      )
      SELECT h.pedido_id FROM h LEFT JOIN rastreio r ON r.pedido_id = h.pedido_id
      WHERE h.nf IS NULL OR (r.coletado_em IS NULL
          AND COALESCE(r.situacao, '') NOT IN ('transito', 'saiu', 'entregue', 'cancelado'))
      ORDER BY h.nf IS NULL DESC,
        (r.coletado_em IS NULL AND COALESCE(r.situacao, '') NOT IN ('transito', 'saiu', 'entregue', 'cancelado')) DESC,
        h.faturado DESC LIMIT ?`,
      [diaLocal(iso(agoraMs - COMPLETAR_NF_DIAS * DIA_MS), cfg.fusoHoras), iso(agoraMs - COMPLETAR_RASTREIO_DIAS * DIA_MS), COMPLETAR_NF_MAX]))
      .map((r) => r.pedido_id).filter((id) => !noHistorico.has(id));
    const completados = semNf.length
      ? await abrir(vtex, semNf.map((orderId) => ({ orderId })), { usarResumo: false, stats: { tentativas: 0, falhas: 0 }, log })
      : [];
    let comRastreio = historico.filter((h) => h.rastreio_codigo).length;
    const atualizarNf = completados.map((p) => {
      const { nf, transportadora, rastreio_codigo: codigo, rastreio_link: link } = notaETransportadora(p);
      if (codigo) comRastreio++;
      const [vNf, vTr, vCod, vLink] = [nf, transportadora, codigo, link].map(sqlValor);
      // Só grava se algo mudou (teto diário de gravações do D1 grátis): a mesma linha é relida a cada rodada.
      return `UPDATE despacho_historico SET nf = ${vNf}, transportadora = ${vTr}, rastreio_codigo = ${vCod}, rastreio_link = ${vLink} WHERE pedido_id = ${sqlValor(p.orderId)}`
        + ` AND NOT (nf IS ${vNf} AND transportadora IS ${vTr} AND rastreio_codigo IS ${vCod} AND rastreio_link IS ${vLink})`;
    });

    const partes = ['DELETE FROM despacho_aberto'];
    if (linhas.length) partes.push(upsertSql('despacho_aberto', linhas, ['pedido_id']));
    if (historico.length) partes.push(upsertSql('despacho_historico', historico, ['pedido_id'], { semComparar: [] }));
    partes.push(...atualizarNf);
    await aplicar(`${partes.map((x) => x.replace(/;\s*$/, '')).join(';\n')};\n`);

    // Devolução depois de faturar (nota de entrada na OMS): bloco à parte, a falha só avisa e o despacho segue gravado.
    try {
      const [ultima] = await d1.consulta('SELECT ultimo_ok FROM coletas WHERE fonte = ?', [FONTE_DEVOLUCOES]);
      if (!ultima?.ultimo_ok || agoraMs - Date.parse(ultima.ultimo_ok) >= (DEVOLUCOES_MIN - 2) * 60_000) {
        const dev = await conferirDevolucoes({ agoraMs }, { vtex, d1, log });
        await aplicar(`${dev.sql.map((x) => x.replace(/;\s*$/, '')).join(';\n')};\n`);
        await registrarColeta(d1, { fonte: FONTE_DEVOLUCOES, quando, ok: 1, registros: dev.conferidos, erro: null });
        log(`Devoluções: ${dev.conferidos} conferidos, ${dev.total} totais, ${dev.parcial} parciais${dev.falhas ? `, ${dev.falhas} falhas` : ''}`);
      }
    } catch (e) {
      log(`Aviso: devoluções puladas (${limparErro(e, segredos).split('\n')[0].slice(0, 80)}).`);
    }

    await registrarColeta(d1, { fonte: 'despacho', quando, ok: 1, registros: linhas.length, erro: null });
    log(`Despacho: ${linhas.length} em aberto, ${historico.length} faturados, ${novos.length} casos novos${completados.length ? `, ${completados.length} NF completadas` : ''}${comRastreio ? `, ${comRastreio} com rastreio` : ''}`);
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

const MOTIVOS = { atrasado: 'Atrasado', hoje: 'Vence hoje', chegada: 'Chegou atrasado à VTEX', sem_regra: 'Sem regra de prazo' };

export function tabelaNovos(novos, fusoHoras) {
  const linhas = ['| Marketplace | Pedido | Prazo (local) | Motivo |', '| --- | --- | --- | --- |'];
  for (const n of novos) {
    const prazo = n.prazo
      ? new Date(Date.parse(n.prazo) + fusoHoras * HORA_MS).toISOString().slice(0, 16).replace('T', ' ')
      : 'sem prazo';
    const motivo = (n.flags ?? []).map((f) => MOTIVOS[f] ?? f).join(', ');
    linhas.push(`| ${n.marketplace} | ${n.pedido_id} | ${prazo} | ${motivo} |`);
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
