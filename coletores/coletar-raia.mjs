// Coletor do rastreio da Raia (Portal RD / Conecta Lá) -> D1 (rastreio com fonte 'raia', coletas). Lê a lista de
// pedidos da RD SÓ COM GET (o histórico da Total já vem nela), liga cada um ao pedido faturado do despacho e grava
// sem nenhum dado pessoal (regras em raia-regras.mjs). Roda no job do despacho, depois do rastreio da Intelipost.
// Uso: node coletores/coletar-raia.mjs --config <caminho>
import { writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { carregarConfig } from './config.mjs';
import { upsertSql, sqlValor, criarD1Rest, aplicarComRetentativa } from './d1.mjs';
import { criarRaia } from './raia.mjs';
import { registrarColeta, limparErro } from './coletar-pedidos.mjs';
import { pastaTemporaria } from './coletar-travados.mjs';
import { linhaDaRaia } from './raia-regras.mjs';

const DIA_MS = 86_400_000;
const LISTA_DIAS = 20;
const LINKS_MAX = 30; // links novos (GET /Tracking) por rodada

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
    // 1) Lista da RD, um status por vez (um pedido só aparece num status).
    const deInicio = diaLocal(agoraMs - LISTA_DIAS * DIA_MS, fuso);
    const ate = diaLocal(agoraMs, fuso);
    const pedidos = new Map();
    for (const status of conf.status) {
      for (const o of await raia.listar(status, deInicio, ate, { prazoMs: restante() })) pedidos.set(String(o.code), o);
    }

    // 2) Ligação RD -> VTEX pelo despacho (só faturados), e o que já foi gravado antes.
    const despacho = await d1.consulta(`SELECT pedido_id, marketplace, faturado FROM despacho_historico WHERE pedido_id LIKE ${sqlValor(`${conf.prefixo}-%`)}`);
    const porNumero = new Map();
    for (const d of despacho) {
      const k = d.pedido_id.replace(/-\d+$/, '');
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
      let link = null;
      if (!anterior?.link && links < LINKS_MAX && restante() > 0) {
        links++;
        try {
          link = await raia.link(o.code);
        } catch (e) {
          log(`Aviso: link de ${d.pedido_id} pulado (${limpar(e).split('\n')[0].slice(0, 80)}).`);
        }
      }
      linhas.push(linhaDaRaia(o, { pedido_id: d.pedido_id, canal: d.marketplace, faturado: d.faturado }, anterior, quando, fuso, link));
    }

    // 4) Grava numa aplicação só.
    if (linhas.length) await aplicar(`${upsertSql('rastreio', linhas, ['pedido_id']).replace(/;\s*$/, '')};\n`);
    const ms = relogio() - inicio;
    await registrarColeta(d1, { fonte: 'raia', quando, ok: 1, registros: linhas.length, erro: null });
    const resumo = { lidos: pedidos.size, gravados: linhas.length, semLigacao, ms };
    log(`Raia: ${resumo.lidos} lidos, ${resumo.gravados} gravados, ${semLigacao} sem ligação, ${links} links buscados, ${Math.round(ms / 1000)} s`);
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
