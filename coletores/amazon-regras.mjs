// Regras puras do rastreio da Amazon (DBA, SP-API Orders v2026-01-01) -> linha da tabela rastreio (fonte 'amazon').
// A API só dá o estado atual do pacote: a hora da coleta/entrega é estimada (lastUpdatedTime quando acabou de mudar,
// senão a hora da rodada) e o histórico é acumulado entre rodadas. Nenhum dado pessoal entra na linha.
import { ORDEM, linhaCompleta } from './rastreio-regras.mjs';

export const ROTULOS = {
  PENDING_SCHEDULE: 'Aguardando agendamento da coleta',
  PENDING_PICK_UP: 'Aguardando coleta',
  PENDING_DROP_OFF: 'Aguardando postagem',
  PENDING_CARRIER_SCAN: 'Aguardando leitura da transportadora',
  LABEL_CANCELLED: 'Etiqueta cancelada',
  PICKED_UP: 'Coletado',
  DROPPED_OFF: 'Postado',
  AT_ORIGIN_FC: 'No centro de origem',
  AT_DESTINATION_FC: 'No centro de destino',
  OUT_FOR_DELIVERY: 'Saiu para entrega',
  DELIVERED: 'Entregue',
  REJECTED_BY_BUYER: 'Recusado pelo destinatário',
  UNDELIVERABLE: 'Não foi possível entregar',
  RETURNING_TO_SELLER: 'Voltando para a loja',
  RETURNED_TO_SELLER: 'Devolvido à loja',
  LOST: 'Extraviado',
  DAMAGED: 'Avariado',
  CANCELLED: 'Pedido cancelado',
  SEM_PACOTE: 'Sem etiqueta ainda',
};

const POR_DETALHE = {
  PENDING_SCHEDULE: 'aguardando', PENDING_PICK_UP: 'aguardando', PENDING_DROP_OFF: 'aguardando',
  PENDING_CARRIER_SCAN: 'aguardando', LABEL_CANCELLED: 'aguardando',
  PICKED_UP: 'transito', DROPPED_OFF: 'transito', AT_ORIGIN_FC: 'transito', AT_DESTINATION_FC: 'transito',
  OUT_FOR_DELIVERY: 'saiu',
  DELIVERED: 'entregue',
  REJECTED_BY_BUYER: 'problema', UNDELIVERABLE: 'problema', RETURNING_TO_SELLER: 'problema',
  RETURNED_TO_SELLER: 'problema', LOST: 'problema', DAMAGED: 'problema',
};
const POR_STATUS = { PENDING: 'aguardando', IN_TRANSIT: 'transito', SHIPPED: 'transito', DELIVERED: 'entregue', CANCELLED: 'cancelado', UNDELIVERABLE: 'problema' };
// SHIPPED sem detalhe: pedido sem DBA (transportadora da loja); a hora é a da confirmação do envio na Amazon.
const ACABOU_DE_COLETAR = new Set(['PICKED_UP', 'DROPPED_OFF', 'SHIPPED']);
const HISTORICO_MAX = 20;
const SELLER_CENTRAL = 'https://sellercentral.amazon.com.br/orders-v3/order/';

export function situacaoDoPacote(pacote) {
  const s = pacote?.packageStatus ?? {};
  return POR_DETALHE[s.detailedStatus] ?? POR_STATUS[s.status] ?? 'aguardando';
}

const codigoDoPacote = (p) => p.packageStatus?.detailedStatus || p.packageStatus?.status || 'SEM_PACOTE';

// Situação do pedido entre os pacotes (mesma ORDEM da Intelipost: problema manda, depois o menos avançado).
export function estadoDoPedido(order) {
  if (order?.fulfillment?.fulfillmentStatus === 'CANCELLED') return { estado: 'CANCELLED', situacao: 'cancelado', pacote: null };
  const pacotes = order?.packages ?? [];
  if (!pacotes.length) return { estado: 'SEM_PACOTE', situacao: 'aguardando', pacote: null };
  let melhor = null;
  for (const p of pacotes) {
    const situacao = situacaoDoPacote(p);
    if (!melhor || ORDEM.indexOf(situacao) < ORDEM.indexOf(melhor.situacao)) melhor = { estado: codigoDoPacote(p), situacao, pacote: p };
  }
  return melhor;
}

const lerHistorico = (texto) => {
  try {
    const h = JSON.parse(texto ?? '[]');
    return Array.isArray(h) ? h : [];
  } catch {
    return [];
  }
};

// base = { pedido_id, canal, faturado }; anterior = linha amazon já gravada (ou null).
export function linhaDaAmazon(order, base, anterior, agoraIso) {
  const { estado, situacao, pacote } = estadoDoPedido(order);
  const rotulo = ROTULOS[estado] ?? estado;
  const lu = order?.lastUpdatedTime;
  const mudouEstado = estado !== anterior?.estado;
  // Quando a mudança foi vista: o lastUpdatedTime do pedido, mas nunca antes da consulta anterior (que ainda via o
  // estado antigo: a conferência individual pode achar a mudança sem que o pedido tenha sido "atualizado") nem
  // depois de agora.
  const agoraMs = Date.parse(agoraIso);
  const candidatos = [Date.parse(lu ?? ''), Date.parse(anterior?.consultado ?? '')].filter(Number.isFinite);
  const mudouMs = Math.min(candidatos.length ? Math.max(...candidatos) : agoraMs, agoraMs);
  const mudou = mudouMs === Date.parse(lu ?? '') ? lu : new Date(mudouMs).toISOString();

  let historico = lerHistorico(anterior?.historico);
  if (mudouEstado) historico = [{ em: mudou, estado, mensagem: rotulo }, ...historico].slice(0, HISTORICO_MAX);

  const coletado = situacao !== 'aguardando' && situacao !== 'cancelado';
  const coletado_em = anterior?.coletado_em ?? (coletado ? (ACABOU_DE_COLETAR.has(estado) ? mudou : agoraIso) : null);
  const entregue_em = anterior?.entregue_em ?? (situacao === 'entregue' ? (estado === 'DELIVERED' ? mudou : agoraIso) : null);
  const finalizado = anterior?.finalizado ?? (situacao === 'entregue' || situacao === 'cancelado' ? agoraIso : null);
  const previsao = order?.fulfillment?.deliverByWindow?.latestDateTime ?? null;
  const carrier = pacote?.carrier;
  const metodo = pacote ? [pacote.shippingService, pacote.trackingNumber].filter(Boolean).join(' · ') || null : null;
  // Código de rastreio: os trackingNumber distintos de todos os pacotes. Link: o pedido na Seller Central (a Amazon
  // não tem página pública de rastreio para os pacotes DBA; logado, o pedido mostra o rastreio).
  const codigos = [...new Set((order?.packages ?? []).map((p) => p?.trackingNumber).filter(Boolean))];
  const link = order?.orderId ? `${SELLER_CENTRAL}${encodeURIComponent(order.orderId)}` : null;

  return linhaCompleta({
    pedido_id: base.pedido_id,
    numero_mkt: order.orderId,
    canal: base.canal,
    nf: null,
    nf_emissao: base.faturado,
    transportadora: !carrier || carrier === 'AMZBR' ? 'Amazon' : carrier,
    metodo,
    estado,
    estado_rotulo: rotulo,
    situacao,
    ultimo_evento: rotulo,
    ultimo_evento_em: mudouEstado ? mudou : (anterior?.ultimo_evento_em ?? mudou),
    previsao,
    previsao_original: anterior?.previsao_original ?? previsao,
    entregue_em,
    link,
    codigo: codigos.length ? codigos.join(', ') : null,
    comprovante: null,
    historico: JSON.stringify(historico),
    encontrado: 1,
    consultado: agoraIso,
    finalizado,
    atualizado: agoraIso,
    coletado_em,
    fonte: 'amazon',
  });
}
