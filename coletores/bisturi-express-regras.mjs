// Regras puras da Bisturi Express (entrega própria) a partir do pedido da OMS. A baixa de entregue é lançada no Winthor
// (fechamento do carregamento) e chega à VTEX num lote por volta das 20h; deliveredDate é a previsão copiada, por isso
// a hora vale pelo createDate do lote. O "atrasado" conta só noites em que o lote rodou (noites_sem_baixa, gravado
// pelo coletor). Do pedido só se leem os campos de entrega e da NF: nada de cliente, endereço ou documento.
import { linhaCompleta } from './rastreio-regras.mjs';
import { emissaoNF } from './travados-regras.mjs';

const HORA_MS = 3_600_000;
const DIA_MS = 24 * HORA_MS;
export const HORA_RELEITURA = '20:30';
export const JANELA_ALERTA_DIAS = 15;
export const ROTULOS_BE = {
  em_entrega: 'Em entrega', aguardando_saida: 'Aguardando saída', saiu: 'Saiu para entrega', sem_baixa: 'Sem baixa',
  atrasado: 'Atrasado', entregue: 'Entregue', cancelado: 'Cancelado',
};
export const EVENTO_BAIXA = 'Baixa no Winthor';

const BE = /bisturi express/i;
const valido = (x) => Number.isFinite(Date.parse(x ?? ''));
const isoOuNull = (x) => (valido(x) ? new Date(Date.parse(x)).toISOString() : null);
const diaLocal = (ms, fuso) => new Date(ms + fuso * HORA_MS).toISOString().slice(0, 10);
const somaDias = (dia, n) => new Date(Date.parse(`${dia}T00:00:00Z`) + n * DIA_MS).toISOString().slice(0, 10);

const entregas = (p) => (p?.shippingData?.logisticsInfo ?? []).filter((l) => l?.selectedDeliveryChannel === 'delivery');
const pacotes = (p) => (p?.packageAttachment?.packages ?? []).filter((k) => k?.type !== 'Input');

export function ehBisturiExpress(pedido) {
  const lista = entregas(pedido);
  return lista.length > 0 && lista.every((l) => BE.test(String(l.selectedSla ?? '')));
}

// Baixa = todo pacote com courierStatus finalizado (ou deliveredDate); vale a hora do lote (data[0].createDate).
export function baixaDoPedido(pedido) {
  const lista = pacotes(pedido);
  if (!lista.length) return null;
  const datas = lista.map((k) => {
    const cs = k.courierStatus;
    if (!cs || !(cs.finished === true || cs.deliveredDate)) return null;
    const d = cs.data?.[0]?.createDate ?? cs.deliveredDate ?? null;
    return valido(d) ? d : null;
  });
  if (datas.some((d) => !d)) return null;
  return datas.reduce((a, b) => (Date.parse(b) > Date.parse(a) ? b : a));
}

export function nomeTransportadora(courier) {
  const t = String(courier ?? '').trim();
  return t ? t.replace(BE, 'Bisturi Express') : 'Bisturi Express';
}

export function noiteDaReleitura(agoraMs, fuso) {
  const hoje = diaLocal(agoraMs, fuso);
  const [h, m] = HORA_RELEITURA.split(':').map(Number);
  const corte = Date.parse(`${hoje}T00:00:00Z`) - fuso * HORA_MS + (h * 60 + m) * 60_000;
  return agoraMs >= corte ? hoje : somaDias(hoje, -1);
}

export function diaDeReferencia({ previsao, nf_emissao }, fuso) {
  const dias = [previsao, nf_emissao].filter(valido).map((x) => diaLocal(Date.parse(x), fuso));
  return dias.length ? dias.sort().at(-1) : null;
}

export const houveLote = (baixasIso, dia, fuso) => (baixasIso ?? []).some((b) => valido(b) && diaLocal(Date.parse(b), fuso) === dia);

export function avancarNoites(linha, dia, lote, fuso) {
  const atual = Number(linha.noites_sem_baixa ?? 0) || 0;
  const ref = diaDeReferencia(linha, fuso);
  return lote && ref && ref <= dia ? atual + 1 : atual;
}

export function situacaoBE(linha, agoraMs, fuso) {
  if (linha.situacao === 'entregue') return 'entregue';
  if (linha.situacao === 'cancelado') return 'cancelado';
  const ref = diaDeReferencia(linha, fuso);
  const naJanela = ref && ref >= somaDias(diaLocal(agoraMs, fuso), -(JANELA_ALERTA_DIAS - 1));
  const noites = Number(linha.noites_sem_baixa ?? 0) || 0;
  if (naJanela && noites >= 2) return 'atrasado';
  if (naJanela && noites === 1) return 'sem_baixa';
  if (linha.situacao === 'saiu') return 'saiu';
  if (linha.estado === 'aguardando_saida') return 'aguardando_saida';
  return 'em_entrega';
}

export const baixaDoUltimoLote = (entregueIso, agoraMs, fuso) => valido(entregueIso)
  && diaLocal(Date.parse(entregueIso), fuso) === noiteDaReleitura(agoraMs, fuso);

const linkBE = (url) => {
  const u = String(url ?? '').replace(/^http:\/\//i, 'https://');
  return /^https:\/\/rastreamento\.bisturi\.com\.br\//i.test(u) ? u : null;
};

export function linhaBE(pedido, base, anterior, agoraIso) {
  const lista = entregas(pedido);
  const previsoes = lista.map((l) => l.shippingEstimateDate).filter(valido).sort((a, b) => Date.parse(a) - Date.parse(b));
  const previsao = isoOuNull(previsoes.at(-1));
  const pac = pacotes(pedido);
  const nf = emissaoNF(pedido);
  const baixa = baixaDoPedido(pedido);
  const cancelado = pedido.status === 'canceled';
  const estado = cancelado ? 'cancelado' : baixa ? 'entregue' : 'em_entrega';
  const situacao = cancelado ? 'cancelado' : baixa ? 'entregue' : 'transito';
  const historico = baixa ? [{ em: baixa, estado: 'entregue', mensagem: EVENTO_BAIXA }] : [];
  const linha = linhaCompleta({
    pedido_id: pedido.orderId,
    numero_mkt: pedido.marketplaceOrderId || null,
    canal: base.canal ?? null,
    nf: pac.map((k) => k.invoiceNumber).find(Boolean) ?? null,
    nf_emissao: Number.isFinite(nf) ? new Date(nf).toISOString() : null,
    transportadora: nomeTransportadora(pac.map((k) => k.courier).find(Boolean)),
    metodo: [...new Set(lista.map((l) => l.selectedSla).filter(Boolean))].join(' + ') || null,
    estado,
    estado_rotulo: ROTULOS_BE[estado],
    situacao,
    ultimo_evento: baixa ? EVENTO_BAIXA : null,
    ultimo_evento_em: baixa ?? null,
    previsao,
    previsao_original: anterior?.previsao_original ?? previsao,
    entregue_em: baixa ?? null,
    link: linkBE(pac.map((k) => k.trackingUrl).find(Boolean)),
    historico: JSON.stringify(historico),
    encontrado: 1,
    consultado: agoraIso,
    finalizado: anterior?.finalizado ?? (cancelado || baixa ? agoraIso : null),
    atualizado: agoraIso,
    coletado_em: null,
    fonte: 'bisturi_express',
  });
  return {
    ...linha, noites_sem_baixa: Number(anterior?.noites_sem_baixa ?? 0) || 0, na_agencia_em: null,
    api_consultado: anterior?.api_consultado ?? null,
  };
}
