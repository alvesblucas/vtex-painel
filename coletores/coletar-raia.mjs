// Coletor do rastreio da Raia (Portal RD / Conecta Lá) -> D1 (rastreio com fonte 'raia', coletas). Lê a lista de
// pedidos da RD SÓ COM GET (o histórico da Total já vem nela), liga cada um ao pedido faturado do despacho e grava
// sem nenhum dado pessoal (regras em raia-regras.mjs). Roda no job do despacho, depois do rastreio da Intelipost.
// Uso: node coletores/coletar-raia.mjs --config <caminho>
import { writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { carregarConfig } from './config.mjs';
import { upsertSql, sqlValor, sqlComecaCom, criarD1Rest, aplicarComRetentativa, upsertComCarimboSql } from './d1.mjs';
import { criarRaia } from './raia.mjs';
import { registrarColeta, limparErro } from './coletar-pedidos.mjs';
import { pastaTemporaria } from './coletar-travados.mjs';
import { FONTE_RAIA, gravarValoresDaRaia } from './conciliacao-raia.mjs';
import { linhaDaRaia, CANCELADO_STATUS, ENTREGUE_STATUS } from './raia-regras.mjs';

const DIA_MS = 86_400_000;
const DIAS_ABERTO = 45; // status em aberto (poucos pedidos): acompanha o atraso longo, como a Intelipost
const DIAS_FINAL = 20; // entregue/cancelado (a maioria): 21–45 dias só se houver linha da Raia aberta antiga
const FINALIZADO_DIAS = 30; // mesmas regras de limpeza do rastreio da Intelipost
const ABERTO_MAX_DIAS = 60;
const LINKS_MAX = 30; // links novos (GET /Tracking) por rodada
const LINK_SITUACOES = new Set(['transito', 'saiu', 'problema', 'entregue']);

const iso = (ms) => new Date(ms).toISOString();
const diaLocal = (ms, fuso) => iso(ms + fuso * 3_600_000).slice(0, 10);

export async function rodarRaia({ agoraMs, segredos = [], orcamentoMs = 60_000 }, deps) {
  const { d1, raia, cfg, aplicar, relogio = Date.now, log = console.log } = deps;
  const conf = cfg.rastreio?.raia;
  if (!conf) {
    log('Raia desligada (sem rastreio.raia na config).');
    return null;
  }
  const quando = iso(agoraMs);
  const fuso = cfg.fusoHoras ?? -3;
  const inicio = relogio();
  const restante = () => Math.max(0, orcamentoMs - (relogio() - inicio));
  const limpar = (e) => limparErro(e, segredos);
  try {
    // 1) Lista da RD, um status por vez (um pedido só aparece num status). A RD filtra pela data de criação.
    const ehFinal = (s) => s === ENTREGUE_STATUS || CANCELADO_STATUS.has(s);
    const ate = diaLocal(agoraMs, fuso);
    const desdeAberto = diaLocal(agoraMs - DIAS_ABERTO * DIA_MS, fuso);
    const desdeFinal = diaLocal(agoraMs - DIAS_FINAL * DIA_MS, fuso);
    const [{ n: abertasAntigas }] = await d1.consulta(`SELECT count(*) AS n FROM rastreio WHERE fonte = 'raia' AND finalizado IS NULL AND nf_emissao < ${sqlValor(iso(agoraMs - (DIAS_FINAL - 1) * DIA_MS))}`);
    const consultas = [];
    for (const s of conf.status.filter((x) => !ehFinal(x))) consultas.push([s, desdeAberto, ate]);
    for (const s of conf.status.filter(ehFinal)) consultas.push([s, desdeFinal, ate]);
    if (abertasAntigas > 0) for (const s of conf.status.filter(ehFinal)) consultas.push([s, desdeAberto, diaLocal(agoraMs - (DIAS_FINAL + 1) * DIA_MS, fuso)]);
    const pedidos = new Map();
    let incompleto = false;
    for (const [status, de, ateDia] of consultas) {
      try {
        for (const o of await raia.listar(status, de, ateDia, { prazoMs: restante() })) pedidos.set(String(o.code), o);
      } catch (e) {
        if (!e.esgotado) throw e;
        // Orçamento acabou: grava o que já veio; o resto entra na próxima rodada.
        for (const o of e.parcial ?? []) pedidos.set(String(o.code), o);
        incompleto = true;
        break;
      }
    }

    // 2) Ligação RD -> VTEX pelo despacho (só faturados), e o que já foi gravado antes.
    const despacho = await d1.consulta(`SELECT pedido_id, marketplace, faturado FROM despacho_historico WHERE ${sqlComecaCom('pedido_id', conf.prefixo)}`);
    const porNumero = new Map();
    for (const d of despacho) {
      // Sufixo de desmembramento (-01, -02) sai; a Raia na VTEX costuma vir sem ele (RDM-<n>).
      const k = d.pedido_id.replace(/-\d{1,2}$/, '');
      porNumero.set(k, [...(porNumero.get(k) ?? []), d]);
    }
    const anteriores = new Map((await d1.consulta("SELECT pedido_id, previsao_original, link, finalizado FROM rastreio WHERE fonte = 'raia'"))
      .map((r) => [r.pedido_id, r]));

    // 3) Monta as linhas; link novo só para quem ainda não tem, com teto e dentro do orçamento.
    const linhas = [];
    let semLigacao = 0;
    let links = 0;
    for (const o of pedidos.values()) {
      const achados = porNumero.get(`${conf.prefixo}-${o.marketplace_number}`) ?? [];
      if (achados.length !== 1) {
        semLigacao++;
        continue;
      }
      const [d] = achados;
      const anterior = anteriores.get(d.pedido_id) ?? null;
      const base = { pedido_id: d.pedido_id, canal: d.marketplace, faturado: d.faturado, numero_mkt: `${conf.prefixo}-${o.marketplace_number}` };
      let linha = linhaDaRaia(o, base, anterior, quando, fuso);
      // Link só existe depois que a Total pega o pacote: não gasta GET com aguardando nem cancelado.
      if (!linha.link && LINK_SITUACOES.has(linha.situacao) && links < LINKS_MAX && restante() > 0) {
        links++;
        try {
          const link = await raia.link(o.code);
          if (link) linha = linhaDaRaia(o, base, anterior, quando, fuso, link);
        } catch (e) {
          log(`Aviso: link de ${d.pedido_id} pulado (${limpar(e).split('\n')[0].slice(0, 80)}).`);
        }
      }
      linhas.push(linha);
    }

    // 4) Grava numa aplicação só, com a limpeza das linhas da Raia (não depende do coletor da Intelipost).
    const partes = [];
    if (linhas.length) partes.push(upsertComCarimboSql('rastreio', linhas, 'pedido_id', 'consultado'));
    partes.push(`DELETE FROM rastreio WHERE fonte = 'raia' AND finalizado IS NOT NULL AND finalizado < ${sqlValor(iso(agoraMs - FINALIZADO_DIAS * DIA_MS))}`);
    partes.push(`DELETE FROM rastreio WHERE fonte = 'raia' AND finalizado IS NULL AND nf_emissao < ${sqlValor(iso(agoraMs - ABERTO_MAX_DIAS * DIA_MS))}`);
    await aplicar(`${partes.map((x) => x.replace(/;\s*$/, '')).join(';\n')};\n`);
    // Aba Conciliação: comissão, taxas e líquido, da mesma lista. Bloco próprio: falha aqui não derruba o rastreio.
    try {
      const v = await gravarValoresDaRaia([...pedidos.values()], { d1, aplicar, prefixo: conf.prefixo, agoraMs });
      if (v) log(`Raia, valores: ${v.gravados} gravados, ${v.semLigacao} sem ligação, ${v.divergentes} com líquido que não fecha.`);
    } catch (e) {
      const erro = limpar(e).split('\n')[0].slice(0, 200);
      log(`Aviso: valores da Raia não gravados (${erro}).`);
      await registrarColeta(d1, { fonte: FONTE_RAIA, quando: iso(agoraMs), ok: 0, registros: 0, erro }).catch(() => {});
    }
    const ms = relogio() - inicio;
    await registrarColeta(d1, { fonte: 'raia', quando, ok: 1, registros: linhas.length, erro: null });
    const resumo = { lidos: pedidos.size, gravados: linhas.length, semLigacao, ms, incompleto };
    log(`Raia: ${resumo.lidos} lidos, ${resumo.gravados} gravados, ${semLigacao} sem ligação, ${links} links buscados, ${Math.round(ms / 1000)} s${incompleto ? ' (lista incompleta: orçamento esgotado, o resto na próxima)' : ''}`);
    return resumo;
  } catch (e) {
    try {
      await registrarColeta(d1, { fonte: 'raia', quando, ok: 0, registros: 0, erro: limpar(e) });
    } catch (e2) {
      log(`Não foi possível registrar a falha: ${limpar(e2)}`);
    }
    throw e;
  }
}

// ---------- CLI ----------
export function lerArgs(argv) {
  if (argv[0] !== '--config' || !argv[1] || argv.length !== 2) throw new Error('Uso: node coletores/coletar-raia.mjs --config <caminho>');
  return { config: argv[1] };
}

async function principal() {
  const cfg = carregarConfig(lerArgs(process.argv.slice(2)).config);
  const env = process.env;
  const segredos = [env.CF_API_TOKEN, env.RAIA_API_KEY, env.RAIA_STORE_KEY, env.RAIA_EMAIL];
  env.CLOUDFLARE_API_TOKEN ??= env.CF_API_TOKEN;
  env.CLOUDFLARE_ACCOUNT_ID ??= env.CF_ACCOUNT_ID;
  const banco = env.D1_NOME || 'painel';
  try {
    await rodarRaia({ agoraMs: Date.now(), segredos }, {
      d1: criarD1Rest({ accountId: env.CF_ACCOUNT_ID, databaseId: env.CF_D1_ID, token: env.CF_API_TOKEN }),
      raia: cfg.rastreio?.raia ? criarRaia({ email: env.RAIA_EMAIL, apiKey: env.RAIA_API_KEY, storeKey: env.RAIA_STORE_KEY, base: env.RAIA_BASE || undefined }) : null,
      cfg,
      aplicar: async (sql) => {
        const caminho = join(pastaTemporaria(), `painel-raia-${Date.now()}-${process.pid}.sql`);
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
    console.error(limparErro(e, [process.env.CF_API_TOKEN, process.env.RAIA_API_KEY, process.env.RAIA_STORE_KEY, process.env.RAIA_EMAIL]));
    process.exitCode = 1;
  });
}
