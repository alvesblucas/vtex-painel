// Expediente de uma fonte de coleta: dias da semana (0=dom..6=sáb) e janela local [inicio, fim).
// Módulo puro (sem DOM): usado pela tela (ui.js) e pelo servidor (functions/api/visao.js).

const minutos = (hhmm) => {
  const [h, m] = String(hhmm).split(':').map(Number);
  return h * 60 + m;
};

// true quando não há expediente definido ou quando agoraMs cai dentro dele no fuso da loja.
export function dentroDoExpediente(expediente, agoraMs, fusoHoras = -3) {
  if (!expediente) return true;
  const d = new Date(agoraMs + fusoHoras * 3600000);
  const dia = d.getUTCDay();
  const min = d.getUTCHours() * 60 + d.getUTCMinutes();
  return expediente.dias.includes(dia) && min >= minutos(expediente.inicio) && min < minutos(expediente.fim);
}
