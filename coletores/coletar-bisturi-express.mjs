// Coletor da Bisturi Express (entrega própria) -> D1 (rastreio com fonte 'bisturi_express', be_vistos, be_noites,
// coletas). Só GET na OMS da VTEX. A baixa de entregue vem do Winthor num lote por volta das 20h; a cada noite as
// linhas abertas são relidas uma vez, e as que seguem abertas numa noite em que o lote rodou somam uma noite sem
// baixa (regras em bisturi-express-regras.mjs). Nada de cliente, endereço ou documento é gravado.
// Uso: node coletores/coletar-bisturi-express.mjs --config <caminho>
import { writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { carregarConfig } from './config.mjs';
import { upsertSql, sqlValor, criarD1Rest, aplicarComRetentativa, upsertComCarimboSql } from './d1.mjs';
import { criarVtex } from './vtex.mjs';
import { registrarColeta, limparErro } from './coletar-pedidos.mjs';
import { abrir, pastaTemporaria } from './coletar-travados.mjs';
import { listarFaturados } from './coletar-rastreio.mjs';
import { canalDe } from './pedidos-regras.mjs';
import { emissaoNF } from './travados-regras.mjs';
import {
  ehBisturiExpress, baixaDoPedido, linhaBE, noiteDaReleitura, houveLote, avancarNoites, diaDeReferencia, EVENTO_BAIXA,
  JANELA_ALERTA_DIAS, HORA_RELEITURA,
} from './bisturi-express-regras.mjs';
import { COLUNAS } from './rastreio-regras.mjs';
import { criarBisturiApi, codigoDoLink, eventosDaApi, aplicarApi, mesclarHistorico } from './bisturi-api.mjs';

const DIA_MS = 86_400_000;
const LISTA_DIAS = 12;
const NF_MAX_DIAS = 10;
const FINALIZADO_DIAS = 30;
const ABERTO_MAX_DIAS = 60;
const VISTOS_DIAS = 25;
const NOITES_DIAS = 40;
const FONTE = 'bisturi_express';
const API_INTERVALO_MS = 60 * 60_000;
// Já saiu: a API só confirma a entrega (que também vem no lote da noite), então espera mais e não toma a vez dos que
// ainda estão no estoque.
const API_INTERVALO_SAIU_MS = 3 * 60 * 60_000;
// Ordem da fila: no estoque ou nunca consultado, depois em entrega, por último já saiu.
const prioridadeApi = (l) => (l.estado === 'saiu' ? 2 : l.estado === 'aguardando_saida' || !l.api_consultado ? 0 : 1);
const API_ENTREGUE_RELER_DIAS = 3; // entregue pela API ainda sem a baixa da VTEX: relido para ver o lote
const CAMPOS = [...COLUNAS, 'noites_sem_baixa', 'na_agencia_em', 'api_consultado'];
const ordenada = (l) => Object.fromEntries(CAMPOS.map((c) => [c, l[c] ?? null]));
const diaLocal = (ms, fuso) => new Date(ms + fuso * 3_600_000).toISOString().slice(0, 10);
const lerHistorico = (texto) => {
  try {
    const h = JSON.parse(texto ?? '[]');
    return Array.isArray(h) ? h : [];
  } catch {
    return [];
  }
};

// A releitura da VTEX não desfaz o que a API trouxe: saída, aguardando saída, entregue do dia e o histórico.
function manterDoAnterior(nova, anterior) {
  if (!anterior) return nova;
  const historico = mesclarHistorico(lerHistorico(nova.historico), lerHistorico(anterior.historico));
  const l = { ...nova, historico: JSON.stringify(historico), coletado_em: nova.coletado_em ?? anterior.coletado_em ?? null };
  if (historico.length) {
    l.ultimo_evento = historico[0].mensagem;
    l.ultimo_evento_em = historico[0].em;
  }
  if (nova.situacao === 'entregue' || nova.situacao === 'cancelado') return l;
  if (['saiu', 'entregue'].includes(anterior.situacao) || anterior.estado === 'aguardando_saida') {
    for (const c of ['situacao', 'estado', 'estado_rotulo', 'entregue_em', 'finalizado']) l[c] = anterior[c] ?? null;
  }
  return l;
}

const iso = (ms) => new Date(ms).toISOString();
const ddmm = (dia) => `${dia.slice(8, 10)}/${dia.slice(5, 7)}`;
const baixasDoHistorico = (texto) => {
  try {
    return (JSON.parse(texto ?? '[]') ?? []).filter((e) => e?.mensagem === EVENTO_BAIXA).map((e) => e.em);
  } catch {
    return [];
  }
};

export async function rodarBisturiExpress({ agoraMs, segredos = [], orcamentoMs = 90_000, abrirMax, releituraMax }, deps) {
  const { vtex, d1, cfg, aplicar, relogio = Date.now, log = console.log } = deps;
  const conf = cfg.rastreio?.bisturiExpress;
  if (!conf) {
    log('Bisturi Express desligada (sem rastreio.bisturiExpress na config).');
    return null;
  }
  const maxAbrir = abrirMax ?? conf.abrirMax ?? 80;
  const maxReler = releituraMax ?? conf.releituraMax ?? 250;
  const quando = iso(agoraMs);
  const fuso = cfg.fusoHoras ?? -3;
  const inicio = relogio();
  const restante = () => Math.max(0, orcamentoMs - (relogio() - inicio));
  const limpar = (e) => limparErro(e, segredos);
  try {
    const existentes = new Map((await d1.consulta('SELECT pedido_id, fonte, encontrado FROM rastreio')).map((r) => [r.pedido_id, r]));
    const vistos = new Set((await d1.consulta('SELECT pedido_id FROM be_vistos')).map((r) => r.pedido_id));
    const baixas = [];
    const linhas = new Map();
    const novosVistos = [];
    let outraFonte = 0;

    // 1) Novos: faturados recentes que ainda não estão no rastreio nem nos vistos.
    const lista = await listarFaturados(vtex, agoraMs, LISTA_DIAS);
    const paraAbrir = [];
    for (const o of lista) {
      if (vistos.has(o.orderId)) continue;
      const ex = existentes.get(o.orderId);
      if (ex && !(ex.fonte === 'intelipost' && Number(ex.encontrado) === 0)) {
        if (ex.fonte !== FONTE) outraFonte++;
        continue;
      }
      paraAbrir.push(o);
    }
    paraAbrir.sort((a, b) => String(b.creationDate ?? '').localeCompare(String(a.creationDate ?? '')));
    const stats = { tentativas: 0, falhas: 0 };
    const abertos = await abrir(vtex, paraAbrir.slice(0, maxAbrir).map((o) => o.orderId), { stats, falharam: new Set(), log });
    let novos = 0;
    for (const p of abertos) {
      const nf = emissaoNF(p);
      if (!ehBisturiExpress(p) || (Number.isFinite(nf) && nf < agoraMs - NF_MAX_DIAS * DIA_MS)) {
        novosVistos.push(p.orderId);
        continue;
      }
      const b = baixaDoPedido(p);
      if (b) baixas.push(b);
      linhas.set(p.orderId, linhaBE(p, { canal: canalDe(p, cfg) }, null, quando));
      novos++;
    }

    // 2) Releitura: uma vez por noite, as linhas abertas (as mais antigas primeiro).
    const noite = noiteDaReleitura(agoraMs, fuso);
    const jaRelida = (await d1.consulta('SELECT dia FROM be_noites WHERE dia = ?', [noite])).length > 0;
    let relidos = 0;
    let incompleto = false;
    let lote = null;
    const falharam = new Set();
    if (!jaRelida) {
      // Quem já foi relido nesta noite (consultado depois das 20:30) não entra de novo: uma releitura cortada pelo teto
      // continua de onde parou na rodada seguinte.
      const [h, m] = HORA_RELEITURA.split(':').map(Number);
      const inicioNoite = Date.parse(`${noite}T00:00:00Z`) - fuso * 3_600_000 + (h * 60 + m) * 60_000;
      const abertas = await d1.consulta(`SELECT * FROM rastreio WHERE fonte = '${FONTE}' AND (finalizado IS NULL
        OR (situacao = 'entregue' AND finalizado >= ? AND historico NOT LIKE ?)) ORDER BY nf_emissao`,
      [iso(agoraMs - API_ENTREGUE_RELER_DIAS * DIA_MS), `%${EVENTO_BAIXA}%`]);
      const anteriores = new Map(abertas.map((a) => [a.pedido_id, a]));
      const fila = abertas.filter((a) => !linhas.has(a.pedido_id) && !(Date.parse(a.consultado ?? '') >= inicioNoite)).map((a) => a.pedido_id);
      if (fila.length > maxReler) incompleto = true;
      // Pedido que falhou ao abrir não trava a noite: fica sem a noite nesta rodada (não relido, não soma).
      const relidosP = restante() > 0 ? await abrir(vtex, fila.slice(0, maxReler), { stats, falharam, log }) : [];
      if (fila.length && !relidosP.length && !falharam.size && restante() <= 0) incompleto = true;
      for (const p of relidosP) {
        const b = baixaDoPedido(p);
        if (b) baixas.push(b);
        const anterior = anteriores.get(p.orderId);
        linhas.set(p.orderId, manterDoAnterior(linhaBE(p, { canal: canalDe(p, cfg) }, anterior, quando), anterior));
        relidos++;
      }
    }

    // 3) API própria: complemento com teto por rodada; para na 1ª falha e a VTEX segue valendo.
    const api = { consultas: 0, ok: 0, ignoradas: 0, parou: false };
    let motivoApi = null;
    const semRegraApi = new Set();
    if (conf.api && deps.bisturiApi) {
      const abertasApi = (await d1.consulta(`SELECT * FROM rastreio WHERE fonte = '${FONTE}' AND finalizado IS NULL`))
        .map((r) => [r.pedido_id, ordenada(r)]);
      const todas = new Map([...abertasApi, ...linhas]);
      const desde = diaLocal(agoraMs - (JANELA_ALERTA_DIAS - 1) * DIA_MS, fuso);
      const fila = [...todas.values()]
        .filter((l) => !l.finalizado && codigoDoLink(l.link) && (diaDeReferencia(l, fuso) ?? '') >= desde
          && !(Date.parse(l.api_consultado ?? '') > agoraMs - (l.estado === 'saiu' ? API_INTERVALO_SAIU_MS : API_INTERVALO_MS)))
        .sort((a, b) => prioridadeApi(a) - prioridadeApi(b) || String(a.api_consultado ?? '').localeCompare(String(b.api_consultado ?? '')))
        .slice(0, conf.api.porRodada ?? 30);
      for (const l of fila) {
        if (restante() <= 0) break;
        let r;
        try {
          api.consultas++;
          r = await deps.bisturiApi.consultar(codigoDoLink(l.link));
        } catch (e) {
          api.parou = true;
          motivoApi = e?.indisponivel ? e.message : limpar(e).slice(0, 60);
          break;
        }
        const marcada = { ...l, api_consultado: quando };
        if (r && String(r.orderWeb ?? '') !== l.pedido_id) {
          api.ignoradas++;
          linhas.set(l.pedido_id, ordenada(marcada));
          continue;
        }
        if (!r) {
          linhas.set(l.pedido_id, ordenada(marcada));
          continue;
        }
        const ev = eventosDaApi(r, fuso);
        for (const t of ev.semRegra) semRegraApi.add(t);
        linhas.set(l.pedido_id, ordenada(aplicarApi(marcada, ev, quando, fuso)));
        api.ok++;
      }
    }

    // 4) Noite: só com a releitura completa. Vale também a baixa vista numa rodada anterior da mesma noite.
    if (!jaRelida) {
      if (!incompleto) {
        const antes = await d1.consulta(`SELECT historico FROM rastreio WHERE fonte = '${FONTE}' AND finalizado IS NOT NULL
          AND finalizado >= ?`, [iso(agoraMs - 2 * DIA_MS)]);
        lote = houveLote([...baixas, ...antes.flatMap((r) => baixasDoHistorico(r.historico))], noite, fuso);
        // Todas as abertas, inclusive as relidas em rodadas anteriores desta noite; as que falharam ficam de fora.
        const abertasAgora = (await d1.consulta(`SELECT * FROM rastreio WHERE fonte = '${FONTE}' AND finalizado IS NULL`))
          .filter((r) => !linhas.has(r.pedido_id)).map((r) => [r.pedido_id, ordenada(r)]);
        for (const [id, l] of [...abertasAgora, ...linhas]) {
          if (l.finalizado || falharam.has(id)) continue;
          const n = avancarNoites(l, noite, lote, fuso);
          if (n !== (Number(l.noites_sem_baixa ?? 0) || 0) || linhas.has(id)) linhas.set(id, { ...l, noites_sem_baixa: n });
        }
      }
    }

    // 5) Grava numa aplicação só, com a limpeza.
    const partes = [];
    if (linhas.size) partes.push(upsertComCarimboSql('rastreio', [...linhas.values()].map(ordenada), 'pedido_id', 'consultado'));
    if (novosVistos.length) {
      partes.push(upsertSql('be_vistos', novosVistos.map((pedido_id) => ({ pedido_id, criado: quando })), ['pedido_id']));
    }
    if (lote !== null) {
      partes.push(`INSERT OR REPLACE INTO be_noites (dia, lote, relido) VALUES (${sqlValor(noite)}, ${lote ? 1 : 0}, ${sqlValor(quando)})`);
    }
    partes.push(`DELETE FROM rastreio WHERE fonte = '${FONTE}' AND finalizado IS NOT NULL AND finalizado < ${sqlValor(iso(agoraMs - FINALIZADO_DIAS * DIA_MS))}`);
    partes.push(`DELETE FROM rastreio WHERE fonte = '${FONTE}' AND finalizado IS NULL AND nf_emissao < ${sqlValor(iso(agoraMs - ABERTO_MAX_DIAS * DIA_MS))}`);
    partes.push(`DELETE FROM be_vistos WHERE criado < ${sqlValor(iso(agoraMs - VISTOS_DIAS * DIA_MS))}`);
    partes.push(`DELETE FROM be_noites WHERE dia < ${sqlValor(iso(agoraMs - NOITES_DIAS * DIA_MS).slice(0, 10))}`);
    await aplicar(`${partes.map((x) => x.replace(/;\s*$/, '')).join(';\n')};\n`);

    const ms = relogio() - inicio;
    await registrarColeta(d1, { fonte: FONTE, quando, ok: 1, registros: novos + relidos, erro: null });
    const textoNoite = jaRelida ? 'já relida' : lote === null ? 'não relida' : lote ? 'com lote' : 'sem lote';
    const resumo = { faturados: lista.length, abertos: abertos.length, novos, relidos, baixas: baixas.length, noite, lote, incompleto, outraFonte, api, ms };
    if (semRegraApi.size) log(`Bisturi Express: status da API sem regra: ${[...semRegraApi].map((t) => `"${t}"`).join(', ')}`);
    const textoApi = conf.api ? `, API: ${api.consultas} consultas (${api.ok} ok)${api.parou ? `, API parou: ${motivoApi}` : ''}` : '';
    log(`Bisturi Express: ${lista.length} faturados, ${abertos.length} abertos, ${novos} novos BE, ${relidos} relidos, ${baixas.length} baixas, noite ${ddmm(noite)} ${textoNoite}${textoApi}, ${Math.round(ms / 1000)} s${incompleto ? ' (incompleto: o resto na próxima)' : ''}`);
    return resumo;
  } catch (e) {
    try {
      await registrarColeta(d1, { fonte: FONTE, quando, ok: 0, registros: 0, erro: limpar(e) });
    } catch (e2) {
      log(`Não foi possível registrar a falha: ${limpar(e2)}`);
    }
    throw e;
  }
}

// ---------- CLI ----------
export function lerArgs(argv) {
  if (argv[0] !== '--config' || !argv[1] || argv.length !== 2) throw new Error('Uso: node coletores/coletar-bisturi-express.mjs --config <caminho>');
  return { config: argv[1] };
}

const segredosDoAmbiente = (env) => [env.CF_API_TOKEN, env.VTEX_APP_KEY, env.VTEX_APP_TOKEN];

async function principal() {
  const cfg = carregarConfig(lerArgs(process.argv.slice(2)).config);
  const env = process.env;
  const segredos = segredosDoAmbiente(env);
  env.CLOUDFLARE_API_TOKEN ??= env.CF_API_TOKEN;
  env.CLOUDFLARE_ACCOUNT_ID ??= env.CF_ACCOUNT_ID;
  const banco = env.D1_NOME || 'painel';
  try {
    await rodarBisturiExpress({ agoraMs: Date.now(), segredos }, {
      vtex: criarVtex({ conta: env.VTEX_CONTA, appKey: env.VTEX_APP_KEY, appToken: env.VTEX_APP_TOKEN }),
      d1: criarD1Rest({ accountId: env.CF_ACCOUNT_ID, databaseId: env.CF_D1_ID, token: env.CF_API_TOKEN }),
      bisturiApi: cfg.rastreio?.bisturiExpress?.api
        ? criarBisturiApi({ base: cfg.rastreio.bisturiExpress.api.base, intervaloMs: cfg.rastreio.bisturiExpress.api.intervaloMs ?? 2000 })
        : null,
      cfg,
      aplicar: async (sql) => {
        const caminho = join(pastaTemporaria(), `painel-be-${Date.now()}-${process.pid}.sql`);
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
