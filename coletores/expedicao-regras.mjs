// Tela da Expedição: cada pedido de marketplace que ainda depende do estoque (a faturar -> aguardando coleta ->
// despachado hoje). Só traduz o que o painel já calcula em despacho-regras.mjs (prazo, coleta, etiqueta, Magalu,
// Bisturi Express); nenhuma regra nova de prazo ou coleta. Diferente da aba Marketplaces, o faturado que ainda não
// saiu NÃO some depois do dia do prazo.
import { situacao, coletaDoFaturado, etiquetaDoPedido, AGUARDA_LIBERACAO } from './despacho-regras.mjs';

export const ETAPAS = ['a_faturar', 'aguardando', 'despachado'];

const HORA_MS = 3_600_000;
const diaLocal = (ms, fuso) => new Date(ms + fuso * HORA_MS).toISOString().slice(0, 10);
const ms = (iso) => (iso ? Date.parse(iso) : NaN);

// Situações que são alerta mesmo dentro do prazo.
const ALERTAS = new Set(['nao_coletado', 'nao_entregue_agencia', 'magalu_sem_dado']);
const MAGALU = new Set(['levar_agencia', 'levar_agencia_hoje', 'nao_entregue_agencia', 'magalu_sem_dado']);
// Etiqueta gerada pelo estoque, pelo estado que o rastreio de cada canal já grava: 'sem' (ainda não gerou),
// 'emitida' ou 'cancelada'. Raia, na sequência do Portal RD: 50 Aguardando Etiqueta = sem; 4/53 Aguardando Coleta /
// Envio e 5 Em Transporte (sem coleta nos eventos) = etiqueta pronta. Magalu: evento "Etiqueta emitida".
const ETIQUETA_POR_CANAL = {
  raia: { 50: 'sem', 4: 'emitida', 53: 'emitida', 5: 'emitida' },
  magalu: { faturado: 'sem', etiqueta: 'emitida' },
  // Amazon DBA: o pacote nasce com o pedido, então não prova etiqueta; com pacote vale a regra da véspera às 16h.
  amazon: { SEM_PACOTE: 'sem', LABEL_CANCELLED: 'cancelada' },
};
const DBA = /^MZN-.+_DBA$/;

// Etiqueta do faturado que espera coleta. "Sem etiqueta" só vira problema 1 h depois da nota (o canal leva uns
// minutos); antes disso, e sem estado conhecido, a Amazon DBA mostra a liberação calculada e os outros nada.
export function etiquetaDoFaturado(p, agoraMs, fuso) {
  const dba = DBA.test(String(p.pedido_id ?? ''));
  const canal = dba ? 'amazon' : p.fonte === 'amazon' ? null : p.fonte; // Amazon sem _DBA: transportadora da loja
  const estado = ETIQUETA_POR_CANAL[canal]?.[p.ras_estado ?? ''];
  const cedo = !(ms(p.faturado) <= agoraMs - HORA_MS);
  if (estado === 'emitida') return { emitida: true };
  if (estado === 'cancelada') return { problema: 'cancelada' };
  if (estado === 'sem' && !cedo) return { problema: 'sem etiqueta' };
  return dba ? etiquetaDoPedido(p, agoraMs, fuso) : null;
}

function tomDoPrazo(prazo, agoraMs, fuso) {
  const s = situacao(prazo, agoraMs, fuso);
  if (s === 'atrasado' || s === 'sem_regra') return 'vermelho';
  return s === 'hoje' ? 'amarelo' : 'neutro';
}

// Rastreio da coluna: código do pacote da VTEX (gravado pelo despacho) ou, sem ele, o do canal (Amazon); link da
// VTEX ou, sem ele, o do rastreio do canal (Intelipost, Raia, Seller Central). Só http(s) vira link; sem código nem
// link, null.
const linkValido = (u) => (typeof u === 'string' && /^https?:\/\//i.test(u.trim()) ? u.trim() : null);
const textoValido = (t) => (typeof t === 'string' && t.trim() ? t.trim() : null);
// Quando quem entrega é o canal (Amazon DBA, Raia), pacote da VTEX com a NF no lugar do código é da transportadora da
// loja (cadastro trocado): código e link dele não valem.
export function rastreioDoFaturado(p) {
  const doCanal = DBA.test(String(p.pedido_id ?? '')) || p.fonte === 'raia';
  const codigoVtex = textoValido(p.rastreio_codigo);
  const trocado = doCanal && codigoVtex !== null && codigoVtex === textoValido(p.nf);
  const codigo = (trocado ? null : codigoVtex) ?? textoValido(p.ras_codigo);
  const link = (trocado ? null : linkValido(p.rastreio_link)) ?? linkValido(p.ras_link);
  return codigo || link ? { codigo, link } : null;
}

// Transportadora "vtex:fob_<doca>" é o nome interno da doca na VTEX, não quem leva: vale a do rastreio do canal.
const nomeDaDoca = (t) => /^vtex:/i.test(String(t ?? '').trim());
function transportadoraDoPedido(p) {
  if (!nomeDaDoca(p.transportadora)) return p.transportadora ?? null;
  return textoValido(p.ras_transportadora) ?? (DBA.test(String(p.pedido_id ?? '')) ? 'Amazon' : null);
}

const base = (p) => ({
  pedido_id: p.pedido_id, marketplace: p.marketplace, nf: p.nf ?? null, transportadora: transportadoraDoPedido(p),
  prazo: p.prazo ?? null, magalu14h: false, devolucao: p.devolucao === 'parcial' ? 'parcial' : null,
  rastreio: rastreioDoFaturado(p),
});

export function linhaDoAberto(p, agoraMs, fuso) {
  // Canal ainda não liberou: cinza, sem prazo, sem alerta e fora das contagens (o estoque só fica sabendo).
  if (AGUARDA_LIBERACAO.has(p.status)) {
    return {
      ...base(p), nf: null, transportadora: null, rastreio: null, prazo: null, etapa: 'a_faturar', liberacao: true,
      status: 'Aguardando liberação', tom: 'neutro', alerta: false, desde: { tipo: 'entrou', em: p.compra }, etiqueta: null,
    };
  }
  const tom = tomDoPrazo(p.prazo, agoraMs, fuso);
  return {
    ...base(p), nf: null, transportadora: null, rastreio: null, etapa: 'a_faturar', status: 'A faturar', tom,
    alerta: tom === 'vermelho' || Boolean(p.chegou_atrasado),
    desde: { tipo: 'entrou', em: p.compra }, etiqueta: etiquetaDoPedido(p, agoraMs, fuso),
  };
}

export function linhaDoFaturado(p, agoraMs, fuso, opcoes = {}) {
  if (p.devolucao === 'total') return null;
  // Saída com data (coleta, Bisturi Express saiu, Magalu na agência): só a de hoje fica, como "Despachado".
  const saida = p.coletado_em || (p.fonte === 'magalu' ? p.na_agencia_em : null);
  if (saida) {
    if (diaLocal(ms(saida), fuso) !== diaLocal(agoraMs, fuso)) return null;
    return {
      ...base(p), etapa: 'despachado', status: 'Despachado', tom: 'neutro', alerta: false,
      desde: { tipo: 'saiu', em: saida }, etiqueta: null,
    };
  }
  let sit = coletaDoFaturado(p, agoraMs, fuso, opcoes).situacao; // ignora `visivel` de propósito
  // Cancelado na Amazon: fica visível para o estoque não enviar, mas fora das contagens e dos alertas.
  if (sit === 'cancelado') {
    return { ...base(p), etapa: 'cancelado', status: 'Cancelado', tom: 'neutro', alerta: false, etiqueta: null, desde: { tipo: 'faturado', em: p.faturado } };
  }
  // Bisturi Express ainda no estoque (sem DESPACHADO): as noites sem baixa contam também para quem não saiu; aqui
  // ele segue "Aguardando saída", com alerta quando já passou uma noite.
  let beParado = false;
  if (p.fonte === 'bisturi_express' && p.ras_estado === 'aguardando_saida' && (sit === 'be_sem_baixa' || sit === 'be_atrasado')) {
    beParado = true;
    sit = 'be_aguardando_saida';
  }
  // Já saiu sem data conhecida, já está na rua (Bisturi Express) ou não vai sair: fora desta tela.
  if (sit === 'coletado' || sit === 'devolvido' || sit === 'na_agencia') return null;
  if (sit.startsWith('be_') && sit !== 'be_aguardando_saida') return null;

  let status = 'Aguardando coleta';
  if (!p.prazo) status = 'Sem despacho';
  else if (MAGALU.has(sit)) status = 'Levar à agência';
  else if (sit === 'be_aguardando_saida') status = 'Aguardando saída';
  else if (p.ras_estado === 'PENDING_DROP_OFF') status = 'Levar à postagem';

  let tom = tomDoPrazo(p.prazo, agoraMs, fuso);
  if (sit === 'nao_entregue_agencia') tom = 'vermelho';
  else if (sit === 'levar_agencia_hoje' && tom === 'neutro') tom = 'amarelo';

  const etiqueta = etiquetaDoFaturado(p, agoraMs, fuso);
  const problema = etiqueta?.problema;
  const magalu14h = MAGALU.has(sit) && Boolean(p.prazo) && diaLocal(ms(p.prazo), fuso) === diaLocal(agoraMs, fuso);
  return {
    ...base(p), etapa: 'aguardando', status, tom, magalu14h, etiqueta,
    alerta: tom === 'vermelho' || beParado || Boolean(problema) || ALERTAS.has(sit) || Boolean(p.chegou_atrasado),
    desde: { tipo: 'faturado', em: p.faturado },
  };
}

const PESO_TOM = { vermelho: 0, amarelo: 1, neutro: 2 };
const PESO_ETAPA = { cancelado: 3, despachado: 4 };

// Vermelhos, amarelos, demais (cada grupo por prazo, sem prazo primeiro); aguardando liberação; cancelados; despachados por último, mais
// recente antes.
export function ordenar(linhas) {
  const peso = (l) => (l.liberacao ? 2.5 : PESO_ETAPA[l.etapa] ?? PESO_TOM[l.tom]);
  const prazo = (l) => (l.prazo ? ms(l.prazo) : -Infinity);
  return [...linhas].sort((a, b) => peso(a) - peso(b)
    || (peso(a) === 4 ? ms(b.desde.em) - ms(a.desde.em) : prazo(a) - prazo(b))
    || String(a.pedido_id).localeCompare(String(b.pedido_id)));
}

export function contarEtapas(linhas) {
  const c = { pendentes: 0, a_faturar: 0, aguardando: 0, despachado: 0, alertas: 0 };
  for (const l of linhas) {
    if (l.etapa === 'cancelado' || l.liberacao) continue;
    c[l.etapa]++;
    if (l.etapa !== 'despachado') c.pendentes++;
    if (l.alerta) c.alertas++;
  }
  return c;
}
