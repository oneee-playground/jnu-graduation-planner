import {
  CATEGORY,
  NAME,
  SHEET,
  TRACK_COMMON,
  majorName,
  majorLookupName,
} from '../lib/names.js';
import {
  hasSecondaryMajors,
  isSelfDesignPrimary,
  primaryMajor,
  referenceMajors,
  secondaryMajors,
  type GenerateConfig,
  type MajorInput,
} from '../lib/majors.js';
import type { MajorCourse } from '../lib/course.js';
import type { AreaReq, GenEduRules } from '../lib/genEdu.js';
import {
  block,
  countifs,
  defineSheet,
  foldLookups,
  lit,
  sumifs,
  table,
  title,
  verdict,
  vlookup,
  type CellSpec,
  type ColumnRefs,
  type Criterion,
  type RefApi,
  type SheetSpec,
} from '../lib/template/index.js';
import { LOOKUP_COL } from './courseSheet.js';
import { MD_CODE_LOOKUP_COL, MD_NAME_LOOKUP_COL } from './microDegree.js';
import { GRADE_OPTIONS, NUMERIC_GRADES } from './reference.js';

/**
 * Dashboard (대시보드): the single runtime input + summary surface.
 *
 * ALL configuration (majors + roles, thresholds, 입학연도/계열, GPA min, 교양최대인정)
 * is chosen at generation time on the website and baked into this workbook as
 * VISIBLE, READ-ONLY cells. The only editable surface at runtime is the 이수 과목
 * 입력 table (+ the 학년·학기별 이수 현황 helper block).
 *
 * The user records every completed course (학년/학기/코드/등급 are input); typing a
 * 코드 auto-fills 교과목명/학점/이수구분 by VLOOKUP over the majors' lookups in order
 * (주전공 first, then each 복수/부/연계전공, then 교양), so earlier majors win on
 * duplicate codes. A hidden 소속전공 helper records WHICH major's lookup first
 * claimed each 코드, so per-major requirement summaries can attribute credits.
 */

/** Semester labels (계절/특별학기 포함 — 학칙 제22조·제51조). */
export const SEMESTERS = [
  '1학기',
  '여름학기',
  '여름특별학기',
  '2학기',
  '겨울학기',
  '겨울특별학기',
] as const;

/**
 * "전체" 학기 sentinel used only by the 학년·학기별 이수 현황 block: a "전체" row sums
 * every course of that 학년 regardless of 학기 (a per-year subtotal), rather than
 * matching a literal 학기 value. It is NOT offered in the 이수 과목 입력 표.
 */
export const TERM_ALL = '전체';

/** 학기 dropdown for the 학년·학기별 이수 현황 block (실제 학기 + "전체" 소계). */
export const BREAKDOWN_SEMESTERS = [...SEMESTERS, TERM_ALL] as const;

/**
 * Year-level labels ("1학년".."6학년"; 수업연한 4년, 의/약/수의 6년 — 학칙 제20조).
 * 이수 과목 입력·학년별 소계 모두 특정 학년으로만 기록하므로 "전체" 학년은 두지 않는다
 * (학기 소계의 "전체"는 별개로 BREAKDOWN_SEMESTERS 에만 있다).
 */
export const YEARS = [
  '1학년',
  '2학년',
  '3학년',
  '4학년',
  '5학년',
  '6학년',
] as const;

/**
 * Pass/fail icons. Colored emoji (inherently green/red) so 충족여부 is readable
 * without conditional styling; plain unicode, no macros.
 */
const ICON_OK = '✅';
const ICON_NO = '❌';

/**
 * Rendered vs reserved input rows. The template now emits the computed/helper
 * formulas on EVERY reserved row (not just the rendered ones), so a course
 * typed into any reserved row is counted correctly under sheet protection
 * without relying on the spreadsheet app auto-extending formulas. `RENDERED` is
 * just how many blank rows are visibly styled up front; `RESERVED` is the total
 * formula-filled span (the effective row ceiling).
 */
const INPUT_RENDERED = 12;
const INPUT_RESERVED = 300;
/**
 * 학년·학기별 이수 현황 block. Not pre-filled — the user picks 학년/학기 (dropdowns)
 * on blank rows and the 이수학점/평균평점 formulas react. RENDERED = visibly styled
 * blank rows; RESERVED = total formula-filled span.
 */
const BREAKDOWN_RENDERED = 10;
const BREAKDOWN_RESERVED = 30;

/**
 * Hidden helper columns: 유효, 세부영역, 소속전공, 중복대상전공, 중복전공수. Pushed well
 * to the right (cols AD:AH) so the visible summary + 이수 과목 입력 + 학년·학기별 blocks (which
 * now sit to the right of the summary) never collide with them.
 */
const HELPER_COL = 30;

/**
 * Number of 마이크로디그리 이수 현황 slots (rows the user can fill with a 디그리명).
 * Each slot gets a hidden per-input-row membership flag column so its 이수학점/
 * 평균평점 can be computed with SUMIFS (no dynamic arrays). Sized to match the
 * 학년·학기별 이수 현황 block's reserved span (BREAKDOWN_RESERVED) so the two
 * side-by-side bottom tables allocate the same number of cells.
 */
const MICRO_SLOTS = BREAKDOWN_RESERVED;

const SECONDARY_HEADER_ROW: CellSpec[] = [
  { value: '다중전공', style: 'header' },
  { value: '구분', style: 'header' },
  { value: '학점이수', style: 'header' },
  { value: '학점충족', style: 'header' },
  { value: '전필이수', style: 'header' },
  { value: '전필충족', style: 'header' },
  { value: '인정/상한', style: 'header' },
  { value: '초과학점', style: 'header' },
  { value: 'GPA(전공)', style: 'header' },
];

const MICRO_HEADER_ROW: CellSpec[] = [
  { value: '마이크로디그리', style: 'header' },
  { value: '학점이수', style: 'header' },
  { value: '충족', style: 'header' },
  { value: '평균평점', style: 'header' },
];

/**
 * 1-based column where the hidden 마이크로디그리 helper columns start (right of the
 * 5 hidden helpers at HELPER_COL..HELPER_COL+4). Layout:
 *   [MD_HELPER_COL]              : 코드 → 소속 디그리 연번 목록 (",n,n,").
 *   [MD_HELPER_COL+1 .. +SLOTS]  : per-slot membership flag (1 if row's 코드 ∈ slot's 디그리).
 */
const MD_HELPER_COL = HELPER_COL + 5;

/**
 * 1-based column (hidden) holding the per-category 인정치(recognized) numeric
 * cells for the 졸업요건 summary. The VISIBLE 이수학점 row shows a human string
 * (e.g. "18(82)" = 인정 18, 실제이수 82) whenever the recognized value is capped
 * below the physical earned; the 충족여부 verdict and the 가로합=총이수학점 identity
 * both read these hidden NUMERIC cells so the string display never breaks
 * numeric comparison. Sits right of the 마이크로디그리 flag helpers.
 */
const NUM_HELPER_COL = MD_HELPER_COL + 1 + MICRO_SLOTS;

/**
 * 1-based column where the 이수 과목 입력 table sits (right of the 졸업요건 summary,
 * which now spans cols A:J — a GPA(전공) column was appended after GPA).
 */
const INPUT_COL = 12;

/** 1-based column where the 학생 정보 block sits (right of the 교양 영역 table). */
const STUDENT_INFO_COL = 6;

/** 1-based column where the 다중전공 이수 현황 block sits (bottom, left/col A group). */
const SECONDARY_COL = 1;

/**
 * 1-based column where the 학년·학기별 이수 현황 block sits: bottom-left group, right
 * of the 4-column 마이크로디그리 이수 현황 table (cols A:D) with a gap col E, so the two
 * bottom tables sit side-by-side (마이크로디그리 왼쪽, 학년·학기별 오른쪽). 4 cols wide
 * (F:I), staying within the summary's A:J span and clear of the 학생 정보 block
 * (which is higher up at the 교양 영역 rows).
 */
const BREAKDOWN_COL = SECONDARY_COL + 5;

/**
 * 1-based column name for the hidden per-secondary "이 주전공-소유 코드가 이 복수전공의
 * 교육과정에 포함되는가(1/0)" membership flag column over the input rows. 유동학점 A/B/C
 * 재배분에서 각 복수전공의 실제 공유 학점(고유분/공유풀 포함, first-match 무관)을 SUMIFS 로
 * 정확히 집계하는 데 쓴다.
 */
function secMemberCol(secKey: string): string {
  return `input:inSec:${secKey}`;
}

/**
 * 1-based column name for the hidden per-secondary "이 입력 행의 코드가 이 복수/부/연계
 * 전공의 전공 과목(전필·전선·전공심화)인가(1/0)" flag column. {@link secMemberCol}과 달리
 * 소속전공(owner) 조건이 없어 이 전공이 소유한 행도 포함하며, GPA(전공)를 코드 수와 무관한
 * 고정 크기 SUMIFS 로 집계하는 데 쓴다(코드별 SUMIFS 나열은 과목이 많으면 엑셀 수식 길이
 * 한도 8192자를 초과하므로 flag 열로 우회한다).
 */
function secMajorFlagCol(secKey: string): string {
  return `input:secMajor:${secKey}`;
}

/** GPA(전공) 산정에 포함되는 전공 이수구분(전필·전선·전공심화). */
const MAJOR_GPA_CATS: readonly string[] = [
  CATEGORY.majorReq,
  CATEGORY.majorElec,
  CATEGORY.majorAdv,
];

/**
 * 이 입력 행의 코드가 sec 전공의 전공 과목(전필·전선·전공심화)이면 1, 아니면 0.
 * 코드를 sec 의 lookup 에 넣어 이수구분을 얻고 전공 카테고리인지 검사한다(owner 무관).
 * portable subset: IF/AND/OR/IFERROR/VLOOKUP 만 사용.
 */
function secMajorFlagChain(sec: MajorInput, codeCell: string): string {
  const cat = vlookup(
    codeCell,
    majorLookupName(sec.key),
    LOOKUP_COL.reqCategory,
  );
  const isMajor = MAJOR_GPA_CATS.map((c) => `${cat}="${c}"`).join(',');
  return `IF(${codeCell}="",0,IFERROR(IF(OR(${isMajor}),1,0),0))`;
}

/**
 * 1-based column name for the hidden per-secondary "이 입력 행의 코드가 이 복수/부/연계
 * 전공의 전필 과목인가(1/0)" flag column. 전필 이수 현황을 코드 수와 무관한 고정 크기
 * COUNTIFS 로 집계하는 데 쓴다(코드별 COUNTIFS 나열은 전필이 많으면 8192자 한도를 넘겨
 * 셀이 에러가 나므로 flag 열로 우회한다). owner 조건은 없다(주전공과 공통인 전필도 인정).
 */
function secReqFlagCol(secKey: string): string {
  return `input:secReq:${secKey}`;
}

/**
 * 이 입력 행의 코드가 sec 전공의 전필 과목이면 1, 아니면 0. 코드를 sec 의 lookup 에 넣어
 * 이수구분을 얻고 전필인지 검사한다(owner 무관). 세부전공을 고른 경우 lookup 의 이수구분은
 * 그 트랙 기준이지만(toMajorInput), 다른 트랙에만 있는 전필은 lookup 에 트랙 정보가 없어
 * {@link requiredMajorCodes}와 달리 걸러지지 않는다(입력했을 때만 과대 카운트).
 * portable subset: IF/IFERROR/VLOOKUP 만 사용.
 */
function secReqFlagChain(sec: MajorInput, codeCell: string): string {
  const cat = vlookup(
    codeCell,
    majorLookupName(sec.key),
    LOOKUP_COL.reqCategory,
  );
  return `IF(${codeCell}="",0,IFERROR(IF(${cat}="${CATEGORY.majorReq}",1,0),0))`;
}

/** Logical column names for the manual input block. */
export const COL = {
  year: 'input:year',
  semester: 'input:semester',
  code: 'input:code',
  title: 'input:title',
  credits: 'input:credits',
  grade: 'input:grade',
  points: 'input:points',
  category: 'input:category',
  /** Hidden: 1 if this row is the LAST entry for its 코드 (retake), else 0. */
  valid: 'input:valid',
  /** Hidden: 교양 세부영역 for this 코드 (blank for non-교양). */
  subArea: 'input:subArea',
  /** Hidden: major key whose lookup first claimed this 코드 ("" for 교양/unknown). */
  owner: 'input:owner',
  /**
   * Hidden: 중복인정 대상 전공 key. Non-empty only when this 코드 is owned by the
   * 주전공 (소속전공 = primary) AND also appears in a secondary major's 교육과정; then
   * it holds that secondary's key. Drives the 주전공↔복수/부전공 중복인정 상한 (9/6).
   */
  dupTarget: 'input:dupTarget',
  /**
   * Hidden: 이 주전공-소유 코드가 걸쳐 있는 복수/부/연계전공의 개수. 0 = 공유 없음,
   * 1 = 한 복수전공에만(고유), ≥2 = 여러 복수전공에 공통(C 풀). 유동학점 A/B/C 재배분에서
   * 고유분(count=1)과 공유풀(count≥2)을 SUMIFS 로 구분하는 데 쓴다.
   */
  dupShareCount: 'input:dupShareCount',
} as const;

/** Logical column names for the 학년·학기별 이수 현황 block. */
const BCOL = {
  year: 'bd:year',
  semester: 'bd:semester',
  credits: 'bd:credits',
  average: 'bd:average',
} as const;

/** Hidden 마이크로디그리 helper column: 코드 → 소속 디그리 연번 목록 (",n,n,"). */
const MD_LIST_COL = 'md:list';

/** Logical name of a slot's hidden membership-flag column over the input rows. */
function mdFlagCol(slot: number): string {
  return `md:flag:${slot}`;
}

/** Logical name of a slot's visible 디그리명 input cell (block, one per slot). */
function mdNameCell(slot: number): string {
  return `md:name:${slot}`;
}

type Entry = Record<string, never>;

/** `n` empty table rows (formulas are emitted from reserved-row logic, not data). */
function blankRows(n: number): Entry[] {
  return Array.from({ length: n }, () => ({}) as Entry);
}

/** Builds a verdict formula from value/requirement expressions. */
function verdictFormula(
  valueExpr: (r: RefApi) => string,
  reqExpr: (r: RefApi) => string,
): CellSpec['formula'] {
  return (r) => verdict(valueExpr(r), reqExpr(r), ICON_OK, ICON_NO);
}

function microVerdictFormula(
  nameExpr: (r: RefApi) => string,
  earnedExpr: (r: RefApi) => string,
  reqExpr: (r: RefApi) => string,
): CellSpec['formula'] {
  return (r) =>
    `IF(${nameExpr(r)}="","",${verdict(`(${earnedExpr(r)})`, `(${reqExpr(r)})`, ICON_OK, ICON_NO)})`;
}

/** Per-category summary column descriptor for the 주전공. */
interface CategoryCol {
  key: string;
  label: string;
  cat: string;
  /** Threshold field on the 주전공 (scoped defined name). */
  field:
    'genReq' | 'genElec' | 'majorReq' | 'majorElec' | 'majorAdv' | 'genSelect';
}

const CATEGORY_COLS: CategoryCol[] = [
  {
    key: 'genReq',
    label: '교양필수',
    cat: CATEGORY.genReq,
    field: 'genReq',
  },
  {
    key: 'genElec',
    label: '교양선택',
    cat: CATEGORY.genElec,
    field: 'genElec',
  },
  {
    key: 'majorReq',
    label: '전공필수',
    cat: CATEGORY.majorReq,
    field: 'majorReq',
  },
  {
    key: 'majorElec',
    label: '전공선택',
    cat: CATEGORY.majorElec,
    field: 'majorElec',
  },
  {
    key: 'majorAdv',
    label: '전공심화',
    cat: CATEGORY.majorAdv,
    field: 'majorAdv',
  },
  {
    key: 'genSelect',
    label: '일반선택',
    cat: CATEGORY.genSelect,
    field: 'genSelect',
  },
];

// --- Aggregation expression helpers (all gated on 유효=1) --------------------

/** Criterion matching an input column against a value (quoted or raw). */
function col(r: RefApi, name: string, match: string): Criterion {
  return { range: r.refColumn(name), match };
}

/** The ubiquitous "유효=1" (latest attempt only) criterion. */
function validCrit(r: RefApi): Criterion {
  return col(r, COL.valid, '1');
}

/**
 * 이수구분(category) 매치 기준. 표시 이수구분은 복수/부/연계전공 소유 과목에 대해
 * "전선(복전1)" 처럼 전공 꼬리표가 붙으므로, 집계는 접두 와일드카드("전선*")로 매칭해
 * 꼬리표 유무와 무관하게 같은 이수구분으로 잡는다. (이수구분 라벨은 서로 접두어가
 * 겹치지 않으므로 안전하다: 교필/교선/전필/전선/전공심화/일선.)
 */
function catCrit(r: RefApi, cat: string): Criterion {
  return col(r, COL.category, lit(`${cat}*`));
}

/** SUMIFS 비교 연산자 매치값 `">=n"` (숫자 헬퍼열 비교용). */
function gte(n: number): string {
  return `">=${n}"`;
}

/**
 * 학점 취득 기준: F·NP(불합격)는 학점을 취득하지 못한 것이므로 이수학점에서 제외한다.
 * 등급이 빈 행(이수 예정)은 계속 산입된다. GPA 분모({@link gradedCreditsExpr})에는 F가
 * 포함되어야 하므로 이 기준을 쓰지 않는다.
 */
function passedCrit(r: RefApi): Criterion[] {
  return [col(r, COL.grade, lit('<>F')), col(r, COL.grade, lit('<>NP'))];
}

/** SUMIFS over the 학점 column of passed rows, always gated on 유효=1. */
function creditsSumifs(r: RefApi, criteria: Criterion[]): string {
  return sumifs(r.refColumn(COL.credits), [
    ...criteria,
    validCrit(r),
    ...passedCrit(r),
  ]);
}

/** Credits earned in a 이수구분 (all majors), latest attempt per 코드. */
function categoryEarnedExpr(r: RefApi, cat: string): string {
  return creditsSumifs(r, [catCrit(r, cat)]);
}

/** Credits earned in a 이수구분 attributed to a specific major (via 소속전공). */
function categoryEarnedForMajorExpr(
  r: RefApi,
  cat: string,
  ownerKey: string,
): string {
  return creditsSumifs(r, [catCrit(r, cat), col(r, COL.owner, lit(ownerKey))]);
}

/**
 * 교양필수(교필) 이수학점 for the dashboard 교양필수 bucket = 주전공 소유 교필만.
 *
 * 이유: 교필(교양필수) 지정은 전공(학과)별로 다르므로, 복수/부/연계전공의 교육과정에서
 * "교필"로 편성된 과목이라도 학생의 주전공 졸업요건상 교양필수는 아니다. 부·복수·연계전공
 * 이수 지침 제8조②(취소 시 일반선택 인정)와 같은 취지로, 주전공 기준이 아닌 교양필수
 * 과목은 교양선택으로 본다(아래 genElecValueExpr 참조).
 */
function genReqValueExpr(r: RefApi, primaryKey: string): string {
  return categoryEarnedForMajorExpr(r, CATEGORY.genReq, primaryKey);
}

/**
 * 교양선택(교선) 이수학점 = 순수 교선 과목 + 주전공이 아닌 전공이 교필로 편성한 과목.
 * (전체 교필 − 주전공 교필) 을 교선에 합산한다.
 */
function genElecValueExpr(r: RefApi, primaryKey: string): string {
  const genElec = categoryEarnedExpr(r, CATEGORY.genElec);
  const genReqAll = categoryEarnedExpr(r, CATEGORY.genReq);
  const genReqPrimary = categoryEarnedForMajorExpr(
    r,
    CATEGORY.genReq,
    primaryKey,
  );
  // 비(非)주전공 교필 = 전체 교필 − 주전공 교필.
  return `${genElec}+(${genReqAll}-${genReqPrimary})`;
}

/**
 * secondary 가 직접 소유한 전공과목(전필·전선·전공심화) 학점. 그 전공 교육과정에 교양으로
 * 편성된 과목은 소유하더라도 전공학점이 아니므로 제외한다.
 */
function secOwnEarnedExpr(r: RefApi, secKey: string): string {
  return creditsSumifs(r, [
    col(r, COL.owner, lit(secKey)),
    col(r, secMajorFlagCol(secKey), lit('1')),
  ]);
}

/**
 * 주전공과 공통인 과목 중 이 secondary 로 중복인정될 수 있는 학점 (상한 적용 전 raw).
 * 소속전공 = 주전공 이면서 중복대상전공 = 이 secondary 인 유효 행들의 학점 합.
 */
function dupRawExpr(r: RefApi, secKey: string): string {
  return creditsSumifs(r, [col(r, COL.dupTarget, lit(secKey))]);
}

/** 이 secondary 의 중복인정 상한 정의명 (복수·연계=9, 부전공=6). */
function dupCapName(sec: MajorInput): string {
  return sec.role === '부전공' ? NAME.reqDupCapMinor : NAME.reqDupCapDouble;
}

/** 실제 인정되는 중복 학점 = MIN(공통과목 학점, 상한). */
function dupAppliedExpr(r: RefApi, sec: MajorInput): string {
  return `MIN(${dupRawExpr(r, sec.key)},${r.ref(dupCapName(sec))})`;
}

function secUniqueMovableFormula(r: RefApi, m: MajorInput): string {
  const cap = r.ref(dupCapName(m));
  const cShare = secCShareExpr(r, m.key);
  const capOnUnique = `MAX(${cap}-MIN(${cShare},${cap}),0)`;
  return `MAX(${secUniqueRawExpr(r, m.key)}-${capOnUnique},0)`;
}

// --- 유동학점 A/B/C 풀 분해 (first-match 무관, 실제 멤버십 기준) ---------------
// dupRawExpr(=first-match dupTarget)와 달리, 아래 풀은 per-secondary 멤버십 flag
// (secMemberCol)과 중복전공수(dupShareCount)로 각 전공의 "실제" 공유학점을 집계한다.

/** 이 전공에 실제로 포함된 주전공 공유학점 전체 (first-match 무관). */
function secMemberRawExpr(r: RefApi, secKey: string): string {
  return creditsSumifs(r, [col(r, secMemberCol(secKey), lit('1'))]);
}

/**
 * 이 전공에 포함된 주전공 공유학점 중 특정 이수구분(전필/전선)에 속한 학점.
 * secMemberCol flag 는 owner=주전공 조건을 이미 포함하므로 category 만 추가로 건다.
 */
function secMemberRawByCatExpr(r: RefApi, secKey: string, cat: string): string {
  return creditsSumifs(r, [
    col(r, secMemberCol(secKey), lit('1')),
    catCrit(r, cat),
  ]);
}

/** 이 전공에 포함된 공유학점 중 이 전공에만 있는(고유, 중복전공수=1) 학점. */
function secUniqueRawExpr(r: RefApi, secKey: string): string {
  return creditsSumifs(r, [
    col(r, secMemberCol(secKey), lit('1')),
    col(r, COL.dupShareCount, lit('1')),
  ]);
}

/** 이 전공에 포함된 공유학점 중 여러 전공 공통(중복전공수≥2)인 학점. */
function secCShareExpr(r: RefApi, secKey: string): string {
  return creditsSumifs(r, [
    col(r, secMemberCol(secKey), lit('1')),
    col(r, COL.dupShareCount, gte(2)),
  ]);
}

/** 전역 공유풀 C = 주전공 소유이면서 여러 전공(≥2) 공통인 학점 (과목당 1회). */
function globalCPoolExpr(r: RefApi, primaryKey: string): string {
  return creditsSumifs(r, [
    col(r, COL.owner, lit(primaryKey)),
    col(r, COL.dupShareCount, gte(2)),
  ]);
}

/**
 * 최적화 재배분 이전의 복수전공 이수 인정학점 = 고유 소유 + 중복인정분(상한 min).
 *
 * 지침 제9조① (전필이 모두 중복될 경우 전선에서 졸업소요학점을 이수)은 별도 수식 없이 이
 * 상한에서 자연히 도출된다: 공통과목(주로 전필)이 상한을 넘어도 중복인정분은 상한까지만
 * 계산되므로, 나머지 이수학점은 공통이 아닌(즉 이 전공 고유) 과목 = 사실상 전선에서 채워야
 * 요건이 충족된다.
 */
function secondaryBaseEarnedExpr(r: RefApi, sec: MajorInput): string {
  const own = secOwnEarnedExpr(r, sec.key);
  const dup = dupAppliedExpr(r, sec);
  return `${own}+${dup}`;
}

// --- 최적화(초과 공유학점 재배분) 헬퍼 -------------------------------------
// 규정 해석: 중복인정 상한을 초과한 공유과목 학점은 (규정이 귀속처를 지정하지 않으므로)
// 학생에게 유리하게 복수전공 단독 학점으로 귀속시킨다. 단 주전공 요건을 깨지 않는
// 범위 = "주전공 전공(전필/전선) 여유(유동학점)" 안에서만 이동한다. 복수전공이 여럿이면
// 선언 순서대로(N=1부터) 여유를 그리디하게 소모한다.
//
// 순환참조 회피(메모 5(c)): 여유(유동학점)는 입력 행의 raw SUMIFS(owner=주전공, 이수구분)
// 에서만 도출하며, 복수전공 이수학점 셀을 되참조하지 않는다. 이동량 T_i 는 앞선 전공들의
// T 만 참조하는 단방향 체인이다.

/** 최적화 재배분에 쓰이는 헬퍼 셀 이름 (전공별 잔량/이동량). */
function secSlackBeforeName(secKey: string): string {
  return `dash:sec:${secKey}:slackBefore`;
}
function secMoveName(secKey: string): string {
  return `dash:sec:${secKey}:move`;
}
/** 이 전공 재배분 직전의 공유풀(C, ≥2개 전공 공통) 잔량 셀 이름. */
function secCBeforeName(secKey: string): string {
  return `dash:sec:${secKey}:cBefore`;
}
/** 이 전공이 공유풀(C)에서 당겨 쓴 학점(ds) 셀 이름. */
function secCDrawName(secKey: string): string {
  return `dash:sec:${secKey}:cDraw`;
}
/** 이 전공이 고유분에서 당겨 쓴 학점(du) 셀 이름. */
function secUniqueDrawName(secKey: string): string {
  return `dash:sec:${secKey}:uDraw`;
}

/**
 * 이 전공(복수/부/연계) 교육과정의 전필 과목 코드 목록. 부·복수·연계전공 이수 지침 제9조①:
 * 복수전공 이수자는 전필을 모두 이수해야 하며(전필이 모두 중복될 경우 전선에서 채운다),
 * 즉 이수 완료 판정의 핵심은 "전필 전 과목 이수 여부"다.
 */
function requiredMajorCodes(m: MajorInput): string[] {
  return m.courses
    .filter((c) => c.reqCategory === CATEGORY.majorReq && courseInTrack(c, m))
    .map((c) => c.code);
}

/**
 * 복수/부/연계전공의 GPA(전공): 이 전공 교육과정의 전공 과목(전필·전선·전공심화) 중 학생이
 * 입력한 유효 행의 평점 합 / 등급이 매겨진(P·NP 제외) 학점 합. 소속전공(주전공 우선 귀속)과
 * 무관하게 이 전공의 전공 과목이면 모두 포함하며(주전공과 공유하는 전공 과목 포함), 숨은
 * 멤버십 flag 열({@link secMajorFlagCol})을 기준으로 집계하므로 수식 크기가 과목 수와
 * 무관하다(코드별 SUMIFS 나열은 과목이 많으면 8192자 한도를 넘겨 셀이 에러가 난다).
 * 해당 전공 등급 이수가 없으면 0.
 */
function secondaryMajorGpaExpr(r: RefApi, secKey: string): string {
  const flag: Criterion = col(r, secMajorFlagCol(secKey), lit('1'));
  const points = sumifs(r.refColumn(COL.points), [flag, validCrit(r)]);
  const graded = gradedCreditsExpr(r, [flag], true);
  return gpaRatio(points, graded, '0');
}

/**
 * 이 과목이 학생의 세부전공 요건에 해당하는지. 학부(tracks 존재)에서 세부전공을 고른 경우
 * "공통" 또는 선택 트랙 소속 과목만 요건 대상이다 (예: 인공지능학부 전필 = 공통 4과목 +
 * 선택 트랙 캡스톤디자인 1과목). 단일 학과이거나 세부전공 미선택이면 모든 과목이 대상.
 */
function courseInTrack(c: MajorCourse, m: MajorInput): boolean {
  if (m.tracks.length === 0 || !m.selectedTrack) return true;
  const note = (c.note ?? '').trim();
  if (note === '' || note === TRACK_COMMON) return true;
  return note
    .split(',')
    .map((t) => t.trim())
    .includes(m.selectedTrack);
}

/**
 * 이 전공의 전필 과목 중 학생이 이수(입력·유효)한 과목 수. 소속전공(주전공 우선 귀속)과
 * 무관하게 이 전공 전필이면 모두 인정하며(주전공과 공통인 전필 포함), 숨은 전필 flag
 * 열({@link secReqFlagCol})을 기준으로 집계하므로 수식 크기가 전필 과목 수와 무관하다
 * (코드별 COUNTIFS 나열은 전필이 많으면 8192자 한도를 넘겨 셀이 에러가 난다).
 * (portable subset: COUNTIFS 만 사용.)
 */
function requiredMajorDoneCountExpr(r: RefApi, secKey: string): string {
  return countifs([
    col(r, secReqFlagCol(secKey), lit('1')),
    validCrit(r),
    ...passedCrit(r),
  ]);
}

/** 교양 취득학점(교필+교선, raw). */
function genRawExpr(r: RefApi): string {
  return `(${categoryEarnedExpr(r, CATEGORY.genReq)}+${categoryEarnedExpr(r, CATEGORY.genElec)})`;
}

/** 졸업소요학점 미인정 교양 초과분 (교양최대인정학점 초과분). */
function genUnrecognizedExpr(r: RefApi): string {
  return `MAX(${genRawExpr(r)}-${r.ref(NAME.reqGenMax)},0)`;
}

/** 교양 영역 의무이수 현재값 (세부영역별 합, 유효=1). */
function areaEarnedExpr(r: RefApi, subAreas: string[]): string {
  if (subAreas.length === 0) return '0';
  return subAreas
    .map((sa) => creditsSumifs(r, [col(r, COL.subArea, lit(sa))]))
    .join('+');
}

/**
 * 등급이 매겨진(P·NP 제외) 학점 합계 = GPA 분모. Sums, over each numeric grade, the
 * 학점 of rows matching `extra` criteria AND that grade. `gated` appends the 유효=1
 * gate after the grade criterion (omit only where the extra criteria already
 * imply validity, e.g. a 마이크로디그리 membership flag). Used by every average/GPA.
 */
function gradedCreditsExpr(
  r: RefApi,
  extra: Criterion[],
  gated = false,
): string {
  return NUMERIC_GRADES.map((g) =>
    creditsSumifsRaw(r, [
      ...extra,
      col(r, COL.grade, lit(g)),
      ...(gated ? [validCrit(r)] : []),
    ]),
  ).join('+');
}

/** SUMIFS over 학점 with the exact criteria given (no implicit gate). */
function creditsSumifsRaw(r: RefApi, criteria: Criterion[]): string {
  return sumifs(r.refColumn(COL.credits), criteria);
}

/** 평점평균 비율을 동일한 IFERROR/ROUND 패턴으로 만든다. */
function gpaRatio(
  points: string,
  gradedCredits: string,
  fallback: string,
): string {
  return `IFERROR(ROUND((${points})/(${gradedCredits}),2),${fallback})`;
}

// --- 마이크로디그리 이수 현황 helpers ----------------------------------------
// A slot's flag column marks each input row whose 코드 belongs to the slot's
// chosen 디그리 (and is 유효=1); credits/points then aggregate via SUMIFS.

/**
 * Per-input-row membership flag for a 마이크로디그리 slot. 1 when the row is 유효,
 * the slot has a 디그리명, and the row's 코드 belongs to that 디그리. Membership is
 * tested by looking up the slot 디그리명 → its 연번 (MicroDegreeLookup col 2) and
 * checking whether that 연번 appears in the code's ",n,n," 연번 목록 (SEARCH of
 * ",N,"). Portable subset only (IF/AND/ISNUMBER/SEARCH/VLOOKUP/IFERROR).
 */
function mdFlagExpr(
  codeCell: string,
  validCell: string,
  listCell: string,
  nameCell: string,
): string {
  const no = vlookup(nameCell, NAME.microDegreeLookup, MD_NAME_LOOKUP_COL.no);
  const hit = `ISNUMBER(SEARCH(","&${no}&",",${listCell}))`;
  return `IF(OR(${codeCell}="",${validCell}<>1,${nameCell}="",${listCell}=""),0,IFERROR(IF(${hit},1,0),0))`;
}

/** Criterion matching a slot's membership-flag column against 1. */
function mdFlagCrit(r: RefApi, slot: number): Criterion {
  return { range: r.refColumn(mdFlagCol(slot)), match: '1' };
}

/** 마이크로디그리 이수학점 (slot): 유효·소속·취득(F·NP 제외) 과목 학점 합. */
function mdEarnedExpr(r: RefApi, slot: number): string {
  return sumifs(r.refColumn(COL.credits), [
    mdFlagCrit(r, slot),
    ...passedCrit(r),
  ]);
}

/** 마이크로디그리 필요학점 (slot): 디그리명 → MicroDegreeLookup 3열(필요학점). */
function mdRequiredExpr(nameCell: string): string {
  return `IF(${nameCell}="","",IFERROR(${vlookup(nameCell, NAME.microDegreeLookup, MD_NAME_LOOKUP_COL.req)},""))`;
}

/** 마이크로디그리 평균평점 (slot): 소속 과목 평점합 / 등급부여 학점합. */
function mdAverageExpr(r: RefApi, slot: number, nameCell: string): string {
  const flagCrit = mdFlagCrit(r, slot);
  const pts = sumifs(r.refColumn(COL.points), [flagCrit]);
  const graded = gradedCreditsExpr(r, [flagCrit]);
  return `IF(${nameCell}="","",${gpaRatio(pts, graded, '""')})`;
}

// --- 학년·학기별 이수 현황 helpers -------------------------------------------
// yearCell/termCell are same-row A1 refs to the block's 학년/학기 input cells.
// A 학기 of "전체"(TERM_ALL)은 해당 학년의 모든 학기를 합산한다(소계): 학기 조건을 빼고
// 학년만으로 SUMIFS 한다. 그 외에는 학년+학기 둘 다 일치하는 유효(=1) 행을 합산한다.

/**
 * Wraps an all-terms and a one-term expression in the shared 학년·학기 envelope:
 * blank 학년 → ""; 학기="전체" → 소계(all); else the single-term value(one).
 */
function breakdownEnvelope(
  yearCell: string,
  termCell: string,
  all: string,
  one: string,
): string {
  return `IF(${yearCell}="","",IF(${termCell}="${TERM_ALL}",${all},${one}))`;
}

/** Year (+ optional term) matching criteria for a 학년·학기별 row. */
function breakdownCriteria(
  r: RefApi,
  yearCell: string,
  termCell?: string,
): Criterion[] {
  const yr = col(r, COL.year, yearCell);
  return termCell === undefined ? [yr] : [yr, col(r, COL.semester, termCell)];
}

/** 학년·학기별 이수학점 (해당 학기, 또는 "전체"면 그 학년 전체 소계). */
function breakdownCreditsExpr(
  r: RefApi,
  yearCell: string,
  termCell: string,
): string {
  const allTerms = creditsSumifs(r, breakdownCriteria(r, yearCell));
  const oneTerm = creditsSumifs(r, breakdownCriteria(r, yearCell, termCell));
  return breakdownEnvelope(yearCell, termCell, allTerms, oneTerm);
}

/** 학년·학기별 평균평점 (해당 학기, 또는 "전체"면 그 학년 전체 소계). */
function breakdownAverageExpr(
  r: RefApi,
  yearCell: string,
  termCell: string,
): string {
  const pts = r.refColumn(COL.points);
  // 평점 합계 / 등급이 매겨진(P·NP 제외) 학점 합계.
  const avg = (crit: Criterion[]): string => {
    const ptsSum = sumifs(pts, [...crit, validCrit(r)]);
    const graded = gradedCreditsExpr(r, crit, true);
    return gpaRatio(ptsSum, graded, '""');
  };
  const all = avg(breakdownCriteria(r, yearCell));
  const one = avg(breakdownCriteria(r, yearCell, termCell));
  return breakdownEnvelope(yearCell, termCell, all, one);
}

/**
 * Auto-fill / attribution chain over the ordered majors + 교양. For a value
 * lookup (index 2..6) returns the first hit's column; the 코드 disambiguation is
 * "first major wins" (주전공 first). `fallback` is used when no lookup matches.
 */
function autoFillChain(
  majors: MajorInput[],
  codeCell: string,
  index: number,
  fallback: string,
): string {
  // Innermost: 교양, then fallback. Wrap each major last-to-first so 주전공 (index
  // 0) ends up outermost (first-major-wins).
  const seed = `IFERROR(${vlookup(codeCell, NAME.genEduLookup, index)},${fallback})`;
  const expr = foldLookups(
    majors,
    seed,
    (m, inner) =>
      `IFERROR(${vlookup(codeCell, majorLookupName(m.key), index)},${inner})`,
  );
  return `IF(${codeCell}="","",${expr})`;
}

/**
 * Nested chain that, for each major (declaration order → outermost), yields the
 * major's key when the 코드 is found in its lookup (VLOOKUP index-1 = 코드 itself
 * equals the 코드), else falls through. `seed` is the innermost fallback.
 *
 * The 코드 룩업(VLOOKUP)을 먼저 `IFERROR(...,"")` 로 감싸 실패해도 오류가 나지 않게 한 뒤
 * 코드와 비교하므로, 각 단계에서 fallback(`inner`)이 딱 한 번만 등장한다. (예전의
 * `IFERROR(IF(...,${inner}),${inner})` 형태는 inner 를 두 번 넣어 전공 수의 O(n²)로
 * 커졌고 전공이 많으면 엑셀 수식 길이 한도 8192자를 넘겨 셀이 에러가 났다.)
 */
function lookupHitExpr(
  codeCell: string,
  lookupName: string,
  resultCol: number,
  hitValue: string,
  fallback: string,
): string {
  const found = vlookup(codeCell, lookupName, resultCol);
  return `IF(IFERROR(${found},"")=${codeCell},${hitValue},${fallback})`;
}

function keyMatchChain(
  majors: MajorInput[],
  codeCell: string,
  seed: string,
): string {
  return foldLookups(majors, seed, (m, inner) =>
    lookupHitExpr(
      codeCell,
      majorLookupName(m.key),
      LOOKUP_COL.code,
      `"${m.key}"`,
      inner,
    ),
  );
}

/**
 * 소속전공 chain: returns the KEY of the first major whose lookup matches the 코드
 * (주전공 first), else "" (교양/unknown).
 *
 * 자기설계전공(자율전공학부)일 때는 seed 에 참고전공 계층을 둔다: 학위전공 어디에도 없고
 * 참고전공에서만 발견되는 코드는 주전공(자율전공)에 귀속시킨다. 이수구분 기본값은 '일선'이라
 * 그대로면 전공에 산입되지 않지만, 사용자가 이수구분을 '전선'으로 바꾸면(드롭다운) owner=주전공과
 * 맞물려 전공선택(전선) 이수학점 요건(categoryEarnedForMajorExpr, owner=primary)과 GPA(전공)에
 * 잡힌다. 참고전공은 학위전공/교양보다 낮은 계층이라, 학위전공/교양이 먼저 잡으면 그쪽이 이긴다.
 */
function ownerChain(
  majors: MajorInput[],
  codeCell: string,
  selfDesign: { primaryKey: string; references: MajorInput[] } | null = null,
): string {
  let seed = '""';
  if (selfDesign && selfDesign.references.length > 0) {
    seed = foldLookups(selfDesign.references, '""', (m, inner) => {
      const codeHit = vlookup(
        codeCell,
        majorLookupName(m.key),
        LOOKUP_COL.code,
      );
      return `IF(IFERROR(${codeHit},"")=${codeCell},"${selfDesign.primaryKey}",${inner})`;
    });
  }
  const expr = keyMatchChain(majors, codeCell, seed);
  return `IF(${codeCell}="","",${expr})`;
}

/**
 * 중복대상전공 chain. A course counts toward the 주전공 (owner = primary key) but is
 * ALSO listed in a secondary major's 교육과정 → it is a 주전공-secondary 공통과목 that
 * qualifies for 중복인정. Returns the FIRST such secondary's key (declaration
 * order), or "" if the course is not owned by the 주전공 or shared with none.
 *
 * 공통 여부는 같은 행의 전공과목 flag({@link secMajorFlagCol}, `flagCell(key)`)로 판정한다:
 * secondary 교육과정에 실려 있어도 교양(교필·교선 등)으로 편성된 과목은 그 전공의 전공학점이
 * 아니므로 중복인정 대상이 아니다. Only 주전공-owned rows are considered, so a
 * course the secondary itself owns (i.e. not also in 주전공) is handled by normal
 * attribution, not double-counted.
 */
function dupTargetChain(
  ownerCell: string,
  primaryKey: string,
  secondaries: MajorInput[],
  codeCell: string,
  flagCell: (secKey: string) => string,
): string {
  if (secondaries.length === 0) return '""';
  const expr = foldLookups(
    secondaries,
    '""',
    (m, inner) => `IF(${flagCell(m.key)}=1,"${m.key}",${inner})`,
  );
  // Only 주전공-owned courses can be 중복인정 sources.
  return `IF(${codeCell}="","",IF(${ownerCell}="${primaryKey}",${expr},""))`;
}

/**
 * 이 주전공-소유 코드가 몇 개의 복수/부/연계전공에서 전공과목인지 (0..n) = 같은 행 전공과목
 * flag 의 합. 주전공 소유가 아닌 행은 0. 고유분(=1)과 공유풀(≥2)을 가르는 dupShareCount 열의
 * 수식.
 */
function dupShareCountChain(
  ownerCell: string,
  primaryKey: string,
  secondaries: MajorInput[],
  codeCell: string,
  flagCell: (secKey: string) => string,
): string {
  if (secondaries.length === 0) return '0';
  const terms = secondaries.map((m) => flagCell(m.key)).join('+');
  return `IF(${codeCell}="",0,IF(${ownerCell}="${primaryKey}",${terms},0))`;
}

/**
 * 이 주전공-소유 코드가 특정 복수/부/연계전공 sec 의 전공과목이면 1, 아니면 0.
 * dupTarget(first-match)과 달리 여러 전공에 걸친 공유과목도 각 전공에 대해 1을 반환하므로,
 * 유동학점 재배분에서 전공별 실제 공유학점을 정확히 SUMIFS 할 수 있다.
 */
function secMemberChain(
  ownerCell: string,
  primaryKey: string,
  codeCell: string,
  flagCell: string,
): string {
  return `IF(${codeCell}="",0,IF(${ownerCell}="${primaryKey}",${flagCell},0))`;
}

/** 복수/부/연계전공의 이수구분 꼬리표 약어 (예: 복수전공 → "복전"). */
const ROLE_SUFFIX_ABBR: Record<string, string> = {
  복수전공: '복전',
  부전공: '부전',
  연계전공: '연계',
};

/**
 * 복수/부/연계전공별 이수구분 꼬리표 (예: "복전1"). 같은 role 안에서 선언순으로 1부터
 * 번호를 매긴다. 주전공(및 교양/일선)은 꼬리표가 없다.
 */
function secondarySuffixMap(secondaries: MajorInput[]): Map<string, string> {
  const perRole = new Map<string, number>();
  const out = new Map<string, string>();
  for (const m of secondaries) {
    const abbr = ROLE_SUFFIX_ABBR[m.role] ?? m.role;
    const n = (perRole.get(m.role) ?? 0) + 1;
    perRole.set(m.role, n);
    out.set(m.key, `${abbr}${n}`);
  }
  return out;
}

/**
 * 자기설계전공에서 참고전공에서만 발견된 코드의 이수구분 기본 표시값. 값은 '일선'이지만
 * 참고전공 소스이므로 사용자가 드롭다운으로 '전선'으로 바꿀 수 있음을 알린다. 접두어가
 * '일선'이라 catCrit 의 와일드카드('일선*')로 일선으로 집계된다(전공 미산입). 사용자가
 * '전선'으로 바꾸면 '전선*'로 잡혀 전공선택 이수학점·전공 GPA 에 산입된다.
 */
const REF_ELECTIVE_HINT = `${CATEGORY.genSelect}(변경가능)`;

/**
 * 이수구분 기본값 체인. 우선순위(높음→낮음): 학위전공(주전공 우선, first-match) → 교양 →
 * 참고전공(자기설계전공만) → 최종 fallback('일선').
 *
 * 참고전공 과목의 이수구분:
 *  · 그 외 학과: 참고전공은 졸업요건·전공 GPA 에 관여하지 않아야 하므로(오산입 방지) 참고전공
 *    계층을 넣지 않는다. 학위전공·교양 어디에도 없으면 항상 최종 fallback 인 '일선'.
 *  · 자기설계전공(자율전공학부 등): 참고전공에서만 발견되는 코드는 '일선(변경가능)'으로 표시한다.
 *    교양 과목이라면 이미 상위 교양 계층에서 교필/교선으로 잡히므로, 여기까지 내려오는 참고전공
 *    코드는 교양이 아닌 전공성 과목뿐이다. 기본값은 '일선'(집계상 미산입)이며, 사용자가 승인받아
 *    전공선택으로 설계한 과목은 이수구분 셀의 드롭다운으로 '전선'을 직접 선택한다(그때 owner=
 *    주전공 귀속과 맞물려 전공선택 이수학점·전공 GPA 에 산입된다).
 *
 * 최종 fallback 은 어디에도 없는 코드에 대한 값으로 항상 '일선'이다.
 */
function categoryBaseChain(
  degreeMajors: MajorInput[],
  references: MajorInput[],
  codeCell: string,
  selfDesign: boolean,
): string {
  const finalFallback = `"${CATEGORY.genSelect}"`;
  // 참고전공 계층(교양 아래, fallback 위)은 자기설계전공일 때만: 참고전공에서 발견되면
  // '일선(변경가능)'으로 표시(집계는 '일선*'로 일선 처리). 없으면 그냥 '일선'.
  const refSeed = selfDesign
    ? foldLookups(references, finalFallback, (m, inner) => {
        const codeHit = vlookup(
          codeCell,
          majorLookupName(m.key),
          LOOKUP_COL.code,
        );
        return `IF(IFERROR(${codeHit},"")=${codeCell},"${REF_ELECTIVE_HINT}",${inner})`;
      })
    : finalFallback;
  // 교양 계층: 학위전공 다음, 참고전공보다 위. 교양 편성에 있으면 교필/교선.
  const genSeed = `IFERROR(${vlookup(codeCell, NAME.genEduLookup, LOOKUP_COL.reqCategory)},${refSeed})`;
  // 학위전공 계층(최상위, 주전공 우선 first-match).
  const expr = foldLookups(
    degreeMajors,
    genSeed,
    (m, inner) =>
      `IFERROR(${vlookup(codeCell, majorLookupName(m.key), LOOKUP_COL.reqCategory)},${inner})`,
  );
  return `IF(${codeCell}="","",${expr})`;
}

/**
 * 입력 블록 이수구분 표시값. 기본 이수구분(교필/전선/…)에, 이 과목을 소유(첫 매칭)한 전공이
 * 복수/부/연계전공이면 꼬리표를 붙인다(예: "전선(복전1)"). 주전공·교양·일선은 기본값만.
 * 소속전공(owner) 셀은 같은 행의 숨은 헬퍼로 이미 계산돼 있어 이를 참조한다. 참고전공은
 * owner 체인에서 제외되므로 꼬리표가 붙지 않는다(순수 표시용 기본 이수구분만).
 */
function categoryWithMajorSuffix(
  degreeMajors: MajorInput[],
  references: MajorInput[],
  secondaries: MajorInput[],
  codeCell: string,
  ownerCell: string,
  selfDesign: boolean,
): string {
  const base = categoryBaseChain(
    degreeMajors,
    references,
    codeCell,
    selfDesign,
  );
  const suffixes = secondarySuffixMap(secondaries);
  if (suffixes.size === 0) return base;
  // owner 키별로 꼬리표를 IF 로 선택. 기본(주전공/교양)은 꼬리표 없음.
  const chain = secondaries.reduceRight(
    (inner, m) =>
      `IF(${ownerCell}="${m.key}","(${suffixes.get(m.key)})",${inner})`,
    '""',
  );
  return `IF(${codeCell}="","",(${base})&(${chain}))`;
}

/** 대시보드 섹션별 고정 행 번호. */
function buildDashboardRowPlan(
  areaRowsLength: number,
  secondaryCount: number,
): {
  summaryTitleRow: number;
  summaryBlockRow: number;
  areaLabelRow: number;
  areaHeaderRowNum: number;
  secondaryLabelRow: number;
  microLabelRow: number;
  microHeaderRowNum: number;
  inputTitleRow: number;
  inputTableRow: number;
} {
  const summaryTitleRow = 1;
  const summaryBlockRow = 2;
  const areaLabelRow = 7;
  const areaHeaderRowNum = areaLabelRow + 1;
  const areaTableLastRow = areaHeaderRowNum + areaRowsLength;
  const secondaryLabelRow = areaTableLastRow + 2;
  const secondaryLastRow =
    secondaryCount > 0
      ? secondaryLabelRow + 1 + secondaryCount
      : areaTableLastRow;
  const microLabelRow = secondaryLastRow + 2;
  const microHeaderRowNum = microLabelRow + 1;
  const inputTitleRow = 1;
  const inputTableRow = inputTitleRow + 1;
  return {
    summaryTitleRow,
    summaryBlockRow,
    areaLabelRow,
    areaHeaderRowNum,
    secondaryLabelRow,
    microLabelRow,
    microHeaderRowNum,
    inputTitleRow,
    inputTableRow,
  };
}

function buildMicroDashboardRows(): CellSpec[][] {
  return Array.from({ length: MICRO_SLOTS }, (_v, slot) => {
    const nameRef = (r: RefApi): string => r.ref(mdNameCell(slot));
    const earned = (r: RefApi): string => mdEarnedExpr(r, slot);
    const req = (r: RefApi): string => mdRequiredExpr(nameRef(r));
    return [
      {
        name: mdNameCell(slot),
        style: 'input',
        locked: false,
        dropdownFormula: NAME.microDegreeNameList,
      },
      {
        style: 'computedRight',
        formula: (r: RefApi) =>
          `IF(${nameRef(r)}="","",(${earned(r)})&"/"&(${req(r)}))`,
      },
      {
        style: 'computedRight',
        formula: microVerdictFormula(nameRef, earned, req),
      },
      {
        style: 'computedRight',
        numFmt: '0.00',
        formula: (r: RefApi) => mdAverageExpr(r, slot, nameRef(r)),
      },
    ];
  });
}

function buildSecondaryDashboardRows(secondaries: MajorInput[]): CellSpec[][] {
  return secondaries.map((m) => {
    const reqTotal = requiredMajorCodes(m).length;
    return [
      { value: m.displayName, style: 'label' },
      { value: m.role, style: 'computedRight' },
      {
        name: `dash:sec:${m.key}:earnedReq`,
        style: 'computedRight',
        formula: (r: RefApi) =>
          `(${r.ref(`dash:sec:${m.key}:value`)})&"/"&(${r.ref(`dash:sec:${m.key}:req`)})`,
      },
      {
        style: 'computedRight',
        formula: verdictFormula(
          (r) => r.ref(`dash:sec:${m.key}:value`),
          (r) => r.ref(`dash:sec:${m.key}:req`),
        ),
      },
      {
        name: `dash:sec:${m.key}:reqDone`,
        style: 'computedRight',
        formula: (r: RefApi) =>
          `(${requiredMajorDoneCountExpr(r, m.key)})&"/"&${reqTotal}`,
      },
      {
        style: 'computedRight',
        formula: verdictFormula(
          (r) => `(${requiredMajorDoneCountExpr(r, m.key)})`,
          () => `${reqTotal}`,
        ),
      },
      {
        style: 'computedRight',
        formula: (r: RefApi) =>
          `(${dupAppliedExpr(r, m)})&"/"&(${r.ref(dupCapName(m))})`,
      },
      {
        name: `dash:sec:${m.key}:slackLeft`,
        style: 'computedRight',
        numFmt: '0',
        formula: (r: RefApi) => {
          const elecShared = secMemberRawByCatExpr(
            r,
            m.key,
            CATEGORY.majorElec,
          );
          const reqShared = secMemberRawByCatExpr(r, m.key, CATEGORY.majorReq);
          const elecApplied = `MAX(${dupAppliedExpr(r, m)}-${reqShared},0)`;
          const sharedTransferable = `MAX(${elecShared}-${elecApplied},0)`;
          const uniqueLeftover = `MAX(${secUniqueMovableFormula(r, m)}-${r.ref(secUniqueDrawName(m.key))},0)`;
          return `${sharedTransferable}+${uniqueLeftover}`;
        },
      },
      {
        style: 'computedRight',
        numFmt: '0.00',
        formula: (r: RefApi) => secondaryMajorGpaExpr(r, m.key),
      },
    ];
  });
}

/**
 * 대시보드 시트의 단일 진입점. 이 함수는 단순히 크기가 큰 것이 아니라, 요약표/교양표/
 * 다중전공표/마이크로디그리표/입력표가 같은 행·열 바인딩과 formula closure를 공유하기 때문에
 * 분해 시 수식과 숨은 열 위치가 함께 변한다. 순수 계산은 위의 helper 함수들로 분리돼 있고,
 * 여기서는 배치와 정의명 바인딩만 오케스트레이션한다. 이 구조는 시트의 exact-output 계약이다.
 */
export function dashboardSheet(
  config: GenerateConfig,
  rules: GenEduRules,
): SheetSpec {
  const { student, majors } = config;
  const primary = primaryMajor(config);
  const secondaries = secondaryMajors(config);
  const multi = hasSecondaryMajors(config);
  // 참고전공(reference majors)은 과목명·학점 자동완성에만 쓰이고 졸업요건·소속전공 귀속에는
  // 관여하지 않는다. 이수구분·소속전공(owner) 체인은 참고전공을 제외한 학위 전공만으로 만든다.
  // (autoFillChain 의 과목명·학점 룩업에는 참고전공까지 포함된 전체 `majors` 를 그대로 쓴다.)
  const degreeMajors = majors.filter((m) => m.role !== '참고전공');
  // 참고전공(reference majors). 자기설계전공일 때 owner 귀속(주전공)에 참고한다.
  const references = referenceMajors(config);
  // 주전공이 자기설계전공(자율전공학부)인지: 참고전공 소스 코드를 주전공에 owner 귀속하고,
  // 이수구분 셀에 일선/전선 드롭다운을 달지 결정한다.
  const selfDesign = isSelfDesignPrimary(config);

  // 교양 영역 의무이수: 공통 요건 + 사용자 계열에 해당하는 계열별 요건만 표시한다
  // (다른 계열용 행은 아예 생성하지 않는다). 요건 집합은 입학연도 버전 규칙에서 온다.
  const areaReqs = rules.areaReqs.filter(
    (a: AreaReq) => !a.track || a.track === student.track,
  );

  // 총 이수학점(인정) = 취득학점 합계 - 교양최대인정 초과분.
  const earnedTotal: CellSpec['formula'] = (r) =>
    `${creditsSumifs(r, [])}-${genUnrecognizedExpr(r)}`;

  // --- 교과구분별 인정치 (recognized) 모델 -------------------------------------
  // 규정(졸업사정 지침 II.나.다)상 각 교과구분 칸은 "소요학점까지"만 그 구분으로
  // 인정하고, 초과분·부복수전공 취득학점은 모두 일반선택으로 흡수한다. 그러므로
  // 가로 6칸(교필+교선+전필+전선+심화+일선)의 인정치 합 = 총 이수학점(H3)이 성립한다.
  //   · 교필/교선 인정 = MIN(물리취득, 소요)  ← 교양초과(소요~교양최대인정)는 일선(다-1)
  //   · 전필/전선/심화 인정 = MIN(주전공취득, 소요)  ← 전공초과는 일선(다-2)
  //   · 일선 인정 = H3 − (위 5칸 인정치 합)
  //       = 순수일선 + 교양초과 + 전공초과 + 부·복수전공 취득 전공학점(다-3).
  //     (복수전공 교육과정의 교양과목(CLT 등)은 전공학점이 아니므로 교양으로 계상되어
  //      이미 교필/교선 물리취득에 포함됨 → 일선으로 이중산입되지 않는다.)
  //   교양최대인정(45) 초과분은 H3에서 이미 제외되므로(genUnrecognizedExpr) 일선에도
  //   포함되지 않는다.

  /** 물리(실제) 취득학점 per category (인정 상한 적용 전). */
  const categoryRawExpr = (c: CategoryCol, r: RefApi): string => {
    if (c.key === 'genReq') return genReqValueExpr(r, primary.key);
    if (c.key === 'genElec') return genElecValueExpr(r, primary.key);
    if (c.key === 'genSelect') return categoryEarnedExpr(r, CATEGORY.genSelect);
    // 전공 categories: 주전공 귀속 취득만.
    return categoryEarnedForMajorExpr(r, c.cat, primary.key);
  };

  /** 최적화로 복수전공에 넘겨준 총 학점(모든 복수/부/연계전공 이동량 T 합). */
  const totalMovedExpr = (r: RefApi): string =>
    secondaries.length === 0
      ? '0'
      : `(${secondaries.map((m) => r.ref(secMoveName(m.key))).join('+')})`;

  /**
   * 주전공 전선 표시용 실제이수 = raw − 복수전공으로 넘겨준 총 학점. 사용자 선택("양쪽 모두
   * 반영")에 따라 넘어간 학점을 주전공 전선 표시에서도 뺀다. 유동학점(이동 재원)은 전선
   * 여유(전선surplus)에서만 나오므로 넘어간 총량은 전부 전선에서 차감한다(전필은 대상 아님).
   * 인정치(:num)와 슬랙 계산은 원래 raw 를 쓰므로 영향 없다.
   */
  const categoryDisplayRawExpr = (c: CategoryCol, r: RefApi): string => {
    const raw = categoryRawExpr(c, r);
    if (secondaries.length === 0) return raw;
    if (c.key !== 'majorElec') return raw;
    // 전선에서 빠지는 몫 = 넘어간 총량(전액 전선 여유에서 나옴).
    return `${raw}-${totalMovedExpr(r)}`;
  };

  /** 교과구분 소요학점 (전공심화는 다중전공 시 0으로 gate). */
  const categoryReqExpr = (c: CategoryCol, r: RefApi): string => {
    if (c.key === 'majorAdv' && multi) return '0';
    return r.ref(majorName(primary.key, c.field));
  };

  /** 인정치(numeric) defined-name for a category (hidden helper cell). */
  const numName = (key: string): string => `dash:${key}:num`;

  const nonSelectCols = CATEGORY_COLS.filter((c) => c.key !== 'genSelect');

  /** 일선 인정치 = H3 − (교필+교선+전필+전선+심화 인정치). 다-1/2/3 일괄 흡수. */
  const genSelectNumExpr = (r: RefApi): string =>
    `${r.ref('dash:total:value')}-(${nonSelectCols
      .map((c) => r.ref(numName(c.key)))
      .join('+')})`;

  /** 인정치(numeric) formula per category. */
  const categoryNumFormula = (c: CategoryCol): CellSpec['formula'] => {
    if (c.key === 'genSelect') return genSelectNumExpr;
    return (r) => `MIN(${categoryRawExpr(c, r)},${categoryReqExpr(c, r)})`;
  };

  const gpa: CellSpec['formula'] = (r) => {
    const points = sumifs(r.refColumn(COL.points), [validCrit(r)]);
    const graded = gradedCreditsExpr(r, [], true);
    return gpaRatio(points, graded, '0');
  };

  // GPA(전공): 전공 이수구분(전필·전선·전공심화) 과목만의 평점평균. SUMIFS는 OR을
  // 못하므로 각 이수구분을 개별 SUMIFS 로 더한다. 분자 = 전공 과목 평점 합, 분모 =
  // 전공 과목 중 등급이 매겨진(P·NP 제외) 학점 합. 전공 등급 이수가 없으면 0.
  const majorGpa: CellSpec['formula'] = (r) => {
    const points = MAJOR_GPA_CATS.map((cat) =>
      sumifs(r.refColumn(COL.points), [catCrit(r, cat), validCrit(r)]),
    ).join('+');
    const graded = MAJOR_GPA_CATS.map((cat) =>
      gradedCreditsExpr(r, [catCrit(r, cat)], true),
    ).join('+');
    return gpaRatio(points, graded, '0');
  };

  // 주전공 per-category VISIBLE 이수학점 셀. 인정치(:num, 숨은 숫자셀)를 그대로
  // 보여주되, 물리 취득이 인정치를 초과하는 구분(예 전선 82 > 인정 18)은 사람이
  // 읽는 문자열 "18(82)" (=인정(실제이수)) 로 표시한다. 충족여부·가로합은 :num 을
  // 참조하므로 문자열 표시가 숫자 비교를 깨지 않는다. 일선은 항상 순수 숫자.
  const categoryValueFormula = (c: CategoryCol): CellSpec['formula'] => {
    const numRef = (r: RefApi): string => r.ref(numName(c.key));
    if (c.key === 'genSelect') return numRef;
    return (r) => {
      // 표시용 실제이수: 전선은 복수전공으로 넘겨준 학점을 뺀 값(양쪽 반영).
      const raw = categoryDisplayRawExpr(c, r);
      const num = numRef(r);
      // 인정치 < 실제이수 → "인정(실제)" 문자열, 아니면 숫자 인정치.
      return `IF((${raw})>${num},${num}&"("&(${raw})&")",${num})`;
    };
  };

  // --- Summary rows (구분 | ...카테고리... | 총 이수학점 | GPA) ---
  const labelRow: CellSpec[] = [
    { value: '구분', style: 'header' },
    ...CATEGORY_COLS.map((c) => ({ value: c.label, style: 'header' as const })),
    { value: '총 이수학점', style: 'header' },
    { value: 'GPA', style: 'header' },
    { value: 'GPA(전공)', style: 'header' },
  ];

  const valueRow: CellSpec[] = [
    { value: '이수학점', style: 'label' },
    ...CATEGORY_COLS.map((c) => ({
      name: `dash:${c.key}:value`,
      style: 'computedRight' as const,
      numFmt: '0',
      formula: categoryValueFormula(c),
    })),
    {
      name: 'dash:total:value',
      style: 'computedRight',
      numFmt: '0',
      formula: earnedTotal,
    },
    {
      name: 'dash:gpa:value',
      style: 'computedRight',
      numFmt: '0.00',
      formula: gpa,
    },
    {
      name: 'dash:majorGpa:value',
      style: 'computedRight',
      numFmt: '0.00',
      formula: majorGpa,
    },
  ];

  const reqRow: CellSpec[] = [
    { value: '필요학점', style: 'label' },
    ...CATEGORY_COLS.map((c) => ({
      name: `dash:${c.key}:req`,
      style: 'computedRight' as const,
      numFmt: '0',
      formula: (r: RefApi) => categoryReqExpr(c, r),
    })),
    {
      name: 'dash:total:req',
      style: 'computedRight',
      numFmt: '0',
      formula: (r: RefApi) => r.ref(majorName(primary.key, 'total')),
    },
    {
      name: 'dash:gpa:req',
      style: 'computedRight',
      numFmt: '0.00',
      formula: (r: RefApi) => r.ref(NAME.reqMinGpa),
    },
    {
      name: 'dash:majorGpa:req',
      style: 'computedRight',
      numFmt: '0.00',
      formula: (r: RefApi) => r.ref(NAME.reqMinGpa),
    },
  ];

  // Summary verdict cells (aligned under each category / total / GPA). 교과구분
  // 칸은 숨은 숫자 인정치(:num)로 판정한다 (표시 셀은 "18(82)" 같은 문자열일 수 있음).
  const summaryVerdictPairs = [
    ...CATEGORY_COLS.map((c) => ({
      value: numName(c.key),
      req: `dash:${c.key}:req`,
    })),
    { value: 'dash:total:value', req: 'dash:total:req' },
    { value: 'dash:gpa:value', req: 'dash:gpa:req' },
    { value: 'dash:majorGpa:value', req: 'dash:majorGpa:req' },
  ];

  const verdictRow: CellSpec[] = [
    { value: '충족여부', style: 'label' },
    ...summaryVerdictPairs.map((p) => ({
      style: 'computedRight' as const,
      formula: (r: RefApi) =>
        verdict(r.ref(p.value), r.ref(p.req), ICON_OK, ICON_NO),
    })),
  ];

  // 교과구분별 인정치(numeric) — 숨은 헬퍼 열(NUM_HELPER_COL)에 6칸. 표시 이수학점
  // 셀·충족여부·가로합이 모두 이 숫자 인정치를 참조한다. (일선은 H3−나머지5칸으로
  // 정의되어 가로 6칸 인정치 합 = 총 이수학점(H3)이 항등적으로 성립.)
  const numRow: CellSpec[] = CATEGORY_COLS.map((c) => ({
    name: numName(c.key),
    style: 'computed' as const,
    numFmt: '0',
    formula: categoryNumFormula(c),
  }));

  // Per-secondary-major requirement rows (다중전공 이수 현황).
  const secondaryReqField = (m: MajorInput): string =>
    m.role === '부전공'
      ? majorName(m.key, 'minorCredits')
      : majorName(m.key, 'secondMajor');

  // 교양 영역 의무이수 table rows.
  const areaHeaderRow: CellSpec[] = [
    { value: '교양 영역', style: 'header' },
    { value: '이수학점', style: 'header' },
    { value: '필요학점', style: 'header' },
    { value: '충족여부', style: 'header' },
  ];
  const areaRows: CellSpec[][] = areaReqs.map((a) => [
    { value: a.label, style: 'label' },
    {
      name: `dash:area:${a.key}:value`,
      style: 'computedRight',
      numFmt: '0',
      formula: (r: RefApi) => areaEarnedExpr(r, a.subAreas),
    },
    {
      // 요건이 표시되는 행은 모두 사용자 계열에 해당하므로 기준값은 상수다.
      name: `dash:area:${a.key}:req`,
      value: a.required,
      style: 'computedRight',
      numFmt: '0',
    },
    {
      style: 'computedRight',
      formula: (r: RefApi) =>
        verdict(
          r.ref(`dash:area:${a.key}:value`),
          r.ref(`dash:area:${a.key}:req`),
          ICON_OK,
          ICON_NO,
        ),
    },
  ]);

  // 교양 인정학점 하한 (졸업요건). 이수학점 = 인정 교양학점 = MIN(교필+교선, 교양최대인정),
  // 필요학점 = ReqGenMin (입학연도 버전 하한, 학과 예외시 override). 영역 표에 한 행 추가.
  areaRows.push([
    { value: '교양 인정학점', style: 'label' },
    {
      name: 'dash:genMin:value',
      style: 'computedRight',
      numFmt: '0',
      formula: (r: RefApi) => `MIN(${genRawExpr(r)},${r.ref(NAME.reqGenMax)})`,
    },
    {
      name: 'dash:genMin:req',
      style: 'computedRight',
      numFmt: '0',
      formula: (r: RefApi) => r.ref(NAME.reqGenMin),
    },
    {
      style: 'computedRight',
      formula: (r: RefApi) =>
        verdict(
          r.ref('dash:genMin:value'),
          r.ref('dash:genMin:req'),
          ICON_OK,
          ICON_NO,
        ),
    },
  ]);

  // --- 최적화: 주전공 전선 여유(유동학점) 그리디 재배분 -----------------------
  // 유동학점 = 주전공↔복수전공 공유 과목 학점 중 "주전공 최소요건을 지키면서 복수전공으로
  // 가져올 수 있는" 학점. 전필은 대상에서 제외한다: 부·복수·연계전공 이수 지침 제9조①상
  // 전필은 "전 과목 이수"가 최소요건이므로 남는 여유로 볼 수 없다. 따라서 여유는 주전공
  // 전선의 요건 초과분(전선raw − 전선req)만으로 본다. 복수전공이 여럿이면 선언 순서대로
  // 이 여유를 소모한다.
  const primarySlackExpr = (r: RefApi): string => {
    const elecRaw = categoryEarnedForMajorExpr(
      r,
      CATEGORY.majorElec,
      primary.key,
    );
    const elecReq = r.ref(majorName(primary.key, 'majorElec'));
    return `MAX(${elecRaw}-${elecReq},0)`;
  };

  // 이 전공 재배분 직전의 주전공 전선 여유 잔량. 첫 전공은 전체 여유, 이후 전공은
  // 앞 전공의 (잔량 − 이동량 T). 참조 체인은 선언순으로 단방향.
  const secSlackBeforeExpr =
    (i: number): CellSpec['formula'] =>
    (r: RefApi): string => {
      const prev = secondaries[i - 1];
      if (i === 0 || !prev) return primarySlackExpr(r);
      return `${r.ref(secSlackBeforeName(prev.key))}-${r.ref(secMoveName(prev.key))}`;
    };

  // 이 전공 재배분 직전의 전역 공유풀(C) 잔량. 첫 전공은 전체 C, 이후 전공은 앞 전공의
  // (잔량 − 공유풀에서 당겨 쓴 학점 ds).
  const secCBeforeExpr =
    (i: number): CellSpec['formula'] =>
    (r: RefApi): string => {
      const prev = secondaries[i - 1];
      if (i === 0 || !prev) return globalCPoolExpr(r, primary.key);
      return `${r.ref(secCBeforeName(prev.key))}-${r.ref(secCDrawName(prev.key))}`;
    };

  // 이 전공의 요건 부족분 = MAX(요건 L6 − 재배분전 이수학점, 0).
  const secShortfallExpr = (m: MajorInput, r: RefApi): string =>
    `MAX(${r.ref(secondaryReqField(m))}-(${secondaryBaseEarnedExpr(r, m)}),0)`;

  // 이 전공의 고유(중복전공수=1) 이동 가능 학점. 상한(cap)이 공유풀(C)부터 소진한다는
  // 가정(학생 유리) 하에, 상한이 고유분을 잠식하는 몫만 제외한다.
  //   cap_on_unique = MAX(cap − MIN(Cshare, cap), 0)
  //   uniqueMovable = MAX(uniqueRaw − cap_on_unique, 0)
  const secUniqueMovableExpr = (m: MajorInput, r: RefApi): string =>
    secUniqueMovableFormula(r, m);

  // 이 전공이 실제로 이동 가능한 총 공유학점 = memberRaw − 중복인정된 base 몫.
  const secMovableExpr = (m: MajorInput, r: RefApi): string =>
    `MAX(${secMemberRawExpr(r, m.key)}-${dupAppliedExpr(r, m)},0)`;

  // 고유분에서 당겨 쓰는 몫 du = MIN(요건부족분, 고유이동가능, 남은 전선여유).
  const secUniqueDrawExpr =
    (m: MajorInput): CellSpec['formula'] =>
    (r) =>
      `MIN(${secShortfallExpr(m, r)},${secUniqueMovableExpr(m, r)},${r.ref(secSlackBeforeName(m.key))})`;

  // 공유풀에서 당겨 쓰는 몫 ds = MIN(남은 요건부족분, 공유풀 잔량, 남은 여유, 남은 이동여력).
  //   남은 요건부족분 = 요건부족분 − du ; 남은 여유 = slackBefore − du ;
  //   남은 이동여력 = movable − du.  (du 는 이미 계산된 셀 참조.)
  const secCDrawExpr =
    (m: MajorInput): CellSpec['formula'] =>
    (r) => {
      const du = r.ref(secUniqueDrawName(m.key));
      const needLeft = `MAX(${secShortfallExpr(m, r)}-${du},0)`;
      const slackLeft = `MAX(${r.ref(secSlackBeforeName(m.key))}-${du},0)`;
      const moveLeft = `MAX(${secMovableExpr(m, r)}-${du},0)`;
      return `MIN(${needLeft},${r.ref(secCBeforeName(m.key))},${slackLeft},${moveLeft})`;
    };

  // 이동량 T = du + ds. 요건까지만 채우고(최대 L6/L6) 넘기지 않는다.
  const secMoveExpr =
    (m: MajorInput): CellSpec['formula'] =>
    (r: RefApi): string =>
      `${r.ref(secUniqueDrawName(m.key))}+${r.ref(secCDrawName(m.key))}`;

  // 최적화 반영 이수학점 = 재배분전 이수학점 + 이동량 T.
  const secOptimizedEarnedExpr =
    (m: MajorInput): CellSpec['formula'] =>
    (r: RefApi): string =>
      `${secondaryBaseEarnedExpr(r, m)}+${r.ref(secMoveName(m.key))}`;

  // 숨은 헬퍼 셀(전공별 7칸: 전선여유 잔량, 공유풀 잔량, 고유당김 du, 공유당김 ds,
  // 이동량 T, 최적화 이수학점(:value), 요건(:req)). 참조 체인은 선언순으로 단방향
  // (du→ds→T, 그리고 다음 전공의 slackBefore/cBefore 는 앞 전공 셀만 참조).
  // :value/:req 는 표의 "학점이수(이수/필요)" 문자열과 학점충족 판정이 참조하는 숫자셀.
  // 단일 숨은 열(secHelperCol)에 전공별로 세로로 쌓는다 → 한 칸당 한 행.
  const secHelperCells: CellSpec[][] = secondaries.flatMap((m, i) => [
    [
      {
        name: secSlackBeforeName(m.key),
        style: 'computed' as const,
        numFmt: '0',
        formula: secSlackBeforeExpr(i),
      },
    ],
    [
      {
        name: secCBeforeName(m.key),
        style: 'computed' as const,
        numFmt: '0',
        formula: secCBeforeExpr(i),
      },
    ],
    [
      {
        name: secUniqueDrawName(m.key),
        style: 'computed' as const,
        numFmt: '0',
        formula: secUniqueDrawExpr(m),
      },
    ],
    [
      {
        name: secCDrawName(m.key),
        style: 'computed' as const,
        numFmt: '0',
        formula: secCDrawExpr(m),
      },
    ],
    [
      {
        name: secMoveName(m.key),
        style: 'computed' as const,
        numFmt: '0',
        formula: secMoveExpr(m),
      },
    ],
    [
      {
        name: `dash:sec:${m.key}:value`,
        style: 'computed' as const,
        numFmt: '0',
        formula: secOptimizedEarnedExpr(m),
      },
    ],
    [
      {
        name: `dash:sec:${m.key}:req`,
        style: 'computed' as const,
        numFmt: '0',
        formula: (r: RefApi) => r.ref(secondaryReqField(m)),
      },
    ],
  ]);

  // 다중전공 이수 현황 table rows (one per secondary major).
  // 학점이수(이수/필요) 와 별도로, 전필 전 과목 이수 여부(부·복수·연계전공 이수 지침
  // 제9조①)를 "전필이수(이수/전체)" + "전필충족" 으로, 주전공 공통과목의 중복 상황을
  // "중복/인정(실제중복/인정)" 으로, 그리고 주전공 전선 공유과목 중 가져올 수 있는 학점과
  // 요건 충족 후 남은 복수전공 고유학점을 합한 "초과학점" 으로 함께 보여준다.
  const secondaryHeaderRow = SECONDARY_HEADER_ROW;
  const secondaryRows = buildSecondaryDashboardRows(secondaries);

  // 마이크로디그리 이수 현황 table rows (MICRO_SLOTS user-fillable rows).
  // 마이크로디그리 | 학점이수(이수/필요) | 충족 | 평균평점.
  // 디그리명은 드롭다운(MicroDegreeNameList)에서 선택하고, 학점/평점은 hidden
  // 소속 flag 열(mdFlagCol)을 통해 SUMIFS 로 집계한다. 마이크로디그리는 졸업요건이
  // 아니므로(운영 지침 제9조) 이 블록은 참고용이며 졸업요건 판정에는 반영되지 않는다.
  const microHeaderRow = MICRO_HEADER_ROW;
  const microRows = buildMicroDashboardRows();

  // --- Row plan -------------------------------------------------------------
  // LEFT column stack (col A):
  //   Row 1   : "졸업 요건 현황" section title.
  //   Rows 2-5: 졸업요건 summary (cols A:J).
  //   Row 7   : "교양 영역 의무이수 현황" title (+ "학생 정보" title at col F).
  //   Row 8   : 교양 영역 table header; rows 9.. area rows.
  //   Below   : "다중전공 이수 현황" title + table, then, side-by-side at the bottom,
  //             "마이크로디그리 이수 현황" (cols A:D) and "학년·학기별 이수 현황" (cols F:I).
  // RIGHT of the summary (col L):
  //   Row 1   : "이수 과목 입력" title.
  //   Row 2   : input table header; rows 3.. entries.
  const {
    summaryTitleRow,
    summaryBlockRow,
    areaLabelRow,
    areaHeaderRowNum,
    secondaryLabelRow,
    microLabelRow,
    microHeaderRowNum,
    inputTitleRow,
    inputTableRow,
  } = buildDashboardRowPlan(areaRows.length, secondaries.length);

  // 최적화 재배분 헬퍼 셀(전공별 7칸)이 들어갈 숨은 열 (교과구분 인정치 헬퍼 뒤).
  const secHelperCol = NUM_HELPER_COL + CATEGORY_COLS.length;

  // per-secondary 멤버십 flag 열(입력 행과 1:1). 유동학점 A/B/C 재배분의 정확한
  // 전공별 공유학점 집계용. secHelperCol 오른쪽에 전공 수만큼 나란히 둔다.
  const secMemberFirstCol = secHelperCol + 1;

  // per-secondary 전공과목 flag 열(입력 행과 1:1). GPA(전공) 집계용(owner 무관). 멤버십
  // flag 열 오른쪽에 전공 수만큼 나란히 둔다.
  const secMajorFlagFirstCol = secMemberFirstCol + secondaries.length;

  // per-secondary 전필 flag 열(입력 행과 1:1). 전필 이수 현황 집계용(owner 무관). 전공과목
  // flag 열 오른쪽에 전공 수만큼 나란히 둔다.
  const secReqFlagFirstCol = secMajorFlagFirstCol + secondaries.length;

  return defineSheet({
    name: SHEET.dashboard,
    columns: [
      // col A holds all left-column section titles + the summary 구분 col + 교양
      // 영역 labels + 다중전공 names, so it is the widest.
      { index: 1, width: 22 },
      { index: 2, width: 12 },
      { index: 3, width: 12 },
      // col D no longer holds 교과목명 (that moved into the input block at col O);
      // here it is only a category value / 충족여부 column, so keep it narrow.
      { index: 4, width: 10 },
      // col E: sits between the 마이크로디그리 table (A:D) and the 학년·학기별 table (F:I),
      // which now sit side-by-side at the bottom-left.
      { index: 5, width: 10 },
      // cols F:G: 학생 정보 (입학연도/주전공) sitting right of the 교양 영역 table; these
      // same cols hold the 학년·학기별 학년/학기 columns lower down (widths shared —
      // the 학년·학기별 table sets F/G to 14/20 so 학생 정보 stays readable).
      { index: STUDENT_INFO_COL, width: 14 },
      { index: STUDENT_INFO_COL + 1, width: 20 },
      { index: 8, width: 10 },
      { index: 9, width: 10 },
      // col J: GPA(전공) — 전공 이수구분(전필·전선·전공심화)만의 평점평균. 요약표를
      // A:J(10열)로 확장한다.
      { index: 10, width: 10 },
      // col K: gap between the summary (A:J) and the input block (L:S).
      { index: 11, width: 3 },
      // cols L:S: 이수 과목 입력 table (widths set by the table's own columns).
      // cols AD:AH hidden helpers (유효, 세부영역, 소속전공, 중복대상전공, 중복전공수).
      { index: HELPER_COL, width: 6, hidden: true },
      { index: HELPER_COL + 1, width: 12, hidden: true },
      { index: HELPER_COL + 2, width: 10, hidden: true },
      { index: HELPER_COL + 3, width: 12, hidden: true },
      { index: HELPER_COL + 4, width: 10, hidden: true },
      // 마이크로디그리 hidden helpers: 코드→연번목록 + per-slot 소속 flag columns.
      { index: MD_HELPER_COL, width: 14, hidden: true },
      ...Array.from({ length: MICRO_SLOTS }, (_v, i) => ({
        index: MD_HELPER_COL + 1 + i,
        width: 6,
        hidden: true,
      })),
      // 교과구분별 인정치(numeric) 숨은 헬퍼 6열.
      ...Array.from({ length: CATEGORY_COLS.length }, (_v, i) => ({
        index: NUM_HELPER_COL + i,
        width: 6,
        hidden: true,
      })),
      // 최적화 재배분 헬퍼 1열 (전공별 7칸을 세로로 쌓음).
      ...(secondaries.length > 0
        ? [{ index: secHelperCol, width: 8, hidden: true }]
        : []),
      // per-secondary 멤버십 flag 열 (전공 수만큼).
      ...secondaries.map((_m, i) => ({
        index: secMemberFirstCol + i,
        width: 6,
        hidden: true,
      })),
      // per-secondary 전공과목 flag 열 (전공 수만큼) — GPA(전공)용.
      ...secondaries.map((_m, i) => ({
        index: secMajorFlagFirstCol + i,
        width: 6,
        hidden: true,
      })),
      // per-secondary 전필 flag 열 (전공 수만큼) — 전필 이수 현황용.
      ...secondaries.map((_m, i) => ({
        index: secReqFlagFirstCol + i,
        width: 6,
        hidden: true,
      })),
    ],
    regions: [
      // --- 졸업 요건 현황 (section title + summary, cols A:J) ---
      title('졸업 요건 현황', {
        at: summaryTitleRow,
        height: 20,
        style: 'label',
      }),
      block([labelRow, valueRow, reqRow, verdictRow], {
        at: summaryBlockRow,
        startCol: 1,
      }),
      // 교과구분별 인정치(numeric) 숨은 헬퍼: valueRow(=summaryBlockRow+1)와 같은
      // 행에 두어 가독성만 확보(열이 숨겨져 있어 화면엔 안 보인다).
      block([numRow], {
        at: summaryBlockRow + 1,
        startCol: NUM_HELPER_COL,
      }),

      // --- 교양 영역 의무이수 현황 (below the summary, col A) ---
      block([[{ value: '교양 영역 의무이수 현황', style: 'label' }]], {
        at: areaLabelRow,
        startCol: 1,
      }),
      block([areaHeaderRow, ...areaRows], {
        at: areaHeaderRowNum,
        startCol: 1,
      }),

      // --- 학생 정보 (baked, visible, read-only) right of the 교양 영역 table ---
      block([[{ value: '학생 정보', style: 'label' }]], {
        at: areaLabelRow,
        startCol: STUDENT_INFO_COL,
      }),
      block(
        [
          [
            { value: '입학연도', style: 'header' },
            {
              name: NAME.entryYear,
              value: student.entryYear,
              style: 'computedRight',
              numFmt: '0',
              locked: true,
            },
          ],
          [
            { value: '주전공', style: 'header' },
            {
              name: NAME.primaryMajor,
              value: primary.displayName,
              style: 'computedRight',
              locked: true,
            },
          ],
        ],
        { at: areaHeaderRowNum, startCol: STUDENT_INFO_COL },
      ),

      // --- 다중전공 이수 현황 (bottom, col A) ---
      ...(secondaries.length > 0
        ? [
            block([[{ value: '다중전공 이수 현황', style: 'label' }]], {
              at: secondaryLabelRow,
              startCol: SECONDARY_COL,
            }),
            block([secondaryHeaderRow, ...secondaryRows], {
              at: secondaryLabelRow + 1,
              startCol: SECONDARY_COL,
            }),
            // 최적화 재배분 숨은 헬퍼 (secHelperCol 열, 전공별 7칸 세로).
            block(secHelperCells, {
              at: summaryBlockRow + 1,
              startCol: secHelperCol,
            }),
            // per-secondary 멤버십 flag 열 (입력 행과 1:1). 각 전공에 대해 이 주전공-소유
            // 코드가 그 전공 교육과정에 포함되면 1.
            table<Entry>({
              at: inputTableRow,
              startCol: secMemberFirstCol,
              reservedRows: INPUT_RESERVED,
              columns: secondaries.map((m) => ({
                header: `∈${m.key}`,
                width: 6,
                style: 'computed' as const,
                numFmt: '0',
                name: secMemberCol(m.key),
                locked: false,
                formula: (_e, _r, cell) =>
                  secMemberChain(
                    cell.rowCell(COL.owner),
                    primary.key,
                    cell.rowCell(COL.code),
                    cell.rowCell(secMajorFlagCol(m.key)),
                  ),
              })),
              rows: blankRows(INPUT_RENDERED),
            }),
            // per-secondary 전공과목 flag 열 (입력 행과 1:1). 코드가 그 전공의 전공
            // 과목(전필·전선·전공심화)이면 1 — GPA(전공) 집계용(owner 무관).
            table<Entry>({
              at: inputTableRow,
              startCol: secMajorFlagFirstCol,
              reservedRows: INPUT_RESERVED,
              columns: secondaries.map((m) => ({
                header: `전공∈${m.key}`,
                width: 6,
                style: 'computed' as const,
                numFmt: '0',
                name: secMajorFlagCol(m.key),
                locked: false,
                formula: (_e, _r, cell) =>
                  secMajorFlagChain(m, cell.rowCell(COL.code)),
              })),
              rows: blankRows(INPUT_RENDERED),
            }),
            // per-secondary 전필 flag 열 (입력 행과 1:1). 코드가 그 전공의 전필이면 1 —
            // 전필 이수 현황 집계용(owner 무관).
            table<Entry>({
              at: inputTableRow,
              startCol: secReqFlagFirstCol,
              reservedRows: INPUT_RESERVED,
              columns: secondaries.map((m) => ({
                header: `전필∈${m.key}`,
                width: 6,
                style: 'computed' as const,
                numFmt: '0',
                name: secReqFlagCol(m.key),
                locked: false,
                formula: (_e, _r, cell) =>
                  secReqFlagChain(m, cell.rowCell(COL.code)),
              })),
              rows: blankRows(INPUT_RENDERED),
            }),
          ]
        : []),

      // --- 마이크로디그리 이수 현황 (below 다중전공, col A) ---
      // 마이크로디그리는 졸업요건이 아니라 참고용 (운영 지침 제9조).
      block([[{ value: '마이크로디그리 이수 현황', style: 'label' }]], {
        at: microLabelRow,
        startCol: SECONDARY_COL,
      }),
      block([microHeaderRow, ...microRows], {
        at: microHeaderRowNum,
        startCol: SECONDARY_COL,
      }),

      // --- 이수 과목 입력 (right of the summary, cols L:S) ---
      block([[{ value: '이수 과목 입력', style: 'label' }]], {
        at: inputTitleRow,
        startCol: INPUT_COL,
      }),

      // --- 학년·학기별 이수 현황 (bottom-left, right of the 마이크로디그리 table) ---
      block([[{ value: '학년·학기별 이수 현황', style: 'label' }]], {
        at: microLabelRow,
        startCol: BREAKDOWN_COL,
      }),
      table<Entry>({
        at: microHeaderRowNum,
        startCol: BREAKDOWN_COL,
        reservedRows: BREAKDOWN_RESERVED,
        columns: [
          {
            // 폭은 위쪽 학생 정보 블록(F:G = 입학연도/주전공)과 열을 공유하므로 그
            // 블록이 좁아지지 않도록 넉넉히 잡는다.
            header: '학년',
            width: 14,
            style: 'input',
            name: BCOL.year,
            dropdown: [...YEARS],
            locked: false,
          },
          {
            header: '학기',
            width: 20,
            style: 'input',
            name: BCOL.semester,
            dropdown: [...BREAKDOWN_SEMESTERS],
            locked: false,
          },
          {
            header: '이수학점',
            width: 10,
            style: 'computed',
            numFmt: '0',
            name: BCOL.credits,
            locked: false,
            formula: (_e, r, cell) =>
              breakdownCreditsExpr(
                r,
                cell.col(BCOL.year),
                cell.col(BCOL.semester),
              ),
          },
          {
            header: '평균평점',
            width: 10,
            style: 'computed',
            numFmt: '0.00',
            name: BCOL.average,
            locked: false,
            formula: (_e, r, cell) =>
              breakdownAverageExpr(
                r,
                cell.col(BCOL.year),
                cell.col(BCOL.semester),
              ),
          },
        ],
        rows: blankRows(BREAKDOWN_RENDERED),
      }),

      table<Entry>({
        at: inputTableRow,
        startCol: INPUT_COL,
        reservedRows: INPUT_RESERVED,
        columns: [
          {
            header: '학년',
            width: 8,
            style: 'input',
            name: COL.year,
            dropdown: [...YEARS],
            locked: false,
          },
          {
            header: '학기',
            width: 12,
            style: 'input',
            name: COL.semester,
            dropdown: [...SEMESTERS],
            locked: false,
          },
          {
            header: '코드',
            width: 12,
            style: 'input',
            name: COL.code,
            locked: false,
          },
          {
            header: '교과목명',
            width: 30,
            style: 'computed',
            name: COL.title,
            locked: false,
            formula: (_e, _r, cell: ColumnRefs) =>
              autoFillChain(majors, cell.col(COL.code), LOOKUP_COL.title, '""'),
          },
          {
            header: '학점',
            width: 8,
            style: 'computed',
            numFmt: '0',
            name: COL.credits,
            locked: false,
            formula: (_e, _r, cell: ColumnRefs) =>
              autoFillChain(
                majors,
                cell.col(COL.code),
                LOOKUP_COL.credits,
                '""',
              ),
          },
          {
            header: '등급',
            width: 10,
            style: 'input',
            name: COL.grade,
            dropdown: GRADE_OPTIONS,
            locked: false,
          },
          {
            header: '평점',
            width: 10,
            style: 'computed',
            numFmt: '0.0',
            name: COL.points,
            locked: false,
            formula: (_e, _r, cell) =>
              `IFERROR(${cell.col(COL.credits)}*${vlookup(cell.col(COL.grade), NAME.gradeTable, 2)},0)`,
          },
          {
            // Auto-categorized from the code across the major lookup chain (주전공
            // first), then 교양; unknown codes fall back to 일선. 복수/부/연계전공이
            // 소유(첫 매칭)한 과목은 "전선(복전1)"처럼 전공 꼬리표를 붙인다. Editable.
            // 자기설계전공(자율전공학부)이면 참고전공에서 끌어온 과목을 승인 여부에 따라
            // 일선↔전선으로 바꿀 수 있도록 일선/전선 드롭다운을 단다(고르면 수식을 덮어쓴다).
            header: '이수구분',
            width: 14,
            style: 'computed',
            name: COL.category,
            locked: false,
            dropdown: selfDesign
              ? [CATEGORY.genSelect, CATEGORY.majorElec]
              : undefined,
            formula: (_e, _r, cell: ColumnRefs) =>
              categoryWithMajorSuffix(
                degreeMajors,
                references,
                secondaries,
                cell.col(COL.code),
                cell.rowCell(COL.owner),
                selfDesign,
              ),
          },
        ],
        rows: blankRows(INPUT_RENDERED),
      }),

      // --- Hidden helpers (유효 | 세부영역 | 소속전공 | 중복대상전공 | 중복전공수), cols AD:AH ---
      table<Entry>({
        at: inputTableRow,
        startCol: HELPER_COL,
        reservedRows: INPUT_RESERVED,
        columns: [
          {
            header: '유효',
            width: 6,
            style: 'computed',
            numFmt: '0',
            name: COL.valid,
            locked: false,
            formula: (_e, r, cell) => {
              const code = cell.rowCell(COL.code);
              const down = r.refColumnDownFrom(COL.code, code);
              return `IF(${code}="","",IF(COUNTIF(${down},${code})=1,1,0))`;
            },
          },
          {
            header: '세부영역',
            width: 12,
            style: 'computed',
            name: COL.subArea,
            locked: false,
            formula: (_e, _r, cell) => {
              const code = cell.rowCell(COL.code);
              return `IF(${code}="","",IFERROR(${vlookup(code, NAME.genEduLookup, LOOKUP_COL.subArea)},""))`;
            },
          },
          {
            // Major key whose lookup first claimed this 코드 (주전공 first), "" for
            // 교양/unknown. Drives per-major credit attribution.
            header: '소속전공',
            width: 10,
            style: 'computed',
            name: COL.owner,
            locked: false,
            formula: (_e, _r, cell) =>
              ownerChain(
                degreeMajors,
                cell.rowCell(COL.code),
                selfDesign ? { primaryKey: primary.key, references } : null,
              ),
          },
          {
            // Secondary major key this 주전공-owned 코드 is 중복인정 대상으로 매칭되는
            // 전공, else "". Drives the 주전공↔복수/부전공 중복인정 상한 (9/6).
            header: '중복대상전공',
            width: 12,
            style: 'computed',
            name: COL.dupTarget,
            locked: false,
            formula: (_e, _r, cell) =>
              dupTargetChain(
                cell.rowCell(COL.owner),
                primary.key,
                secondaries,
                cell.rowCell(COL.code),
                (key) => cell.rowCell(secMajorFlagCol(key)),
              ),
          },
          {
            // 이 주전공-소유 코드가 걸친 복수/부/연계전공 개수. 1=고유(A/B), ≥2=공유(C).
            // 유동학점 A/B/C 재배분에서 고유분/공유풀을 SUMIFS 로 가른다.
            header: '중복전공수',
            width: 10,
            style: 'computed',
            numFmt: '0',
            name: COL.dupShareCount,
            locked: false,
            formula: (_e, _r, cell) =>
              dupShareCountChain(
                cell.rowCell(COL.owner),
                primary.key,
                secondaries,
                cell.rowCell(COL.code),
                (key) => cell.rowCell(secMajorFlagCol(key)),
              ),
          },
        ],
        rows: blankRows(INPUT_RENDERED),
      }),

      // --- Hidden 마이크로디그리 helpers: 코드→연번목록 + per-slot 소속 flag 열 ---
      // These sit row-for-row alongside the 이수 과목 입력 table so a slot's SUMIFS
      // over a flag column matches the credits/points/grade columns on the same
      // rows. The flag is 1 only when the row is 유효 and its 코드 belongs to the
      // 디그리 chosen in that slot's 디그리명 cell.
      table<Entry>({
        at: inputTableRow,
        startCol: MD_HELPER_COL,
        reservedRows: INPUT_RESERVED,
        columns: [
          {
            header: '연번목록',
            width: 14,
            style: 'computed',
            name: MD_LIST_COL,
            locked: false,
            formula: (_e, _r, cell) => {
              const code = cell.rowCell(COL.code);
              return `IF(${code}="","",IFERROR(${vlookup(code, NAME.microDegreeCodeList, MD_CODE_LOOKUP_COL.noList)},""))`;
            },
          },
          ...Array.from({ length: MICRO_SLOTS }, (_v, slot) => ({
            header: `md${slot}`,
            width: 6,
            style: 'computed' as const,
            numFmt: '0',
            name: mdFlagCol(slot),
            locked: false,
            formula: (_e: Entry, r: RefApi, cell: ColumnRefs) =>
              mdFlagExpr(
                cell.rowCell(COL.code),
                cell.rowCell(COL.valid),
                cell.rowCell(MD_LIST_COL),
                r.ref(mdNameCell(slot)),
              ),
          })),
        ],
        rows: blankRows(INPUT_RENDERED),
      }),
    ],
    protect: {},
  });
}
