import { test } from 'node:test';
import assert from 'node:assert/strict';
import { filtrar, linhaComprar, formPedido, linhaPedidoFeito, linhaVoltou, itensCartoesEstoque, itensSubEstoque, COLUNAS_CSV, classeDias } from '../public/js/views/estoque.js';
import { csvTexto } from '../public/js/ui.js';

const item = (over = {}) => ({
  posicao: 1, produto_id: '10', nome: 'Seringa <10 ml>', marca: 'Marca B', ref: 'SR-10', ean: '7890000000028',
  categoria: 'Descartáveis > Seringas', preco: 5400, url: 'https://loja/seringa/p', dias: 46, texto_dias: '46 dias', ...over,
});

test('filtrar: busca sem acento e maiúsculas em nome, ref e EAN; marca e categoria exatas', () => {
  const lista = [item(), item({ produto_id: '11', nome: 'Máscara cirúrgica', marca: 'Marca C', ref: 'MC-50', ean: '111', categoria: 'Descartáveis > Máscaras' })];
  assert.deepEqual(filtrar(lista, { busca: 'SERINGA' }).map((i) => i.produto_id), ['10']);
  assert.deepEqual(filtrar(lista, { busca: 'mascara' }).map((i) => i.produto_id), ['11']);
  assert.deepEqual(filtrar(lista, { busca: '0028' }).map((i) => i.produto_id), ['10']);
  assert.deepEqual(filtrar(lista, { busca: 'mc-50' }).map((i) => i.produto_id), ['11']);
  assert.deepEqual(filtrar(lista, { marca: 'Marca C' }).map((i) => i.produto_id), ['11']);
  assert.deepEqual(filtrar(lista, { categoria: 'Descartáveis > Seringas' }).map((i) => i.produto_id), ['10']);
  assert.equal(filtrar(lista, {}).length, 2);
});

test('classeDias: vermelho a partir de 30, amarelo a partir de 7', () => {
  assert.equal(classeDias(30), 'dias erro');
  assert.equal(classeDias(7), 'dias aviso');
  assert.equal(classeDias(6), 'dias');
  assert.equal(classeDias(null), 'dias');
});

test('linhaComprar escapa o nome, mostra ref/EAN, preço, dias e o botão', () => {
  const html = linhaComprar(item());
  assert.match(html, /Seringa &lt;10 ml&gt;/);
  assert.doesNotMatch(html, /<10 ml>/);
  assert.match(html, /SR-10/);
  assert.match(html, /7890000000028/);
  assert.match(html, /R\$ 54,00/);
  assert.match(html, /class="dias erro">46 dias/);
  assert.match(html, /data-acao="abrir" data-id="10"/);
});

test('formPedido: data com min/max (hoje −7 e +365), obs até 200 e botões', () => {
  const html = formPedido(item(), '2026-12-08');
  assert.match(html, /type="date"[^>]*min="2026-12-01"[^>]*max="2027-12-08"/);
  assert.match(html, /required/);
  assert.match(html, /maxlength="200"/);
  assert.match(html, /data-acao="salvar" data-id="10"/);
  assert.match(html, /data-acao="cancelar"/);
  const editar = formPedido({ ...item(), previsao: '2026-12-20', obs: 'Pedido "4512"' }, '2026-12-08');
  assert.match(editar, /value="2026-12-20"/);
  assert.match(editar, /value="Pedido &quot;4512&quot;"/);
});

test('linhaPedidoFeito: situação, quem (antes do @), obs, fora do site e ações', () => {
  const base = { produto_id: '2', nome: 'Gaze', marca: 'M', ref: 'GZ', url: 'u', previsao: '2026-12-05', obs: 'Pedido 4490', quem: 'compras@exemplo.com', quando: '2026-12-01T12:00:00.000Z', texto_dias: '21 dias', fora_do_site: false };
  const atrasado = linhaPedidoFeito({ ...base, situacao: 'atrasado', dias_situacao: 3 });
  assert.match(atrasado, /Atrasado 3 dias/);
  assert.match(atrasado, /compras · 01\/12/);
  assert.doesNotMatch(atrasado, /@exemplo/);
  assert.match(atrasado, /Pedido 4490/);
  assert.match(atrasado, /data-acao="editar" data-id="2"/);
  assert.match(atrasado, /data-acao="desfazer" data-id="2"/);
  assert.match(linhaPedidoFeito({ ...base, situacao: 'atrasado', dias_situacao: 1 }), /Atrasado 1 dia</);
  assert.match(linhaPedidoFeito({ ...base, situacao: 'chega', dias_situacao: 0 }), /Chega hoje/);
  assert.match(linhaPedidoFeito({ ...base, situacao: 'chega', dias_situacao: 2 }), /Chega em 2 dias/);
  assert.match(linhaPedidoFeito({ ...base, situacao: 'no_prazo', dias_situacao: 12 }), /No prazo/);
  assert.match(linhaPedidoFeito({ ...base, situacao: 'no_prazo', dias_situacao: 12, fora_do_site: true, texto_dias: null }), /fora do site/);
});

test('linhaVoltou mostra a data e se tinha pedido feito', () => {
  assert.match(linhaVoltou({ produto_id: '7', nome: 'P7', voltou: '2026-12-07', tinha_pedido: true, previsao: '2026-12-09' }), /07\/12.*pedido feito \(previsão 09\/12\)/s);
  assert.doesNotMatch(linhaVoltou({ produto_id: '8', nome: 'P8', voltou: '2026-11-28', tinha_pedido: false }), /pedido feito/);
});

test('cartões: com coleta mostra números; sem coleta mostra —', () => {
  const c = { falta_pedir: 38, zerados_30: 11, pedido_feito: 14, atrasados: 3, voltaram_7: 9 };
  const com = itensCartoesEstoque(c, true);
  assert.deepEqual(com.map((i) => i.rotulo), ['Falta pedir', 'Zerados há +30 dias', 'Pedido feito', 'Voltaram ao estoque']);
  assert.equal(com[0].valor, '38');
  assert.match(com[2].sub, /3 com chegada atrasada/);
  assert.ok(itensCartoesEstoque({}, false).every((i) => i.valor === '—'));
});

test('itensSubEstoque: Comprar em alerta, Pedido feito e Voltaram com número', () => {
  assert.deepEqual(itensSubEstoque({ comprar: 38, pedido_feito: 14, voltaram: 9 }), [
    { id: 'comprar', rotulo: 'Comprar', n: 38, alerta: true },
    { id: 'pedido-feito', rotulo: 'Pedido feito', n: 14 },
    { id: 'voltaram', rotulo: 'Voltaram ao estoque', n: 9 },
  ]);
  assert.equal(itensSubEstoque(null)[0].n, undefined);
});

test('planilha de compras: colunas na ordem da tabela, preço em reais e EAN como texto', () => {
  const texto = csvTexto(COLUNAS_CSV.comprar, [item()]);
  const [cab, linha] = texto.replace(/^﻿/, '').split('\r\n');
  assert.equal(cab, '"#";"Produto";"Marca";"Categoria";"Ref";"EAN";"Preço";"Sem estoque há";"Link"');
  assert.match(linha, /"54,00"/);
  assert.match(linha, /"7890000000028"/);
});
