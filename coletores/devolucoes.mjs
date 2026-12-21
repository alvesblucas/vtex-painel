// Devolução depois de faturar: a OMS mantém o status "Faturado" e acrescenta uma nota de entrada (type "Input",
// com restitutions.Refund). Total = todos os itens voltaram (ou, sem itens nas notas, entradas >= saídas); parcial = parte dos itens. Só GET na OMS, sem dado pessoal.
import { upsertSql, sqlValor } from './d1.mjs';
import { abrir } from './coletar-travados.mjs';

const HORA_MS = 3_600_000;
const DIA_MS = 24 * HORA_MS;
export const JANELA_HISTORICO_DIAS = 7;
const LIMPEZA_DIAS = 30;

const valor = (k) => (Number.isFinite(Number(k?.invoiceValue)) ? Number(k.invoiceValue) : 0);

// Pelos itens das notas (itemIndex e quantidade): o frete não volta na nota de entrada, então o valor sozinho
// marcava como parcial uma devolução de todos os itens. Sem itens em alguma nota: null (decide pelo valor).
function todosItensVoltaram(saidas, entradas) {
  const somar = (pacotes) => {
    const q = new Map();
    for (const k of pacotes) {
      if (!Array.isArray(k?.items) || !k.items.length) return null;
      for (const i of k.items) q.set(i.itemIndex, (q.get(i.itemIndex) ?? 0) + (Number(i.quantity) || 0));
    }
    return q;
  };
  const sai = somar(saidas);
  const entra = somar(entradas);
  if (!sai || !entra || !sai.size) return null;
  for (const [i, n] of sai) if ((entra.get(i) ?? 0) < n) return false;
  return true;
}

export function devolucaoDoPedido(p) {
  const pacotes = p?.packageAttachment?.packages ?? [];
  const entradas = pacotes.filter((k) => k?.type === 'Input');
  const valor_entrada = entradas.reduce((s, k) => s + valor(k), 0);
  if (valor_entrada <= 0) return null;
  const saidas = pacotes.filter((k) => k?.type !== 'Input');
  const valor_saida = saidas.reduce((s, k) => s + valor(k), 0);
  const porItens = todosItensVoltaram(saidas, entradas);
  const total = porItens ?? valor_entrada >= valor_saida;
  return { tipo: total ? 'total' : 'parcial', valor_saida, valor_entrada };
}

const iso = (ms) => new Date(ms).toISOString();

// Candidatos: faturados que ainda não saíram (rastreio em aberto, aguardando/pendente/fora ou Bisturi Express sem
// coletado_em) e os de marketplace dos últimos 7 dias ainda sem rastreio. Fora: total já marcado e conferido há
// menos de `intervaloH`. Nunca conferidos primeiro, depois os conferidos há mais tempo.
export async function conferirDevolucoes({ agoraMs, max = 150, intervaloH = 3 }, { vtex, d1, log = console.log }) {
  const quando = iso(agoraMs);
  const desdeDia = new Date(agoraMs - JANELA_HISTORICO_DIAS * DIA_MS).toISOString().slice(0, 10);
  const linhas = await d1.consulta(
    `WITH c AS (
       SELECT pedido_id FROM rastreio
       WHERE finalizado IS NULL AND coletado_em IS NULL
         AND (situacao IN ('aguardando', 'pendente', 'fora') OR (fonte = 'bisturi_express' AND situacao != 'cancelado'))
       UNION
       SELECT h.pedido_id FROM despacho_historico h LEFT JOIN rastreio r ON r.pedido_id = h.pedido_id
       WHERE h.dia >= ? AND r.pedido_id IS NULL
     )
     SELECT c.pedido_id, d.tipo, d.detectado, d.conferido FROM c LEFT JOIN devolucoes d ON d.pedido_id = c.pedido_id
     WHERE d.pedido_id IS NULL OR (COALESCE(d.tipo, '') != 'total' AND d.conferido < ?)
     ORDER BY d.conferido IS NOT NULL, d.conferido, c.pedido_id
     LIMIT ?`,
    [desdeDia, iso(agoraMs - intervaloH * HORA_MS), max],
  );
  const anteriores = new Map(linhas.map((l) => [l.pedido_id, l]));
  const stats = { tentativas: 0, falhas: 0 };
  const abertos = await abrir(vtex, linhas.map((l) => l.pedido_id), { stats, falharam: new Set(), log });
  const gravar = abertos.map((p) => {
    const d = devolucaoDoPedido(p);
    const antes = anteriores.get(p.orderId);
    return {
      pedido_id: p.orderId, tipo: d?.tipo ?? null, valor_saida: d?.valor_saida ?? null, valor_entrada: d?.valor_entrada ?? null,
      // Nova data quando o tipo muda (parcial -> total): o devolvido aparece pelos 7 dias a partir daí.
      detectado: d ? (antes?.tipo === d.tipo && antes?.detectado ? antes.detectado : quando) : null, conferido: quando,
    };
  });
  const sql = [];
  if (gravar.length) sql.push(upsertSql('devolucoes', gravar, ['pedido_id']));
  // A total não é mais conferida: só sai depois que o pedido sai do rastreio (senão voltaria a "aguardando").
  sql.push(`DELETE FROM devolucoes WHERE conferido < ${sqlValor(iso(agoraMs - LIMPEZA_DIAS * DIA_MS))} AND pedido_id NOT IN (SELECT pedido_id FROM rastreio);`);
  return {
    sql, conferidos: gravar.length, falhas: stats.falhas,
    total: gravar.filter((g) => g.tipo === 'total').length, parcial: gravar.filter((g) => g.tipo === 'parcial').length,
  };
}
