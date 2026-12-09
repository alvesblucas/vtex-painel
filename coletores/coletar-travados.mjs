// Coletor dos pedidos do site: travados, faturados sem rastreio e possíveis duplicados (regras em
// travados-regras.mjs) -> D1 (site_casos, site_resolvidos, site_resumo, coletas). Sem dado pessoal: o CPF/e-mail
// só é usado em memória para achar duplicados. Roda no mesmo job do despacho, sem aviso fora do painel.
// Uso: node coletores/coletar-travados.mjs --config <caminho>
import { writeFileSync, unlinkSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { carregarConfig } from './config.mjs';
import { upsertSql, sqlValor, criarD1Rest, aplicarComRetentativa } from './d1.mjs';
import { criarVtex } from './vtex.mjs';
import { registrarColeta, limparErro } from './coletar-pedidos.mjs';
import { criarFeriados } from './coletar-despacho.mjs';
import { cliente, duplicados, travado, tipoFrete, temRastreio, semRastreio } from './travados-regras.mjs';

const DIA_MS = 86_400_000;
const PARALELO = 5;
const PAGINAS = 30;
const ABERTOS_DIAS = 30;
const FATURADOS_DIAS = 10;
const DUPLICADOS_DIAS = 2;
const CONFERIDOS_DIAS = 30;
const ETAPAS_ABERTAS = ['payment-approved', 'ready-for-handling', 'waiting-for-sellers-confirmation', 'handling'];

const iso = (ms) => new Date(ms).toISOString();

// Um dia por consulta (a listagem da OMS para em 30 páginas de 100); sem repetir pedido.
async function listar(vtex, { dias, agoraMs, canal, status }) {
  const saida = new Map();
  for (let dia = agoraMs - dias * DIA_MS; dia < agoraMs; dia += DIA_MS) {
    for (let pagina = 1; pagina <= PAGINAS; pagina++) {
      const q = new URLSearchParams({
        f_creationDate: `creationDate:[${iso(dia)} TO ${iso(Math.min(dia + DIA_MS, agoraMs) - 1)}]`,
        salesChannelId: canal, per_page: '100', page: String(pagina),
      });
      if (status) q.set('f_status', status.join(','));
      const r = await vtex.get(`/api/oms/pvt/orders?${q}`);
      for (const o of r?.list ?? []) saida.set(o.orderId, o);
      if (!r || pagina >= (r.paging?.pages ?? 0)) break;
    }
  }
  return [...saida.values()];
}

// Abre o detalhe de cada pedido; falha por pedido não derruba a coleta (só o número e um motivo curto no log).
export async function abrir(vtex, ids, { stats, falharam, log }) {
  const abertos = [];
  let proximo = 0;
  async function trabalhador() {
    while (proximo < ids.length) {
      const id = ids[proximo++];
      stats.tentativas++;
      try {
        const p = await vtex.get(`/api/oms/pvt/orders/${id}`);
        if (!p?.orderId) throw new Error('pedido vazio na resposta da OMS');
        abertos.push(p);
      } catch (e) {
        stats.falhas++;
        falharam.add(id);
        const motivo = String(e?.message ?? e).split('\n')[0].replace(/https?:\/\/\S+/g, '').slice(0, 80);
        log(`Aviso: pedido ${id} pulado (${motivo}).`);
      }
    }
  }
  await Promise.all(Array.from({ length: PARALELO }, trabalhador));
  return abertos;
}

export async function rodarTravados({ agoraMs, segredos = [] }, deps) {
  const { vtex, d1, cfg, aplicar, feriados, log = console.log } = deps;
  const quando = iso(agoraMs);
  const canal = String(cfg.canalSite ?? '1');
  try {
    const anos = [...new Set([new Date(agoraMs - ABERTOS_DIAS * DIA_MS).getUTCFullYear(), new Date(agoraMs).getUTCFullYear()])];
    let dias;
    try {
      dias = await feriados(anos);
    } catch {
      dias = new Set();
      log('Aviso: feriados indisponíveis; contando como dia útil.');
    }
    const stats = { tentativas: 0, falhas: 0 };
    const falharam = new Set();
    const ctx = { stats, falharam, log };
    const casos = [];
    const linha = (c) => ({
      pedido_id: c.pedido_id, tipo: c.tipo, etapa: c.etapa ?? '', horas: c.horas ?? null, desde: c.desde ?? null,
      frete: c.frete ?? null, grupo: c.grupo ?? null, minutos: c.minutos ?? null, atualizado: quando,
    });

    // 1) Em aberto, travados por etapa.
    const abertosLista = await listar(vtex, { dias: ABERTOS_DIAS, agoraMs, canal, status: ETAPAS_ABERTAS });
    for (const p of await abrir(vtex, abertosLista.map((o) => o.orderId), ctx)) {
      const t = travado(p, agoraMs, dias);
      if (t) casos.push(linha({ pedido_id: t.orderId, tipo: 'travado', etapa: t.etapa, horas: t.horas, desde: p.lastChange }));
    }

    // 2) Faturados: só abre quem ainda não foi resolvido (rastreio ou entrega própria).
    const resolvidosAntes = new Set((await d1.consulta('SELECT pedido_id FROM site_resolvidos')).map((r) => r.pedido_id));
    const faturadosLista = await listar(vtex, { dias: FATURADOS_DIAS, agoraMs, canal, status: ['invoiced'] });
    const resolvidosNovos = [];
    let azul = 0;
    const pendentes = faturadosLista.filter((o) => !resolvidosAntes.has(o.orderId)).map((o) => o.orderId);
    for (const p of await abrir(vtex, pendentes, ctx)) {
      const tipo = tipoFrete(p);
      if (tipo === 'propria' || temRastreio(p)) resolvidosNovos.push({ pedido_id: p.orderId, faturado: p.creationDate ?? quando });
      else if (tipo === 'azul') azul++;
      else {
        const s = semRastreio(p, agoraMs, dias);
        if (s) {
          const nf = Math.min(...(p.packageAttachment?.packages ?? []).map((k) => Date.parse(k.issuanceDate)).filter(Boolean));
          casos.push(linha({ pedido_id: s.orderId, tipo: 'sem_rastreio', etapa: s.etapa, horas: s.horas, desde: iso(nf), frete: s.frete }));
        }
      }
    }

    // 3) Duplicados nas últimas 48h: só abre quem tem outro pedido do mesmo nome a menos de 24h.
    const recentes = (await listar(vtex, { dias: DUPLICADOS_DIAS, agoraMs, canal })).filter((o) => o.status !== 'canceled');
    const candidatos = recentes.filter((o) => recentes.some((x) => x !== o && x.clientName === o.clientName
      && Math.abs(Date.parse(x.creationDate) - Date.parse(o.creationDate)) < DIA_MS));
    const detalhados = (await abrir(vtex, candidatos.map((o) => o.orderId), ctx)).filter((o) => cliente(o));
    for (const ids of duplicados(detalhados)) {
      const datas = ids.map((id) => Date.parse(detalhados.find((o) => o.orderId === id).creationDate));
      const minutos = Math.round((Math.max(...datas) - Math.min(...datas)) / 60000);
      const grupo = ids.join('+');
      for (const id of ids) {
        const criado = detalhados.find((o) => o.orderId === id).creationDate;
        casos.push(linha({ pedido_id: id, tipo: 'duplicado', grupo, minutos, desde: criado }));
      }
    }

    if (stats.tentativas > 0 && stats.falhas > stats.tentativas / 2) {
      throw new Error(`${stats.falhas} de ${stats.tentativas} detalhes de pedido falharam`);
    }

    // Grava tudo numa aplicação só. Pedido cujo detalhe falhou mantém o caso da coleta anterior.
    const manter = [...falharam].map(sqlValor).join(', ');
    const partes = [manter ? `DELETE FROM site_casos WHERE pedido_id NOT IN (${manter})` : 'DELETE FROM site_casos'];
    const novos = casos.filter((c) => !falharam.has(c.pedido_id));
    if (novos.length) partes.push(upsertSql('site_casos', novos, ['pedido_id', 'tipo']));
    if (resolvidosNovos.length) partes.push(upsertSql('site_resolvidos', resolvidosNovos, ['pedido_id']));
    partes.push(`DELETE FROM site_resolvidos WHERE faturado < ${sqlValor(iso(agoraMs - FATURADOS_DIAS * DIA_MS))}`);
    partes.push(upsertSql('site_resumo', [{ chave: 'azul', valor: azul }], ['chave']));
    partes.push(`DELETE FROM site_conferidos WHERE quando < ${sqlValor(iso(agoraMs - CONFERIDOS_DIAS * DIA_MS))}`);
    await aplicar(`${partes.map((s) => s.replace(/;\s*$/, '')).join(';\n')};\n`);

    const conta = (t) => novos.filter((c) => c.tipo === t).length;
    const grupos = new Set(novos.filter((c) => c.tipo === 'duplicado').map((c) => c.grupo)).size;
    await registrarColeta(d1, { fonte: 'travados', quando, ok: 1, registros: novos.length, erro: null });
    log(`Pedidos do site: ${conta('travado')} travados, ${conta('sem_rastreio')} sem rastreio, ${grupos} duplicados, ${azul} Azul`);
    return { casos: novos.length, azul };
  } catch (e) {
    try {
      await registrarColeta(d1, { fonte: 'travados', quando, ok: 0, registros: 0, erro: limparErro(e, segredos) });
    } catch (e2) {
      log(`Não foi possível registrar a falha: ${limparErro(e2, segredos)}`);
    }
    throw e;
  }
}

// ---------- CLI ----------
export function lerArgs(argv) {
  if (argv[0] !== '--config' || !argv[1] || argv.length !== 2) throw new Error('Uso: node coletores/coletar-travados.mjs --config <caminho>');
  return { config: argv[1] };
}

export function pastaTemporaria() {
  const t = tmpdir();
  if (!/[\s"&|<>^%]/.test(t)) return t;
  const local = resolve('.tmp');
  mkdirSync(local, { recursive: true });
  return local;
}

async function principal() {
  const cfg = carregarConfig(lerArgs(process.argv.slice(2)).config);
  const env = process.env;
  const segredos = [env.VTEX_APP_KEY, env.VTEX_APP_TOKEN, env.CF_API_TOKEN];
  env.CLOUDFLARE_API_TOKEN ??= env.CF_API_TOKEN;
  env.CLOUDFLARE_ACCOUNT_ID ??= env.CF_ACCOUNT_ID;
  const banco = env.D1_NOME || 'painel';
  try {
    await rodarTravados({ agoraMs: Date.now(), segredos }, {
      vtex: criarVtex({ conta: env.VTEX_CONTA, appKey: env.VTEX_APP_KEY, appToken: env.VTEX_APP_TOKEN }),
      d1: criarD1Rest({ accountId: env.CF_ACCOUNT_ID, databaseId: env.CF_D1_ID, token: env.CF_API_TOKEN }),
      cfg,
      aplicar: async (sql) => {
        const caminho = join(pastaTemporaria(), `painel-travados-${Date.now()}-${process.pid}.sql`);
        writeFileSync(caminho, sql, 'utf8');
        try {
          await aplicarComRetentativa(caminho, banco);
        } finally {
          try { unlinkSync(caminho); } catch { /* já removido */ }
        }
      },
      // Feriados nacionais sempre pela BrasilAPI (as regras de 29/10 contam feriado como não útil).
      feriados: criarFeriados({ despacho: { feriados: 'brasilapi' } }),
      log: console.log,
    });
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
