// Cliente mínimo da API do Portal RD (Conecta Lá white-label): SÓ LEITURA (GET). As credenciais nunca entram em
// mensagem de erro, e a URL do erro sai sem a query. /Tracking traz o endereço do cliente: só o tracking_url é lido.
const BASE = 'https://portal.rdmarketplace.com.br/app/Api/V1';
const TENTATIVAS = 3; // novas tentativas em 429/5xx, além da primeira
const TEMPO_LIMITE_MS = 10_000;
const POR_PAGINA = 50;
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));

export function criarRaia({ email, apiKey, storeKey, base = BASE, fetch: f = globalThis.fetch, esperar = dormir, relogio = Date.now }) {
  for (const [nome, v] of [['RAIA_EMAIL', email], ['RAIA_API_KEY', apiKey], ['RAIA_STORE_KEY', storeKey]]) {
    if (!String(v ?? '').trim()) throw new Error(`${nome} vazia`);
  }
  const headers = { Accept: 'application/json', 'x-user-email': email, 'x-api-key': apiKey, 'x-store-key': storeKey };
  const stats = { consultas: 0, erros429: 0 };

  async function get(caminho, rotulo) {
    for (let tentativa = 0; ; tentativa++) {
      stats.consultas++;
      const r = await f(base + caminho, { method: 'GET', headers, signal: AbortSignal.timeout(TEMPO_LIMITE_MS) });
      if (r.status === 429 || r.status >= 500) {
        if (r.status === 429) stats.erros429++;
        if (tentativa >= TENTATIVAS - 1) throw new Error(`GET ${rotulo} -> ${r.status} (tentativas esgotadas)`);
        await esperar(1000 * (tentativa + 1));
        continue;
      }
      if (!r.ok) throw new Error(`GET ${rotulo} -> ${r.status}`);
      const corpo = await r.json().catch(() => null);
      if (!corpo) throw new Error(`GET ${rotulo}: resposta não é JSON`);
      return corpo;
    }
  }

  return {
    stats,
    // Pedidos (result.data[].order) de um status no período, todas as páginas. prazoMs: orçamento a partir de agora.
    async listar(status, inicio, fim, { prazoMs = Infinity } = {}) {
      const limite = relogio() + prazoMs;
      const saida = [];
      for (let pagina = 1; ; pagina++) {
        if (relogio() > limite) throw new Error('orçamento da Raia esgotado');
        const q = new URLSearchParams({ status: String(status), start_date: inicio, end_date: fim, page: String(pagina), per_page: String(POR_PAGINA) });
        const res = (await get(`/Orders/list?${q}`, '/Orders/list'))?.result;
        if (!res || res.error === true || res.error === 'true') throw new Error('GET /Orders/list: a API respondeu erro');
        for (const item of res.data ?? []) if (item?.order) saida.push(item.order);
        if (pagina >= Number(res.pages_count || 1)) return saida;
      }
    },
    // Link público de rastreio do pedido (código Conecta Lá), ou null.
    async link(code) {
      const corpo = await get(`/Tracking/${encodeURIComponent(code)}`, '/Tracking');
      const url = corpo?.success ? corpo.result?.tracking?.tracking_url : null;
      return /^https:\/\//i.test(String(url ?? '')) ? url : null;
    },
  };
}
