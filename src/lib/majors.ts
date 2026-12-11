/**
 * Multi-major domain model. A generated workbook is configured (at build time,
 * from the website form) by a {@link GenerateConfig}: student-level constants
 * plus an ordered list of majors, each of which becomes its own sheet.
 *
 * Legal basis: 학칙 제50조 (복수전공 등), 교육과정편성 제14·16~20조. A student is either
 * a 단일전공 이수자 (must earn 전공심화 ≥21) or pursues one or more of 복수전공 / 연계전공
 * / 부전공. 연계전공 is a 복수전공-class second major (학칙 제50조①). 한 학생이 이수할 수
 * 있는 부전공(및 복수·연계전공) 개수를 제한하는 조항은 학칙 제50조·부·복수·연계전공 이수
 * 지침 어디에도 없다 (지침 제3조①: "부전공 허용인원에 제한은 없으나, 대학 및 학과의 특성에
 * 따라 제한을 둘 수 있다"). 따라서 한 사람이 부전공을 여러 개 이수할 수 있으며, 학과가 자체
 * 제한을 둘 수는 있다.
 */

import type { MajorCourse } from './course.js';
import { TRACKS } from './tracks.js';

/**
 * 전공 이수 방식 / a major's role in the student's degree plan.
 *
 * `참고전공` (reference major) is NOT a degree-earning role: it pulls another
 * department's 교육과정 into the workbook purely so entered course codes can be
 * auto-filled (과목명·학점) — used mainly by 자율전공학부(자기설계전공) students who
 * combine courses from many departments. 참고전공 courses do NOT count toward any
 * graduation requirement, 전공 GPA, nor 소속전공 attribution (they fall through to
 * 일반선택), and their 이수구분 is left for manual entry. 예외: 주전공이 자기설계전공
 * ({@link SELF_DESIGN_CATALOG_IDS})이면 참고전공에서만 발견되는 코드는 주전공에 귀속되고
 * 이수구분이 '일선(변경가능)'으로 표시된다.
 */
export type MajorRole =
  '주전공' | '복수전공' | '부전공' | '연계전공' | '참고전공';

/**
 * 주전공으로 선택하면 반드시 제2전공(복수전공)을 함께 이수해야 하는 학과의 카탈로그 id.
 *
 * 자율전공학부(4년): 주전공은 학생이 3개 이상 학과 과목을 조합해 만드는 자기설계전공이며,
 * 학칙 제50조① 단서("자율전공학부 제외")에 따라 제2전공(복수전공) 이수가 졸업의 필수
 * 요건이다 — 복수전공을 이수하지 않으면 졸업할 수 없다. 따라서 이 학과를 주전공으로 고른
 * config는 복수전공 major 가 최소 1개 없으면 생성(빌드)을 차단한다.
 */
export const REQUIRES_SECOND_MAJOR_IDS: readonly string[] = ['자율전공학부'];

/**
 * 자기설계전공(학생이 여러 학과 과목을 조합해 전공선택을 직접 구성) 주전공의 카탈로그 id.
 *
 * 자율전공학부(4년)의 전공선택 27학점은 고정 과목 목록이 없고 학생이 승인받아 설계하므로,
 * 참고전공(다른 학과 교육과정)에서 끌어온 과목을 전공선택으로 인정한다. 따라서 이 학과를
 * 주전공으로 둔 경우, 참고전공에서만 발견되는 코드를 주전공에 귀속시키고 이수구분을
 * '일선(변경가능)'으로 표시한다(승인받은 과목은 사용자가 '전선'으로 바꾸면 전공선택에 산입). 자기설계전공이 아닌 학과는 참고전공 과목이
 * 자동으로 전공선택으로 잡히지 않는다(참고전공 원래 이수구분을 최하위로만 참고).
 */
export const SELF_DESIGN_CATALOG_IDS: readonly string[] = ['자율전공학부'];

/** 주전공이 자기설계전공(자율전공학부 등)인지. */
export function isSelfDesignPrimary(config: GenerateConfig): boolean {
  return SELF_DESIGN_CATALOG_IDS.includes(primaryMajor(config).catalogId);
}

/**
 * Per-major graduation thresholds, taken from the major's catalog (not chosen by
 * the user). The 주전공's `minGpa`/`genMax` govern the whole workbook.
 */
export interface MajorThresholds {
  /** 교양필수. */
  genReq: number;
  /** 교양선택. */
  genElec: number;
  /** 전공필수. */
  majorReq: number;
  /** 전공선택. */
  majorElec: number;
  /** 전공심화 (단일전공 only; ignored when the student has extra majors). */
  majorAdv: number;
  /** 일반선택. */
  genSelect: number;
  /** 졸업 총학점. */
  total: number;
  /**
   * 졸업 최소 평점평균 (학칙 제58조). Determined by the department, not the user;
   * the 주전공's value is used for the workbook. Typically 1.75.
   */
  minGpa: number;
  /**
   * 교양최대인정학점 (교육과정편성 제10조; 기본 45). Determined by the department, not
   * the user; the 주전공's value is used for the workbook.
   */
  genMax: number;
  /**
   * 복수/연계전공 최소 이수학점 = 대상 전공의 전공인정학점 = 전공기본소계(전필+전선).
   * 전공심화는 단일전공 전용 요건이므로 복수전공으로 이수할 때는 포함하지 않는다
   * (복수전공규정 제9조, 학칙 제50조①). 시트에서는 majorReq+majorElec 로 계산하므로
   * 이 필드는 카탈로그 데이터의 참고값이다. only meaningful for 복수전공/연계전공 roles.
   */
  secondMajor?: number;
  /** 부전공 최소 이수학점 (only meaningful for 부전공 role; 21 이상). */
  minorCredits?: number;
}

/**
 * 주전공과의 중복인정 상한 (학점) by role. 주↔복수·연계 최대 9학점, 주↔부전공 최대 6학점
 * (복수전공규정 제10조, 부·복수·연계전공 이수 지침 제9조②③). 주전공(0) 자신은 상한 개념이
 * 없으므로 0. 역할별로 고정된 값이라 각 전공 시트가 아니라 참조 시트에 상수로 baked 되며
 * (NAME.reqDupCapDouble / reqDupCapMinor), 대시보드가 역할에 맞는 값을 참조한다.
 */
export function dupCapForRole(role: MajorRole): number {
  switch (role) {
    case '부전공':
      return 6;
    case '복수전공':
    case '연계전공':
      return 9;
    // 주전공 자신, 그리고 참고전공(졸업요건에 관여하지 않는 순수 과목 참조용)은 상한 개념이 없다.
    case '참고전공':
    case '주전공':
    default:
      return 0;
  }
}

/** One major to render as a sheet, produced from a catalog + form overrides. */
export interface MajorInput {
  /** Unique slug used to scope this major's defined names (e.g. "major0"). */
  key: string;
  /** The source catalog's stable id (e.g. "자율전공학부"). Drives id-based rules
   * such as {@link REQUIRES_SECOND_MAJOR_IDS}. */
  catalogId: string;
  /** The major's role in the student's plan. */
  role: MajorRole;
  /** Human display name, e.g. "전자컴퓨터공학부". */
  displayName: string;
  /** 부·복수·연계전공 이수 대상에서 제외되는 학과면 true. */
  noSecondMajor?: boolean;
  /** 부전공 전용 카탈로그면 true. */
  minorOnly?: boolean;
  /** 연계전공 전용 카탈로그면 true. */
  linked?: boolean;
  /** Sheet title (must be unique across the workbook). */
  sheetName: string;
  /** Graduation thresholds (from catalog defaults, possibly form-overridden). */
  thresholds: MajorThresholds;
  /**
   * 세부전공 목록 (학부만 해당). Empty for a single 학과. Drives whether the
   * 세부전공 column renders and whether a track had to be chosen.
   */
  tracks: string[];
  /**
   * 사용자가 선택한 세부전공 (학부일 때만). 공통 + 이 트랙 소속 전필이 필수 과목이 된다.
   * 단일 학과이거나 미선택이면 undefined (모든 전필이 필수).
   */
  selectedTrack?: string;
  /** 교육과정 course list (drives the catalog + hidden lookup). */
  courses: MajorCourse[];
}

/**
 * Student-level constants baked into the workbook (visible, read-only). The GPA
 * minimum and 교양최대인정학점 are NOT here -- they are per-major (taken from the
 * 주전공's {@link MajorThresholds}).
 */
export interface StudentInfo {
  /** 입학연도 (교양 영역 지정 cohort reference). */
  entryYear: number;
  /** 계열 (이공계열/인문사회계열/예체능계열). */
  track: string;
}

/** Full build-time configuration for one generated workbook. */
export interface GenerateConfig {
  student: StudentInfo;
  /** Ordered majors; index 0 must be the 주전공. */
  majors: MajorInput[];
}

/**
 * True if the plan has any 복수/부/연계전공 (i.e. NOT a pure 단일전공). 참고전공은
 * 졸업요건에 관여하지 않으므로 여기서 제외한다(참고전공만 추가한 학생은 여전히 단일전공).
 */
export function hasSecondaryMajors(config: GenerateConfig): boolean {
  return config.majors.some(
    (m) => m.role !== '주전공' && m.role !== '참고전공',
  );
}

/** The single 주전공 (index 0 by contract). */
export function primaryMajor(config: GenerateConfig): MajorInput {
  return config.majors[0]!;
}

/**
 * Degree-earning secondary majors (복수/부/연계전공), in declaration order.
 * 참고전공은 졸업요건·중복인정·전공 GPA 어디에도 반영되지 않으므로 제외한다.
 */
export function secondaryMajors(config: GenerateConfig): MajorInput[] {
  return config.majors.slice(1).filter((m) => m.role !== '참고전공');
}

/**
 * 참고전공(reference majors), in declaration order. 순수 과목 참조용이며 졸업요건에
 * 반영되지 않는다 — 통합 '참고전공' 시트로만 렌더되고, 대시보드는 과목명·학점 자동완성에만
 * 이들의 룩업을 사용한다(이수구분·소속전공 귀속에서는 제외).
 */
export function referenceMajors(config: GenerateConfig): MajorInput[] {
  return config.majors.filter((m) => m.role === '참고전공');
}

/**
 * Validates the multi-major invariants:
 *  · exactly one 주전공, and it must be first;
 *  · 복수전공 / 부전공 / 연계전공 are unlimited (학칙 제50조 / 부·복수·연계전공 이수 지침에
 *    학생이 이수할 수 있는 부전공 개수를 제한하는 조항이 없다);
 *  · unique keys and sheet names.
 * Throws on violation.
 */
function validateCatalogRole(m: MajorInput): void {
  if (m.role === '주전공' && m.minorOnly) {
    throw new Error(
      `${m.displayName}은(는) 주전공으로 선택할 수 없습니다(부전공 전용).`,
    );
  }
  if (m.role === '부전공' && m.noSecondMajor) {
    throw new Error(`${m.displayName}은(는) 부전공으로 선택할 수 없습니다.`);
  }
  if (
    (m.role === '복수전공' || m.role === '참고전공') &&
    (m.noSecondMajor || m.minorOnly)
  ) {
    throw new Error(
      `${m.displayName}은(는) ${m.role}(으)로 선택할 수 없습니다.`,
    );
  }
  if (m.linked && m.role !== '연계전공') {
    throw new Error(
      `${m.displayName}은(는) 연계전공 역할로만 선택할 수 있습니다.`,
    );
  }
  if (m.role === '연계전공' && !m.linked) {
    throw new Error(`${m.displayName}은(는) 연계전공 카탈로그가 아닙니다.`);
  }
}

function validateUniqueMajorNames(majors: MajorInput[]): void {
  const keys = new Set<string>();
  const sheets = new Set<string>();
  const catalogIds = new Set<string>();
  for (const m of majors) {
    if (catalogIds.has(m.catalogId) && m.role !== '참고전공') {
      throw new Error(`Duplicate catalog in plan: ${m.catalogId}`);
    }
    catalogIds.add(m.catalogId);
    validateCatalogRole(m);
    if (keys.has(m.key)) throw new Error(`Duplicate major key: ${m.key}`);
    if (sheets.has(m.sheetName)) {
      throw new Error(`Duplicate major sheet name: ${m.sheetName}`);
    }
    keys.add(m.key);
    sheets.add(m.sheetName);
  }
}

export function validateConfig(config: GenerateConfig): void {
  const { majors } = config;
  if (majors.length === 0) {
    throw new Error('At least one major (주전공) is required.');
  }
  const primaries = majors.filter((m) => m.role === '주전공');
  if (primaries.length !== 1) {
    throw new Error(`Exactly one 주전공 is required, got ${primaries.length}.`);
  }
  if (majors[0]!.role !== '주전공') {
    throw new Error('The 주전공 must be the first major in the list.');
  }
  if (!TRACKS.includes(config.student.track as (typeof TRACKS)[number])) {
    throw new Error(`Unknown 계열: ${config.student.track}`);
  }
  validateUniqueMajorNames(majors);
  // 자율전공학부 등 제2전공(복수전공) 의무 학과: 주전공으로 골랐으면 복수전공 major 가
  // 최소 1개 있어야 한다 (학칙 제50조① 단서). 없으면 졸업 불가이므로 생성을 차단한다.
  if (REQUIRES_SECOND_MAJOR_IDS.includes(majors[0]!.catalogId)) {
    const hasDouble = majors.some((m) => m.role === '복수전공');
    if (!hasDouble) {
      throw new Error(
        `${majors[0]!.displayName}은(는) 복수전공(제2전공) 이수가 졸업 필수 요건입니다. 복수전공을 하나 이상 추가해 주세요.`,
      );
    }
  }
}
