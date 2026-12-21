// Regras puras do rastreio da Magalu (API seller v1, Magalu Entregas / Agência Magalu) -> linha da tabela rastreio
// (fonte 'magalu'). O histórico só traz texto e hora: o estado sai do texto. A Bisturi leva o pacote à agência
// ("Pedido Recebido em Loja" = na_agencia_em) e a transportadora da Magalu retira lá ("coletado na loja parceira" =
// coletado_em). Nenhum dado pessoal entra na linha (nada de customer, recipient, drop_details, endereço, itens).
import { ORDEM, linhaCompleta } from './rastreio-regras.mjs';

export const ROTULOS = {
  faturado: 'Nota fiscal emitida',
  etiqueta: 'Etiqueta emitida',
  na_agencia: 'Na agência',
  coletado: 'Coletado na agência',
  transito: 'Em trânsito',
  saiu: 'Saiu para entrega',
  entregue: 'Entregue',
  problema: 'Problema na entrega',
  cancelado: 'Cancelado',
};

// Ordem dos textos importa: o primeiro que casar vale ("nao foi possivel entregar" é problema, não entregue).
const REGRAS = [
  [/devolv|extravi|avaria|recusad|ausente|nao foi possivel/, 'problema'],
  [/recebido em loja|pronto para coleta do transportador/, 'na_agencia'],
  [/coletado na loja parceira/, 'coletado'],
  [/com a transportadora|a caminho da loja/, 'transito'],
  [/saiu para entrega|em rota de entrega/, 'saiu'],
  [/entregue/, 'entregue'],
  [/etiqueta/, 'etiqueta'],
  [/nota fiscal/, 'faturado'],
  [/pagamento|cancelad|estorno|sensibiliza/, 'ignorado'], // o cancelamento vem do status da entrega
];
const AVANCO = ['faturado', 'etiqueta', 'na_agencia', 'coletado', 'transito', 'saiu', 'entregue'];
const SITUACAO = { faturado: 'aguardando', etiqueta: 'aguardando', na_agencia: 'aguardando', coletado: 'transito', transito: 'transito', saiu: 'saiu', entregue: 'entregue', problema: 'problema', cancelado: 'cancelado' };
const HISTORICO_MAX = 20;

const normalizar = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const ms = (iso) => Date.parse(iso ?? '');
// O texto do evento vai ao D1 e ao log: corta o que vem depois de "entregue/recebido/retirado para/por" (nome de
// quem recebeu), depois de RG/CPF/nome/documento, e mascara números longos. Os textos conhecidos ficam iguais.
export function textoSeguro(description) {
  return String(description ?? '')
    .replace(/\b((?:entregue|recebid[oa]|retirad[oa])\s+(?:para|por|a))\b.*$/i, '$1 …')
    .replace(/\b(rg|cpf|cnpj|nome|documento|recebedor)\b.*$/i, '…')
    .replace(/\d[\d.\-/]{3,}\d/g, '#')
    .trim();
}
const maisNovoPrimeiro = (a, b) => (ms(b.created_at) || 0) - (ms(a.created_at) || 0);

export function estadoDoEvento(description) {
  const t = normalizar(description);
  for (const [re, estado] of REGRAS) if (re.test(t)) return estado;
  return null;
}

export function estadoDaEntrega(entrega, eventos = []) {
  const lidos = [...eventos].sort(maisNovoPrimeiro).map((e) => ({ ...e, estado: estadoDoEvento(e.description) }));
  const semRegra = lidos.filter((e) => e.estado === null).map((e) => textoSeguro(e.description));
  const primeiro = (estado) => lidos.filter((e) => e.estado === estado).at(-1)?.created_at ?? null;
  // Estado = o mais avançado visto; um problema mais novo que esse avanço manda.
  let estado = 'faturado';
  let avancoEm = -Infinity;
  for (const e of lidos) {
    const i = AVANCO.indexOf(e.estado);
    if (i > AVANCO.indexOf(estado)) estado = e.estado;
    if (i >= 0) avancoEm = Math.max(avancoEm, ms(e.created_at) || 0);
  }
  const problema = lidos.find((e) => e.estado === 'problema');
  if (problema && (ms(problema.created_at) || 0) >= avancoEm) estado = 'problema';

  let na_agencia_em = primeiro('na_agencia');
  const coletado_em = primeiro('coletado') ?? (['transito', 'saiu', 'entregue'].map(primeiro).filter(Boolean).sort()[0] ?? null);
  let entregue_em = primeiro('entregue');
  const s = entrega?.status;
  if (!na_agencia_em && entrega?.shipped_at) {
    na_agencia_em = entrega.shipped_at;
    if (AVANCO.indexOf(estado) < AVANCO.indexOf('na_agencia') && estado !== 'problema') estado = 'na_agencia';
  }
  if (s === 'cancelled') estado = 'cancelado';
  else if (s === 'frozen') estado = 'problema';
  else if (s === 'delivered') {
    estado = 'entregue';
    entregue_em = entrega.delivered_at ?? entregue_em;
  }
  return { estado, situacao: SITUACAO[estado], na_agencia_em, coletado_em, entregue_em, semRegra };
}

export function nfDaChave(chave) {
  const c = String(chave ?? '');
  if (!/^\d{44}$/.test(c)) return null;
  return String(Number(c.slice(25, 34)));
}

const fimDoDiaLocal = (dia, fusoHoras) => (/^\d{4}-\d{2}-\d{2}$/.test(dia ?? '') ? new Date(Date.parse(`${dia}T23:59:59Z`) - fusoHoras * 3_600_000).toISOString() : null);
const maiorDeTodos = (lista) => (lista.length && lista.every(Boolean) ? [...lista].sort().at(-1) : null);
// Hora de uma etapa: a mais tardia quando todas as entregas chegaram lá; nenhuma tem (o histórico sumiu) -> a anterior;
// só algumas têm -> null (uma rodada com lista parcial não fixa a hora).
const horaDaEtapa = (lista, anterior) => maiorDeTodos(lista) ?? (lista.some(Boolean) ? null : anterior ?? null);

const soHttp = (u) => (typeof u === 'string' && /^https?:\/\//i.test(u.trim()) ? u.trim() : null);
const linkDaEntrega = (e) => soHttp(e?.shipping?.tracking?.url) ?? soHttp(e?.shipping?.tracking_url) ?? soHttp(e?.tracking_url);
function codigoDoLink(url) {
  try {
    return new URL(url).searchParams.get('code_id')?.trim() || null;
  } catch {
    return null;
  }
}

// entregas = todas as entregas do mesmo order.code; base = { pedido_id, canal, faturado }; anterior = linha magalu
// já gravada (ou null). Com várias entregas, a situação é a da menos avançada (ORDEM da Intelipost) e as horas de
// agência/coleta/entrega só valem quando todas chegaram lá.
export function linhaDaMagalu(entregas, eventosPorId, base, anterior, agoraIso, fusoHoras = -3) {
  const ordenadas = [...entregas].sort((a, b) => String(a.code).localeCompare(String(b.code)));
  const estados = ordenadas.map((e) => ({ e, r: estadoDaEntrega(e, eventosPorId[e.id] ?? []) }));
  // Entrega cancelada não conta para a situação nem para as horas, a não ser que todas estejam canceladas.
  const ativas = estados.filter(({ r }) => r.situacao !== 'cancelado');
  const contam = ativas.length ? ativas : estados;
  const escolhida = contam.reduce((a, b) => (ORDEM.indexOf(b.r.situacao) < ORDEM.indexOf(a.r.situacao) ? b : a));
  const { estado, situacao } = escolhida.r;
  const e0 = ordenadas[0];
  const historico = estados
    .flatMap(({ e }) => eventosPorId[e.id] ?? [])
    .sort(maisNovoPrimeiro)
    .slice(0, HISTORICO_MAX)
    .map((ev) => {
      const est = estadoDoEvento(ev.description);
      return { em: ev.created_at, estado: est && est !== 'ignorado' ? est : '', mensagem: textoSeguro(ev.description) };
    });
  const previsao = fimDoDiaLocal(e0?.shipping?.deadline?.limit_date, fusoHoras);
  const chave = ordenadas.flatMap((e) => e.invoices ?? []).map((i) => i.key).find(Boolean);
  const tipo = e0?.shipping?.provider?.extras?.shipping_type;
  const rede = e0?.shipping?.logistic_network?.description;
  const finalizado = anterior?.finalizado ?? (situacao === 'entregue' || situacao === 'cancelado' ? agoraIso : null);
  // Rastreio Magalog: a listagem traz shipping.tracking.url; o detalhe, também tracking_url. O código é o code_id.
  const links = ordenadas.map(linkDaEntrega).filter(Boolean);
  const codigos = [...new Set(links.map(codigoDoLink).filter(Boolean))];
  const linha = linhaCompleta({
    pedido_id: base.pedido_id,
    numero_mkt: e0?.code ?? null,
    canal: base.canal,
    nf: nfDaChave(chave),
    nf_emissao: e0?.invoiced_at ?? base.faturado ?? null,
    transportadora: e0?.shipping?.provider?.description || 'Magalu Entregas',
    metodo: [tipo, rede].filter(Boolean).join(' · ') || null,
    estado,
    estado_rotulo: ROTULOS[estado] ?? estado,
    situacao,
    ultimo_evento: historico[0]?.mensagem ?? null,
    ultimo_evento_em: historico[0]?.em ?? null,
    previsao,
    previsao_original: anterior?.previsao_original ?? previsao,
    entregue_em: maiorDeTodos(contam.map(({ r }) => r.entregue_em)),
    link: links[0] ?? null,
    codigo: codigos.length ? codigos.join(', ') : null,
    comprovante: null,
    historico: JSON.stringify(historico),
    encontrado: 1,
    consultado: agoraIso,
    finalizado,
    atualizado: agoraIso,
    // Horas: vale o cálculo desta rodada (corrige uma rodada com lista parcial); o anterior só quando este não tem.
    coletado_em: situacao === 'cancelado' ? null : horaDaEtapa(contam.map(({ r }) => r.coletado_em), anterior?.coletado_em),
    fonte: 'magalu',
  });
  return { ...linha, na_agencia_em: horaDaEtapa(contam.map(({ r }) => r.na_agencia_em), anterior?.na_agencia_em) };
}
