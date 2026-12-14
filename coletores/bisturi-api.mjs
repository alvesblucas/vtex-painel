// API própria de rastreio (Alcântara) como complemento da VTEX na Bisturi Express. Só GET, uma consulta por vez, com
// espera entre elas e timeout curto: o servidor é frágil. Da resposta só se leem orderWeb e status[]; nome, código do
// cliente e valor nunca saem de eventosDaApi.

const HORA_MS = 3_600_000;
const TIMEOUT_MS = 10_000;
const HISTORICO_MAX = 20;
const MAPA = {
  REALIZADO: { estado: 'realizado', mensagem: 'Pedido realizado' },
  FATURADO: { estado: 'faturado', mensagem: 'Faturado' },
  DESPACHADO: { estado: 'saiu', mensagem: 'Saiu para entrega' },
  ENTREGUE: { estado: 'entregue', mensagem: 'Entregue (Bisturi Express)' },
};

const valido = (x) => Number.isFinite(Date.parse(x ?? ''));
const diaLocal = (ms, fuso) => new Date(ms + fuso * HORA_MS).toISOString().slice(0, 10);
const localParaIso = (dia, h, m, fuso) => new Date(Date.parse(`${dia}T00:00:00Z`) - fuso * HORA_MS + (h * 60 + m) * 60_000).toISOString();
const indisponivel = (motivo) => Object.assign(new Error(motivo), { indisponivel: true });

export function criarBisturiApi({ base, fetch = globalThis.fetch, esperar = (ms) => new Promise((r) => setTimeout(r, ms)), intervaloMs = 2000 }) {
  const raiz = String(base).replace(/\/+$/, '');
  let feitas = 0;
  return {
    async consultar(codigo) {
      if (feitas++ > 0 && intervaloMs > 0) await esperar(intervaloMs);
      let r;
      try {
        r = await fetch(`${raiz}/api/v1/order/tracking/${encodeURIComponent(codigo)}`, { method: 'GET', signal: AbortSignal.timeout(TIMEOUT_MS) });
      } catch (e) {
        throw indisponivel(e?.name === 'TimeoutError' ? 'timeout' : 'sem resposta');
      }
      if (r.status === 404) return null;
      if (!r.ok) throw indisponivel(`HTTP ${r.status}`);
      try {
        return await r.json();
      } catch {
        throw indisponivel('resposta inválida');
      }
    },
  };
}

export function codigoDoLink(link) {
  const m = /^https:\/\/rastreamento\.bisturi\.com\.br\/#\/tracking\/(\d+)\b/i.exec(String(link ?? ''));
  return m ? m[1] : null;
}

export function eventosDaApi(resposta, fuso) {
  const eventos = [];
  const semRegra = [];
  let despachado = null;
  let entregue = null;
  for (const s of Array.isArray(resposta?.status) ? resposta.status : []) {
    const nome = String(s?.status ?? '').trim();
    if (!nome || !valido(s?.date)) continue;
    const ms = Date.parse(s.date);
    const dia = diaLocal(ms, fuso);
    const temHora = Number.isInteger(s.hour) && Number.isInteger(s.minute);
    const regra = MAPA[nome.toUpperCase()];
    let em = temHora ? localParaIso(dia, s.hour, s.minute, fuso) : new Date(ms).toISOString();
    if (regra?.estado === 'entregue') {
      entregue ??= dia;
      if (!temHora) em = localParaIso(dia, 12, 0, fuso);
    }
    if (regra?.estado === 'saiu') despachado ??= em;
    if (!regra) semRegra.push(nome);
    eventos.push({ em, estado: regra?.estado ?? 'outro', mensagem: regra?.mensagem ?? nome });
  }
  eventos.sort((a, b) => Date.parse(b.em) - Date.parse(a.em));
  return { orderWeb: resposta?.orderWeb == null ? null : String(resposta.orderWeb), eventos, despachado_em: despachado, entregue_dia: entregue, semRegra };
}

const lerHistorico = (texto) => {
  try {
    const h = JSON.parse(texto ?? '[]');
    return Array.isArray(h) ? h : [];
  } catch {
    return [];
  }
};

export function mesclarHistorico(...listas) {
  const vistos = new Set();
  const saida = [];
  for (const e of listas.flat()) {
    const k = `${e?.em}|${e?.mensagem}`;
    if (!e?.em || vistos.has(k)) continue;
    vistos.add(k);
    saida.push(e);
  }
  return saida.sort((a, b) => Date.parse(b.em) - Date.parse(a.em)).slice(0, HISTORICO_MAX);
}

export function aplicarApi(linha, ev, agoraIso, fuso) {
  if (linha.situacao === 'cancelado') return linha;
  const historico = mesclarHistorico(lerHistorico(linha.historico), ev.eventos);
  const l = { ...linha, historico: JSON.stringify(historico) };
  if (historico.length) {
    l.ultimo_evento = historico[0].mensagem;
    l.ultimo_evento_em = historico[0].em;
  }
  if (ev.despachado_em && !l.coletado_em) l.coletado_em = ev.despachado_em;
  if (linha.situacao === 'entregue') return l;
  if (ev.entregue_dia) {
    return { ...l, situacao: 'entregue', estado: 'entregue', estado_rotulo: 'Entregue', entregue_em: localParaIso(ev.entregue_dia, 12, 0, fuso), finalizado: linha.finalizado ?? agoraIso };
  }
  if (ev.despachado_em) return { ...l, situacao: 'saiu', estado: 'saiu', estado_rotulo: 'Saiu para entrega' };
  if (ev.eventos.some((e) => e.estado === 'faturado' || e.estado === 'realizado')) {
    return { ...l, estado: 'aguardando_saida', estado_rotulo: 'Aguardando saída' };
  }
  return l;
}
