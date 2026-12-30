// Conteúdo do Excel da Conciliação: Resumo, Transportadoras, Todos, uma aba por canal e Cancelados. Puro (sem DOM).
const soma = (lista, chave) => lista.reduce((s, l) => s + (l[chave] ?? 0), 0);
// Soma que continua vazia quando nenhum pedido tem o dado (vazio não é zero).
const somaOuNulo = (lista, chave) => (lista.some((l) => l[chave] != null) ? soma(lista, chave) : null);

export const DEVOLUCAO = { total: 'Total', parcial: 'Parcial', sem_valor: 'Sem valor' };
export const situacaoTexto = (l) => (l.cancelado ? 'Cancelado' : l.sem_dados ? 'Sem dados da nota' : l.devolucao === 'total' ? 'Devolvido' : l.devolucao ? 'Devolução parcial ou sem valor' : l.nf ? 'Faturado' : 'Sem nota');

const col = (titulo, chave, tipo, largura) => ({ titulo, chave, tipo, largura });
const COLUNAS = [
  col('Canal', 'canal', 'texto', 16), col('Data do pedido', 'dia', 'data', 15), col('Pedido', 'id', 'texto', 34), col('Nota', 'nf', 'texto', 12), col('Data da nota', 'nf_em', 'data', 13),
  col('Produtos (R$)', 'produtos', 'dinheiro'), col('Frete (R$)', 'frete', 'dinheiro'), col('Total (R$)', 'total', 'dinheiro'),
  col('Transportadora', 'grupo', 'texto', 30), col('Situação', 'situacao', 'texto', 18), col('Devolução', 'devolucao_texto', 'texto', 12), col('Valor devolvido (R$)', 'valor_devolvido', 'dinheiro', 20),
  col('Motivo da devolução', 'motivo_devolucao', 'texto', 44),
];
const VALORES_CANAL = [
  col('Comissão (R$)', 'comissao', 'dinheiro'), col('Taxa do frete (R$)', 'taxa_frete', 'dinheiro', 18), col('Frete descontado (R$)', 'frete_canal', 'dinheiro', 20), col('Líquido do canal (R$)', 'liquido', 'dinheiro', 20),
];
const CONFERENCIA = [
  col('Repasse conferido', 'repasse', 'texto', 18), col('Observação do repasse', 'obs', 'texto', 36), col('Frete conferido', 'frete_conf', 'texto', 16), col('Observação do frete', 'obs_frete', 'texto', 36),
];
const conferidoTexto = (l) => (!l ? '' : l.mudou ? 'Mudou depois' : l.conferido ? 'Sim' : 'Não');

// marketplaces/transportadoras: linhas do mês nas duas visões (a segunda inclui o site); cancelados: marketplaces.
export function abasDoExcel({ titulo, base, atualizado, resumo, avisos = [], marketplaces: comCancelados, transportadoras, cancelados }) {
  const marketplaces = comCancelados.filter((l) => !l.cancelado); // cancelado depois de conferido vai só na aba Cancelados
  const notas = [titulo, `Período pela ${base === 'nota' ? 'data da nota' : 'data do pedido'}. Dados lidos em ${atualizado}. Cancelados ficam fora das somas.`, ...avisos];
  const doFrete = new Map(transportadoras.map((l) => [l.id, l]));
  const pronta = (l) => ({
    ...l, situacao: situacaoTexto(l), devolucao_texto: DEVOLUCAO[l.devolucao] ?? null, repasse: conferidoTexto(l),
    frete_conf: conferidoTexto(doFrete.get(l.id)), obs_frete: doFrete.get(l.id)?.obs ?? '',
  });
  const linhas = marketplaces.map(pronta);
  const totalDe = (ls, chaves) => ({ canal: 'Total', ...Object.fromEntries(chaves.map((k) => [k, somaOuNulo(ls, k)])) });
  const CHAVES = ['produtos', 'frete', 'total', 'valor_devolvido', 'comissao', 'taxa_frete', 'frete_canal', 'liquido'];
  const lista = (nome, ls, extra = []) => {
    const comCanal = ls.some((l) => l.liquido != null);
    return { nome, notas: [...notas, ...extra], colunas: [...COLUNAS, ...(comCanal ? VALORES_CANAL : []), ...CONFERENCIA], linhas: ls, total: ls.length ? totalDe(ls, CHAVES) : null };
  };
  const m = resumo.marketplaces;
  const t = resumo.transportadoras.map((x) => ({ ...x, pedidos_mkt: x.pedidos - x.pedidos_site, frete_mkt: x.frete - x.frete_site }));
  const CH_M = ['pedidos', 'produtos', 'frete', 'total', 'sem_nota', 'devolucoes', 'conferidos', 'com_liquido', 'comissao', 'taxa_frete', 'frete_canal', 'liquido'];
  const CH_T = ['pedidos_mkt', 'frete_mkt', 'pedidos_site', 'frete_site', 'pedidos', 'frete', 'conferidos'];
  const fecha = (ls, chaves) => ({ nome: 'Total', ...Object.fromEntries(chaves.map((k) => [k, somaOuNulo(ls, k)])) });
  return [
    {
      nome: 'Resumo', notas, linhas: m, total: fecha(m, CH_M),
      colunas: [
        col('Canal', 'nome', 'texto', 18), col('Pedidos', 'pedidos', 'inteiro', 10), col('Produtos (R$)', 'produtos', 'dinheiro'), col('Frete (R$)', 'frete', 'dinheiro'), col('Total (R$)', 'total', 'dinheiro'),
        col('Sem nota', 'sem_nota', 'inteiro', 10), col('Com devolução', 'devolucoes', 'inteiro', 15), col('Conferidos', 'conferidos', 'inteiro', 11),
        ...(m.some((x) => x.com_liquido) ? [col('Pedidos com líquido', 'com_liquido', 'inteiro', 20), ...VALORES_CANAL] : []),
      ],
    },
    {
      nome: 'Transportadoras', notas: [...notas, 'Frete cobrado no pedido; não é o valor da fatura da transportadora.'], linhas: t, total: fecha(t, CH_T),
      colunas: [
        col('Transportadora', 'nome', 'texto', 34), col('Pedidos marketplaces', 'pedidos_mkt', 'inteiro', 20), col('Frete marketplaces (R$)', 'frete_mkt', 'dinheiro', 23), col('Pedidos site', 'pedidos_site', 'inteiro', 12),
        col('Frete site (R$)', 'frete_site', 'dinheiro', 16), col('Pedidos', 'pedidos', 'inteiro', 10), col('Frete (R$)', 'frete', 'dinheiro'), col('Conferidos', 'conferidos', 'inteiro', 11),
      ],
    },
    lista('Todos', linhas),
    ...m.map((x) => lista(x.nome, linhas.filter((l) => l.canal === x.nome))),
    lista('Cancelados', cancelados.map(pronta), ['Fora das somas do Resumo.']),
  ];
}
