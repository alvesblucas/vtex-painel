// Texto livre da equipe: troca por *** o que parecer e-mail, CPF, CNPJ ou telefone, com qualquer separador e mesmo
// colado em letras. Ficam o código de atendimento (CLI + números) e as datas.
const EMAIL = /[^\s@]+@[^\s@]+\.[^\s@]+/g;
const FICA = /(CLI[\s-]?\d+|(?<!\d)\d{1,2}\/\d{1,2}(?:\/(?:\d{4}|\d{2}))?(?!\d))/i;
const DOCUMENTO = /\+?\(?\d(?:[\s().\/-]{0,3}\d){7,}/g; // 8 dígitos ou mais seguidos

export const mascarar = (texto, max = 200) => String(texto ?? '').replace(EMAIL, '***').split(FICA)
  .map((p, i) => (i % 2 ? p : p.replace(DOCUMENTO, '***'))).join('').replace(/\s+/g, ' ').trim().slice(0, max);
