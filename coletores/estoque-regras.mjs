// Regras puras do estoque para o Compras: registro de "sem estoque desde", linha do top, situação do pedido feito,
// texto de dias sem estoque e validação do pedido. Sem rede, sem banco.
const DIA_MS = 86_400_000;
const PREVISAO_ANTES = 7;
const PREVISAO_DEPOIS = 365;
const OBS_MAX = 200;
const CHEGA_DIAS = 3;

const ms = (dia) => Date.parse(`${dia}T00:00:00Z`);
const diasEntre = (de, ate) => Math.round((ms(ate) - ms(de)) / DIA_MS);
const somarDias = (dia, n) => new Date(ms(dia) + n * DIA_MS).toISOString().slice(0, 10);

// Quem continua sem estoque mantém a data; quem entrou ganha a de hoje; quem voltou sai.
export function atualizarRegistro(anterior, ids, dia, primeira) {
  const registro = new Map();
  const entraram = [];
  for (const id of ids) {
    const atual = anterior.get(id);
    if (atual) registro.set(id, { desde: atual.desde, desde_minimo: atual.desde_minimo ? 1 : 0 });
    else {
      registro.set(id, { desde: dia, desde_minimo: primeira ? 1 : 0 });
      entraram.push(id);
    }
  }
  const sairam = [...anterior.keys()].filter((id) => !ids.has(id));
  return { registro, entraram, sairam };
}

const ofertas = (p) => (p.items ?? []).flatMap((i) => (i.sellers ?? []).map((s) => s.commertialOffer ?? {}));

export function linhaTop(p, posicao) {
  const itens = p.items ?? [];
  const preco = ofertas(p).map((o) => o.Price).find((v) => Number.isFinite(v) && v > 0);
  return {
    posicao,
    produto_id: String(p.productId),
    nome: p.productName ?? '',
    marca: p.brand ?? '',
    ref: itens.map((i) => (i.referenceId ?? []).map((r) => r.Value).filter(Boolean).join('/')).filter(Boolean).join(', '),
    ean: itens.map((i) => i.ean).filter(Boolean).join(', '),
    categoria: String(p.categories?.[0] ?? '').split('/').filter(Boolean).join(' > '),
    preco: preco ? Math.round(preco * 100) : null,
    url: p.link ?? '',
  };
}

export const temOfertaDisponivel = (p) => ofertas(p).some((o) => o.AvailableQuantity > 0);

export function situacaoPedido(previsao, hoje) {
  const d = diasEntre(hoje, previsao);
  if (d < 0) return { situacao: 'atrasado', dias: -d };
  return { situacao: d <= CHEGA_DIAS ? 'chega' : 'no_prazo', dias: d };
}

export function diasSemEstoque(desde, desdeMinimo, hoje) {
  const dias = Math.max(0, diasEntre(desde, hoje));
  if (desdeMinimo) return { dias, texto: `${dias}+ ${dias === 1 ? 'dia' : 'dias'}` };
  return { dias, texto: dias === 0 ? 'hoje' : `${dias} ${dias === 1 ? 'dia' : 'dias'}` };
}

const diaValido = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s)
  && Number.isFinite(ms(s)) && new Date(ms(s)).toISOString().slice(0, 10) === s;

export function validarPedido({ previsao, obs = '' }, hoje) {
  if (!diaValido(previsao)) throw new Error('Informe a previsão de chegada.');
  if (previsao < somarDias(hoje, -PREVISAO_ANTES) || previsao > somarDias(hoje, PREVISAO_DEPOIS)) {
    throw new Error('Previsão de chegada fora do intervalo (até 7 dias atrás e 1 ano à frente).');
  }
  if (typeof obs !== 'string') throw new Error('Observação inválida.');
  const limpa = obs.trim();
  if (limpa.length > OBS_MAX) throw new Error(`Observação com mais de ${OBS_MAX} caracteres.`);
  return { previsao, obs: limpa };
}
