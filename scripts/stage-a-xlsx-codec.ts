/**
 * Zero-dependency OOXML `.xlsx` writer and reader built on `node:zlib` and a
 * local CRC32 ZIP implementation. Writes inline strings, frozen header panes,
 * column widths, list validations, and a small deterministic style palette.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { deflateRawSync, inflateRawSync } from "node:zlib";

export type XlsxCellValue = string | number | null;
export type XlsxCellStyle =
  | "default"
  | "header"
  | "input"
  | "rtl"
  | "rtl_bold"
  | "title"
  | "note";
export type XlsxValidation = { sqref: string; formulaListCsv: string };
export type XlsxSheetInput = {
  name: string;
  columns: { header: string; width: number; style?: XlsxCellStyle }[];
  rows: { value: XlsxCellValue; style?: XlsxCellStyle }[][];
  freezeTopRow?: boolean;
  validations?: XlsxValidation[];
};

type ZipEntry = { name: string; data: Buffer };
const STYLE_INDEX: Record<XlsxCellStyle, number> = {
  default: 0,
  header: 1,
  input: 2,
  rtl: 3,
  rtl_bold: 4,
  title: 5,
  note: 6,
};
const DOS_TIME = 0;
const DOS_DATE = ((2026 - 1980) << 9) | (12 << 5) | 9;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1)
      c = (c & 1) === 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function buildZip(entries: readonly ZipEntry[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8");
    const compressed = deflateRawSync(entry.data);
    const crc = crc32(entry.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, name, compressed);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(DOS_TIME, 12);
    central.writeUInt16LE(DOS_DATE, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(entry.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, name);
    offset += local.length + name.length + compressed.length;
  }
  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

function escapeXml(value: string): string {
  return value
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function columnName(index: number): string {
  let n = index + 1;
  let name = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    name = String.fromCharCode(65 + rem) + name;
    n = Math.floor((n - 1) / 26);
  }
  return name;
}

function cellXml(
  columnIndex: number,
  rowIndex: number,
  value: XlsxCellValue,
  style: XlsxCellStyle,
): string {
  const ref = `${columnName(columnIndex)}${rowIndex}`;
  const s = STYLE_INDEX[style];
  if (value === null || value === "") return `<c r="${ref}" s="${s}"/>`;
  if (typeof value === "number") {
    return Number.isFinite(value)
      ? `<c r="${ref}" t="n" s="${s}"><v>${value}</v></c>`
      : `<c r="${ref}" s="${s}"/>`;
  }
  return `<c r="${ref}" t="inlineStr" s="${s}"><is><t xml:space="preserve">${escapeXml(value)}</t></is></c>`;
}

function buildSheetXml(sheet: XlsxSheetInput): string {
  const rowXml: string[] = [];
  rowXml.push(
    `<row r="1">${sheet.columns.map((column, index) => cellXml(index, 1, column.header, "header")).join("")}</row>`,
  );
  sheet.rows.forEach((row, rowIndex) => {
    const cells = sheet.columns
      .map((column, columnIndex) => {
        const cell = row[columnIndex] ?? { value: null };
        return cellXml(
          columnIndex,
          rowIndex + 2,
          cell.value,
          cell.style ?? column.style ?? "default",
        );
      })
      .join("");
    rowXml.push(`<row r="${rowIndex + 2}">${cells}</row>`);
  });
  const maxRow = sheet.rows.length + 1;
  const maxCol = Math.max(1, sheet.columns.length);
  const dimension = `<dimension ref="A1:${columnName(maxCol - 1)}${maxRow}"/>`;
  const sheetViews = sheet.freezeTopRow
    ? '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>'
    : "";
  const cols = sheet.columns
    .map((column, index) => {
      const width = Math.min(255, Math.max(1, column.width));
      return `<col min="${index + 1}" max="${index + 1}" width="${width}" customWidth="1"/>`;
    })
    .join("");
  const validations =
    sheet.validations && sheet.validations.length > 0
      ? `<dataValidations count="${sheet.validations.length}">${sheet.validations
          .map((validation) => {
            if (validation.formulaListCsv.length > 250)
              throw new Error(
                `List validation exceeds 250 characters: ${validation.sqref}`,
              );
            return `<dataValidation type="list" allowBlank="1" showDropDown="0" sqref="${escapeXml(validation.sqref)}"><formula1>&quot;${escapeXml(validation.formulaListCsv)}&quot;</formula1></dataValidation>`;
          })
          .join("")}</dataValidations>`
      : "";
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${dimension}${sheetViews}${cols ? `<cols>${cols}</cols>` : ""}<sheetData>${rowXml.join("")}</sheetData>${validations}</worksheet>`;
}

const STYLES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<fonts count="5"><font><sz val="11"/><name val="Calibri"/><color rgb="FF1F2937"/></font><font><b/><sz val="11"/><name val="Calibri"/><color rgb="FFFFFFFF"/></font><font><b/><sz val="13"/><name val="Calibri"/><color rgb="FF1E3A5F"/></font><font><i/><sz val="10"/><name val="Calibri"/><color rgb="FF64748B"/></font><font><b/><sz val="11"/><name val="Calibri"/><color rgb="FF1F2937"/></font></fonts>
<fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF1E3A5F"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFFFBEB"/><bgColor indexed="64"/></patternFill></fill></fills>
<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left style="thin"><color rgb="FFCBD5E1"/></left><right style="thin"><color rgb="FFCBD5E1"/></right><top style="thin"><color rgb="FFCBD5E1"/></top><bottom style="thin"><color rgb="FFCBD5E1"/></bottom><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="7">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>
<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
<xf numFmtId="0" fontId="0" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="top" wrapText="1"/></xf>
<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="top" wrapText="1" readingOrder="2"/></xf>
<xf numFmtId="0" fontId="4" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="top" wrapText="1" readingOrder="2"/></xf>
<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>
<xf numFmtId="0" fontId="3" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment horizontal="left" vertical="top" wrapText="1"/></xf>
</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;

function contentTypesXml(sheetCount: number): string {
  const overrides = Array.from(
    { length: sheetCount },
    (_, index) =>
      `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
  ).join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${overrides}</Types>`;
}

function workbookXml(sheets: readonly XlsxSheetInput[]): string {
  const entries = sheets
    .map(
      (sheet, index) =>
        `<sheet name="${escapeXml(sheet.name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`,
    )
    .join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${entries}</sheets></workbook>`;
}

function workbookRelsXml(sheetCount: number): string {
  const sheets = Array.from(
    { length: sheetCount },
    (_, index) =>
      `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`,
  ).join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets}<Relationship Id="rId${sheetCount + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`;
}

const ROOT_RELS_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`;

export function buildXlsxBuffer(sheets: readonly XlsxSheetInput[]): Buffer {
  if (sheets.length === 0)
    throw new Error("At least one worksheet is required");
  const entries: ZipEntry[] = [
    {
      name: "[Content_Types].xml",
      data: Buffer.from(contentTypesXml(sheets.length), "utf8"),
    },
    { name: "_rels/.rels", data: Buffer.from(ROOT_RELS_XML, "utf8") },
    { name: "xl/workbook.xml", data: Buffer.from(workbookXml(sheets), "utf8") },
    {
      name: "xl/_rels/workbook.xml.rels",
      data: Buffer.from(workbookRelsXml(sheets.length), "utf8"),
    },
    { name: "xl/styles.xml", data: Buffer.from(STYLES_XML, "utf8") },
  ];
  sheets.forEach((sheet, index) =>
    entries.push({
      name: `xl/worksheets/sheet${index + 1}.xml`,
      data: Buffer.from(buildSheetXml(sheet), "utf8"),
    }),
  );
  return buildZip(entries);
}

export function writeXlsxFile(
  filePath: string,
  sheets: readonly XlsxSheetInput[],
): void {
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, buildXlsxBuffer(sheets));
}

function readZipEntries(buffer: Buffer): Map<string, Buffer> {
  let eocd = -1;
  for (let i = buffer.length - 22; i >= 0; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0)
    throw new Error("Invalid xlsx: end of central directory not found");
  const count = buffer.readUInt16LE(eocd + 10);
  let pointer = buffer.readUInt32LE(eocd + 16);
  const entries = new Map<string, Buffer>();
  for (let index = 0; index < count; index += 1) {
    if (buffer.readUInt32LE(pointer) !== 0x02014b50)
      throw new Error("Invalid xlsx: central directory signature mismatch");
    const method = buffer.readUInt16LE(pointer + 10);
    const compressedSize = buffer.readUInt32LE(pointer + 20);
    const nameLength = buffer.readUInt16LE(pointer + 28);
    const extraLength = buffer.readUInt16LE(pointer + 30);
    const commentLength = buffer.readUInt16LE(pointer + 32);
    const localOffset = buffer.readUInt32LE(pointer + 42);
    const name = buffer.toString(
      "utf8",
      pointer + 46,
      pointer + 46 + nameLength,
    );
    const dataStart =
      localOffset +
      30 +
      buffer.readUInt16LE(localOffset + 26) +
      buffer.readUInt16LE(localOffset + 28);
    const raw = buffer.subarray(dataStart, dataStart + compressedSize);
    entries.set(name, method === 8 ? inflateRawSync(raw) : Buffer.from(raw));
    pointer += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

function decodeXml(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_, dec: string) =>
      String.fromCodePoint(Number.parseInt(dec, 10)),
    )
    .replace(/&amp;/g, "&");
}

function readAttribute(tag: string, name: string): string | null {
  const match = tag.match(
    new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`),
  );
  return match ? decodeXml(match[1] ?? match[2] ?? "") : null;
}

function extractText(xml: string): string {
  let text = "";
  const pattern = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(xml)) !== null) text += decodeXml(match[1]);
  return text;
}

function parseSharedStrings(xml: string | undefined): string[] {
  if (!xml) return [];
  const values: string[] = [];
  const pattern = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(xml)) !== null)
    values.push(extractText(match[1]));
  return values;
}

function columnIndexFromRef(ref: string): number {
  const letters = ref.match(/^[A-Z]+/i)?.[0] ?? "A";
  let index = 0;
  for (const letter of letters.toUpperCase())
    index = index * 26 + (letter.charCodeAt(0) - 64);
  return index - 1;
}

function readCellValue(
  type: string | null,
  inner: string,
  sharedStrings: readonly string[],
): string {
  if (type === "inlineStr") return extractText(inner);
  const valueMatch = inner.match(/<v\b[^>]*>([\s\S]*?)<\/v>/);
  const raw = valueMatch ? decodeXml(valueMatch[1]) : "";
  if (type === "s") {
    const index = Number.parseInt(raw, 10);
    return Number.isFinite(index) ? (sharedStrings[index] ?? "") : "";
  }
  if (type === "b") return raw === "1" ? "TRUE" : raw === "0" ? "FALSE" : raw;
  return raw;
}

function parseSheet(xml: string, sharedStrings: readonly string[]): string[][] {
  const rows: string[][] = [];
  const rowPattern = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
  let rowMatch: RegExpExecArray | null;
  while ((rowMatch = rowPattern.exec(xml)) !== null) {
    const cells: string[] = [];
    const cellPattern = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    let cellMatch: RegExpExecArray | null;
    while ((cellMatch = cellPattern.exec(rowMatch[1])) !== null) {
      const ref = readAttribute(cellMatch[1], "r");
      const type = readAttribute(cellMatch[1], "t");
      const columnIndex = ref ? columnIndexFromRef(ref) : cells.length;
      while (cells.length < columnIndex) cells.push("");
      cells[columnIndex] = readCellValue(
        type,
        cellMatch[2] ?? "",
        sharedStrings,
      );
    }
    rows.push(cells);
  }
  return rows;
}

function normalizeTarget(target: string): string {
  return target.startsWith("/")
    ? target.slice(1)
    : `xl/${target}`.replace(/\/\.\//g, "/");
}

export function readXlsxFile(filePath: string): Record<string, string[][]> {
  const entries = readZipEntries(readFileSync(filePath));
  const workbook = entries.get("xl/workbook.xml")?.toString("utf8");
  if (!workbook) throw new Error("Invalid xlsx: xl/workbook.xml is missing");
  const relsXml =
    entries.get("xl/_rels/workbook.xml.rels")?.toString("utf8") ?? "";
  const rels = new Map<string, string>();
  const relPattern = /<Relationship\b[^>]*\/?>/g;
  let relMatch: RegExpExecArray | null;
  while ((relMatch = relPattern.exec(relsXml)) !== null) {
    const id = readAttribute(relMatch[0], "Id");
    const target = readAttribute(relMatch[0], "Target");
    if (id && target) rels.set(id, target);
  }
  const sharedStrings = parseSharedStrings(
    entries.get("xl/sharedStrings.xml")?.toString("utf8"),
  );
  const result: Record<string, string[][]> = {};
  const sheetPattern = /<sheet\b[^>]*\/?>/g;
  let sheetMatch: RegExpExecArray | null;
  while ((sheetMatch = sheetPattern.exec(workbook)) !== null) {
    const name = readAttribute(sheetMatch[0], "name");
    const relationshipId =
      readAttribute(sheetMatch[0], "r:id") ??
      readAttribute(sheetMatch[0], "id");
    const target = relationshipId ? rels.get(relationshipId) : null;
    const xml = target
      ? entries.get(normalizeTarget(target))?.toString("utf8")
      : null;
    if (name && xml) result[name] = parseSheet(xml, sharedStrings);
  }
  return result;
}
