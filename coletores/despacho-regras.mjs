// Regras puras de prazo de despacho e situação do pedido de marketplace.
// Sem fs, sem rede. Nenhum dado pessoal do cliente é lido: `camposDoPedido` devolve só
// identificação do pedido, status e datas. O prazo nunca é presumido: sem regra e sem
// campo do marketplace, o prazo é null.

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
    faturado: isoOuNull(pedido?.invoicedDate),
  };
}
