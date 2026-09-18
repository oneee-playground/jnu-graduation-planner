/**
 * Pure, browser-safe workbook builder. Given a {@link GenerateConfig}, the 교양
 * course catalog, and the 마이크로디그리 catalog, assembles the full ExcelJS
 * workbook (all sheets, defined names, protection). Contains NO Node APIs and no
 * inlined data, so it runs identically in the CLI and in the website's in-browser
 * generator (both fetch/load the data and pass it in).
 */

import ExcelJS from 'exceljs';
import type { GenEduVersionData } from './genEdu.js';
import { SHEET } from './names.js';
import {
  referenceMajors,
  validateConfig,
  type GenerateConfig,
} from './majors.js';
import type { MicroDegree } from './microdegree.js';
import { renderWorkbook } from './template/index.js';
import { referenceSheet } from '../sheets/reference.js';
import { referenceMajorSheet } from '../sheets/referenceMajorSheet.js';
import { genEduSheet } from '../sheets/genEdu.js';
import { majorSheet } from '../sheets/majorSheet.js';
import { microDegreeSheet } from '../sheets/microDegree.js';
import { dashboardSheet } from '../sheets/dashboard.js';

/** Builds the planner workbook from a config + 교양 버전 데이터 + 마이크로디그리 catalog. */
export async function buildWorkbook(
  config: GenerateConfig,
  genEdu: GenEduVersionData,
  microDegrees: MicroDegree[],
): Promise<ExcelJS.Workbook> {
  validateConfig(config);

  const wb = new ExcelJS.Workbook();
  wb.creator = 'jnu-graduation-planner';
  wb.created = new Date();
  wb.calcProperties.fullCalcOnLoad = true;

  // 참고전공은 개별 시트 대신 하나의 통합 '참고전공' 시트로 렌더한다. 나머지 전공
  // (주/복수/부/연계)은 각자 졸업요건 시트를 가진다.
  const refs = referenceMajors(config);
  const refKeys = new Set(refs.map((m) => m.key));
  const degreeMajors = config.majors.filter((m) => !refKeys.has(m.key));
  const majorSheets = degreeMajors.map((m) => majorSheet(m));

  await renderWorkbook(wb, [
    dashboardSheet(config, genEdu.rules),
    ...majorSheets,
    ...(refs.length > 0 ? [referenceMajorSheet(config)] : []),
    genEduSheet(genEdu),
    microDegreeSheet(microDegrees),
    referenceSheet(config, genEdu.rules),
  ]);

  orderSheets(wb, [
    SHEET.dashboard,
    ...degreeMajors.map((m) => m.sheetName),
    ...(refs.length > 0 ? [SHEET.referenceMajors] : []),
    SHEET.genEdu,
    SHEET.microDegree,
    SHEET.reference,
  ]);

  return wb;
}

/** Reorders worksheets by name via their `orderNo` (1-based). */
function orderSheets(wb: ExcelJS.Workbook, order: string[]): void {
  order.forEach((name, i) => {
    const ws = wb.getWorksheet(name) as
      (ExcelJS.Worksheet & { orderNo: number }) | undefined;
    if (ws) ws.orderNo = i + 1;
  });
}
