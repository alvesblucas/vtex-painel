// Valores da Raia por pedido (comissão, taxa do frete, frete e líquido) -> D1 (conciliacao_canal), ligados a `pedidos`.
import { upsertSql } from './d1.mjs';
import { registrarColeta } from './coletar-pedidos.mjs';
import { valoresDaRaia } from './conciliacao-regras.mjs';

export const FONTE_RAIA = 'interno:conciliacao-raia'; // interna: só a aba Conciliação mostra
const INTERVALO_MS = 6 * 3_600_000; // os valores quase não mudam; o rastreio roda de 30 em 30 min
const SUFIXOS = ['', '-01', '-02', '-03'];
const COLUNAS = ['bruto', 'comissao', 'taxa_frete', 'frete_canal', 'liquido', 'diverge'];

// Devolve null quando a última gravação boa foi há menos de 6 h (`forcar` ignora o intervalo).
export async function gravarValoresDaRaia(orders, { d1, aplicar, prefixo, agoraMs, forcar = false }) {
  const quando = new Date(agoraMs).toISOString();
  if (!forcar) {
    const [c] = await d1.consulta('SELECT ultimo_ok FROM coletas WHERE fonte = ?', [FONTE_RAIA]);
    if (agoraMs - Date.parse(c?.ultimo_ok ?? 0) < INTERVALO_MS) return null;
  }
  const porBase = new Map();
  for (const o of orders) {
    const v = o?.marketplace_number ? valoresDaRaia(o) : null;
    if (v) porBase.set(`${prefixo}-${o.marketplace_number}`, v);
  }
  // Ligação pela chave de `pedidos` (com e sem sufixo de desmembramento); mais de um pedido com o mesmo número: não liga.
  const candidatos = JSON.stringify([...porBase.keys()].flatMap((b) => SUFIXOS.map((s) => b + s)));
  const achados = await d1.consulta('SELECT id FROM pedidos WHERE id IN (SELECT value FROM json_each(?))', [candidatos]);
  const ids = new Map();
  for (const { id } of achados) {
    const base = porBase.has(id) ? id : id.replace(/-\d{2}$/, '');
    ids.set(base, [...(ids.get(base) ?? []), id]);
  }
  const antes = new Map((await d1.consulta('SELECT * FROM conciliacao_canal WHERE pedido_id IN (SELECT value FROM json_each(?))', [JSON.stringify(achados.map((a) => a.id))])).map((r) => [r.pedido_id, r]));
  const linhas = [];
  let semLigacao = 0;
  let divergentes = 0;
  for (const [base, v] of porBase) {
    if (ids.get(base)?.length !== 1) { semLigacao++; continue; }
    const [pedido_id] = ids.get(base);
    divergentes += v.diverge;
    const a = antes.get(pedido_id);
    if (!a || COLUNAS.some((c) => a[c] !== v[c])) linhas.push({ pedido_id, ...v, atualizado: quando });
  }
  if (linhas.length) await aplicar(`${upsertSql('conciliacao_canal', linhas, ['pedido_id'])};\n`);
  await registrarColeta(d1, { fonte: FONTE_RAIA, quando, ok: 1, registros: linhas.length, erro: null });
  return { gravados: linhas.length, semLigacao, divergentes };
}
