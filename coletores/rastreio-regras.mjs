// Regras puras do rastreio da Intelipost (sem rede): situação do pedido, o que se grava (nenhum dado pessoal:
// nada de end_customer nem nome/documento do comprovante), atraso e quem consultar em cada rodada.

const HORA_MS = 3_600_000;
const DIA_MS = 24 * HORA_MS;

export const SITUACOES = {
  aguardando: 'Aguardando coleta',
  transito: 'Em trânsito',
  saiu: 'Saiu para entrega',
  problema: 'Problema na entrega',
  entregue: 'Entregue',
  cancelado: 'Cancelado',
  fora: 'Não está na Intelipost',
  pendente: 'Ainda não consultado',
};

const MAPA = {
  NEW: 'aguardando', CREATED_AT_LOGISTIC_PROVIDER: 'aguardando', LABEL_CREATED: 'aguardando',
  READY_FOR_SHIPPING: 'aguardando', WAITING_FOR_DROP_OFF: 'aguardando',
  SHIPPED: 'transito', IN_TRANSIT: 'transito',
  TO_BE_DELIVERED: 'saiu',
  CLARIFY_DELIVERY_FAIL: 'problema', DELIVERY_FAILED: 'problema', CLARIFY_ADDRESS: 'problema', CLARIFY_LABEL_FAIL: 'problema',
  DELIVERED: 'entregue',
  CANCELLED: 'cancelado',
};

// Do menos para o mais avançado; cancelado por último (só manda se todos os volumes estiverem cancelados).
export const ORDEM = ['aguardando', 'transito', 'saiu', 'problema', 'entregue', 'cancelado'];

export const situacaoDe = (estado) => MAPA[estado] ?? 'transito';

// A consulta por NF devolve lista; por pedido, um objeto.
export function envioDoPedido(content, orderId) {
  if (!content) return null;
  if (!Array.isArray(content)) return content;
  if (!content.length) return null;
  return content.find((e) => e?.order_number === orderId) ?? content[0];
}

const mensagemDe = (h) => h.provider_message || h.shipment_volume_micro_state?.description
  || h.shipment_order_volume_state_localized || h.shipment_order_volume_state || '';

export function linhaDoEnvio(envio, base, agoraIso) {
  const volumes = envio.shipment_order_volume_array?.length ? envio.shipment_order_volume_array : [{ shipment_order_volume_state: envio.shipment_order_volume_state }];
  const rank = (v) => ORDEM.indexOf(situacaoDe(v.shipment_order_volume_state));
  const volume = volumes.reduce((a, b) => (rank(b) < rank(a) ? b : a));
  const situacao = situacaoDe(volume.shipment_order_volume_state);
  const eventos = volumes
    .flatMap((v) => v.shipment_order_volume_state_history_array ?? [])
    .map((h) => ({ em: h.event_date_iso ?? h.created_iso ?? null, estado: h.shipment_order_volume_state_localized || h.shipment_order_volume_state || '', mensagem: mensagemDe(h), anexos: h.attachments ?? [] }))
    .sort((a, b) => Date.parse(b.em ?? 0) - Date.parse(a.em ?? 0));
  const pod = eventos.flatMap((e) => e.anexos).find((a) => a?.type === 'POD' && a.url);
  const finalizado = situacao === 'entregue' || situacao === 'cancelado' ? agoraIso : null;
  return {
    pedido_id: base.pedido_id,
    numero_mkt: base.numero_mkt ?? null,
    canal: base.canal ?? null,
    nf: base.nf ?? null,
    nf_emissao: base.nf_emissao ?? null,
    transportadora: envio.logistic_provider_name ?? null,
    metodo: envio.delivery_method_name ?? null,
    estado: volume.shipment_order_volume_state ?? null,
    estado_rotulo: volume.shipment_order_volume_state_localized ?? SITUACOES[situacao],
    situacao,
    ultimo_evento: eventos[0]?.mensagem || null,
    ultimo_evento_em: eventos[0]?.em ?? null,
    previsao: envio.estimated_delivery_date_iso ?? null,
    previsao_original: volume.original_estimated_delivery_date_iso ?? null,
    entregue_em: situacao === 'entregue' ? (volume.delivered_date_iso ?? envio.delivered_date_iso ?? null) : null,
    link: envio.tracking_url ?? null,
    comprovante: pod?.url ?? null,
    historico: JSON.stringify(eventos.map(({ em, estado, mensagem }) => ({ em, estado, mensagem }))),
    encontrado: 1,
    consultado: agoraIso,
    finalizado,
    atualizado: agoraIso,
  };
}

// Não entregue com a previsão (atual, senão a original) já passada. Entregue/cancelado nunca contam.
export function atrasado(linha, agoraMs) {
  if (linha.situacao === 'entregue' || linha.situacao === 'cancelado' || linha.situacao === 'fora') return false;
  const prev = Date.parse(linha.previsao ?? linha.previsao_original ?? '');
  return Number.isFinite(prev) && prev < agoraMs;
}

export function entregueComAtraso(linha) {
  if (linha.situacao !== 'entregue') return false;
  const prev = Date.parse(linha.previsao_original ?? '');
  const ent = Date.parse(linha.entregue_em ?? '');
  return Number.isFinite(prev) && Number.isFinite(ent) && ent > prev;
}

// Colunas da tabela rastreio, na ordem do upsert (todas as linhas de um upsert têm de ter as mesmas colunas).
export const COLUNAS = ['pedido_id', 'numero_mkt', 'canal', 'nf', 'nf_emissao', 'transportadora', 'metodo', 'estado',
  'estado_rotulo', 'situacao', 'ultimo_evento', 'ultimo_evento_em', 'previsao', 'previsao_original', 'entregue_em', 'link',
  'comprovante', 'historico', 'encontrado', 'consultado', 'finalizado', 'atualizado'];
export const linhaCompleta = (parcial) => Object.fromEntries(COLUNAS.map((c) => [c, parcial[c] ?? null]));

export const LIMITE_DIAS = 45;
export const FORA_DIAS = 2;
export const FORA_INTERVALO_H = 2;

// Ordem de consulta: novos (nunca consultados), depois os não finalizados consultados há mais tempo.
export function escolherConsultas(linhas, novos, agoraMs, teto) {
  const idade = (iso) => agoraMs - Date.parse(iso ?? 0);
  const pendentes = linhas
    .filter((l) => !l.finalizado && idade(l.nf_emissao) <= LIMITE_DIAS * DIA_MS)
    .filter((l) => l.encontrado || (idade(l.nf_emissao) <= FORA_DIAS * DIA_MS && idade(l.consultado) >= FORA_INTERVALO_H * HORA_MS))
    .sort((a, b) => Date.parse(a.consultado ?? 0) - Date.parse(b.consultado ?? 0))
    .map((l) => l.pedido_id);
  return [...new Set([...novos, ...pendentes])].slice(0, teto);
}
