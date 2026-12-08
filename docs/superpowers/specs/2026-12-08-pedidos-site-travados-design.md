# Pedidos do site no painel: travados, sem rastreio e duplicados

Data: 08/12/2026 · Status: aguardando aprovação do usuário

## Por quê
A equipe do e-commerce quer acompanhar tudo no painel, em vez de issues e e-mails espalhados. Hoje os pedidos
**do site** (canal 1) travados ou duplicados são avisados pela automação "Pedidos travados e duplicados"
(`bisturi-automacoes`, `pedidos-travados.yml` + `scripts/pedidos-regras.mjs`): comentário na issue #25 e
e-mail a cada caso novo, de hora em hora, com uma tarefa do Windows reforçando o agendamento. Quem resolve é a
própria equipe do e-commerce. Juntar a coleta com a do despacho (a cada 30 min) também elimina uma execução
separada do GitHub Actions (~240 min/mês, com a cota grátis de 2.000 apertada).

## Metas
- A aba **Pedidos** mostra, além do "Falta faturar" dos marketplaces, uma parte **Pedidos do site** com:
  travados (integração ou manuseio), faturados sem rastreio e possíveis duplicados, cada um com link para o
  pedido no Admin da VTEX.
- Um **número no item "Pedidos" do menu** quando houver caso do site (travado, sem rastreio ou duplicado),
  visível de qualquer aba.
- A coleta roda **no mesmo job** do despacho (`painel-despacho.yml`), a cada 30 min no expediente.
- Ao final, a automação antiga é aposentada: workflow `pedidos-travados.yml`, tarefa do Windows
  "Bisturi - Pedidos travados", issue #25 (fechada com um comentário apontando o painel) e a linha do vigia.

## Não-metas
- **Sem e-mail e sem issue** para os casos do site (decisão do usuário 08/12: "vai estar integrado no painel").
  O despacho dos marketplaces continua como está (issue #43 + e-mail).
- Não muda nenhuma regra de 29/10 (limites, expediente, Azul, duplicado).
- Não trata pedidos de marketplace aqui (isso é o despacho).

## Anti-metas (seria fracasso mesmo funcionando)
- Gravar dado pessoal no banco do painel (CPF, e-mail, nome do cliente). O CPF/e-mail só é usado em memória
  para achar duplicados, como hoje.
- Uma falha da coleta do site derrubar a do despacho, ou o contrário.
- Caso sumir do painel sem ter sido resolvido (perder o aviso que o e-mail dava).
- O número do menu ficar sempre aceso por casos já vistos (por isso o "Conferido").

## Regras (portadas sem mudança de `scripts/pedidos-regras.mjs`, com os 14 testes)
- **Horas úteis:** seg–sex 8h–18h, sáb 9h–13h, horário de Brasília, sem feriados nacionais (BrasilAPI; se cair,
  conta como dia útil).
- **Travado:** mais de 1h útil em `payment-approved`, `ready-for-handling` ou `waiting-for-sellers-confirmation`;
  mais de 6h úteis em `handling`. Conta desde `lastChange`. Pedidos em aberto criados nos últimos 30 dias.
- **Faturado sem rastreio:** só transportadora externa, mais de 3h úteis depois da emissão da NF, faturados dos
  últimos 10 dias. Bisturi Express e retirada não entram. **Azul Cargo** entra só numa contagem.
- **Duplicado:** mesmo cliente (CPF/CNPJ, ou e-mail sem documento), mesmos itens e quantidades, menos de 24h
  entre um e outro, nenhum cancelado; olhando as últimas 48h.

## Abordagens consideradas
1. **Coletor próprio no produto, como segundo passo do job do despacho (ESCOLHIDA pelo usuário).** Regras e
   testes vão para `coletores/travados-regras.mjs`; `coletores/coletar-travados.mjs` grava no D1. Uma execução
   só, lógicas separadas, mesmo padrão do despacho.
2. Uma coleta só para site e marketplaces (o coletor do despacho lê tudo). Menos chamadas à VTEX, mas amarra as
   duas lógicas: um erro numa derruba a outra. Descartada.
3. Manter o script antigo gravando no D1. Rápido, mas a regra fica fora do produto e continuam duas execuções.
   Descartada.

## Como fica

### Banco (migração 0007)
- `site_casos`: a lista atual, **substituída a cada coleta** (DELETE + insert na mesma aplicação, como
  `despacho_aberto`). Colunas: `pedido_id`, `tipo` (`travado` | `sem_rastreio` | `duplicado`), `etapa`
  (status da OMS, ou vazio no duplicado), `horas` (horas úteis paradas, no momento da coleta), `desde`
  (ISO: `lastChange` ou emissão da NF; no duplicado, a criação do pedido), `frete` (nome do SLA, só sem rastreio),
  `grupo` (no duplicado: id do grupo, ex. os ids do grupo unidos por `+`), `minutos` (duplicado: diferença entre
  o primeiro e o último), `atualizado`. Chave: (`pedido_id`, `tipo`).
- `site_resolvidos`: faturados que já têm rastreio ou são entrega própria, para não reabrir o detalhe a cada
  coleta (equivale ao `resolvidos` do estado atual). Colunas: `pedido_id` PK, `faturado` (ISO). Limpa o que saiu
  da janela de 10 dias.
- Contagem da Azul: na própria `coletas` (fonte `travados`, campo `registros` = total de casos) não cabe;
  **chamada do construtor**: uma linha extra em `site_casos` com `tipo = 'azul'` e `horas` = contagem, ou uma
  tabela pequena de resumo. O painel mostra "Azul Cargo: N sem rastreio (problema conhecido)".
- `coletas`: fonte `travados`, para o "Atualizado às" e para a saúde da coleta.
- `site_conferidos` (decisão do usuário 08/12, opção B): `chave` PK, `quem` (e-mail de quem marcou), `quando`.
  A chave segue a do aviso antigo: travado/sem rastreio = `<pedido>:<etapa>` (nova etapa = chave nova, volta a
  contar); duplicado = `dup:<ids do grupo unidos por +>`. **Não** é apagada pela coleta; limpar chaves com mais
  de 30 dias (chamada do construtor de onde).

### Coletor (`coletores/coletar-travados.mjs`)
- Mesmo esqueleto de `coletar-despacho.mjs`: `criarVtex`, `criarD1Rest`, `aplicarComRetentativa`,
  `registrarColeta` (ok/erro), `limparErro`, feriados por `criarFeriados`.
- **Pedido do site = `salesChannelId` igual a `cfg.canalSite` ("1")**, exatamente o filtro do script atual (não
  olha afiliado). Os marketplaces não caem no canal 1 hoje (o despacho e o travados já rodam sem sobreposição),
  então não há caso em dobro. Pedidos de afiliado no canal 1 (GSM/FBX = "Site") entram, como hoje.
- Pedido cujo detalhe falhou nesta coleta **mantém a linha da coleta anterior** em `site_casos` (não some por
  falha passageira). Fora isso, as janelas são as de hoje (30 dias em aberto, 10 dias faturados, 48h duplicados):
  o caso sai do painel quando sai da janela, igual ao alcance do script atual. Limites e expediente: constantes do módulo de regras
  (como hoje); **chamada do construtor** levar para o config se for simples.
- Erro de detalhe por pedido não derruba a coleta (pula e loga só o número); se mais da metade falhar, a coleta
  falha e grava `ok = 0`.
- Log só com número do pedido, etapa e horas (nada de cliente).
- Sem `--saida-novos` e sem `novos=` no GITHUB_OUTPUT (não há aviso fora do painel).

### Workflow (`bisturi-automacoes/.github/workflows/painel-despacho.yml`)
- Novo passo "Coletar pedidos do site" logo depois de "Coletar despacho", com
  `if: ${{ !cancelled() }}` (roda mesmo se o despacho falhar) e os mesmos segredos. O passo proposital
  "Avisar por e-mail" do despacho continua sendo o último.
- O vigia (`scripts/vigia-regras.mjs`) deixa de conferir "Pedidos travados". Se o passo novo falhar, o job do
  despacho falha numa etapa que não é a proposital ("Avisar por e-mail"), e o vigia do "Painel (despacho)" já
  acusa. Além disso, `agenda.travados` no config (`horasMax: 2`, mesmo expediente do despacho) para o painel
  mostrar "coleta atrasada" na parte do site, como faz no despacho.
- **Disparo confiável:** a tarefa do Windows "Bisturi - Prazo de despacho" já dispara o `painel-despacho.yml` a
  cada 30 min no expediente; como a coleta do site vai no mesmo job, ela herda esse disparo. A tarefa
  "Bisturi - Pedidos travados" pode ser removida sem perda.

### API
- `GET /api/pedidos/site` (permissão da aba `pedidos`): `{ casos: [...], azul, contagem: { travado, sem_rastreio,
  duplicado }, atualizado }`. Duplicados agrupados por `grupo`.
- Para o número do menu: `GET /api/pedidos/site/contagem` leve (só o total), ou o total dentro de `/api/eu`;
  **chamada do construtor**, preferindo não pesar o `/api/eu`.
- Link do Admin: `https://<conta>.myvtex.com/admin/orders/<id>`; a conta vem do ambiente/config do produto
  (**chamada do construtor** de onde ler; hoje a conta é `tfchmj`).

### Conferido (opção B)
- Cada caso (linha de travado/sem rastreio, ou grupo de duplicado) tem um botão **Conferido**. Marcado, o caso
  continua na lista em cinza ("Conferido por Fulano às 14:10") e **deixa de contar** nos cartões de pendência e no
  número do menu. Botão **Desfazer** no mesmo lugar.
- `POST /api/pedidos/site/conferido` `{ chave, conferido: true|false }`, permissão da aba `pedidos` (qualquer
  pessoa da aba pode marcar). Grava/apaga em `site_conferidos` e registra na auditoria do painel, se o padrão
  existente permitir sem esforço (chamada do construtor).
- `GET /api/pedidos/site` devolve `conferido: { quem, quando } | null` em cada caso.

### Tela (aba Pedidos)
Parte nova **acima** do "Falta faturar", porque é para onde o número do menu leva:

```
Pedidos do site                                        Atualizado às 14:37
[ Travados 2 ]  [ Sem rastreio 1 ]  [ Duplicados 1 ]
Pedido              Caso                         Parado há      Desde
1672001026661-01 ↗  Pronto p/ manuseio (Winthor)  1,5h úteis    08/12 12:10
1671998877665-01 ↗  Em manuseio (separação/NF)    6,2h úteis    08/12 08:05
1671234567890-01 ↗  Faturado sem rastreio (Jadlog) 3,4h úteis    08/12 09:40
Possíveis duplicados (confira antes de cancelar)
1672001026661-01 ↗ e 1672221027098-01 ↗ — 22h00 de diferença
Azul Cargo: 4 faturados sem rastreio (problema conhecido da integração)
```
- Sem casos: "Nenhum pedido do site travado, sem rastreio ou duplicado." (e o "Atualizado às").
- Sem coleta ainda: mesma mensagem do despacho ("Coleta ... ainda não concluída").
- Visual igual ao resto da aba (cartões `c5`/pílulas, `tabela-despacho`).

### Número no menu
- Item "Pedidos" ganha um selo com o total de casos do site **não conferidos** (travado + sem rastreio +
  duplicados contados por grupo; Azul não conta). Zero: sem selo.
- Atualiza ao abrir o painel, ao trocar de aba e a cada 5 min com a página aberta (a coleta é de 30 em 30 min).
- Só para quem tem a aba `pedidos`.

## Ordem de entrada no ar
1. Produto: migração 0007 + regras + coletor + API + tela + selo, testes; versão **0.11.0**; PR, tag.
2. Instância: `PAINEL_VERSAO=v0.11.0`, deploy, conferir migração no D1 remoto; PR no `bisturi-automacoes` com o
   passo novo no workflow. Rodar uma vez e comparar com a última execução do "Pedidos travados" (mesmos casos).
3. Aposentar o antigo (cada um com OK do usuário): desativar e remover `pedidos-travados.yml` e suas regras,
   tirar do vigia e do README, `Unregister-ScheduledTask 'Bisturi - Pedidos travados'`, fechar a issue #25 com
   link para o painel.

## Para o construtor decidir
Os itens marcados como **chamada do construtor** acima, mais nomes de funções/arquivos e o texto exato das
mensagens, desde que sigam o tom do resto do painel.
