const VISIO = 'http://schemas.microsoft.com/office/visio/2011/1/core';
const OFFICE_RELS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE_RELS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const VISIO_RELS = 'http://schemas.microsoft.com/visio/2010/relationships';

const xml = (text: string) => text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const cell = (name: string, value: number | string) => `<Cell N="${name}" V="${value}"/>`;
const relationships = (kind: string, target: string) =>
  `<Relationships xmlns="${PACKAGE_RELS}"><Relationship Id="rId1" Type="${VISIO_RELS}/${kind}" Target="${target}"/></Relationships>`;

function geometry(points: [number, number][], open: boolean) {
  return `<Section N="Geometry" IX="0">${open ? cell('NoFill', 1) : ''}${points.map(([x, y], index) =>
    `<Row T="${index === 0 ? 'MoveTo' : 'LineTo'}" IX="${index + 1}">${cell('X', x)}${cell('Y', y)}</Row>`).join('')}</Section>`;
}

function shape(id: number, x: number, y: number, width: number, height: number, body: string) {
  return `<Shape ID="${id}" Type="Shape">${cell('PinX', x)}${cell('PinY', y)}${cell('Width', width)}${cell('Height', height)}${cell('LocPinX', width / 2)}${cell('LocPinY', height / 2)}${body}</Shape>`;
}

/** Used by chat diagrams to generate an editable Visio drawing with text shapes and arrow lines. */
export async function buildVisioDrawing(
  nodes: { id: string; label: string }[],
  edges: { from: string; to: string }[],
): Promise<Blob> {
  const { default: JSZip } = await import('jszip');
  const zip = new JSZip();
  const width = 8.5;
  const height = Math.max(11, nodes.length * 1.4 + 1);
  const positions = new Map(nodes.map((node, index) => [node.id, height - 1 - index * 1.4]));
  const nodeWidth = 4;
  const nodeHeight = 0.8;
  const content = nodes.map((node, index) => shape(edges.length + index + 1, width / 2, positions.get(node.id)!, nodeWidth, nodeHeight,
    cell('FillForegnd', '#e7efff') + cell('FillPattern', 1) + cell('LineColor', '#31579e') + cell('LinePattern', 1) +
    geometry([[0, 0], [nodeWidth, 0], [nodeWidth, nodeHeight], [0, nodeHeight], [0, 0]], false) +
    `<Text>${xml(node.label)}</Text>`)).join('');
  const arrows = edges.map(({ from, to }, index) => {
    const a = positions.get(from)!;
    const b = positions.get(to)!;
    const adjacentDown = a > b && a - b < 1.5;
    const x = width / 2;
    const left = x - nodeWidth / 2;
    const right = x + nodeWidth / 2;
    const points: [number, number][] = adjacentDown
      ? [[x, a - nodeHeight / 2], [x, b + nodeHeight / 2]]
      : a > b ? [[right, a], [right + 0.7, a], [right + 0.7, b], [right, b]]
        : [[left, a], [left - 0.7, a], [left - 0.7, b], [left, b]];
    return shape(index + 1, width / 2, height / 2, width, height,
      cell('LineColor', '#516178') + cell('LinePattern', 1) + cell('EndArrow', 4) + geometry(points, true));
  }).join('');
  zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Override PartName="/visio/document.xml" ContentType="application/vnd.ms-visio.drawing.main+xml"/>' +
    '<Override PartName="/visio/pages/pages.xml" ContentType="application/vnd.ms-visio.pages+xml"/>' +
    '<Override PartName="/visio/pages/page1.xml" ContentType="application/vnd.ms-visio.page+xml"/></Types>');
  zip.file('_rels/.rels', relationships('document', 'visio/document.xml'));
  zip.file('visio/document.xml', `<VisioDocument xmlns="${VISIO}"/>`);
  zip.file('visio/_rels/document.xml.rels', relationships('pages', 'pages/pages.xml'));
  zip.file('visio/pages/_rels/pages.xml.rels', relationships('page', 'page1.xml'));
  zip.file('visio/pages/pages.xml', `<Pages xmlns="${VISIO}" xmlns:r="${OFFICE_RELS}"><Page ID="0" Name="Diagram" NameU="Diagram"><PageSheet>${cell('PageWidth', width)}${cell('PageHeight', height)}${cell('PageScale', 1)}${cell('DrawingScale', 1)}</PageSheet><Rel r:id="rId1"/></Page></Pages>`);
  zip.file('visio/pages/page1.xml', `<PageContents xmlns="${VISIO}" xml:space="preserve"><Shapes>${arrows}${content}</Shapes></PageContents>`);
  return zip.generateAsync({ type: 'blob', mimeType: 'application/vnd.ms-visio.drawing' });
}
