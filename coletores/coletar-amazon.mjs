// Coletor do rastreio da Amazon (DBA, SP-API) -> D1 (rastreio com fonte 'amazon', coletas). SÓ LEITURA: busca em
// lote os pedidos atualizados desde a última coleta boa e confere um a um (até 20 por rodada) os que estão perto
// do alerta de "Não coletado", os novos e os em trânsito parados. Liga cada pedido ao faturado do despacho
// (MZN-<orderId>_DBA) e grava sem dado pessoal (regras em amazon-regras.mjs). Roda no job do despacho, depois da Raia.
// Uso: node coletores/coletar-amazon.mjs --config <caminho>
import { writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { carregarConfig } from './config.mjs';
import { upsertSql, sqlValor, sqlComecaCom, criarD1Rest, aplicarComRetentativa, upsertComCarimboSql } from './d1.mjs';
import { criarAmazon } from './amazon.mjs';
import { registrarColeta, limparErro } from './coletar-pedidos.mjs';
import { pastaTemporaria } from './coletar-travados.mjs';
import { linhaDaAmazon } from './amazon-regras.mjs';

const H = 3_600_000;
const DIA_MS = 24 * H;
const MARGEM_MS = 2 * H; // a janela do lote volta 2 h antes da última coleta boa
const JANELA_MAX_MS = 3 * DIA_MS;
const CONFERIR_MAX = 20; // getOrder por rodada
const DESPACHO_DIAS = 45; // faturados mais antigos não são acompanhados (a linha já teria sido limpa)
const VENCIDO_DIAS = 7; // aguardando com prazo nos últimos 7 dias (a janela da tela do despacho)
const RECONFERIR_AGUARDANDO_MS = H;
const RECONFERIR_TRANSITO_MS = DIA_MS;
// Vencido aguardando sem consulta há 24 h ou mais: tem vagas reservadas na fila (o mais esquecido primeiro), senão os
// de prazo recente (reconferidos de hora em hora) ocupam as 20 vagas e os antigos nunca voltam a ser conferidos.
const ESQUECIDO_MS = DIA_MS;
const ESQUECIDOS_MAX = 5;
const FINALIZADO_DIAS = 30; // mesmas regras de limpeza da Intelipost e da Raia
const ABERTO_MAX_DIAS = 60;
// DBA (etiqueta Amazon) e envio próprio pela transportadora da loja (ex.: Total Express), que não leva o sufixo.
const ID = /^MZN-(.+?)(?:_DBA)?$/;

const iso = (ms) => new Date(ms).toISOString();
const diaLocal = (ms, fuso) => iso(ms + fuso * H).slice(0, 10);

export async function rodarAmazon({ agoraMs, segredos = [], orcamentoMs = 60_000 }, deps) {
  const { d1, amazon, cfg, aplicar, relogio = Date.now, log = console.log } = deps;
  if (!cfg.rastreio?.amazon) {
    log('Amazon desligada (sem rastreio.amazon na config).');
    return null;
  }
  const quando = iso(agoraMs);
  const fuso = cfg.fusoHoras ?? -3;
  const inicio = relogio();
  const restante = () => Math.max(0, orcamentoMs - (relogio() - inicio));
  const limpar = (e) => limparErro(e, segredos);
  try {
    // 1) Lote: atualizados desde a última coleta boa (− 2 h), no máximo 3 dias para trás.
    const [col] = await d1.consulta("SELECT ultimo_ok FROM coletas WHERE fonte = 'amazon'");
    const ultimoOk = Date.parse(col?.ultimo_ok ?? '');
    const desde = iso(Number.isFinite(ultimoOk) ? Math.max(ultimoOk - MARGEM_MS, agoraMs - JANELA_MAX_MS) : agoraMs - JANELA_MAX_MS);
    const pedidos = new Map();
    let incompleto = false;
    let erroLote = null;
    try {
      for (const o of await amazon.buscar(desde, { prazoMs: restante() })) pedidos.set(o.orderId, o);
    } catch (e) {
      // Orçamento acabou ou o lote falhou: grava o que já veio e segue para a conferência individual (a rede de
      // segurança do alerta). A janela não avança (coleta registrada como incompleta).
      for (const o of e.parcial ?? []) pedidos.set(o.orderId, o);
      incompleto = true;
      if (!e.esgotado) {
        erroLote = limpar(e).split('\n')[0].slice(0, 200);
        log(`Aviso: lote da Amazon falhou (${erroLote}); seguindo com a conferência individual.`);
      }
    }
    const noLote = pedidos.size;

    // 2) Despacho (só faturados) e linhas já gravadas.
    const despacho = new Map();
    for (const d of await d1.consulta(`SELECT pedido_id, marketplace, faturado, prazo FROM despacho_historico WHERE ${sqlComecaCom('pedido_id', 'MZN')} AND dia >= ${sqlValor(diaLocal(agoraMs - DESPACHO_DIAS * DIA_MS, fuso))}`)) {
      const m = ID.exec(d.pedido_id);
      if (m) despacho.set(m[1], d);
    }
    const anteriores = new Map((await d1.consulta(
      "SELECT pedido_id, previsao_original, finalizado, coletado_em, entregue_em, historico, estado, ultimo_evento_em, situacao, consultado FROM rastreio WHERE fonte = 'amazon'",
    )).map((r) => [r.pedido_id, r]));

    // 3) Conferência individual (o que o lote não trouxe), por prioridade, até 20.
    const hoje = diaLocal(agoraMs, fuso);
    const desdeVencido = diaLocal(agoraMs - VENCIDO_DIAS * DIA_MS, fuso);
    const consultadoAntesDe = (a, ms) => !(Date.parse(a.consultado ?? '') > agoraMs - ms);
    const vencidos = [];
    const novos = [];
    const parados = [];
    for (const [orderId, d] of despacho) {
      if (pedidos.has(orderId)) continue;
      const a = anteriores.get(d.pedido_id);
      if (!a) {
        novos.push([orderId, d.faturado]);
      } else if (a.situacao === 'aguardando') {
        const ref = d.prazo ?? d.faturado;
        const dia = diaLocal(Date.parse(ref), fuso);
        if (dia <= hoje && dia >= desdeVencido && consultadoAntesDe(a, RECONFERIR_AGUARDANDO_MS)) vencidos.push([orderId, ref, a.consultado ?? '']);
      } else if (['transito', 'saiu', 'problema'].includes(a.situacao) && consultadoAntesDe(a, RECONFERIR_TRANSITO_MS)) {
        parados.push([orderId, a.consultado ?? '']);
      }
    }
    const porChave = (x, y) => String(x[1]).localeCompare(String(y[1]));
    // Vencidos: até 5 vagas para os esquecidos (consulta mais antiga primeiro); depois o prazo mais recente primeiro
    // (o de hoje vira "Não coletado" à meia-noite).
    const esquecidos = vencidos.filter((v) => consultadoAntesDe({ consultado: v[2] }, ESQUECIDO_MS))
      .sort((x, y) => String(x[2]).localeCompare(String(y[2]))).slice(0, ESQUECIDOS_MAX);
    const reservados = new Set(esquecidos.map((v) => v[0]));
    const recentes = vencidos.filter((v) => !reservados.has(v[0])).sort((x, y) => porChave(y, x));
    const fila = [...esquecidos, ...recentes, ...novos.sort(porChave), ...parados.sort(porChave)].slice(0, CONFERIR_MAX);
    let conferidos = 0;
    for (const [orderId] of fila) {
      if (restante() <= 0) break;
      try {
        const o = await amazon.pedido(orderId);
        conferidos++;
        if (o) pedidos.set(orderId, o);
      } catch (e) {
        if (e.esgotado) break;
        log(`Aviso: ${despacho.get(orderId).pedido_id} pulado (${limpar(e).split('\n')[0].slice(0, 80)}).`);
      }
    }

    // 4) Monta as linhas (só os ligados ao despacho).
    const linhas = [];
    let semLigacao = 0;
    for (const o of pedidos.values()) {
      const d = despacho.get(o.orderId);
      if (!d) {
        semLigacao++;
        continue;
      }
      linhas.push(linhaDaAmazon(o, { pedido_id: d.pedido_id, canal: d.marketplace, faturado: d.faturado }, anteriores.get(d.pedido_id) ?? null, quando));
    }

    // 5) Grava numa aplicação só, com a limpeza das linhas da Amazon.
    const partes = [];
    if (linhas.length) partes.push(upsertComCarimboSql('rastreio', linhas, 'pedido_id', 'consultado'));
    partes.push(`DELETE FROM rastreio WHERE fonte = 'amazon' AND finalizado IS NOT NULL AND finalizado < ${sqlValor(iso(agoraMs - FINALIZADO_DIAS * DIA_MS))}`);
    partes.push(`DELETE FROM rastreio WHERE fonte = 'amazon' AND finalizado IS NULL AND nf_emissao < ${sqlValor(iso(agoraMs - ABERTO_MAX_DIAS * DIA_MS))}`);
    await aplicar(`${partes.map((x) => x.replace(/;\s*$/, '')).join(';\n')};\n`);
    const ms = relogio() - inicio;
    await registrarColeta(d1, incompleto
      ? { fonte: 'amazon', quando, ok: 0, registros: linhas.length, erro: erroLote ? `lote falhou: ${erroLote}` : 'lote incompleto (orçamento esgotado); o resto na próxima' }
      : { fonte: 'amazon', quando, ok: 1, registros: linhas.length, erro: null });
    const resumo = { lote: noLote, conferidos, gravados: linhas.length, semLigacao, ms, incompleto };
    log(`Amazon: ${noLote} no lote, ${conferidos} conferidos, ${linhas.length} gravados, ${semLigacao} sem ligação, ${Math.round(ms / 1000)} s${incompleto ? (erroLote ? ' (lote falhou: o resto na próxima)' : ' (lote incompleto: orçamento esgotado, o resto na próxima)') : ''}`);
    return resumo;
  } catch (e) {
    try {
      await registrarColeta(d1, { fonte: 'amazon', quando, ok: 0, registros: 0, erro: limpar(e) });
    } catch (e2) {
      log(`Não foi possível registrar a falha: ${limpar(e2)}`);
    }
    throw e;
  }
}

// ---------- CLI ----------
export function lerArgs(argv) {
  if (argv[0] !== '--config' || !argv[1] || argv.length !== 2) throw new Error('Uso: node coletores/coletar-amazon.mjs --config <caminho>');
  return { config: argv[1] };
}

const segredosDoAmbiente = (env) => [env.CF_API_TOKEN, env.AMAZON_CLIENT_ID, env.AMAZON_CLIENT_SECRET, env.AMAZON_REFRESH_TOKEN];

async function principal() {
  const cfg = carregarConfig(lerArgs(process.argv.slice(2)).config);
  const env = process.env;
  const segredos = segredosDoAmbiente(env);
  env.CLOUDFLARE_API_TOKEN ??= env.CF_API_TOKEN;
  env.CLOUDFLARE_ACCOUNT_ID ??= env.CF_ACCOUNT_ID;
  const banco = env.D1_NOME || 'painel';
  try {
    await rodarAmazon({ agoraMs: Date.now(), segredos }, {
      d1: criarD1Rest({ accountId: env.CF_ACCOUNT_ID, databaseId: env.CF_D1_ID, token: env.CF_API_TOKEN }),
      amazon: cfg.rastreio?.amazon
        ? criarAmazon({ clientId: env.AMAZON_CLIENT_ID, clientSecret: env.AMAZON_CLIENT_SECRET, refreshToken: env.AMAZON_REFRESH_TOKEN, marketplaceId: cfg.rastreio.amazon.marketplaceId })
        : null,
      cfg,
      aplicar: async (sql) => {
        const caminho = join(pastaTemporaria(), `painel-amazon-${Date.now()}-${process.pid}.sql`);
        writeFileSync(caminho, sql, 'utf8');
        try {
          await aplicarComRetentativa(caminho, banco);
        } finally {
          try { unlinkSync(caminho); } catch { /* já removido */ }
        }
      },
      log: console.log,
    });
  } catch (e) {
    console.error(`Falhou: ${limparErro(e, segredos)}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  principal().catch((e) => {
    console.error(limparErro(e, segredosDoAmbiente(process.env)));
    process.exitCode = 1;
  });
}
