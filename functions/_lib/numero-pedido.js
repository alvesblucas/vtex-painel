// Número do pedido como aparece no extrato do canal: sem o prefixo do afiliado (ABC-), sem o -01 do desmembramento e
// sem o _DBA da Amazon. Usado pelo coletor (coluna `numero`) e pela busca da lista colada.
export const numeroDoPedido = (id) => String(id ?? '').trim().replace(/^[A-Z]{3}-(?=.)/i, '').replace(/_[A-Z]+$/i, '').replace(/-\d{2}$/, '').toUpperCase();
