// Carga da aba Conciliação para dias passados: relê os pedidos na OMS (só GET) e, com a Raia ligada, os valores do
// portal em todos os status. Pode repetir: só grava o que mudou.
// Uso: node coletores/carregar-conciliacao.mjs --config <caminho> --de AAAA-MM-DD --ate AAAA-MM-DD
import { writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { carregarConfig } from './config.mjs';
import { aplicarComRetentativa, criarD1Rest } from './d1.mjs';
import { criarRaia } from './raia.mjs';
import { criarVtex } from './vtex.mjs';
import { coletarDias, diasEntre, limparErro } from './coletar-pedidos.mjs';
import { pastaTemporaria } from './coletar-travados.mjs';
import { gravarValoresDaRaia } from './conciliacao-raia.mjs';

const DIA = /^\d{4}-\d{2}-\d{2}$/;
const STATUS_EXTRA = [4]; // status que a coleta normal não lê
const RAIA_BLOCO = 10; // dias por consulta ao portal

export function lerArgs(argv) {
  const a = {};
  for (let i = 0; i < argv.length; i += 2) a[argv[i]?.replace(/^--/, '')] = argv[i + 1];
  if (!a.config || !DIA.test(a.de ?? '') || !DIA.test(a.ate ?? '') || a.de > a.ate) {
    throw new Error('Uso: node coletores/carregar-conciliacao.mjs --config <caminho> --de AAAA-MM-DD --ate AAAA-MM-DD');
  }
  return { config: a.config, de: a.de, ate: a.ate };
}

export async function lerRaia(raia, status, dias) {
  const pedidos = new Map();
  for (const s of new Set([...status, ...STATUS_EXTRA])) {
    for (let i = 0; i < dias.length; i += RAIA_BLOCO) {
      const bloco = dias.slice(i, i + RAIA_BLOCO);
      for (const o of await raia.listar(s, bloco[0], bloco.at(-1))) pedidos.set(String(o.code), o);
    }
  }
  return [...pedidos.values()];
}

export async function carregar({ de, ate }, deps) {
  const { d1, aplicar, raia, cfg, log = console.log, agoraMs = Date.now() } = deps;
  const dias = diasEntre(de, ate);
  const contador = { erros: 0, naoAbertos: 0, parar: false };
  const r = await coletarDias(dias, { ...deps, contador }, { fonte: 'interno:conciliacao-carga' });
  log(`Pedidos: ${r.pedidos} em ${dias.length} dias, ${r.erros} erros.`);
  if (contador.conciliacao) throw new Error(`conciliação não gravada: ${contador.conciliacao}`);
  if (raia && cfg.rastreio?.raia) {
    const lidos = await lerRaia(raia, cfg.rastreio.raia.status, dias);
    const v = await gravarValoresDaRaia(lidos, { d1, aplicar, prefixo: cfg.rastreio.raia.prefixo, agoraMs, forcar: true });
    log(`Raia: ${lidos.length} lidos, ${v.gravados} gravados, ${v.semLigacao} sem ligação, ${v.divergentes} com líquido que não fecha.`);
  }
  return { ok: r.erros === 0 };
}

async function principal() {
  const args = lerArgs(process.argv.slice(2));
  const cfg = carregarConfig(args.config);
  const env = process.env;
  env.CLOUDFLARE_API_TOKEN ??= env.CF_API_TOKEN;
  env.CLOUDFLARE_ACCOUNT_ID ??= env.CF_ACCOUNT_ID;
  const r = await carregar(args, {
    cfg,
    vtex: criarVtex({ conta: env.VTEX_CONTA, appKey: env.VTEX_APP_KEY, appToken: env.VTEX_APP_TOKEN }),
    d1: criarD1Rest({ accountId: env.CF_ACCOUNT_ID, databaseId: env.CF_D1_ID, token: env.CF_API_TOKEN }),
    raia: cfg.rastreio?.raia ? criarRaia({ email: env.RAIA_EMAIL, apiKey: env.RAIA_API_KEY, storeKey: env.RAIA_STORE_KEY, base: env.RAIA_BASE || undefined }) : null,
    agora: () => new Date().toISOString(),
    aplicar: async (sql) => {
      const caminho = join(pastaTemporaria(), `painel-conciliacao-${Date.now()}-${process.pid}.sql`);
      writeFileSync(caminho, sql, 'utf8');
      try {
        await aplicarComRetentativa(caminho, env.D1_NOME || 'painel');
      } finally {
        try { unlinkSync(caminho); } catch { /* já removido */ }
      }
    },
  });
  if (!r.ok) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  principal().catch((e) => {
    const { env } = process;
    console.error(limparErro(e, [env.VTEX_APP_KEY, env.VTEX_APP_TOKEN, env.CF_API_TOKEN, env.RAIA_API_KEY, env.RAIA_STORE_KEY, env.RAIA_EMAIL]));
    process.exitCode = 1;
  });
}
