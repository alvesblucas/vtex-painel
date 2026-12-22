// Coletor do rastreio da Magalu (API seller v1) -> D1 (rastreio com fonte 'magalu', coletas). Renova o token (o
// refresh gira e fica no D1, tabela credenciais), lista as entregas dos últimos 20 dias SÓ COM GET, lê o histórico das
// que estão em aberto, liga cada pedido ao faturado do despacho e grava sem nenhum dado pessoal (magalu-regras.mjs).
// Roda no job do despacho, depois da Amazon. NÃO rodar à mão com o job ligado: o refresh gira e um dos dois perde.
// Uso: node coletores/coletar-magalu.mjs --config <caminho>
import { writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { carregarConfig } from './config.mjs';
import { upsertSql, sqlValor, sqlComecaCom, criarD1Rest, aplicarComRetentativa, upsertComCarimboSql } from './d1.mjs';
import { criarMagalu } from './magalu.mjs';
import { registrarColeta, limparErro } from './coletar-pedidos.mjs';
import { pastaTemporaria } from './coletar-travados.mjs';
import { linhaDaMagalu, estadoDaEntrega } from './magalu-regras.mjs';

const DIA_MS = 86_400_000;
const JANELA_DIAS = 20;
const FINALIZADO_DIAS = 30; // mesmas regras de limpeza da Raia
const ABERTO_MAX_DIAS = 60;
const TETO_HISTORICOS = 60;
const REFRESH = 'magalu_refresh';

const iso = (ms) => new Date(ms).toISOString();
const fimDoDiaLocal = (ms, fuso) => {
  const dia = iso(ms + fuso * 3_600_000).slice(0, 10);
  return Date.parse(`${dia}T23:59:59.999Z`) - fuso * 3_600_000;
};

export async function rodarMagalu({ agoraMs, segredos = [], orcamentoMs = 60_000, tetoHistoricos = TETO_HISTORICOS }, deps) {
  const { d1, magalu, cfg, aplicar, relogio = Date.now, log = console.log } = deps;
  const conf = cfg.rastreio?.magalu;
  if (!conf) {
    log('Magalu desligada (sem rastreio.magalu na config).');
    return null;
  }
  const quando = iso(agoraMs);
  const fuso = cfg.fusoHoras ?? -3;
  const inicio = relogio();
  const restante = () => Math.max(0, orcamentoMs - (relogio() - inicio));
  const limpar = (e) => limparErro(e, segredos);
  try {
    // 1) Token (grava o refresh novo antes de tudo) e lista das entregas recentes.
    await magalu.entrar();
    let entregas;
    let incompleto = false;
    try {
      entregas = await magalu.entregas({ desdeIso: iso(agoraMs - JANELA_DIAS * DIA_MS), prazoMs: restante() });
    } catch (e) {
      if (!e.esgotado) throw e;
      entregas = e.parcial ?? [];
      incompleto = true;
    }

    // 2) Ligação Magalu -> VTEX pelo despacho (só faturados) e o que já existe no rastreio.
    const despacho = await d1.consulta(`SELECT pedido_id, marketplace, faturado, prazo FROM despacho_historico WHERE ${sqlComecaCom('pedido_id', conf.prefixo)}`);
    const porNumero = new Map();
    for (const d of despacho) {
      const k = d.pedido_id.replace(/-\d{1,2}$/, ''); // sufixo de desmembramento (-01) sai
      porNumero.set(k, [...(porNumero.get(k) ?? []), d]);
    }
    const existentes = new Map((await d1.consulta(`SELECT pedido_id, fonte, encontrado, previsao_original, finalizado, coletado_em, na_agencia_em, historico FROM rastreio WHERE ${sqlComecaCom('pedido_id', conf.prefixo)}`))
      .map((r) => [r.pedido_id, r]));

    const grupos = new Map();
    for (const e of entregas) {
      const k = String(e?.order?.code ?? '');
      if (!k) continue;
      grupos.set(k, [...(grupos.get(k) ?? []), e]);
    }
    let semLigacao = 0;
    const candidatos = [];
    for (const [codigo, lista] of grupos) {
      const achados = porNumero.get(`${conf.prefixo}-${codigo}`) ?? [];
      if (achados.length !== 1) {
        semLigacao++;
        continue;
      }
      const [d] = achados;
      const ex = existentes.get(d.pedido_id) ?? null;
      // Só sobrescreve linha de outra fonte se for a Intelipost sem dado (MGZ consultado antes à toa).
      if (ex && ex.fonte !== 'magalu' && !(ex.fonte === 'intelipost' && Number(ex.encontrado) === 0)) {
        semLigacao++;
        continue;
      }
      const anterior = ex?.fonte === 'magalu' ? ex : null;
      if (anterior?.finalizado) continue; // entregue/cancelado: não relê
      const prazo = Date.parse(d.prazo ?? '');
      const prioridade = Number.isFinite(prazo) && prazo <= fimDoDiaLocal(agoraMs, fuso) && !anterior?.coletado_em ? 0 : !anterior ? 1 : 2;
      candidatos.push({ d, lista, anterior, prioridade, prazo: Number.isFinite(prazo) ? prazo : Infinity });
    }
    candidatos.sort((a, b) => a.prioridade - b.prioridade || a.prazo - b.prazo);

    // 3) Histórico das entregas, com teto por rodada e dentro do orçamento.
    const linhas = [];
    const semRegra = new Set();
    let historicos = 0;
    for (const c of candidatos) {
      if (historicos + c.lista.length > tetoHistoricos || restante() <= 0) {
        incompleto = true;
        continue;
      }
      const eventosPorId = {};
      for (const e of c.lista) {
        historicos++;
        eventosPorId[e.id] = await magalu.historico(e.id);
        for (const t of estadoDaEntrega(e, eventosPorId[e.id]).semRegra) semRegra.add(t);
      }
      linhas.push(linhaDaMagalu(c.lista, eventosPorId, { pedido_id: c.d.pedido_id, canal: c.d.marketplace, faturado: c.d.faturado }, c.anterior, quando, fuso));
    }

    // 4) Grava numa aplicação só, com a limpeza das linhas da Magalu.
    const partes = [];
    if (linhas.length) partes.push(upsertComCarimboSql('rastreio', linhas, 'pedido_id', 'consultado'));
    partes.push(`DELETE FROM rastreio WHERE fonte = 'magalu' AND finalizado IS NOT NULL AND finalizado < ${sqlValor(iso(agoraMs - FINALIZADO_DIAS * DIA_MS))}`);
    partes.push(`DELETE FROM rastreio WHERE fonte = 'magalu' AND finalizado IS NULL AND nf_emissao < ${sqlValor(iso(agoraMs - ABERTO_MAX_DIAS * DIA_MS))}`);
    await aplicar(`${partes.map((x) => x.replace(/;\s*$/, '')).join(';\n')};\n`);
    const ms = relogio() - inicio;
    await registrarColeta(d1, { fonte: 'magalu', quando, ok: 1, registros: linhas.length, erro: null });
    if (semRegra.size) log(`Magalu: eventos sem regra: ${[...semRegra].map((t) => `"${t}"`).join(', ')}`);
    const resumo = { entregas: entregas.length, ligadas: candidatos.length, historicos, gravados: linhas.length, semLigacao, semRegra: [...semRegra], ms, incompleto };
    log(`Magalu: ${resumo.entregas} entregas, ${resumo.ligadas} ligadas, ${historicos} históricos, ${linhas.length} gravados, ${semLigacao} sem ligação, ${Math.round(ms / 1000)} s${incompleto ? ' (incompleto: teto ou orçamento, o resto na próxima)' : ''}`);
    return resumo;
  } catch (e) {
    try {
      await registrarColeta(d1, { fonte: 'magalu', quando, ok: 0, registros: 0, erro: limpar(e) });
    } catch (e2) {
      log(`Não foi possível registrar a falha: ${limpar(e2)}`);
    }
    throw e;
  }
}

// ---------- CLI ----------
export function lerArgs(argv) {
  if (argv[0] !== '--config' || !argv[1] || argv.length !== 2) throw new Error('Uso: node coletores/coletar-magalu.mjs --config <caminho>');
  return { config: argv[1] };
}

const segredosDoAmbiente = (env) => [env.CF_API_TOKEN, env.MAGALU_CLIENT_ID, env.MAGALU_CLIENT_SECRET];

async function principal() {
  const cfg = carregarConfig(lerArgs(process.argv.slice(2)).config);
  const env = process.env;
  const segredos = segredosDoAmbiente(env);
  env.CLOUDFLARE_API_TOKEN ??= env.CF_API_TOKEN;
  env.CLOUDFLARE_ACCOUNT_ID ??= env.CF_ACCOUNT_ID;
  const banco = env.D1_NOME || 'painel';
  const d1 = criarD1Rest({ accountId: env.CF_ACCOUNT_ID, databaseId: env.CF_D1_ID, token: env.CF_API_TOKEN });
  try {
    await rodarMagalu({ agoraMs: Date.now(), segredos }, {
      d1,
      magalu: cfg.rastreio?.magalu
        ? criarMagalu({
          clientId: env.MAGALU_CLIENT_ID,
          clientSecret: env.MAGALU_CLIENT_SECRET,
          // O refresh vai e volta do D1 sempre por parâmetro: nunca no texto do SQL nem em log.
          lerRefresh: async () => (await d1.consulta('SELECT valor FROM credenciais WHERE nome = ?', [REFRESH]))[0]?.valor ?? null,
          // Gravação de teste na própria linha do refresh (sem mudar nada): falha se o D1 recusar gravar.
          testarGravacao: async () => {
            await d1.consulta('UPDATE credenciais SET atualizado = atualizado WHERE nome = ?', [REFRESH]);
          },
          gravarRefresh: async (valor) => {
            await d1.consulta('INSERT INTO credenciais (nome, valor, atualizado) VALUES (?, ?, ?) ON CONFLICT(nome) DO UPDATE SET valor = excluded.valor, atualizado = excluded.atualizado', [REFRESH, valor, new Date().toISOString()]);
          },
        })
        : null,
      cfg,
      aplicar: async (sql) => {
        const caminho = join(pastaTemporaria(), `painel-magalu-${Date.now()}-${process.pid}.sql`);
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
