'use strict';

// ExcelJS 4.4.0 escribía <sheetPr> con pageSetUpPr antes que outlinePr: una hoja
// con agrupación de filas y ajuste a página (la hoja «Resultados» del Excel de
// carrera) salía dañada para Excel. src/utils/exceljsFixes.js corrige el orden.

const test = require('node:test');
const assert = require('node:assert/strict');
require('../src/utils/exceljsFixes');
const ExcelJS = require('exceljs');
const JSZip = require('jszip');

test('sheetPr: outlinePr va antes que pageSetUpPr (orden del esquema)', async () => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Hoja', { properties: { outlineProperties: { summaryBelow: false, summaryRight: false } } });
  ws.addRow([1]);
  ws.pageSetup = { ...ws.pageSetup, fitToPage: true, fitToWidth: 1, fitToHeight: 0 };
  const zip = await JSZip.loadAsync(await wb.xlsx.writeBuffer());
  const xml = await zip.file('xl/worksheets/sheet1.xml').async('string');
  const sheetPr = xml.match(/<sheetPr>(.*?)<\/sheetPr>/)[1];
  assert.ok(sheetPr.indexOf('<outlinePr') >= 0 && sheetPr.indexOf('<pageSetUpPr') >= 0, sheetPr);
  assert.ok(sheetPr.indexOf('<outlinePr') < sheetPr.indexOf('<pageSetUpPr'), sheetPr);
});
