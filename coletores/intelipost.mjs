// Cliente mínimo da Intelipost: SÓ LEITURA (GET). A chave é de acesso total (cria e cancela envios), por isso
// este módulo não expõe nenhuma outra operação e a chave nunca entra em mensagem de erro.
import { envioDoPedido } from './rastreio-regras.mjs';

const BASE = 'https://api.intelipost.com.br/api/v1';
const CHAVE_OK = /^[\x21-\x7E]+$/;
const MAX_429 = 3;
const TEMPO_LIMITE_MS = 10_000; // por GET: a Intelipost travada não pode segurar o job
const ESPERA_MAX_S = 10; // 429 pedindo mais que isso encerra a rodada (o resto fica para a próxima)
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));

const desconhecido = (corpo) => corpo?.status === 'ERROR'
  && (corpo.messages ?? []).some((m) => /unknown|desconhecid|not\.found|nao\.encontrad/i.test(`${m?.key ?? ''} ${m?.text ?? ''}`));

export function criarIntelipost({ apiKey, fetch: f = globalThis.fetch, esperar = dormir }) {
  if (!CHAVE_OK.test(String(apiKey ?? ''))) throw new Error('INTELIPOST_API_KEY vazia ou inválida');
  const headers = { Accept: 'application/json', 'api-key': apiKey };
  const stats = { consultas: 0, erros429: 0 };
  const estado = { esgotado: false };
  const esgotar = () => {
    estado.esgotado = true;
    return new Error('limite da Intelipost');
  };

  // Devolve o corpo, ou null quando o pedido/NF não existe na Intelipost.
  async function get(caminho) {
    for (;;) {
      if (estado.esgotado) throw new Error('limite da Intelipost');
      stats.consultas++;
      const r = await f(BASE + caminho, { method: 'GET', headers, signal: AbortSignal.timeout(TEMPO_LIMITE_MS) });
      if (r.status === 429) {
        stats.erros429++;
        const reset = Number(r.headers.get('ratelimit-reset'));
        if (stats.erros429 >= MAX_429 || reset > ESPERA_MAX_S) throw esgotar();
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
    // `outros`: números alternativos do mesmo pedido (ex.: o do marketplace). Pela NF, só serve envio cujo número
    // bata com o pedido: NF repetida entre séries pode ser de outro cliente.
    async consultar(orderId, nf, outros = []) {
      const ids = [orderId, ...outros];
      const porPedido = await get(`/shipment_order/${encodeURIComponent(orderId)}`);
      if (porPedido?.content) return { envio: porPedido.content, via: 'pedido' };
      if (!nf) return { envio: null, via: null };
      const porNf = await get(`/shipment_order/invoice/${encodeURIComponent(nf)}`);
      const envio = envioDoPedido(porNf?.content, ids);
      return envio ? { envio, via: 'nf' } : { envio: null, via: null };
    },
  };
}
