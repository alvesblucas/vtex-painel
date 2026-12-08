// Marca ou desmarca um caso do site como conferido (qualquer pessoa com a aba Pedidos); fica na auditoria.
import { comandoAuditoria, invalido, lerCorpo, somenteChaves } from '../../../_lib/admin.js';
import { exigirAba } from '../../../_lib/permissoes.js';
import { json } from '../../../_lib/resposta.js';

// travado/sem rastreio: <pedido>:<etapa>; duplicado: dup:<pedido>+<pedido>[+...]
const CHAVE = /^(dup:[\w-]+(\+[\w-]+)+|[\w-]+:[a-z-]+)$/;

export async function onRequestPost(context) {
  exigirAba(context, 'pedidos');
  const corpo = await lerCorpo(context.request);
  somenteChaves(corpo, ['chave', 'conferido']);
  const { chave, conferido } = corpo;
  if (typeof chave !== 'string' || chave.length > 200 || !CHAVE.test(chave)) throw invalido('Caso inválido.');
  if (typeof conferido !== 'boolean') throw invalido('conferido deve ser verdadeiro ou falso.');
  const db = context.env.DB;
  const quem = context.data.eu.email;
  const quando = new Date().toISOString();
  const gravar = conferido
    ? db.prepare('INSERT INTO site_conferidos (chave, quem, quando) VALUES (?,?,?) ON CONFLICT(chave) DO UPDATE SET quem=excluded.quem, quando=excluded.quando').bind(chave, quem, quando)
    : db.prepare('DELETE FROM site_conferidos WHERE chave = ?').bind(chave);
  await db.batch([gravar, comandoAuditoria(db, { quem, acao: conferido ? 'site.conferido' : 'site.desconferido', alvo: chave })]);
  return json({ chave, conferido: conferido ? { quem, quando } : null });
}
