// Regras puras de prazo de despacho e situação do pedido de marketplace.
// Sem fs, sem rede. Nenhum dado pessoal do cliente é lido: `camposDoPedido` devolve só
// identificação do pedido, status e datas. O prazo nunca é presumido: sem regra e sem
// campo do marketplace, o prazo é null.

import { dentroDoExpediente } from '../public/js/expediente.js';
import { situacaoBE } from './bisturi-express-regras.mjs';

const HORA_MS = 3600 * 1000;
const DIA_MS = 24 * HORA_MS;

function paraMs(iso) {
  if (iso == null || iso === '') return NaN;
  return new Date(iso).getTime();
}

function isoOuNull(iso) {
  const t = paraMs(iso);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

function diaDeSemana(dia) {
  return new Date(`${dia}T00:00:00Z`).getUTCDay();
}

function somaDias(dia, n) {
  return new Date(Date.parse(`${dia}T00:00:00Z`) + n * DIA_MS).toISOString().slice(0, 10);
}

export function ehDiaUtil(dia, feriados) {
  const d = diaDeSemana(dia);
  return d !== 0 && d !== 6 && !feriados.has(dia);
}

export function proximoDiaUtil(dia, feriados) {
  let d = somaDias(dia, 1);
  while (!ehDiaUtil(d, feriados)) d = somaDias(d, 1);
  return d;
}

export function prazoDoPedido({ compraIso, prazoMarketplaceIso, regra, fusoHoras, feriados }) {
  const doMarketplace = isoOuNull(prazoMarketplaceIso);
  if (doMarketplace) return { prazo: doMarketplace, fonte: 'marketplace' };
  if (!regra) return { prazo: null, fonte: 'sem_regra' };

  const compra = paraMs(compraIso);
  if (Number.isNaN(compra)) return { prazo: null, fonte: 'sem_regra' };

  const local = new Date(compra + fusoHoras * HORA_MS).toISOString();
  const diaCompra = local.slice(0, 10);
  const horaCompra = local.slice(11, 16);

  let base = ehDiaUtil(diaCompra, feriados) ? diaCompra : proximoDiaUtil(diaCompra, feriados);
  if (
    ehDiaUtil(diaCompra, feriados) && regra.horaLimite
    && regra.horaLimiteEmpurra !== false && horaCompra > regra.horaLimite
  ) {
    base = proximoDiaUtil(diaCompra, feriados);
  }

  let dia = base;
  for (let i = 0; i < regra.diasUteis; i++) dia = proximoDiaUtil(dia, feriados);

  const hora = regra.horaLimite ? `${regra.horaLimite}:00` : '23:59:59';
  const localMs = Date.parse(`${dia}T${hora}Z`);
  return { prazo: new Date(localMs - fusoHoras * HORA_MS).toISOString(), fonte: 'regra' };
}

function diaLocalDe(ms, fusoHoras) {
  return new Date(ms + fusoHoras * HORA_MS).toISOString().slice(0, 10);
}

// Pedido faturado segue na lista ("aguardando coleta") até o fim do dia local do prazo, ou do faturamento se
// faturou depois do prazo; sem prazo, só no dia do faturamento. A VTEX não sabe quando o marketplace coletou.
export function faturadoVisivel(prazoIso, faturadoIso, agoraMs, fusoHoras) {
  const faturado = paraMs(faturadoIso);
  if (Number.isNaN(faturado)) return false;
  const prazo = paraMs(prazoIso);
  const ultimo = Number.isNaN(prazo) ? faturado : Math.max(prazo, faturado);
  return diaLocalDe(agoraMs, fusoHoras) <= diaLocalDe(ultimo, fusoHoras);
}

export function situacaoFaturado(prazoIso, faturadoIso) {
  const prazo = paraMs(prazoIso);
  return !Number.isNaN(prazo) && paraMs(faturadoIso) > prazo ? 'faturado_atrasado' : 'faturado';
}

// ---------- Magalu: a Bisturi leva o pacote à agência até as 14h; a transportadora da Magalu retira lá ----------
export const AVISO_AGENCIA_MIN = 60;
export const HORA_AGENCIA = '14:00';
const MIN_MS = 60_000;
const localParaMs = (dia, hhmm, fusoHoras) => Date.parse(`${dia}T${hhmm}:00Z`) - fusoHoras * HORA_MS;
const fimDoDia = (dia, fusoHoras) => Date.parse(`${dia}T23:59:59.999Z`) - fusoHoras * HORA_MS;

// Até quando a agência tem de receber o pacote: o prazo; faturado depois dele, as 14h do primeiro dia útil em que
// ainda dá para levar (o próprio dia, se útil e antes das 14h; senão o próximo dia útil). null sem prazo.
export function alvoDaAgencia(prazoIso, faturadoIso, fusoHoras, feriados = new Set()) {
  const prazo = paraMs(prazoIso);
  if (Number.isNaN(prazo)) return null;
  const fat = paraMs(faturadoIso);
  if (!(fat > prazo)) return new Date(prazo).toISOString();
  const dia = diaLocalDe(fat, fusoHoras);
  const alvoDia = ehDiaUtil(dia, feriados) && fat < localParaMs(dia, HORA_AGENCIA, fusoHoras) ? dia : proximoDiaUtil(dia, feriados);
  return new Date(localParaMs(alvoDia, HORA_AGENCIA, fusoHoras)).toISOString();
}

// Até quando a Magalu tem para retirar: chegou até as 14h de um dia útil -> fim desse dia; senão fim do próximo dia útil.
export function fimDaJanelaRetirada(naAgenciaIso, fusoHoras, feriados = new Set()) {
  const na = paraMs(naAgenciaIso);
  if (Number.isNaN(na)) return null;
  const dia = diaLocalDe(na, fusoHoras);
  const ate = ehDiaUtil(dia, feriados) && na <= localParaMs(dia, HORA_AGENCIA, fusoHoras) ? dia : proximoDiaUtil(dia, feriados);
  return new Date(fimDoDia(ate, fusoHoras)).toISOString();
}

// Dado da Magalu fresco: no máximo 2 h de expediente desde a última coleta boa (fora do expediente, vale a última
// rodada do expediente anterior). Sem expediente, 2 h corridas. Mais de 7 dias: velho.
export function magaluFresca(ultimoOkIso, agoraMs, expediente, fusoHoras) {
  const u = paraMs(ultimoOkIso);
  if (Number.isNaN(u)) return false;
  if (agoraMs - u > 7 * DIA_MS) return false;
  if (!expediente) return agoraMs - u <= 120 * MIN_MS;
  let minutos = 0;
  for (let t = u; t < agoraMs; t += 5 * MIN_MS) if (dentroDoExpediente(expediente, t, fusoHoras)) minutos += 5;
  return minutos <= 120;
}

function coletaDaMagalu(p, agoraMs, fusoHoras, fresca) {
  const alerta = (s) => ({ situacao: fresca ? s : 'magalu_sem_dado', visivel: true });
  if (p.na_agencia_em) {
    const fim = paraMs(fimDaJanelaRetirada(p.na_agencia_em, fusoHoras));
    return agoraMs <= fim ? { situacao: 'na_agencia', visivel: true } : alerta('nao_coletado');
  }
  const alvo = paraMs(alvoDaAgencia(p.prazo, p.faturado, fusoHoras));
  if (Number.isNaN(alvo)) return null;
  if (agoraMs < alvo - AVISO_AGENCIA_MIN * MIN_MS) return { situacao: 'levar_agencia', visivel: true };
  return alerta(agoraMs < alvo ? 'levar_agencia_hoje' : 'nao_entregue_agencia');
}

// Faturado cruzado com o rastreio da Intelipost (ras_situacao/coletado_em da tabela rastreio, ou nulos):
// - coletado (data de coleta, ou já em trânsito/saiu/entregue): segue a visibilidade de hoje;
// - ainda aguardando coleta na Intelipost: no prazo como hoje; depois do dia do prazo vira "nao_coletado" e fica;
// - sem rastreio útil (sem linha, pendente, fora da Intelipost, cancelado): comportamento de antes.
const RAS_COLETADO = new Set(['transito', 'saiu', 'entregue']);
const CANCELA_PEDIDO = new Set(['amazon', 'raia', 'magalu']);
// Magalu (fonte 'magalu', não cancelado): etapas da agência (coletaDaMagalu); com dado velho, alerta vira magalu_sem_dado.
export function coletaDoFaturado(p, agoraMs, fusoHoras, { magaluFresca: fresca = false } = {}) {
  const visivel = faturadoVisivel(p.prazo, p.faturado, agoraMs, fusoHoras);
  // Devolução total depois de faturar (nota de entrada na OMS): não vai sair; nunca vira alerta.
  if (p.devolucao === 'total') return { situacao: 'devolvido', visivel };
  // Pedido cancelado no marketplace (Amazon: o pedido; Raia: status 96/97/98; Magalu: todas as entregas): não vai sair.
  // Na Intelipost e na Bisturi Express "cancelado" pode ser só o envio refeito, então lá segue como antes.
  if (CANCELA_PEDIDO.has(p.fonte) && p.ras_situacao === 'cancelado') return { situacao: 'cancelado', visivel };
  // Bisturi Express (entrega própria): situação pelas noites sem baixa, antes do "coletado"; alertas ficam visíveis.
  if (p.fonte === 'bisturi_express' && p.ras_situacao !== 'cancelado') {
    const be = situacaoBE({ situacao: p.ras_situacao, estado: p.ras_estado, noites_sem_baixa: p.noites_sem_baixa, previsao: p.previsao, nf_emissao: p.nf_emissao }, agoraMs, fusoHoras);
    if (be !== 'cancelado') return { situacao: `be_${be}`, visivel: be === 'sem_baixa' || be === 'atrasado' ? true : visivel };
  }
  if (p.coletado_em || RAS_COLETADO.has(p.ras_situacao)) return { situacao: 'coletado', visivel };
  if (p.fonte === 'magalu' && p.ras_situacao !== 'cancelado') {
    const m = coletaDaMagalu(p, agoraMs, fusoHoras, fresca);
    if (m) return m;
  }
  if (p.ras_situacao === 'aguardando' && !visivel) return { situacao: 'nao_coletado', visivel: true };
  return { situacao: situacaoFaturado(p.prazo, p.faturado), visivel };
}

// Pedido que o canal ainda não liberou para despachar (VTEX "Aguardando autorização para despachar"; Panvel sem
// pagamento confirmado, 21/12): a loja não pode faturar, então não tem prazo nem alerta até a liberação.
export const AGUARDA_LIBERACAO = new Set(['waiting-ffmt-authorization']);
// Liberação tardia: autorização mais de 1 h depois da criação (normal é 0-8 min) passa a ser o início do prazo.
export const LIBERACAO_TARDIA_MS = HORA_MS;
export function inicioDoPrazo(compraIso, autorizadoIso) {
  const a = paraMs(autorizadoIso);
  const c = paraMs(compraIso);
  return !Number.isNaN(a) && !Number.isNaN(c) && a - c > LIBERACAO_TARDIA_MS ? autorizadoIso : compraIso;
}
export function situacaoDoAberto(p, agoraMs, fusoHoras) {
  return AGUARDA_LIBERACAO.has(p?.status) ? 'aguardando_liberacao' : situacao(p?.prazo, agoraMs, fusoHoras);
}

export function situacao(prazoIso, agoraMs, fusoHoras) {
  const prazo = paraMs(prazoIso);
  if (Number.isNaN(prazo)) return 'sem_regra';
  if (prazo < agoraMs) return 'atrasado';
  const diaPrazo = diaLocalDe(prazo, fusoHoras);
  const hoje = diaLocalDe(agoraMs, fusoHoras);
  if (diaPrazo === hoje) return 'hoje';
  if (diaPrazo === somaDias(hoje, 1)) return 'amanha';
  return 'no_prazo';
}

// Etiqueta da Amazon (DBA): a Amazon só libera a etiqueta às 16h (horário local) do dia ANTERIOR à data de envio,
// contado em dia corrido (envio na segunda -> domingo às 16h). Informado pelo Assistente do vendedor em 16/11/2026;
// desde 16/11/2026 também não dá mais para adiantar a coleta para uma segunda-feira.
export const ETIQUETA_HORA = '16:00';

export function liberacaoEtiqueta(prazoIso, fusoHoras, hora = ETIQUETA_HORA) {
  const prazo = paraMs(prazoIso);
  if (Number.isNaN(prazo)) return null;
  const vespera = somaDias(diaLocalDe(prazo, fusoHoras), -1);
  return new Date(Date.parse(`${vespera}T${hora}:00Z`) - fusoHoras * HORA_MS).toISOString();
}

// Só pedidos da Amazon (código MZN) com prazo: { libera, liberada } ou null.
export function etiquetaDoPedido(pedido, agoraMs, fusoHoras) {
  // Só pedido DBA (etiqueta da Amazon); o sem sufixo vai pela transportadora da loja.
  if (!/^MZN-.+_DBA$/.test(String(pedido?.pedido_id ?? ''))) return null;
  const libera = liberacaoEtiqueta(pedido.prazo, fusoHoras);
  return libera ? { libera, liberada: agoraMs >= Date.parse(libera) } : null;
}

export function chegouAtrasado(compraMarketplaceIso, criadoIso, horas) {
  const compra = paraMs(compraMarketplaceIso);
  const criado = paraMs(criadoIso);
  if (Number.isNaN(compra) || Number.isNaN(criado)) return false;
  return criado - compra > horas * HORA_MS;
}

function campoCustomApps(pedido, nome) {
  for (const app of pedido?.customData?.customApps ?? []) {
    const v = app?.fields?.[nome];
    if (v != null && v !== '') return v;
  }
  return null;
}

export function camposDoPedido(pedido) {
  return {
    id: pedido?.orderId,
    afiliado: pedido?.affiliateId ?? '',
    criado: isoOuNull(pedido?.creationDate),
    compraMarketplace: isoOuNull(campoCustomApps(pedido, 'marketplaceCreationDate')),
    prazoMarketplace: isoOuNull(campoCustomApps(pedido, 'marketplaceLatestShipDate')),
    status: pedido?.status,
    autorizado: isoOuNull(pedido?.authorizedDate),
    faturado: isoOuNull(pedido?.invoicedDate),
  };
}

// Nota de saída, transportadora e rastreio do pedido faturado (OMS). Notas de entrada (devolução, type "Input") ficam de fora;
// várias notas de saída viram "n1, n2". Sem courier no pacote, usa a transportadora da logística.
export function notaETransportadora(pedido) {
  const saida = (pedido?.packageAttachment?.packages ?? []).filter((k) => k?.type !== 'Input');
  const nfs = [...new Set(saida.map((k) => String(k?.invoiceNumber ?? '').trim()).filter(Boolean))];
  const courier = saida.map((k) => String(k?.courier ?? '').trim()).find(Boolean);
  const logistica = (pedido?.shippingData?.logisticsInfo ?? []).map((l) => String(l?.deliveryCompany ?? '').trim()).find(Boolean);
  // Rastreio (código e link do pacote de saída): nasce com a etiqueta/NF, antes da saída; não indica que saiu.
  const codigos = [...new Set(saida.map((k) => String(k?.trackingNumber ?? '').trim()).filter((c) => c && c !== '-'))];
  const link = saida.map((k) => String(k?.trackingUrl ?? '').trim()).find((u) => /^https?:\/\//i.test(u)) ?? null;
  return {
    nf: nfs.length ? nfs.join(', ') : null, transportadora: courier || logistica || null,
    rastreio_codigo: codigos.length ? codigos.join(', ') : null, rastreio_link: link,
  };
}
