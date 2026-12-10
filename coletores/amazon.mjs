// Cliente mínimo da SP-API da Amazon (Orders v2026-01-01): SÓ LEITURA (GET), sem dado pessoal (nunca pede BUYER nem
// RECIPIENT). Token LWA a partir do refresh token do aplicativo privado. Credenciais e tokens nunca entram em
// mensagem de erro, e a URL do erro sai sem a query.
const LWA = 'https://api.amazon.com/auth/o2/token';
const BASE = 'https://sellingpartnerapi-na.amazon.com';
const MARKETPLACE = 'A2Q3Y263D00KWC'; // Brasil
const INCLUIR = 'FULFILLMENT,PACKAGES';
const TENTATIVAS = 3; // tentativas no total por chamada (429, 5xx, timeout ou erro de rede repetem)
const TEMPO_LIMITE_MS = 10_000;
const POR_PAGINA = 100;
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));

export function criarAmazon({ clientId, clientSecret, refreshToken, marketplaceId = MARKETPLACE, base = BASE, fetch: f = globalThis.fetch, esperar = dormir, relogio = Date.now }) {
  for (const [nome, v] of [['AMAZON_CLIENT_ID', clientId], ['AMAZON_CLIENT_SECRET', clientSecret], ['AMAZON_REFRESH_TOKEN', refreshToken]]) {
    if (!String(v ?? '').trim()) throw new Error(`${nome} vazia`);
  }
  const stats = { consultas: 0, erros429: 0 };
  let token = null;

  const semResposta = (rotulo, e) => new Error(`${rotulo}: sem resposta (${e?.name === 'TimeoutError' || /timeout|abort/i.test(String(e?.message)) ? 'tempo esgotado' : 'erro de rede'})`);
  const esgotado = (parcial) => Object.assign(new Error('orçamento da Amazon esgotado'), { esgotado: true, parcial });

  async function pegarToken() {
    let r;
    try {
      r = await f(LWA, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: clientId, client_secret: clientSecret }).toString(),
        signal: AbortSignal.timeout(TEMPO_LIMITE_MS),
      });
    } catch (e) {
      throw semResposta('token LWA', e);
    }
    // O corpo de erro do LWA pode ecoar credenciais: só o status sai na mensagem.
    if (!r.ok) throw new Error(`token LWA -> ${r.status}`);
    const corpo = await r.json().catch(() => null);
    if (!corpo?.access_token) throw new Error('token LWA: resposta sem access_token');
    token = corpo.access_token;
  }

  async function esperarOuEsgotar(tentativa, limite, r) {
    if (relogio() > limite) throw esgotado([]);
    const ra = Number(r?.headers?.get?.('retry-after'));
    await esperar(Number.isFinite(ra) && ra > 0 ? ra * 1000 : 1000 * (tentativa + 1));
  }

  // GET com retentativas. 404 -> null. 403 -> renova o token uma vez.
  async function get(caminho, limite = Infinity) {
    const rotulo = 'GET /orders';
    let renovou = false;
    for (let tentativa = 0; ; tentativa++) {
      const ultima = tentativa >= TENTATIVAS - 1;
      if (!token) await pegarToken();
      stats.consultas++;
      let r;
      try {
        r = await f(base + caminho, { method: 'GET', headers: { Accept: 'application/json', 'x-amz-access-token': token }, signal: AbortSignal.timeout(TEMPO_LIMITE_MS) });
      } catch (e) {
        if (ultima) throw semResposta(rotulo, e);
        await esperarOuEsgotar(tentativa, limite);
        continue;
      }
      if (r.status === 403 && !renovou) {
        renovou = true;
        token = null;
        tentativa--;
        continue;
      }
      if (r.status === 429 || r.status >= 500) {
        if (r.status === 429) stats.erros429++;
        if (ultima) throw new Error(`${rotulo} -> ${r.status} (tentativas esgotadas)`);
        await esperarOuEsgotar(tentativa, limite, r);
        continue;
      }
      if (r.status === 404) return null;
      if (!r.ok) throw new Error(`${rotulo} -> ${r.status}`);
      const corpo = await r.json().catch(() => null);
      if (!corpo) throw new Error(`${rotulo}: resposta não é JSON`);
      return corpo;
    }
  }

  return {
    stats,
    // Pedidos DBA (MERCHANT) atualizados desde `desdeIso`, todas as páginas. prazoMs: orçamento a partir de agora.
    // Orçamento esgotado: lança com esgotado = true e parcial = o que já foi lido (cada pedido vale por si).
    async buscar(desdeIso, { prazoMs = Infinity } = {}) {
      const limite = relogio() + prazoMs;
      const saida = [];
      let proximo = null;
      do {
        if (relogio() > limite) throw esgotado(saida);
        const q = new URLSearchParams({ marketplaceIds: marketplaceId, lastUpdatedAfter: desdeIso, fulfilledBy: 'MERCHANT', includedData: INCLUIR, maxResultsPerPage: String(POR_PAGINA) });
        if (proximo) q.set('paginationToken', proximo);
        let corpo;
        try {
          corpo = await get(`/orders/2026-01-01/orders?${q}`, limite);
        } catch (e) {
          if (e.esgotado) throw esgotado(saida);
          e.parcial = saida; // as páginas já lidas valem por si
          throw e;
        }
        for (const o of corpo?.orders ?? []) if (o?.orderId) saida.push(o);
        proximo = corpo?.pagination?.nextToken ?? null;
      } while (proximo);
      return saida;
    },
    // Um pedido (com pacotes), ou null se a Amazon não o encontrar.
    async pedido(orderId) {
      const q = new URLSearchParams({ includedData: INCLUIR });
      const corpo = await get(`/orders/2026-01-01/orders/${encodeURIComponent(orderId)}?${q}`);
      return corpo?.order ?? null;
    },
  };
}
