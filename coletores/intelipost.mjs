// Cliente mínimo da Intelipost: SÓ LEITURA (GET). A chave é de acesso total (cria e cancela envios), por isso
// este módulo não expõe nenhuma outra operação e a chave nunca entra em mensagem de erro.
const BASE = 'https://api.intelipost.com.br/api/v1';
const CHAVE_OK = /^[\x21-\x7E]+$/;
const MAX_429 = 3;
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));

const desconhecido = (corpo) => corpo?.status === 'ERROR'
  && (corpo.messages ?? []).some((m) => /unknown|desconhecid|not\.found|nao\.encontrad/i.test(`${m?.key ?? ''} ${m?.text ?? ''}`));

export function criarIntelipost({ apiKey, fetch: f = globalThis.fetch, esperar = dormir }) {
  if (!CHAVE_OK.test(String(apiKey ?? ''))) throw new Error('INTELIPOST_API_KEY vazia ou inválida');
  const headers = { Accept: 'application/json', 'api-key': apiKey };
  const stats = { consultas: 0, erros429: 0 };
  const estado = { esgotado: false };

  // Devolve o corpo, ou null quando o pedido/NF não existe na Intelipost.
  async function get(caminho) {
    for (;;) {
      if (estado.esgotado) throw new Error('limite da Intelipost');
      stats.consultas++;
      const r = await f(BASE + caminho, { method: 'GET', headers });
      if (r.status === 429) {
        stats.erros429++;
        if (stats.erros429 >= MAX_429) {
          estado.esgotado = true;
          throw new Error('limite da Intelipost');
        }
        const reset = Number(r.headers.get('ratelimit-reset'));
        await esperar(reset > 0 ? reset * 1000 : 5000);
        continue;
      }
      const corpo = await r.json().catch(() => null);
      if (r.status === 404 || desconhecido(corpo)) return null;
      if (!r.ok) throw new Error(`GET ${caminho} -> ${r.status}`);
      return corpo;
    }
  }

  return {
    stats,
    get esgotado() { return estado.esgotado; },
    async consultar(orderId, nf) {
      const porPedido = await get(`/shipment_order/${encodeURIComponent(orderId)}`);
      if (porPedido?.content) return { envio: porPedido.content, via: 'pedido' };
      if (!nf) return { envio: null, via: null };
      const porNf = await get(`/shipment_order/invoice/${encodeURIComponent(nf)}`);
      const lista = Array.isArray(porNf?.content) ? porNf.content : porNf?.content ? [porNf.content] : [];
      if (!lista.length) return { envio: null, via: null };
      return { envio: lista.find((e) => e?.order_number === orderId) ?? lista[0], via: 'nf' };
    },
  };
}
