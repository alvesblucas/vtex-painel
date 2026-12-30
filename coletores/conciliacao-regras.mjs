// Regras puras da aba Conciliação, sem rede: o que sai de um pedido da OMS (nota, transportadora, devolução) e os
// valores que a Raia informa por pedido. Nenhum dado de cliente é lido.
import { devolucaoDoPedido } from './devolucoes.mjs';
import { notaETransportadora } from './despacho-regras.mjs';
import { numeroDoPedido } from '../functions/_lib/numero-pedido.js';

import { mascarar } from '../functions/_lib/mascarar.js';

export { mascarar, numeroDoPedido };

const MOTIVO_MAX = 200;
const DOCA = /^vtex:/i; // nome interno da doca no lugar da transportadora: quem entrega é o canal
const DBA = /_DBA$/i; // Amazon DBA: entrega da Amazon

const normal = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

// Nome agrupado. Entrega contratada pelo canal não vem na fatura das transportadoras da loja: linha própria.
export function grupoTransportadora(pedido, nome, canal, cfg) {
  const id = String(pedido?.orderId ?? '');
  const raia = cfg.rastreio?.raia?.prefixo;
  const doCanal = canal !== 'Site' && (DOCA.test(nome ?? '') || DBA.test(id) || (raia && id.startsWith(`${raia}-`))
    || (nome && canal && normal(nome).startsWith(normal(canal))));
  if (doCanal) return `Entrega pelo canal · ${canal}`;
  if (!nome || DOCA.test(nome)) return null;
  for (const [grupo, regex, flags] of cfg.transportadoras ?? []) if (new RegExp(regex, flags ?? 'i').test(nome)) return grupo;
  return nome;
}

const diaLocal = (iso, fuso) => {
  const ms = Date.parse(iso ?? '');
  return Number.isNaN(ms) ? null : new Date(ms + fuso * 3_600_000).toISOString().slice(0, 10);
};

export function linhaConciliacao(pedido, canal, cfg, agoraIso) {
  const pacotes = pedido?.packageAttachment?.packages ?? [];
  const saidas = pacotes.filter((k) => k?.type !== 'Input');
  const entradas = pacotes.filter((k) => k?.type === 'Input');
  const { nf: notas, transportadora } = notaETransportadora(pedido);
  const nf = notas ? notas.replace(/(^|, )0+(?=\d)/g, '$1') : null; // sem zeros à esquerda, como na busca
  const emissoes = saidas.map((k) => Date.parse(k?.issuanceDate ?? '')).filter(Number.isFinite);
  const nomes = new Set(saidas.map((k) => String(k?.courier ?? '').trim()).filter(Boolean).map((n) => grupoTransportadora(pedido, n, canal, cfg)));
  const dev = devolucaoDoPedido(pedido);
  const motivo = [...new Set(entradas.map((k) => mascarar(k?.invoiceNumber)).filter(Boolean))].join(' · ').slice(0, MOTIVO_MAX);
  return {
    pedido_id: pedido.orderId, numero: numeroDoPedido(pedido.orderId), total: pedido.value,
    nf, nf_em: nf ? diaLocal(emissoes.length ? new Date(Math.min(...emissoes)).toISOString() : pedido.invoicedDate, cfg.fusoHoras) : null,
    transportadora, grupo: grupoTransportadora(pedido, transportadora, canal, cfg), varias_transportadoras: nomes.size > 1 ? 1 : 0,
    devolucao: dev?.tipo ?? (entradas.length ? 'sem_valor' : null), valor_devolvido: dev?.valor_entrada ?? null,
    motivo_devolucao: motivo || null, atualizado: agoraIso,
  };
}

const centavos = (v) => {
  const n = typeof v === 'number' ? v : Number.parseFloat(v);
  return Number.isFinite(n) ? Math.round(n * 100) : null;
};
const FOLGA = 3; // centavos: arredondamento do portal

// Valores do Portal RD (em reais). A taxa do frete é do pedido, mas vem REPETIDA em cada item: usa uma vez, não soma.
export function valoresDaRaia(order) {
  const itens = Array.isArray(order?.items) ? order.items : Object.values(order?.items ?? {});
  const bruto = centavos(order?.payments?.gross_amount);
  const liquido = centavos(order?.payments?.net_amount);
  if (bruto === null || liquido === null || !itens.length) return null;
  const comissao = itens.reduce((s, i) => s + (centavos(i?.product_fee) ?? 0), 0);
  const taxa_frete = Math.max(0, ...itens.map((i) => centavos(i?.freight_service_fee) ?? 0));
  const frete_canal = centavos(order?.shipping?.seller_shipping_cost) ?? 0;
  const diverge = Math.abs(bruto - comissao - taxa_frete - frete_canal - liquido) > FOLGA ? 1 : 0;
  return { bruto, comissao, taxa_frete, frete_canal, liquido, diverge };
}
