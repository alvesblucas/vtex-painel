// Coletor do rastreio da Intelipost (regras em rastreio-regras.mjs) -> D1 (rastreio, rastreio_ignorados, coletas).
// Parte dos faturados da OMS (todos os canais), consulta a Intelipost SÓ COM GET, com orçamento de tempo por
// rodada, e grava sem nenhum dado pessoal. Roda no mesmo job do despacho, depois dos pedidos do site.
// Uso: node coletores/coletar-rastreio.mjs --config <caminho>
import { writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { carregarConfig } from './config.mjs';
import { upsertSql, sqlValor, criarD1Rest, aplicarComRetentativa, upsertComCarimboSql } from './d1.mjs';
import { criarVtex } from './vtex.mjs';
import { criarIntelipost } from './intelipost.mjs';
import { registrarColeta, limparErro } from './coletar-pedidos.mjs';
import { abrir, pastaTemporaria } from './coletar-travados.mjs';
import { tipoFrete } from './travados-regras.mjs';
import { canalDe } from './pedidos-regras.mjs';
import { linhaDoEnvio, escolherConsultas, linhaCompleta } from './rastreio-regras.mjs';

const DIA_MS = 86_400_000;
const PAGINAS = 30;
const LISTA_DIAS = 20; // criação; a NF tem de estar nos últimos JANELA_DIAS
const JANELA_DIAS = 15;
const FINALIZADO_DIAS = 30;
const ABERTO_MAX_DIAS = 60;
const IGNORADOS_DIAS = 25;

const iso = (ms) => new Date(ms).toISOString();
const emissao = (p) => Math.min(...(p.packageAttachment?.packages ?? []).map((k) => Date.parse(k.issuanceDate)).filter(Boolean));
const notaFiscal = (p) => (p.packageAttachment?.packages ?? []).map((k) => k.invoiceNumber).find(Boolean) ?? null;

// Faturados de todos os canais, um dia de criação por consulta (a OMS para em 30 páginas de 100).
export async function listarFaturados(vtex, agoraMs, dias = LISTA_DIAS) {
  const saida = new Map();
  for (let dia = agoraMs - dias * DIA_MS; dia < agoraMs; dia += DIA_MS) {
    for (let pagina = 1; pagina <= PAGINAS; pagina++) {
      const q = new URLSearchParams({
        f_creationDate: `creationDate:[${iso(dia)} TO ${iso(Math.min(dia + DIA_MS, agoraMs) - 1)}]`,
        f_status: 'invoiced', per_page: '100', page: String(pagina),
      });
      const r = await vtex.get(`/api/oms/pvt/orders?${q}`);
      for (const o of r?.list ?? []) saida.set(o.orderId, o);
      if (!r || pagina >= (r.paging?.pages ?? 0)) break;
    }
  }
  return [...saida.values()];
}

// abrirMax: pedidos novos abertos na OMS por rodada (os mais novos primeiro). Na primeira carga são centenas: sem
// limite, abrir todos estoura o tempo do passo e nada é gravado; o resto entra nas rodadas seguintes.
export async function rodarRastreio({ agoraMs, segredos = [], orcamentoMs = 30_000, teto = 300, paralelo = 4, abrirMax = 120 }, deps) {
  const { vtex, d1, intelipost, cfg, aplicar, relogio = Date.now, log = console.log } = deps;
  const quando = iso(agoraMs);
  const inicioPasso = relogio();
  const limpar = (e) => limparErro(e, segredos);
  try {
    const semIntelipost = new Set(cfg.rastreio?.semIntelipost ?? []);
    const linhas = await d1.consulta("SELECT pedido_id, numero_mkt, canal, nf, nf_emissao, encontrado, consultado, finalizado FROM rastreio WHERE fonte = 'intelipost'");
    // Linhas de outra fonte (Raia): a Intelipost não consulta nem regrava.
    const deOutraFonte = new Set((await d1.consulta("SELECT pedido_id FROM rastreio WHERE fonte != 'intelipost'")).map((r) => r.pedido_id));
    const conhecidos = new Map(linhas.map((l) => [l.pedido_id, l]));
    const ignorados = new Set((await d1.consulta('SELECT pedido_id FROM rastreio_ignorados')).map((r) => r.pedido_id));

    // 1) Faturados novos: abre o detalhe só de quem ainda não foi visto.
    const lista = await listarFaturados(vtex, agoraMs);
    const novosIgnorados = [];
    const paraAbrir = [];
    for (const o of lista) {
      if (conhecidos.has(o.orderId) || ignorados.has(o.orderId) || deOutraFonte.has(o.orderId)) continue;
      if (o.affiliateId && semIntelipost.has(String(o.affiliateId))) novosIgnorados.push(o.orderId);
      else paraAbrir.push(o);
    }
    paraAbrir.sort((a, b) => String(b.creationDate ?? '').localeCompare(String(a.creationDate ?? '')));
    const adiados = Math.max(0, paraAbrir.length - abrirMax);
    const stats = { tentativas: 0, falhas: 0 };
    const pendentes = [];
    for (const p of await abrir(vtex, paraAbrir.slice(0, abrirMax).map((o) => o.orderId), { stats, falharam: new Set(), log })) {
      const nf = emissao(p);
      if (tipoFrete(p) === 'propria' || (p.affiliateId && semIntelipost.has(String(p.affiliateId)))) {
        novosIgnorados.push(p.orderId);
        continue;
      }
      // NF fora da janela (ou sem data): não entra, e não é reaberto na OMS nas próximas rodadas.
      if (!Number.isFinite(nf) || nf < agoraMs - JANELA_DIAS * DIA_MS) {
        novosIgnorados.push(p.orderId);
        continue;
      }
      pendentes.push({
        pedido_id: p.orderId, numero_mkt: p.marketplaceOrderId || null, canal: canalDe(p, cfg), nf: notaFiscal(p),
        nf_emissao: iso(nf), situacao: 'pendente', encontrado: 1, consultado: null, finalizado: null, atualizado: quando,
      });
    }
    const bases = new Map([...linhas, ...pendentes].map((l) => [l.pedido_id, l]));

    // 2) Consulta na Intelipost em ordem de prioridade, até o orçamento de tempo ou o limite de 429.
    const ordem = escolherConsultas(linhas, pendentes.map((p) => p.pedido_id), agoraMs, teto);
    const inicio = relogio();
    const gravar = new Map(pendentes.map((p) => [p.pedido_id, p]));
    let proximo = 0;
    let consultados = 0;
    let naoEncontrados = 0;
    let erros = 0;
    // Já encontrado antes e agora "desconhecido" (falha pontual da Intelipost): mantém a linha, só marca a consulta.
    const soConsultado = [];
    async function trabalhador() {
      while (proximo < ordem.length && !intelipost.esgotado && relogio() - inicio <= orcamentoMs) {
        const id = ordem[proximo++];
        const base = bases.get(id);
        try {
          const { envio } = await intelipost.consultar(id, base.nf, base.numero_mkt ? [base.numero_mkt] : []);
          consultados++;
          if (envio) gravar.set(id, linhaDoEnvio(envio, base, quando));
          else if (base.encontrado === 1 && base.consultado) {
            naoEncontrados++;
            soConsultado.push(id);
          } else {
            naoEncontrados++;
            gravar.set(id, {
              pedido_id: id, numero_mkt: base.numero_mkt ?? null, canal: base.canal ?? null, nf: base.nf ?? null,
              nf_emissao: base.nf_emissao ?? null, situacao: 'fora', encontrado: 0, consultado: quando, finalizado: null, atualizado: quando,
            });
          }
        } catch (e) {
          if (intelipost.esgotado) break;
          erros++;
          log(`Aviso: rastreio de ${id} pulado (${limpar(e).split('\n')[0].slice(0, 80)}).`);
        }
      }
    }
    await Promise.all(Array.from({ length: paralelo }, trabalhador));
    if (erros > 0 && consultados === 0) throw new Error(`${erros} consultas à Intelipost falharam`);

    for (const id of deOutraFonte) gravar.delete(id);

    // 3) Grava tudo numa aplicação só, com a limpeza.
    const partes = [];
    if (soConsultado.length) partes.push(`UPDATE rastreio SET consultado = ${sqlValor(quando)} WHERE pedido_id IN (${soConsultado.map(sqlValor).join(', ')})`);
    if (gravar.size) partes.push(upsertComCarimboSql('rastreio', [...gravar.values()].map(linhaCompleta), 'pedido_id', 'consultado'));
    if (novosIgnorados.length) partes.push(upsertSql('rastreio_ignorados', novosIgnorados.map((id) => ({ pedido_id: id, criado: quando })), ['pedido_id']));
    partes.push(`DELETE FROM rastreio WHERE finalizado IS NOT NULL AND finalizado < ${sqlValor(iso(agoraMs - FINALIZADO_DIAS * DIA_MS))}`);
    partes.push(`DELETE FROM rastreio WHERE finalizado IS NULL AND nf_emissao < ${sqlValor(iso(agoraMs - ABERTO_MAX_DIAS * DIA_MS))}`);
    // Não encontrado que sai da janela vai para os ignorados (a listagem da OMS ainda o traz por alguns dias).
    const foraVencido = sqlValor(iso(agoraMs - JANELA_DIAS * DIA_MS));
    partes.push(`INSERT OR IGNORE INTO rastreio_ignorados (pedido_id, criado) SELECT pedido_id, ${sqlValor(quando)} FROM rastreio WHERE encontrado = 0 AND nf_emissao < ${foraVencido}`);
    partes.push(`DELETE FROM rastreio WHERE encontrado = 0 AND nf_emissao < ${foraVencido}`);
    partes.push(`DELETE FROM rastreio_ignorados WHERE criado < ${sqlValor(iso(agoraMs - IGNORADOS_DIAS * DIA_MS))}`);
    await aplicar(`${partes.map((s) => s.replace(/;\s*$/, '')).join(';\n')};\n`);

    const acompanhados = new Set([...conhecidos.keys(), ...gravar.keys()]).size;
    const ms = relogio() - inicio;
    await registrarColeta(d1, { fonte: 'rastreio', quando, ok: 1, registros: consultados, erro: null });
    const resumo = { acompanhados, consultados, naoEncontrados, erros429: intelipost.stats.erros429, ms };
    log(`Rastreio: ${acompanhados} acompanhados, ${consultados} consultados, ${naoEncontrados} não encontrados, ${resumo.erros429} 429, ${Math.round(ms / 1000)} s (passo ${Math.round((relogio() - inicioPasso) / 1000)} s)${adiados ? `, ${adiados} para abrir na próxima` : ''}`);
    return resumo;
  } catch (e) {
    try {
      await registrarColeta(d1, { fonte: 'rastreio', quando, ok: 0, registros: 0, erro: limpar(e) });
    } catch (e2) {
      log(`Não foi possível registrar a falha: ${limpar(e2)}`);
    }
    throw e;
  }
}

// ---------- CLI ----------
export function lerArgs(argv) {
  if (argv[0] !== '--config' || !argv[1] || argv.length !== 2) throw new Error('Uso: node coletores/coletar-rastreio.mjs --config <caminho>');
  return { config: argv[1] };
}

async function principal() {
  const cfg = carregarConfig(lerArgs(process.argv.slice(2)).config);
  const env = process.env;
  const segredos = [env.VTEX_APP_KEY, env.VTEX_APP_TOKEN, env.CF_API_TOKEN, env.INTELIPOST_API_KEY];
  env.CLOUDFLARE_API_TOKEN ??= env.CF_API_TOKEN;
  env.CLOUDFLARE_ACCOUNT_ID ??= env.CF_ACCOUNT_ID;
  const banco = env.D1_NOME || 'painel';
  try {
    await rodarRastreio({ agoraMs: Date.now(), segredos }, {
      vtex: criarVtex({ conta: env.VTEX_CONTA, appKey: env.VTEX_APP_KEY, appToken: env.VTEX_APP_TOKEN }),
      d1: criarD1Rest({ accountId: env.CF_ACCOUNT_ID, databaseId: env.CF_D1_ID, token: env.CF_API_TOKEN }),
      intelipost: criarIntelipost({ apiKey: env.INTELIPOST_API_KEY }),
      cfg,
      aplicar: async (sql) => {
        const caminho = join(pastaTemporaria(), `painel-rastreio-${Date.now()}-${process.pid}.sql`);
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
    console.error(limparErro(e, [process.env.INTELIPOST_API_KEY, process.env.VTEX_APP_KEY, process.env.VTEX_APP_TOKEN, process.env.CF_API_TOKEN]));
    process.exitCode = 1;
  });
}
