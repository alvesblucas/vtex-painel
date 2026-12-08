// Regras puras dos pedidos do site travados, sem rastreio e duplicados (sem rede). Portadas sem mudança de
// bisturi-automacoes/scripts/pedidos-regras.mjs em 08/12/2026; usadas por coletar-travados.mjs.
// Combinado em 29/10/2026, depois do diagnóstico com os pedidos reais:
// - travado = mais de 1h útil na mesma etapa de integração (a IOTA leva VTEX <> Winthor em até 1h; era 3h,
//   baixado em 29/10 a pedido do usuário) e
//   mais de 6h úteis em manuseio (separação e NF no Winthor);
// - faturado sem rastreio = só transportadora externa, 3h úteis depois da NF. A Azul Cargo não manda
//   rastreio (integração com a Intelipost quebrada): vai só numa contagem;
// - duplicado = mesmo cliente + mesmos itens em menos de 24h, nenhum cancelado.

const HORA = 3600000
const BRT = -3 * HORA // Brasília sem horário de verão

// Expediente por dia da semana (0 = domingo), em horas de Brasília: seg–sex 8h–18h, sáb 9h–13h.
export const EXPEDIENTE = [null, [8, 18], [8, 18], [8, 18], [8, 18], [8, 18], [9, 13]]

// Horas de expediente entre dois instantes (ms). feriados: Set de 'AAAA-MM-DD' em que não se trabalha.
export function horasUteis(inicio, fim, feriados = new Set()) {
  if (fim <= inicio) return 0
  let total = 0
  // Meia-noite de Brasília do dia do início, em ms UTC.
  let dia = Math.floor((inicio + BRT) / (24 * HORA)) * 24 * HORA - BRT
  for (; dia < fim; dia += 24 * HORA) {
    const local = new Date(dia + BRT)
    const janela = EXPEDIENTE[local.getUTCDay()]
    if (!janela || feriados.has(local.toISOString().slice(0, 10))) continue
    const de = Math.max(inicio, dia + janela[0] * HORA)
    const ate = Math.min(fim, dia + janela[1] * HORA)
    if (ate > de) total += ate - de
  }
  return Math.round((total / HORA) * 100) / 100
}

// Cliente = CPF/CNPJ, ou e-mail se o pedido não tiver documento (igual ao clientes-novos).
export function cliente(pedido) {
  const p = pedido.clientProfileData || {}
  const doc = String((p.isCorporate && p.corporateDocument) || p.document || '').replace(/\D/g, '')
  if (doc.length >= 11) return doc
  return p.email && p.email.includes('@') ? p.email.toLowerCase() : null
}

export const assinaturaItens = (pedido) =>
  (pedido.items || [])
    .map((i) => `${i.id}x${i.quantity}`)
    .sort()
    .join(',')

// Grupos de pedidos (orderIds) do mesmo cliente com os mesmos itens, cada um a menos de 24h do anterior.
export function duplicados(pedidos) {
  const porChave = new Map()
  for (const p of pedidos) {
    const c = cliente(p)
    if (!c || p.status === 'canceled' || !p.items?.length) continue
    const chave = `${c}|${assinaturaItens(p)}`
    porChave.set(chave, [...(porChave.get(chave) || []), p])
  }
  const grupos = []
  for (const lista of porChave.values()) {
    lista.sort((a, b) => Date.parse(a.creationDate) - Date.parse(b.creationDate))
    let atual = [lista[0]]
    for (const p of lista.slice(1)) {
      const anterior = atual[atual.length - 1]
      if (Date.parse(p.creationDate) - Date.parse(anterior.creationDate) < 24 * HORA) atual.push(p)
      else {
        if (atual.length > 1) grupos.push(atual)
        atual = [p]
      }
    }
    if (atual.length > 1) grupos.push(atual)
  }
  return grupos.map((g) => g.map((p) => p.orderId))
}

// Horas úteis máximas em cada etapa antes de virar aviso.
export const LIMITES = { 'payment-approved': 1, 'ready-for-handling': 1, 'waiting-for-sellers-confirmation': 1, handling: 6, invoiced: 3 }

export const ETAPAS = {
  'payment-approved': 'Pagamento aprovado',
  'ready-for-handling': 'Pronto para manuseio (Winthor não pegou)',
  'waiting-for-sellers-confirmation': 'Aguardando o vendedor',
  handling: 'Em manuseio (separação/NF)',
  invoiced: 'Faturado sem rastreio',
}

export function travado(pedido, agora, feriados) {
  const limite = LIMITES[pedido.status]
  if (!limite || pedido.status === 'invoiced') return null
  const horas = horasUteis(Date.parse(pedido.lastChange), agora, feriados)
  return horas > limite ? { orderId: pedido.orderId, etapa: pedido.status, horas } : null
}

const slas = (pedido) => (pedido.shippingData?.logisticsInfo || []).map((l) => ({ nome: l.selectedSla || '', canal: l.selectedDeliveryChannel || l.deliveryChannel }))

// propria = Bisturi Express ou retirada (sem rastreio de transportadora); azul = Azul Cargo; o resto é transportadora.
export function tipoFrete(pedido) {
  const lista = slas(pedido)
  if (lista.some((s) => /azul/i.test(s.nome))) return 'azul'
  if (lista.length && lista.every((s) => s.canal === 'pickup-in-point' || /bisturi express/i.test(s.nome))) return 'propria'
  return 'transportadora'
}

export const temRastreio = (pedido) => (pedido.packageAttachment?.packages || []).some((p) => p.trackingNumber)
export const emissaoNF = (pedido) => Math.min(...(pedido.packageAttachment?.packages || []).map((p) => Date.parse(p.issuanceDate)).filter(Boolean))

export function semRastreio(pedido, agora, feriados) {
  if (tipoFrete(pedido) !== 'transportadora' || temRastreio(pedido)) return null
  const nf = emissaoNF(pedido)
  if (!Number.isFinite(nf)) return null
  const horas = horasUteis(nf, agora, feriados)
  if (horas <= LIMITES.invoiced) return null
  return { orderId: pedido.orderId, etapa: 'invoiced', horas, frete: slas(pedido).map((s) => s.nome).join(' + ') }
}

// Chave do "Conferido": travado/sem rastreio por pedido e etapa (etapa nova = chave nova); duplicado pelo grupo.
export const chaveCaso = (c) => (c.tipo === 'duplicado' ? `dup:${c.grupo}` : `${c.pedido_id}:${c.etapa}`)
