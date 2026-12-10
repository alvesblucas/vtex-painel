// Regras puras do rastreio da Raia (Portal RD / Conecta Lá), sem rede. A linha gravada tem a forma da tabela
// rastreio (fonte 'raia') e nenhum dado pessoal: customer, billing_address e shipping_address nunca são lidos.
// Datas da RD vêm sem fuso, em horário de Brasília. Situação e coleta vêm dos EVENTOS da Total: o status 5
// ("Em Transporte") já aparece quando a etiqueta é criada, e shipped_date não é usado.
import { semRecebedor, linhaCompleta } from './rastreio-regras.mjs';

export const CANCELADO_STATUS = new Set([96, 97, 98]); // Cancelado Pré, Cancelado, Cancelar na Transportadora
export const ENTREGUE_STATUS = 6;
const ETIQUETA = /^(CRIADO NA TRANSPORTADORA|DESPACHADO)$/i;
const COLETA = /^COLETA REALIZADA$/i;
const ENTREGUE = /^ENTREG(UE|A REALIZADA)/i;
const PROBLEMA = /PROBLEMA|AUSENTE|RECUS|EXTRAV|AVARIA|DEVOLU|N[AÃ]O ENTREGUE/i;
const SAIU = /SAIU PARA ENTREGA/i;

const LOCAL = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/;
export function localParaIso(texto, fusoHoras) {
  const m = LOCAL.exec(String(texto ?? '').trim());
  if (!m) return null;
  const [, a, me, d, h = '0', mi = '0', s = '0'] = m;
  const ms = Date.UTC(+a, +me - 1, +d, +h, +mi, +s) - fusoHoras * 3_600_000;
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

// Previsão só com data vale até o fim do dia local (entregar no próprio dia não é atraso).
export function previsaoParaIso(texto, fusoHoras) {
  const t = String(texto ?? '').trim();
  return localParaIso(/^\d{4}-\d{2}-\d{2}$/.test(t) ? `${t} 23:59:59` : t, fusoHoras);
}

// Do mais novo para o mais velho; repetidos (mesma data e rótulo) uma vez só.
export function eventosDe(order, fusoHoras) {
  const vistos = new Set();
  const saida = [];
  for (const s of order?.shipping?.status ?? []) {
    const em = localParaIso(s?.date, fusoHoras);
    const rotulo = String(s?.label ?? '').trim();
    const chave = `${em}|${rotulo}`;
    if (!rotulo || vistos.has(chave)) continue;
    vistos.add(chave);
    saida.push({ em, estado: semRecebedor(rotulo), mensagem: semRecebedor(rotulo), codigo: Number(s?.code) });
  }
  // Empate de horário: o código do evento (sequencial na RD) desempata; a ordem da API não é confiável.
  return saida
    .sort((a, b) => Date.parse(b.em ?? 0) - Date.parse(a.em ?? 0) || (Number.isFinite(b.codigo) && Number.isFinite(a.codigo) ? b.codigo - a.codigo : 0))
    .map(({ codigo, ...e }) => e);
}

// COLETA REALIZADA; senão o 1º evento que não seja da etiqueta. Sem isso, null.
export function coletadoDaRaia(eventos) {
  const comData = eventos.filter((e) => e.em);
  const coleta = comData.filter((e) => COLETA.test(e.estado)).map((e) => e.em).sort()[0];
  if (coleta) return coleta;
  return comData.filter((e) => !ETIQUETA.test(e.estado)).map((e) => e.em).sort()[0] ?? null;
}

export function situacaoDaRaia(order, eventos, coletadoEm) {
  const status = Number(order?.status?.code);
  const ultimo = eventos[0]?.estado ?? '';
  if (CANCELADO_STATUS.has(status)) return 'cancelado';
  if (status === ENTREGUE_STATUS || eventos.some((e) => ENTREGUE.test(e.estado))) return 'entregue';
  if (PROBLEMA.test(ultimo)) return 'problema';
  if (SAIU.test(ultimo)) return 'saiu';
  if (coletadoEm) return 'transito';
  return 'aguardando';
}

const soHttps = (url) => (/^https:\/\//i.test(String(url ?? '')) ? url : null);

// base: { pedido_id, canal, faturado, numero_mkt (prefixo da config + número RD) } do despacho; anterior: { previsao_original, link, finalizado } já gravados (ou null);
// link: o tracking_url buscado nesta rodada (ou null).
export function linhaDaRaia(order, base, anterior, agoraIso, fusoHoras, link = null) {
  const eventos = eventosDe(order, fusoHoras);
  const coletado = coletadoDaRaia(eventos);
  const situacao = situacaoDaRaia(order, eventos, coletado);
  const sh = order.shipping ?? {};
  const previsao = previsaoParaIso(sh.estimated_delivery, fusoHoras);
  const entregueEvento = eventos.find((e) => ENTREGUE.test(e.estado))?.em ?? null;
  const fim = situacao === 'entregue' || situacao === 'cancelado';
  return linhaCompleta({
    pedido_id: base.pedido_id,
    numero_mkt: base.numero_mkt ?? `RDM-${order.marketplace_number}`,
    canal: base.canal ?? null,
    nf: null,
    nf_emissao: base.faturado ?? null,
    transportadora: sh.real_shipping_carrier || sh.shipping_carrier || null,
    metodo: null,
    estado: order.status?.code == null ? null : String(order.status.code),
    estado_rotulo: order.status?.label ?? null,
    situacao,
    ultimo_evento: eventos[0]?.mensagem || null,
    ultimo_evento_em: eventos[0]?.em ?? null,
    previsao,
    previsao_original: anterior?.previsao_original ?? previsao,
    coletado_em: coletado,
    entregue_em: situacao === 'entregue' ? (localParaIso(sh.delivered_date, fusoHoras) ?? entregueEvento) : null,
    link: soHttps(link) ?? soHttps(anterior?.link),
    comprovante: null,
    historico: JSON.stringify(eventos),
    encontrado: 1,
    consultado: agoraIso,
    finalizado: fim ? (anterior?.finalizado ?? agoraIso) : null,
    atualizado: agoraIso,
    fonte: 'raia',
  });
}
