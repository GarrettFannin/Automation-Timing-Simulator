import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";

/**
 * A small Excel (.xlsx) reader and writer for plain tables: text and numbers, a bold header row, column widths,
 * a frozen header, filters and drop-down lists. No formulas or formatting beyond that. Runs in the app window and in
 * Node (no DOM). Excel, LibreOffice and Google Sheets open the files.
 */

export type Cell = string | number | undefined;

export interface SheetOut {
  name: string;
  rows: Cell[][];
  /** column widths in characters */
  widths?: number[];
  /** first row is a header: bold, frozen, with filters */
  header?: boolean;
  /** drop-down lists: column (0-based) -> a range like "Devices!$A$2:$A$13" or a list of values */
  lists?: { col: number; source: string | string[] }[];
  /** columns shown in grey italics (for reference, not read back) */
  greyCols?: number[];
  /** hidden columns (keys the import reads back; Excel keeps them when rows are moved, sorted or copied) */
  hiddenCols?: number[];
}

export interface SheetIn {
  name: string;
  /** cell text, row by row; numbers as written by Excel ("5.5") */
  rows: string[][];
}

const esc = (s: string) =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    // characters XML 1.0 does not allow
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "");
const unesc = (s: string) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, "&");

/** 0 -> A, 25 -> Z, 26 -> AA */
export function colName(i: number): string {
  let s = "";
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}
function colIndex(letters: string): number {
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

export function writeXlsx(sheets: SheetOut[]): Uint8Array {
  const files: Record<string, Uint8Array> = {};
  const put = (path: string, xml: string) => (files[path] = strToU8(xml));
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  put(
    "[Content_Types].xml",
    `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets
      .map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`)
      .join("")}</Types>`,
  );
  put(
    "_rels/.rels",
    `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
  );
  put(
    "xl/workbook.xml",
    `${head}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets
      .map((s, i) => `<sheet name="${esc(s.name.slice(0, 31))}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
      .join("")}</sheets></workbook>`,
  );
  put(
    "xl/_rels/workbook.xml.rels",
    `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets
      .map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`)
      .join("")}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
  );
  // styles: 0 normal, 1 bold header with a grey fill, 2 grey italic
  put(
    "xl/styles.xml",
    `${head}<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="3"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font><font><i/><sz val="11"/><color rgb="FF7F7F7F"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE7ECF3"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/><xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`,
  );
  sheets.forEach((s, si) => {
    const ncols = Math.max(1, ...s.rows.map((r) => r.length));
    const grey = new Set(s.greyCols ?? []);
    const rowsXml = s.rows
      .map((r, ri) => {
        const cells = r
          .map((v, ci) => {
            if (v === undefined || v === "") return "";
            const ref = `${colName(ci)}${ri + 1}`;
            const style = s.header && ri === 0 ? ' s="1"' : grey.has(ci) ? ' s="2"' : "";
            if (typeof v === "number" && Number.isFinite(v)) return `<c r="${ref}"${style}><v>${v}</v></c>`;
            return `<c r="${ref}"${style} t="inlineStr"><is><t xml:space="preserve">${esc(String(v))}</t></is></c>`;
          })
          .join("");
        return `<row r="${ri + 1}">${cells}</row>`;
      })
      .join("");
    const views = s.header
      ? `<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>`
      : "";
    const hidden = new Set(s.hiddenCols ?? []);
    const cols = s.widths?.length
      ? `<cols>${s.widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"${hidden.has(i) ? ' hidden="1"' : ""}/>`).join("")}</cols>`
      : "";
    const lastRow = Math.max(s.rows.length, 1);
    const filter = s.header && s.rows.length ? `<autoFilter ref="A1:${colName(ncols - 1)}${lastRow}"/>` : "";
    const lists = (s.lists ?? [])
      .map((l) => {
        const formula = typeof l.source === "string" ? l.source : `"${l.source.join(",").replace(/"/g, "")}"`;
        const col = colName(l.col);
        return `<dataValidation type="list" allowBlank="1" showErrorMessage="0" sqref="${col}2:${col}2000"><formula1>${esc(formula)}</formula1></dataValidation>`;
      })
      .join("");
    const dv = lists ? `<dataValidations count="${s.lists!.length}">${lists}</dataValidations>` : "";
    put(
      `xl/worksheets/sheet${si + 1}.xml`,
      `${head}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${views}${cols}<sheetData>${rowsXml}</sheetData>${filter}${dv}</worksheet>`,
    );
  });
  return zipSync(files, { level: 6 });
}

/** Cell text inside <is> or <si>: every <t>, runs joined. */
const textOf = (xml: string) => [...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>|<t(?:\s[^>]*)?\/>/g)].map((m) => unesc(m[1] ?? "")).join("");

/** Numbers as Excel stores them (5.5000000000000009 and the like) back to short text. */
function numberText(v: string): string {
  const n = Number(v);
  if (!Number.isFinite(n)) return v;
  return String(Math.round(n * 1e9) / 1e9);
}

/** Reads every sheet of an .xlsx file as text cells. Throws a readable Error for files that are not .xlsx. */
export function readXlsx(data: Uint8Array): SheetIn[] {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(data);
  } catch {
    throw new Error("This is not an Excel workbook (.xlsx). Save it from Excel as \"Excel Workbook (*.xlsx)\" and try again.");
  }
  const get = (p: string) => (files[p] ? strFromU8(files[p]!) : undefined);
  const wb = get("xl/workbook.xml");
  if (!wb) throw new Error("This file has no workbook in it. Save it from Excel as \"Excel Workbook (*.xlsx)\".");
  const rels = new Map<string, string>();
  for (const m of (get("xl/_rels/workbook.xml.rels") ?? "").matchAll(/<Relationship\b[^>]*>/g)) {
    const id = /\bId="([^"]+)"/.exec(m[0])?.[1];
    const target = /\bTarget="([^"]+)"/.exec(m[0])?.[1];
    if (id && target) rels.set(id, target.startsWith("/") ? target.slice(1) : `xl/${target}`);
  }
  const shared = [...(get("xl/sharedStrings.xml") ?? "").matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => textOf(m[1]!));
  const out: SheetIn[] = [];
  for (const m of wb.matchAll(/<sheet\b[^>]*\/?>/g)) {
    const name = unesc(/\bname="([^"]*)"/.exec(m[0])?.[1] ?? "");
    const rid = /\br:id="([^"]+)"/.exec(m[0])?.[1] ?? /\bid="([^"]+)"/.exec(m[0])?.[1];
    const path = rid ? rels.get(rid) : undefined;
    const xml = path ? get(path) : undefined;
    if (!xml) continue;
    const rows: string[][] = [];
    for (const r of xml.matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>/g)) {
      const rIndex = Number(/\br="(\d+)"/.exec(r[1]!)?.[1] ?? rows.length + 1) - 1;
      const row: string[] = [];
      let next = 0;
      for (const c of r[2]!.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const attrs = c[1]!;
        const body = c[2] ?? "";
        const ref = /\br="([A-Z]+)\d+"/.exec(attrs)?.[1];
        const ci = ref ? colIndex(ref) : next;
        next = ci + 1;
        const t = /\bt="([^"]+)"/.exec(attrs)?.[1];
        const v = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
        let text = "";
        if (t === "s") text = shared[Number(v)] ?? "";
        else if (t === "inlineStr") text = textOf(body);
        else if (t === "str" || t === "e") text = unesc(v ?? "");
        else if (t === "b") text = v === "1" ? "TRUE" : "FALSE";
        else if (v !== undefined) text = numberText(unesc(v));
        while (row.length < ci) row.push("");
        row[ci] = text;
      }
      while (rows.length < rIndex) rows.push([]);
      rows[rIndex] = row;
    }
    out.push({ name, rows });
  }
  if (!out.length) throw new Error("No sheets found in this workbook.");
  return out;
}
