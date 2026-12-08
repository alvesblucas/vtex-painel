// Coletor do estoque para o Compras: lê a busca pública da loja (sem credencial VTEX) e grava no D1 quem está sem
// estoque desde quando (estoque_zerados), os mais vendidos sem estoque (estoque_top), o que voltou (estoque_voltaram),
// a série diária (estoque_dia) e atualiza os pedidos feitos (compras_pedidos). Sem dado pessoal.
// Uso: node coletores/coletar-estoque.mjs --config <caminho> [--importar <painel.json>]
import { readFileSync, writeFileSync, unlinkSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { carregarConfig } from './config.mjs';
import { upsertSql, sqlValor, criarD1Rest, aplicarComRetentativa } from './d1.mjs';
import { registrarColeta, limparErro } from './coletar-pedidos.mjs';
import { atualizarRegistro, linhaTop, temOfertaDisponivel } from './estoque-regras.mjs';

const PAGINA = 50;
const MAX_FROM = 2500; // a busca pública não pagina além disso: por isso varre um departamento por vez
const TOP = 200;
const MINIMO_LIDO = 0.9;
const VOLTARAM_DIAS = 14;
const TENTATIVAS = 3;
const SEM_ESTOQUE = 'fq=isAvailablePerSalesChannel_1:0';
const BUSCA = '/api/catalog_system/pub/products/search';
const DIA_MS = 86_400_000;

const diaLocal = (ms, fuso) => new Date(ms + fuso * 3_600_000).toISOString().slice(0, 10);
const pagina = (query, de) => `${BUSCA}?${query}&_from=${de}&_to=${de + PAGINA - 1}`;

// IDs de todos os produtos sem estoque, departamento por departamento; trava se a busca vier incompleta.
async function idsSemEstoque(buscar, registrados) {
  const { json: arvore } = await buscar('/api/catalog_system/pub/category/tree/1');
  const ids = new Set();
  for (const dep of arvore ?? []) {
    for (let de = 0; de <= MAX_FROM; de += PAGINA) {
      const { json: lista } = await buscar(pagina(`fq=C:/${dep.id}/&${SEM_ESTOQUE}`, de));
      for (const p of lista ?? []) ids.add(String(p.productId));
      if ((lista ?? []).length < PAGINA) break;
    }
  }
  const { recursos: esperado } = await buscar(pagina(SEM_ESTOQUE, 0));
  if (!Number.isFinite(esperado) || esperado < 0) throw new Error('busca pública sem o total de produtos sem estoque; nada gravado');
  // Árvore vazia, página de manutenção ou total 0 com histórico: apagaria o registro inteiro.
  if (ids.size === 0 && registrados > 0) throw new Error('nenhum produto sem estoque lido; nada gravado');
  // resposta parcial da API apagaria o histórico de quem continua sem estoque
  if (ids.size < esperado * MINIMO_LIDO) throw new Error(`leu ${ids.size} de ${esperado} sem estoque; nada gravado`);
  return ids;
}

// Mais vendidos sem estoque: a ordenação por vendas põe os disponíveis na frente, por isso filtra antes de ordenar.
async function topSemEstoque(buscar) {
  const linhas = [];
  for (let de = 0; linhas.length < TOP && de <= MAX_FROM; de += PAGINA) {
    const { json: lista } = await buscar(pagina(`${SEM_ESTOQUE}&O=OrderByTopSaleDESC`, de));
    for (const p of lista ?? []) if (linhas.length < TOP) linhas.push(linhaTop(p, linhas.length + 1));
    if ((lista ?? []).length < PAGINA) break;
  }
  return linhas;
}

const emLista = (ids) => ids.map(sqlValor).join(', ');
function apagarEm(tabela, coluna, ids) {
  const partes = [];
  for (let i = 0; i < ids.length; i += 500) partes.push(`DELETE FROM ${tabela} WHERE ${coluna} IN (${emLista(ids.slice(i, i + 500))})`);
  return partes;
}

export async function rodarEstoque({ agoraMs, fusoHoras = -3 }, deps) {
  const { buscar, d1, aplicar, log = console.log } = deps;
  const quando = new Date(agoraMs).toISOString();
  const hoje = diaLocal(agoraMs, fusoHoras);
  try {
    const anteriores = await d1.consulta('SELECT produto_id, desde, desde_minimo FROM estoque_zerados');
    const anterior = new Map(anteriores.map((r) => [r.produto_id, { desde: r.desde, desde_minimo: r.desde_minimo }]));
    const topAnterior = await d1.consulta('SELECT produto_id, nome, marca, ref, url FROM estoque_top');
    const pedidos = await d1.consulta('SELECT produto_id, previsao, nome, marca, ref, url FROM compras_pedidos');

    const ids = await idsSemEstoque(buscar, anterior.size);
    const top = await topSemEstoque(buscar);
    const { entraram, sairam } = atualizarRegistro(anterior, ids, hoje, anterior.size === 0);

    // Voltaram: quem estava no top anterior ou tinha pedido feito e saiu da lista de sem estoque. Pedido feito só
    // "volta" se a loja mostrar o produto disponível; se sumiu do catálogo, o pedido fica (fora do site).
    const voltaram = [];
    const pedidosVoltaram = [];
    const foraDoSite = [];
    for (const p of pedidos) {
      if (ids.has(p.produto_id)) continue;
      const { json: achados } = await buscar(`${BUSCA}?fq=productId:${p.produto_id}`);
      if ((achados ?? []).some(temOfertaDisponivel)) {
        pedidosVoltaram.push(p.produto_id);
        voltaram.push({ produto_id: p.produto_id, voltou: hoje, nome: p.nome, marca: p.marca, ref: p.ref, url: p.url, tinha_pedido: 1, previsao: p.previsao });
      } else {
        foraDoSite.push(p.produto_id);
      }
    }
    const comPedido = new Set(pedidos.map((p) => p.produto_id));
    for (const t of topAnterior) {
      if (ids.has(t.produto_id) || comPedido.has(t.produto_id)) continue;
      // Sumiu da lista porque foi desativado ou saiu do catálogo: não é "voltou ao estoque".
      const { json: achados } = await buscar(`${BUSCA}?fq=productId:${t.produto_id}`);
      if (!(achados ?? []).some(temOfertaDisponivel)) continue;
      voltaram.push({ produto_id: t.produto_id, voltou: hoje, nome: t.nome, marca: t.marca, ref: t.ref, url: t.url, tinha_pedido: 0, previsao: null });
    }

    const partes = [
      ...apagarEm('estoque_zerados', 'produto_id', sairam),
      upsertSql('estoque_zerados', entraram.map((id) => ({ produto_id: id, desde: hoje, desde_minimo: anterior.size === 0 ? 1 : 0 })), ['produto_id']),
      'DELETE FROM estoque_top',
      upsertSql('estoque_top', top, ['posicao']),
      upsertSql('estoque_voltaram', voltaram, ['produto_id']),
      ...apagarEm('compras_pedidos', 'produto_id', pedidosVoltaram),
      'UPDATE compras_pedidos SET fora_do_site = 0',
      foraDoSite.length ? `UPDATE compras_pedidos SET fora_do_site = 1 WHERE produto_id IN (${emLista(foraDoSite)})` : '',
      `DELETE FROM estoque_voltaram WHERE voltou < ${sqlValor(diaLocal(agoraMs - VOLTARAM_DIAS * DIA_MS, fusoHoras))}`,
      // Duas coletas no dia: o total é o da última; os novos somam só quem entrou nesta.
      `INSERT INTO estoque_dia (dia, total, novos) VALUES (${sqlValor(hoje)}, ${ids.size}, ${entraram.length}) `
        + 'ON CONFLICT(dia) DO UPDATE SET total = excluded.total, novos = estoque_dia.novos + excluded.novos',
    ].filter(Boolean);
    await aplicar(`${partes.map((s) => s.replace(/;\s*$/, '')).join(';\n')};\n`);

    await registrarColeta(d1, { fonte: 'estoque', quando, ok: 1, registros: ids.size, erro: null });
    log(`Estoque: ${ids.size} sem estoque, ${top.length} no top, ${voltaram.length} voltaram`);
    return { semEstoque: ids.size, top: top.length, voltaram: voltaram.length };
  } catch (e) {
    try {
      await registrarColeta(d1, { fonte: 'estoque', quando, ok: 0, registros: 0, erro: limparErro(e) });
    } catch (e2) {
      log(`Não foi possível registrar a falha: ${limparErro(e2)}`);
    }
    throw e;
  }
}

// Uma vez: traz o "sem estoque desde" da última lista de compras (painel.json da auditoria antiga) para quem segue
// sem estoque. "AAAA-MM-DD ou antes" vira limite inferior. Idempotente.
export async function importarEstoque(painel, { d1, aplicar }) {
  const itens = painel?.listas?.['top-sem-estoque']?.itens ?? [];
  const atuais = new Set((await d1.consulta('SELECT produto_id FROM estoque_zerados')).map((r) => r.produto_id));
  const linhas = [];
  for (const i of itens) {
    const m = /^(\d{4}-\d{2}-\d{2})( ou antes)?$/.exec(String(i.sem_estoque_desde ?? ''));
    if (!m || !atuais.has(String(i.id))) continue;
    linhas.push({ produto_id: String(i.id), desde: m[1], desde_minimo: m[2] ? 1 : 0 });
  }
  if (linhas.length) await aplicar(`${upsertSql('estoque_zerados', linhas, ['produto_id'])};\n`);
  return linhas.length;
}

// ---------- CLI ----------
export function lerArgs(argv) {
  const uso = 'Uso: node coletores/coletar-estoque.mjs --config <caminho> [--importar <painel.json>]';
  if (argv[0] !== '--config' || !argv[1]) throw new Error(uso);
  if (argv.length === 2) return { config: argv[1] };
  if (argv.length === 4 && argv[2] === '--importar' && argv[3]) return { config: argv[1], importar: argv[3] };
  throw new Error(uso);
}

const dormir = (ms) => new Promise((r) => setTimeout(r, ms));
export function criarBusca(host, { fetch: f = globalThis.fetch, esperar = dormir } = {}) {
  return async (caminho) => {
    for (let i = 1; ; i++) {
      const r = await f(`${host}${caminho}`).catch((e) => ({ ok: false, status: e.message }));
      if (r.ok) return { json: await r.json(), recursos: Number((r.headers.get('resources') ?? '').split('/')[1] ?? NaN) };
      if (i >= TENTATIVAS || (r.status >= 400 && r.status < 500)) throw new Error(`${caminho} respondeu ${r.status}`);
      await esperar(5000 * i);
    }
  };
}

function pastaTemporaria() {
  const t = tmpdir();
  if (!/[\s"&|<>^%]/.test(t)) return t;
  const local = resolve('.tmp');
  mkdirSync(local, { recursive: true });
  return local;
}

async function principal() {
  const args = lerArgs(process.argv.slice(2));
  const cfg = carregarConfig(args.config);
  if (!cfg.estoque?.host) throw new Error('Falta estoque.host no config (endereço da loja).');
  const env = process.env;
  env.CLOUDFLARE_API_TOKEN ??= env.CF_API_TOKEN;
  env.CLOUDFLARE_ACCOUNT_ID ??= env.CF_ACCOUNT_ID;
  const banco = env.D1_NOME || 'painel';
  const deps = {
    buscar: criarBusca(cfg.estoque.host),
    d1: criarD1Rest({ accountId: env.CF_ACCOUNT_ID, databaseId: env.CF_D1_ID, token: env.CF_API_TOKEN }),
    aplicar: async (sql) => {
      const caminho = join(pastaTemporaria(), `painel-estoque-${Date.now()}-${process.pid}.sql`);
      writeFileSync(caminho, sql, 'utf8');
      try {
        await aplicarComRetentativa(caminho, banco);
      } finally {
        try { unlinkSync(caminho); } catch { /* já removido */ }
      }
    },
    log: console.log,
  };
  try {
    if (args.importar) {
      const n = await importarEstoque(JSON.parse(readFileSync(args.importar, 'utf8')), deps);
      console.log(`Importados: ${n} produtos com "sem estoque desde" da lista anterior`);
    } else {
      await rodarEstoque({ agoraMs: Date.now(), fusoHoras: cfg.fusoHoras }, deps);
    }
  } catch (e) {
    console.error(limparErro(e, [env.CF_API_TOKEN]));
    process.exit(1);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) principal();
