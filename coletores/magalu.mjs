// Cliente mínimo da API da Magalu (seller v1): SÓ LEITURA (GET) nas entregas e no histórico. O único POST é a
// renovação do token no ID Magalu, e o refresh token GIRA a cada uso (o anterior deixa de valer): o novo é gravado
// (gravarRefresh, no D1) ANTES de qualquer outra chamada. Credenciais e tokens nunca entram em mensagem de erro.
const TOKEN_URL = 'https://id.magalu.com/oauth/token';
const BASE = 'https://api.magalu.com';
const TENTATIVAS = 3; // tentativas no total por chamada (429, 5xx, timeout ou erro de rede repetem)
const TEMPO_LIMITE_MS = 10_000;
const POR_PAGINA = 50;
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));

export const DESCONECTADA = 'Magalu desconectada: a responsável legal precisa autorizar de novo (ver README)';

export const SEM_GRAVACAO = 'Magalu: o banco não aceitou gravação agora (limite do dia?); token NÃO renovado, a conexão continua valendo';

// testarGravacao (opcional): confere que o D1 aceita gravar ANTES de renovar. O refresh gira a cada uso; renovar sem
// conseguir gravar o novo desconecta a Magalu (aconteceu em 16/12 com o teto diário do D1 estourado).
export function criarMagalu({ clientId, clientSecret, lerRefresh, gravarRefresh, testarGravacao = null, base = BASE, fetch: f = globalThis.fetch, esperar = dormir, relogio = Date.now }) {
  for (const [nome, v] of [['MAGALU_CLIENT_ID', clientId], ['MAGALU_CLIENT_SECRET', clientSecret]]) {
    if (!String(v ?? '').trim()) throw new Error(`${nome} vazia`);
  }
  const stats = { consultas: 0, erros429: 0 };
  let token = null;

  const semResposta = (rotulo, e) => new Error(`${rotulo}: sem resposta (${e?.name === 'TimeoutError' || /timeout|abort/i.test(String(e?.message)) ? 'tempo esgotado' : 'erro de rede'})`);
  const esgotado = (parcial) => Object.assign(new Error('orçamento da Magalu esgotado'), { esgotado: true, parcial });
  const desconectada = () => Object.assign(new Error(DESCONECTADA), { desconectada: true });
  const pausa = (tentativa, r) => {
    const ra = Number(r?.headers?.get?.('retry-after'));
    return esperar(Number.isFinite(ra) && ra > 0 ? ra * 1000 : 1000 * (tentativa + 1));
  };

  async function renovar(refresh) {
    const corpo = new URLSearchParams({ grant_type: 'refresh_token', client_id: clientId, client_secret: clientSecret, refresh_token: refresh }).toString();
    for (let tentativa = 0; ; tentativa++) {
      const ultima = tentativa >= TENTATIVAS - 1;
      let r;
      try {
        r = await f(TOKEN_URL, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, body: corpo, signal: AbortSignal.timeout(TEMPO_LIMITE_MS) });
      } catch (e) {
        if (ultima) throw semResposta('token Magalu', e);
        await pausa(tentativa);
        continue;
      }
      // 400/401 = refresh inválido, vencido ou revogado. O corpo pode ecoar credenciais: nunca vai para a mensagem.
      if (r.status === 400 || r.status === 401) throw desconectada();
      if (r.status === 429 || r.status >= 500) {
        if (ultima) throw new Error(`token Magalu -> ${r.status} (tentativas esgotadas)`);
        await pausa(tentativa, r);
        continue;
      }
      if (!r.ok) throw new Error(`token Magalu -> ${r.status}`);
      const j = await r.json().catch(() => null);
      if (!j?.access_token || !j?.refresh_token) throw new Error('token Magalu: resposta sem access_token/refresh_token');
      return j;
    }
  }

  async function get(caminho, limite = Infinity) {
    if (!token) throw new Error('Magalu: entrar() antes de consultar');
    const rotulo = `GET ${caminho.split('?')[0].replace(/\/deliveries\/[^/]+/, '/deliveries/{id}')}`;
    for (let tentativa = 0; ; tentativa++) {
      const ultima = tentativa >= TENTATIVAS - 1;
      stats.consultas++;
      let r;
      try {
        r = await f(base + caminho, { method: 'GET', headers: { Accept: 'application/json', Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(TEMPO_LIMITE_MS) });
      } catch (e) {
        if (ultima) throw semResposta(rotulo, e);
        if (relogio() > limite) throw esgotado([]);
        await pausa(tentativa);
        continue;
      }
      if (r.status === 429 || r.status >= 500) {
        if (r.status === 429) stats.erros429++;
        if (ultima) throw new Error(`${rotulo} -> ${r.status} (tentativas esgotadas)`);
        if (relogio() > limite) throw esgotado([]);
        await pausa(tentativa, r);
        continue;
      }
      if (r.status === 401) throw desconectada();
      if (r.status === 404) return null;
      if (!r.ok) throw new Error(`${rotulo} -> ${r.status}`);
      const corpo = await r.json().catch(() => null);
      if (!corpo) throw new Error(`${rotulo}: resposta não é JSON`);
      return corpo;
    }
  }

  return {
    stats,
    // Renova o token e grava o refresh novo antes de qualquer GET. Sem refresh guardado: desconectada.
    async entrar() {
      const refresh = await lerRefresh();
      if (!String(refresh ?? '').trim()) throw desconectada();
      if (testarGravacao) {
        try {
          await testarGravacao();
        } catch {
          throw new Error(SEM_GRAVACAO);
        }
      }
      const j = await renovar(refresh);
      try {
        await gravarRefresh(j.refresh_token);
      } catch {
        throw new Error('Magalu: renovou o token mas não gravou o refresh novo no D1; pode ser preciso autorizar de novo (ver README)');
      }
      token = j.access_token;
    },
    // Entregas da mais recente para a mais antiga, 50 por página; para quando a página inteira for mais velha que
    // desdeIso (essa página fica de fora), sem links.next ou sem resultados. Orçamento esgotado: esgotado + parcial.
    async entregas({ desdeIso, prazoMs = Infinity } = {}) {
      const limite = relogio() + prazoMs;
      const desde = Date.parse(desdeIso);
      const saida = [];
      for (let offset = 0; ; offset += POR_PAGINA) {
        if (relogio() > limite) throw esgotado(saida);
        let corpo;
        try {
          corpo = await get(`/seller/v1/deliveries?_limit=${POR_PAGINA}&_offset=${offset}`, limite);
        } catch (e) {
          if (e.esgotado) throw esgotado(saida);
          e.parcial = saida;
          throw e;
        }
        const itens = corpo?.results ?? [];
        if (!itens.length) break;
        if (Number.isFinite(desde) && itens.every((e) => Date.parse(e.purchased_at) < desde)) break;
        saida.push(...itens.filter((e) => e?.id));
        if (!corpo?.meta?.links?.next) break;
      }
      return saida;
    },
    async historico(id) {
      const corpo = await get(`/seller/v1/deliveries/${encodeURIComponent(id)}/histories?_limit=50`);
      return corpo?.results ?? [];
    },
  };
}
