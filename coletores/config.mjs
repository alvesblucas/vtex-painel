import { readFileSync } from 'node:fs';
import { ABAS } from '../functions/_lib/abas.js';

const ehObjeto = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function validarOrigens(origens, erros, nome = 'origens') {
  if (!Array.isArray(origens)) {
    erros.push(`${nome}: deve ser uma lista de [nome, regex, flags?]`);
    return;
  }
  origens.forEach((o, i) => {
    if (!Array.isArray(o) || typeof o[0] !== 'string' || typeof o[1] !== 'string') {
      erros.push(`${nome}[${i}]: esperado [nome, regex, flags?]`);
      return;
    }
    try {
      new RegExp(o[1], o[2]);
    } catch (e) {
      erros.push(`${nome}["${o[0]}"]: regex inválida (${e.message})`);
    }
  });
}

function validarAbas(abas, erros) {
  if (!Array.isArray(abas)) {
    erros.push('abas: deve ser uma lista');
    return;
  }
  for (const a of abas) {
    if (!ABAS.includes(a)) erros.push(`abas: "${a}" não existe (válidas: ${ABAS.join(', ')})`);
  }
}

function validarAgenda(agenda, erros) {
  if (!ehObjeto(agenda)) {
    erros.push('agenda: deve ser um objeto { fonte: { horasMax } }');
    return;
  }
  for (const [fonte, v] of Object.entries(agenda)) {
    if (!ehObjeto(v) || typeof v.horasMax !== 'number') erros.push(`agenda.${fonte}.horasMax: deve ser número`);
    if (ehObjeto(v) && v.expediente !== undefined && !expedienteValido(v.expediente)) {
      erros.push(`agenda.${fonte}.expediente: esperado { dias: [0-6], inicio: 'HH:MM', fim: 'HH:MM' }`);
    }
  }
}

const ehHora = (h) => typeof h === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(h);

function expedienteValido(e) {
  return (
    ehObjeto(e) &&
    Array.isArray(e.dias) &&
    e.dias.length > 0 &&
    e.dias.every((d) => Number.isInteger(d) && d >= 0 && d <= 6) &&
    ehHora(e.inicio) &&
    ehHora(e.fim) &&
    e.inicio < e.fim
  );
}

function validarDespacho(despacho, afiliados, erros) {
  if (!ehObjeto(despacho)) {
    erros.push('despacho: deve ser um objeto { marketplaces, chegadaAtrasadaHoras?, feriados? }');
    return;
  }
  const marketplaces = despacho.marketplaces ?? {};
  if (!ehObjeto(marketplaces)) {
    erros.push('despacho.marketplaces: deve ser um objeto { afiliado: { diasUteis } }');
  } else {
    for (const [afiliado, regra] of Object.entries(marketplaces)) {
      const base = `despacho.marketplaces.${afiliado}`;
      if (!ehObjeto(regra)) {
        erros.push(`${base}: deve ser um objeto { diasUteis, horaLimite?, horaLimiteEmpurra? }`);
        continue;
      }
      if (ehObjeto(afiliados) && afiliados[afiliado] === 'Site') erros.push(`${base}: afiliado do site`);
      if (!Number.isInteger(regra.diasUteis) || regra.diasUteis < 0) erros.push(`${base}.diasUteis: deve ser inteiro >= 0`);
      if (regra.horaLimite !== undefined && !ehHora(regra.horaLimite)) erros.push(`${base}.horaLimite: deve ser 'HH:MM' (00:00 a 23:59)`);
      if (regra.horaLimiteEmpurra !== undefined && typeof regra.horaLimiteEmpurra !== 'boolean') erros.push(`${base}.horaLimiteEmpurra: deve ser booleano`);
    }
  }
  const atraso = despacho.chegadaAtrasadaHoras;
  if (atraso !== undefined && (typeof atraso !== 'number' || !Number.isFinite(atraso) || atraso < 0)) {
    erros.push('despacho.chegadaAtrasadaHoras: deve ser número >= 0');
  }
  if (despacho.feriados !== undefined && !['brasilapi', 'nenhum'].includes(despacho.feriados)) {
    erros.push("despacho.feriados: deve ser 'brasilapi' ou 'nenhum'");
  }
}

// Status do Portal RD lidos por padrão: aguardando etiqueta/coleta, em transporte, entregue e os três cancelados.
const RAIA_STATUS_PADRAO = [50, 53, 5, 6, 96, 97, 98];
const AMAZON_MARKETPLACE_PADRAO = 'A2Q3Y263D00KWC'; // Brasil

export function validarConfig(obj) {
  const erros = [];
  const o = ehObjeto(obj) ? obj : {};
  if (!ehObjeto(obj)) erros.push('config: deve ser um objeto');

  if (!ehObjeto(o.loja) || typeof o.loja.nome !== 'string' || !o.loja.nome) erros.push('loja.nome: obrigatório (texto)');
  if (typeof o.fusoHoras !== 'number' || Number.isNaN(o.fusoHoras)) erros.push('fusoHoras: obrigatório (número, ex.: -3)');
  if (o.origens === undefined) erros.push('origens: obrigatório (lista)');
  else validarOrigens(o.origens, erros);
  if (o.transportadoras !== undefined) validarOrigens(o.transportadoras, erros, 'transportadoras');

  const faturamento = { comFrete: true, statusExcluidos: ['canceled'], ...(ehObjeto(o.faturamento) ? o.faturamento : {}) };
  if (typeof faturamento.comFrete !== 'boolean') erros.push('faturamento.comFrete: deve ser booleano');
  if (!Array.isArray(faturamento.statusExcluidos)) erros.push('faturamento.statusExcluidos: deve ser lista');

  const afiliados = o.afiliados ?? {};
  if (!ehObjeto(afiliados)) erros.push('afiliados: deve ser um objeto { id: nome }');

  const abas = o.abas ?? [...ABAS];
  validarAbas(abas, erros);
  if (o.agenda !== undefined) validarAgenda(o.agenda, erros);
  if (o.despacho !== undefined) validarDespacho(o.despacho, afiliados, erros);
  if (o.dominioPermitido !== undefined && typeof o.dominioPermitido !== 'string') erros.push('dominioPermitido: deve ser texto');
  if (o.estoque !== undefined && (!ehObjeto(o.estoque) || typeof o.estoque.host !== 'string' || !/^https:\/\/[^\s/]+\/?$/.test(o.estoque.host))) {
    erros.push('estoque.host: endereço da loja com https:// (ex.: https://www.minhaloja.com.br)');
  }

  if (o.rastreio !== undefined && (!ehObjeto(o.rastreio) || (o.rastreio.semIntelipost !== undefined
    && (!Array.isArray(o.rastreio.semIntelipost) || !o.rastreio.semIntelipost.every((x) => typeof x === 'string'))))) {
    erros.push('rastreio.semIntelipost: deve ser lista de códigos de afiliado');
  }
  const raia = ehObjeto(o.rastreio) ? o.rastreio.raia : undefined;
  if (raia !== undefined && (!ehObjeto(raia) || typeof raia.prefixo !== 'string' || !/^[A-Za-z0-9]+$/.test(raia.prefixo)
    || (raia.status !== undefined && (!Array.isArray(raia.status) || !raia.status.length || !raia.status.every(Number.isInteger))))) {
    erros.push('rastreio.raia: { prefixo: código do afiliado (ex.: RDM), status: lista de códigos inteiros (opcional) }');
  }

  const amazon = ehObjeto(o.rastreio) ? o.rastreio.amazon : undefined;
  if (amazon !== undefined && (!ehObjeto(amazon) || (amazon.marketplaceId !== undefined && (typeof amazon.marketplaceId !== 'string' || !/^[A-Z0-9]+$/.test(amazon.marketplaceId))))) {
    erros.push('rastreio.amazon: { marketplaceId: código do marketplace (opcional, padrão A2Q3Y263D00KWC) }');
  }

  const magalu = ehObjeto(o.rastreio) ? o.rastreio.magalu : undefined;
  if (magalu !== undefined && (!ehObjeto(magalu) || typeof magalu.prefixo !== 'string' || !/^[A-Za-z0-9]+$/.test(magalu.prefixo))) {
    erros.push('rastreio.magalu: { prefixo: código do afiliado (ex.: MGZ) }');
  }

  const be = ehObjeto(o.rastreio) ? o.rastreio.bisturiExpress : undefined;
  const inteiroPositivo = (x) => x === undefined || (Number.isInteger(x) && x > 0);
  if (be !== undefined && (!ehObjeto(be) || !inteiroPositivo(be.abrirMax) || !inteiroPositivo(be.releituraMax))) {
    erros.push('rastreio.bisturiExpress: { abrirMax?, releituraMax? } (inteiros positivos)');
  }
  const beApi = ehObjeto(be) ? be.api : undefined;
  if (beApi !== undefined && (!ehObjeto(beApi) || typeof beApi.base !== 'string' || !/^https:\/\/[^\s/]+\/?$/.test(beApi.base)
    || !inteiroPositivo(beApi.porRodada) || beApi.porRodada > 30
    || (beApi.intervaloMs !== undefined && !(Number.isInteger(beApi.intervaloMs) && beApi.intervaloMs >= 1000)))) {
    // Teto do desenho: o servidor da API própria é frágil (no máximo 30 por rodada, ao menos 1 s entre consultas).
    erros.push('rastreio.bisturiExpress.api: { base: https://…, porRodada? (1 a 30), intervaloMs? (≥ 1000) }');
  }

  if (erros.length) throw new Error(`Configuração inválida:\n- ${erros.join('\n- ')}`);

  const config = {
    loja: { ...o.loja },
    fusoHoras: o.fusoHoras,
    faturamento,
    canalSite: o.canalSite ?? '1',
    afiliados: { ...afiliados },
    origens: o.origens.map((x) => [...x]),
    transportadoras: (o.transportadoras ?? []).map((x) => [...x]),
    abas: [...abas],
    despacho: {
      marketplaces: Object.fromEntries(
        Object.entries(o.despacho?.marketplaces ?? {}).map(([k, r]) => [k, { ...r, horaLimiteEmpurra: r.horaLimiteEmpurra ?? true }]),
      ),
      chegadaAtrasadaHoras: o.despacho?.chegadaAtrasadaHoras ?? 2,
      feriados: o.despacho?.feriados ?? 'brasilapi',
    },
  };
  if (o.agenda !== undefined) config.agenda = structuredClone(o.agenda);
  if (o.dominioPermitido !== undefined) config.dominioPermitido = o.dominioPermitido;
  if (o.estoque !== undefined) config.estoque = { host: o.estoque.host.replace(/\/$/, '') };
  if (o.rastreio !== undefined) {
    config.rastreio = { semIntelipost: [...(o.rastreio.semIntelipost ?? [])] };
    if (raia !== undefined) config.rastreio.raia = { prefixo: raia.prefixo, status: [...(raia.status ?? RAIA_STATUS_PADRAO)] };
    if (amazon !== undefined) config.rastreio.amazon = { marketplaceId: amazon.marketplaceId ?? AMAZON_MARKETPLACE_PADRAO };
    if (magalu !== undefined) config.rastreio.magalu = { prefixo: magalu.prefixo };
    if (be !== undefined) config.rastreio.bisturiExpress = structuredClone(be);
  }
  return config;
}

export function carregarConfig(caminho) {
  let texto;
  try {
    texto = readFileSync(caminho, 'utf8');
  } catch (e) {
    throw new Error(`Não foi possível ler ${caminho}: ${e.message}`);
  }
  let obj;
  try {
    obj = JSON.parse(texto);
  } catch (e) {
    throw new Error(`JSON inválido em ${caminho}: ${e.message}`);
  }
  return validarConfig(obj);
}
