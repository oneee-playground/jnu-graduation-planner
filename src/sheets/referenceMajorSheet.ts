import { majorLookupName, SHEET } from '../lib/names.js';
import type { MajorCourse } from '../lib/course.js';
import { referenceMajors, type GenerateConfig } from '../lib/majors.js';
import {
  defineSheet,
  table,
  title,
  type ColumnWidth,
  type DefinedNameSpec,
  type Region,
  type SheetSpec,
} from '../lib/template/index.js';
import {
  hiddenLookupColumns,
  lookupRegion,
  type LookupRow,
} from './courseSheet.js';

/**
 * 참고전공 통합 시트. One visible read-only sheet that consolidates EVERY 참고전공
 * (reference major) in the config. 참고전공은 졸업요건·전공 GPA·소속전공 귀속에 관여하지
 * 않는, 순수 과목 참조용 전공이다(주로 자율전공학부 자기설계전공 학생이 여러 학과 과목을
 * 조합할 때, 입력한 교과목코드로 과목명·학점을 자동완성하기 위해 사용).
 *
 * Layout:
 *  · 각 참고전공마다 학과명 라벨 + 교육과정 표(학년|학기|이수구분|교과목명|교과목코드|학점)를
 *    가로(옆으로)로 나란히 배치한다. 참고전공이 늘어도 아래로 길어지지 않고 오른쪽으로
 *    확장된다. 이 표는 읽기 전용 표시용이다.
 *  · 각 참고전공의 숨은 code-first 룩업(MajorLookup_<key>)을 시각 표들 오른쪽 숨김 열
 *    밴드에 하나씩 배치한다. 대시보드 autoFillChain 이 이 이름으로 과목명·학점을 VLOOKUP
 *    한다. 이수구분·소속전공 귀속에는 쓰이지 않으므로(대시보드가 참고전공을 그 체인에서
 *    최하위로만 참고), 참고 과목의 이수구분은 사용자가 직접 입력한다.
 *
 * 참고전공이 하나도 없으면 이 시트는 생성되지 않는다(build.ts 에서 조건부로 추가).
 */

/** 참고전공 교육과정 표(및 라벨)가 시작하는 행. 라벨=이 행, 표 헤더=이 행+1. */
const LABEL_ROW = 3;
/** 교육과정 표의 시각 컬럼 수(학년|학기|이수구분|교과목명|교과목코드|학점). */
const TABLE_COLS = 6;
/** 가로로 나란히 놓는 표 사이 여백 열 수. */
const TABLE_GAP_COLS = 1;
/** 표 하나가 차지하는 열 폭(시각 6열 + 여백 1열). */
const TABLE_STRIDE = TABLE_COLS + TABLE_GAP_COLS;
/** 숨은 룩업 밴드가 시작하는 열(모든 시각 표 오른쪽). refs 개수에 따라 동적으로 계산. */
const LOOKUP_GAP_COLS = 2;
/** 룩업 밴드 하나의 폭(코드..세부영역 6열) + 여백 1열. */
const LOOKUP_STRIDE = 7;

/** Human 학기 label for a numeric term (1 -> "1학기", 0 -> "전체"). */
function termLabel(term: number): string {
  return term === 0 ? '전체' : `${term}학기`;
}

/** Human 학년 label; 0 means 전체학년. */
function yearLabel(year: number): string {
  return year === 0 ? '전체' : `${year}`;
}

/** One visible read-only 교육과정 table for a single reference major. */
function curriculumTable(
  courses: MajorCourse[],
  at: number,
  startCol: number,
): Region {
  return table<MajorCourse>({
    at,
    startCol,
    columns: [
      {
        header: '학년',
        width: 8,
        style: 'computed',
        value: (c) => yearLabel(c.year),
      },
      {
        header: '학기',
        width: 8,
        style: 'computed',
        value: (c) => termLabel(c.term),
      },
      {
        header: '이수구분',
        width: 10,
        style: 'computed',
        value: (c) => c.reqCategory,
      },
      {
        header: '교과목명',
        width: 30,
        style: 'computed',
        value: (c) => c.title,
      },
      {
        header: '교과목코드',
        width: 14,
        style: 'computed',
        value: (c) => c.code,
      },
      {
        header: '학점',
        width: 8,
        style: 'computed',
        numFmt: '0.0',
        value: (c) => c.credits,
      },
    ],
    rows: courses,
  });
}

export function referenceMajorSheet(config: GenerateConfig): SheetSpec {
  const refs = referenceMajors(config);

  const regions: Region[] = [
    title('참고전공', {
      height: 24,
    }),
  ];
  const definedNames: DefinedNameSpec[] = [];
  const columns: ColumnWidth[] = [];

  // 숨은 룩업 밴드는 모든 시각 표(가로 배치) 오른쪽에서 시작한다.
  const lookupBaseCol =
    1 + refs.length * TABLE_STRIDE - TABLE_GAP_COLS + LOOKUP_GAP_COLS;

  refs.forEach((m, i) => {
    // 학과명 라벨 + 교육과정 표를 가로로 나란히 배치(라벨은 표 헤더 바로 위 행).
    const startCol = 1 + i * TABLE_STRIDE;
    regions.push(
      title(`${m.displayName} 교육과정`, {
        at: LABEL_ROW,
        startCol,
        style: 'label',
      }),
    );
    regions.push(curriculumTable(m.courses, LABEL_ROW + 1, startCol));

    // 숨은 code-first 룩업 밴드(대시보드 자동완성용). 참고전공마다 독립 열 밴드에 배치.
    const lookupCol = lookupBaseCol + i * LOOKUP_STRIDE;
    const lookupRows: LookupRow[] = m.courses.map((c) => ({
      code: c.code,
      reqCategory: c.reqCategory,
      title: c.title,
      credits: c.credits,
      year: c.year,
    }));
    const lookup = majorLookupName(m.key);
    regions.push(
      lookupRegion(lookup, lookupRows, lookupRows.length, lookupCol),
    );
    definedNames.push({ name: lookup, target: lookup, targetKind: 'range' });
    columns.push(...hiddenLookupColumns(lookupCol));
  });

  return defineSheet({
    name: SHEET.referenceMajors,
    columns,
    regions,
    definedNames,
    // All 참고전공 data is baked read-only.
    protect: {},
  });
}
