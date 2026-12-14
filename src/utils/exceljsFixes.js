'use strict';

// ExcelJS 4.4.0 escribe <sheetPr> como tabColor → pageSetUpPr → outlinePr, y
// el esquema de OOXML exige tabColor → outlinePr → pageSetUpPr. Una hoja con
// agrupación de filas (outlineProperties) y ajuste a página (fitToPage) a la
// vez sale con los dos al revés y Excel da el libro por dañado («¿Desea que
// intentemos recuperar…?»). LibreOffice y ONLYOFFICE lo toleran.
// Se reescribe solo el render, con el orden del esquema. Idempotente.

let applied = false;

function apply() {
  if (applied) return;
  applied = true;
  let SheetPropertiesXform;
  try {
    SheetPropertiesXform = require('exceljs/lib/xlsx/xform/sheet/sheet-properties-xform');
  } catch (e) {
    return;
  }
  const proto = SheetPropertiesXform && SheetPropertiesXform.prototype;
  if (!proto || typeof proto.render !== 'function') return;

  proto.render = function render(xmlStream, model) {
    if (!model) return;
    xmlStream.addRollback();
    xmlStream.openNode('sheetPr');
    let inner = false;
    inner = this.map.tabColor.render(xmlStream, model.tabColor) || inner;
    inner = this.map.outlinePr.render(xmlStream, model.outlineProperties) || inner;
    inner = this.map.pageSetUpPr.render(xmlStream, model.pageSetup) || inner;
    if (inner) {
      xmlStream.closeNode();
      xmlStream.commit();
    } else {
      xmlStream.rollback();
    }
  };
}

apply();

module.exports = { apply };
