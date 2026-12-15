// Tela da Expedição: cada pedido de marketplace que ainda depende do estoque (a faturar -> aguardando coleta ->
// despachado hoje). Só traduz o que o painel já calcula em despacho-regras.mjs (prazo, coleta, etiqueta, Magalu,
// Bisturi Express); nenhuma regra nova de prazo ou coleta. Diferente da aba Marketplaces, o faturado que ainda não
// saiu NÃO some depois do dia do prazo.
import { situacao, coletaDoFaturado, etiquetaDoPedido } from './despacho-regras.mjs';

export const ETAPAS = ['a_faturar', 'aguardando', 'despachado'];

const HORA_MS = 3_600_000;
const diaLocal = (ms, fuso) => new Date(ms + fuso * HORA_MS).toISOString().slice(0, 10);
const ms = (iso) => (iso ? Date.parse(iso) : NaN);

// Situações que são alerta mesmo dentro do prazo.
const ALERTAS = new Set(['nao_coletado', 'nao_entregue_agencia', 'magalu_sem_dado']);
const MAGALU = new Set(['levar_agencia', 'levar_agencia_hoje', 'nao_entregue_agencia', 'magalu_sem_dado']);
const ETIQUETA_PROBLEMA = { SEM_PACOTE: 'sem etiqueta', LABEL_CANCELLED: 'cancelada' };

function tomDoPrazo(prazo, agoraMs, fuso) {
  const s = situacao(prazo, agoraMs, fuso);
  if (s === 'atrasado' || s === 'sem_regra') return 'vermelho';
  return s === 'hoje' ? 'amarelo' : 'neutro';
}

const base = (p) => ({
  pedido_id: p.pedido_id, marketplace: p.marketplace, nf: p.nf ?? null, transportadora: p.transportadora ?? null,
  prazo: p.prazo ?? null, magalu14h: false, devolucao: p.devolucao === 'parcial' ? 'parcial' : null,
});

export function linhaDoAberto(p, agoraMs, fuso) {
  const tom = tomDoPrazo(p.prazo, agoraMs, fuso);
  return {
    ...base(p), nf: null, transportadora: null, etapa: 'a_faturar', status: 'A faturar', tom,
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

  // "Sem etiqueta" logo depois da nota é normal (a Amazon leva uns minutos): só vira problema depois de 1 h.
  const semEtiquetaCedo = p.ras_estado === 'SEM_PACOTE' && !(ms(p.faturado) <= agoraMs - HORA_MS);
  const problema = /^MZN-.+_DBA$/.test(String(p.pedido_id ?? '')) && !semEtiquetaCedo ? ETIQUETA_PROBLEMA[p.ras_estado] : undefined;
  const etiqueta = problema ? { problema } : etiquetaDoPedido(p, agoraMs, fuso);
  const magalu14h = MAGALU.has(sit) && Boolean(p.prazo) && diaLocal(ms(p.prazo), fuso) === diaLocal(agoraMs, fuso);
  return {
    ...base(p), etapa: 'aguardando', status, tom, magalu14h, etiqueta,
    alerta: tom === 'vermelho' || beParado || Boolean(problema) || ALERTAS.has(sit) || Boolean(p.chegou_atrasado),
    desde: { tipo: 'faturado', em: p.faturado },
  };
}

const PESO_TOM = { vermelho: 0, amarelo: 1, neutro: 2 };
const PESO_ETAPA = { cancelado: 3, despachado: 4 };

// Vermelhos, amarelos, demais (cada grupo por prazo, sem prazo primeiro); cancelados; despachados por último, mais
// recente antes.
export function ordenar(linhas) {
  const peso = (l) => PESO_ETAPA[l.etapa] ?? PESO_TOM[l.tom];
  const prazo = (l) => (l.prazo ? ms(l.prazo) : -Infinity);
  return [...linhas].sort((a, b) => peso(a) - peso(b)
    || (peso(a) === 4 ? ms(b.desde.em) - ms(a.desde.em) : prazo(a) - prazo(b))
    || String(a.pedido_id).localeCompare(String(b.pedido_id)));
}

export function contarEtapas(linhas) {
  const c = { pendentes: 0, a_faturar: 0, aguardando: 0, despachado: 0, alertas: 0 };
  for (const l of linhas) {
    if (l.etapa === 'cancelado') continue;
    c[l.etapa]++;
    if (l.etapa !== 'despachado') c.pendentes++;
    if (l.alerta) c.alertas++;
  }
  return c;
}
