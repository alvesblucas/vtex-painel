// Gerador mínimo de .xlsx (sem biblioteca): várias abas, cabeçalho em negrito e congelado, filtro, dinheiro, data e
// largura das colunas. Texto vai como texto (inlineStr): conteúdo começando com = nunca vira fórmula.
const enc = new TextEncoder();
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
// Caracteres de controle não existem em XML 1.0: o Excel recusaria o arquivo.
const esc = (s) => String(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '').replace(/[&<>"]/g, (c) => ESC[c]);

// Estilos (cellXfs): posição na lista de estilosXml.
const E = { normal: 0, cab: 1, dinheiro: 2, data: 3, inteiro: 4, titulo: 5, nota: 6, dinheiroForte: 7, inteiroForte: 8, forte: 9 };
const FORTE = { dinheiro: E.dinheiroForte, inteiro: E.inteiroForte, texto: E.forte, data: E.data };

export function colunaLetra(i) {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

// Dia AAAA-MM-DD -> número de série do Excel.
export const serialData = (dia) => Math.round((Date.parse(`${dia}T00:00:00Z`) - Date.UTC(1899, 11, 30)) / 86_400_000);

// Nome de aba: até 31 caracteres, sem []:*?/\ e sem repetir (o Excel compara sem maiúsculas).
export function nomeAba(nome, usados = new Set()) {
  const base = String(nome).replace(/[[\]:*?/\\]/g, '-').replace(/^'+|'+$/g, '').trim().slice(0, 31) || 'Aba';
  let n = base;
  for (let i = 2; usados.has(n.toLowerCase()); i++) n = `${base.slice(0, 31 - ` (${i})`.length)} (${i})`;
  usados.add(n.toLowerCase());
  return n;
}

const texto = (ref, v, s) => `<c r="${ref}" s="${s}" t="inlineStr"><is><t xml:space="preserve">${esc(v)}</t></is></c>`;
function celula(ref, v, tipo, forte) {
  if (v === null || v === undefined || v === '') return '';
  const s = forte ? FORTE[tipo] ?? E.forte : E[tipo] ?? E.normal;
  if (tipo === 'dinheiro') return `<c r="${ref}" s="${s}"><v>${(v / 100).toFixed(2)}</v></c>`; // centavos -> reais
  if (tipo === 'inteiro') return `<c r="${ref}" s="${s}"><v>${v}</v></c>`;
  if (tipo === 'data') return `<c r="${ref}" s="${s}"><v>${serialData(v)}</v></c>`;
  return texto(ref, v, s);
}

// aba: { nome, notas?: [título, linha…], colunas: [{ titulo, chave, tipo?: texto|dinheiro|inteiro|data, largura? }], linhas, total?: linha }
function planilhaXml({ notas = [], colunas, linhas, total }) {
  const partes = [];
  let r = 0;
  notas.forEach((n, i) => partes.push(`<row r="${++r}">${texto(`A${r}`, n, i ? E.nota : E.titulo)}</row>`));
  if (notas.length) r++;
  const cab = ++r;
  partes.push(`<row r="${cab}">${colunas.map((c, i) => texto(colunaLetra(i) + cab, c.titulo, E.cab)).join('')}</row>`);
  const linha = (l, forte) => partes.push(`<row r="${++r}">${colunas.map((c, i) => celula(colunaLetra(i) + r, l[c.chave], c.tipo ?? 'texto', forte)).join('')}</row>`);
  for (const l of linhas) linha(l, false);
  const fim = r;
  if (total) linha(total, true);
  const ultima = colunaLetra(colunas.length - 1);
  return `${XML}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="${cab}" topLeftCell="A${cab + 1}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${colunas.map((c, i) => `<col min="${i + 1}" max="${i + 1}" width="${c.largura ?? 14}" customWidth="1"/>`).join('')}</cols><sheetData>${partes.join('')}</sheetData>${linhas.length ? `<autoFilter ref="A${cab}:${ultima}${fim}"/>` : ''}</worksheet>`;
}

const estilosXml = `${XML}<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="dd/mm/yyyy"/></numFmts><fonts count="4"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="14"/><name val="Calibri"/></font><font><i/><sz val="10"/><color rgb="FF666666"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFDCE6FF"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="10">${
  [[0, 0, 0], [0, 1, 2], [4, 0, 0], [164, 0, 0], [3, 0, 0], [0, 2, 0], [0, 3, 0], [4, 1, 0], [3, 1, 0], [0, 1, 0]]
    .map(([n, f, p]) => `<xf numFmtId="${n}" fontId="${f}" fillId="${p}" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1"/>`).join('')
}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;

const CRC = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
export function crc32(bytes) {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const comprimir = async (bytes) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer());

async function zip(arquivos) {
  const partes = [];
  const central = [];
  let pos = 0;
  for (const [nome, conteudo] of arquivos) {
    const n = enc.encode(nome);
    const cru = enc.encode(conteudo);
    const dados = await comprimir(cru);
    // versão, flags (nomes em UTF-8), método deflate, hora 0, data 01/01/1980, crc, tamanhos, nome
    const comum = new DataView(new ArrayBuffer(26));
    [[0, 20, 2], [2, 0x0800, 2], [4, 8, 2], [6, 0, 2], [8, 0x21, 2], [10, crc32(cru), 4], [14, dados.length, 4], [18, cru.length, 4], [22, n.length, 2], [24, 0, 2]]
      .forEach(([o, v, t]) => (t === 4 ? comum.setUint32(o, v, true) : comum.setUint16(o, v, true)));
    const cab = new Uint8Array(comum.buffer);
    partes.push(Uint8Array.of(0x50, 0x4b, 3, 4), cab, n, dados);
    const fim = new DataView(new ArrayBuffer(14)); // comentário, disco, atributos e a posição do arquivo
    fim.setUint32(10, pos, true);
    central.push(Uint8Array.of(0x50, 0x4b, 1, 2, 20, 0), cab, new Uint8Array(fim.buffer), n);
    pos += 30 + n.length + dados.length;
  }
  const tamCentral = central.reduce((s, p) => s + p.length, 0);
  const eocd = new DataView(new ArrayBuffer(22));
  eocd.setUint32(0, 0x06054b50, true);
  eocd.setUint16(8, arquivos.length, true);
  eocd.setUint16(10, arquivos.length, true);
  eocd.setUint32(12, tamCentral, true);
  eocd.setUint32(16, pos, true);
  const tudo = [...partes, ...central, new Uint8Array(eocd.buffer)];
  const saida = new Uint8Array(tudo.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of tudo) { saida.set(p, o); o += p.length; }
  return saida;
}

export async function criarXlsx(abas) {
  const usados = new Set();
  const nomes = abas.map((a) => nomeAba(a.nome, usados));
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const pacote = 'http://schemas.openxmlformats.org/package/2006';
  const tipo = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
  return zip([
    ['[Content_Types].xml', `${XML}<Types xmlns="${pacote}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${tipo}.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${tipo}.styles+xml"/>${abas.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="${tipo}.worksheet+xml"/>`).join('')}</Types>`],
    ['_rels/.rels', `${XML}<Relationships xmlns="${pacote}/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ['xl/workbook.xml', `${XML}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${rel}"><sheets>${nomes.map((n, i) => `<sheet name="${esc(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', `${XML}<Relationships xmlns="${pacote}/relationships">${abas.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${rel}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${abas.length + 1}" Type="${rel}/styles" Target="styles.xml"/></Relationships>`],
    ['xl/styles.xml', estilosXml],
    ...abas.map((a, i) => [`xl/worksheets/sheet${i + 1}.xml`, planilhaXml(a)]),
  ]);
}

export function baixarXlsx(nome, bytes) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  a.download = `${nome}.xlsx`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
