// Expediente de uma fonte de coleta: dias da semana (0=dom..6=sáb) e janela local [inicio, fim).
// Módulo puro (sem DOM): usado pela tela (ui.js) e pelo servidor (functions/api/visao.js).

const minutos = (hhmm) => {
  const [h, m] = String(hhmm).split(':').map(Number);
  return h * 60 + m;
};

// true quando não há expediente definido ou quando agoraMs cai dentro dele no fuso da loja.
const HORA = /^([01]\d|2[0-3]):[0-5]\d$/;

// Expediente inválido é tratado como ausente (a validação rigorosa fica em coletores/config.mjs).
function valido(e) {
  return (
    e !== null && typeof e === 'object' &&
    Array.isArray(e.dias) && e.dias.length > 0 && e.dias.every((d) => Number.isInteger(d) && d >= 0 && d <= 6) &&
    typeof e.inicio === 'string' && typeof e.fim === 'string' &&
    HORA.test(e.inicio) && HORA.test(e.fim) && e.inicio < e.fim
  );
}

export function dentroDoExpediente(expediente, agoraMs, fusoHoras = -3) {
  if (!valido(expediente)) return true;
  const d = new Date(agoraMs + fusoHoras * 3600000);
  const dia = d.getUTCDay();
  const min = d.getUTCHours() * 60 + d.getUTCMinutes();
  return expediente.dias.includes(dia) && min >= minutos(expediente.inicio) && min < minutos(expediente.fim);
}
