/**
 * Shared offline calendar math, Chinese lunisolar calendar (农历 2018-2037),
 * 24 solar terms (二十四节气), and multi-region holiday annotations (CN/JP/KR/US).
 * Single source of truth for both Desktop (`apps/desktop`) and Mobile (`apps/mobile-demo`).
 */

export const MS_PER_DAY = 86_400_000;

export function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

export function isIsoDate(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

export function isHm(value: unknown): value is string {
  return typeof value === "string" && /^\d{1,2}:\d{2}$/.test(value.trim());
}

export function toIso(y: number, m: number, d: number): string {
  return `${y}-${pad2(m)}-${pad2(d)}`;
}

export function parseIso(iso: string): { y: number; m: number; d: number } {
  const [y, m, d] = iso.split("-").map((p) => Number.parseInt(p, 10));
  return { y: y ?? 1970, m: m ?? 1, d: d ?? 1 };
}

export function dayNumber(iso: string): number {
  const { y, m, d } = parseIso(iso);
  return Math.round(Date.UTC(y, m - 1, d) / MS_PER_DAY);
}

export function fromDayNumber(n: number): string {
  const dt = new Date(n * MS_PER_DAY);
  return toIso(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

export function addDays(iso: string, delta: number): string {
  return fromDayNumber(dayNumber(iso) + delta);
}

export function diffDays(fromIso: string, toIsoDate: string): number {
  return dayNumber(toIsoDate) - dayNumber(fromIso);
}

export function weekdayOf(iso: string): number {
  return (((dayNumber(iso) + 4) % 7) + 7) % 7;
}

export function daysInMonth(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

export function startOfWeek(iso: string, firstDay = 1): string {
  const wd = weekdayOf(iso);
  return addDays(iso, -((wd - firstDay + 7) % 7));
}

export function addMonths(iso: string, delta: number): string {
  const { y, m, d } = parseIso(iso);
  const idx = y * 12 + (m - 1) + delta;
  const ny = Math.floor(idx / 12);
  const nm = (idx % 12) + 1;
  return toIso(ny, nm, Math.min(d, daysInMonth(ny, nm)));
}

export function setYearMonth(iso: string, year: number, month: number): string {
  const { d } = parseIso(iso);
  const clampedMonth = Math.max(1, Math.min(12, Math.trunc(month)));
  return toIso(year, clampedMonth, Math.min(d, daysInMonth(year, clampedMonth)));
}

export function yearGrid(year: number): number[] {
  const start = Math.floor(year / 10) * 10 - 1;
  return Array.from({ length: 12 }, (_, i) => start + i);
}

export function monthGrid(iso: string, firstDay = 1): string[][] {
  const { y, m } = parseIso(iso);
  const first = startOfWeek(toIso(y, m, 1), firstDay);
  return Array.from({ length: 6 }, (_, w) =>
    Array.from({ length: 7 }, (_, i) => addDays(first, w * 7 + i)),
  );
}

export function weekDates(iso: string, firstDay = 1): string[] {
  const start = startOfWeek(iso, firstDay);
  return Array.from({ length: 7 }, (_, i) => addDays(start, i));
}

export function hmToMinutes(hm: string | undefined | null): number | null {
  if (!hm || !isHm(hm)) return null;
  const [h, m] = hm.trim().split(":").map((p) => Number.parseInt(p, 10));
  if (h === undefined || m === undefined || Number.isNaN(h) || Number.isNaN(m)) return null;
  if (h < 0 || h > 24 || m < 0 || m > 59) return null;
  return Math.min(24 * 60, h * 60 + m);
}

export function minutesToHm(total: number): string {
  const clamped = Math.max(0, Math.min(24 * 60 - 1, Math.round(total)));
  return `${pad2(Math.floor(clamped / 60))}:${pad2(clamped % 60)}`;
}

export function nthWeekdayOfMonth(y: number, m: number, weekday: number, n: number): string {
  if (n > 0) {
    const firstWd = weekdayOf(toIso(y, m, 1));
    return toIso(y, m, 1 + ((weekday - firstWd + 7) % 7) + (n - 1) * 7);
  }
  const last = daysInMonth(y, m);
  const lastWd = weekdayOf(toIso(y, m, last));
  return toIso(y, m, last - ((lastWd - weekday + 7) % 7));
}

// --- Lunar Calendar (2018-2037) ---
const LUNAR_BASE_YEAR = 2018;
const LUNAR_BASE_NEW_YEAR = "2018-02-16";
const LUNAR_INFO: readonly number[] = [
  0x052b0, 0x0a930, 0x07954, 0x06aa0, 0x0ad50, 0x05b52, 0x04b60, 0x0a6e6, 0x0a4e0, 0x0d260,
  0x0ea65, 0x0d530, 0x05aa0, 0x076a3, 0x096d0, 0x04afb, 0x04ad0, 0x0a4d0, 0x1d0b6, 0x0d250,
];
export const LUNAR_SUPPORTED_RANGE = { fromYear: 2018, toYear: 2037 } as const;
const BASE_DAY = dayNumber(LUNAR_BASE_NEW_YEAR);
const MAX_YEAR = LUNAR_BASE_YEAR + LUNAR_INFO.length - 1;

const infoOf = (y: number) => LUNAR_INFO[y - LUNAR_BASE_YEAR] ?? 0;
export const leapMonthOf = (y: number) => infoOf(y) & 0xf;
const leapMonthDays = (y: number) => (leapMonthOf(y) ? (infoOf(y) & 0x10000 ? 30 : 29) : 0);
export const lunarMonthDays = (y: number, m: number) => (infoOf(y) & (0x10000 >> m) ? 30 : 29);

export function lunarYearDays(lunarYear: number): number {
  let sum = 348;
  const info = infoOf(lunarYear);
  for (let bit = 0x8000; bit > 0x8; bit >>= 1) {
    if (info & bit) sum += 1;
  }
  return sum + leapMonthDays(lunarYear);
}

export interface LunarDate {
  year: number;
  month: number;
  day: number;
  isLeap: boolean;
  monthLength: number;
}

export function solarToLunar(iso: string): LunarDate | null {
  let offset = dayNumber(iso) - BASE_DAY;
  if (offset < 0) return null;
  let year = LUNAR_BASE_YEAR;
  for (; year <= MAX_YEAR; year++) {
    const len = lunarYearDays(year);
    if (offset < len) break;
    offset -= len;
  }
  if (year > MAX_YEAR) return null;
  const leap = leapMonthOf(year);
  for (let month = 1; month <= 12; month++) {
    const normal = lunarMonthDays(year, month);
    if (offset < normal) {
      return { year, month, day: offset + 1, isLeap: false, monthLength: normal };
    }
    offset -= normal;
    if (leap === month) {
      const leapLen = leapMonthDays(year);
      if (offset < leapLen) {
        return { year, month, day: offset + 1, isLeap: true, monthLength: leapLen };
      }
      offset -= leapLen;
    }
  }
  return null;
}

export function lunarToSolar(
  lunarYear: number,
  month: number,
  day: number,
  isLeap = false,
): string | null {
  if (lunarYear < LUNAR_BASE_YEAR || lunarYear > MAX_YEAR) return null;
  let offset = 0;
  for (let y = LUNAR_BASE_YEAR; y < lunarYear; y++) offset += lunarYearDays(y);
  const leap = leapMonthOf(lunarYear);
  for (let m = 1; m < month; m++) {
    offset += lunarMonthDays(lunarYear, m);
    if (leap === m) offset += leapMonthDays(lunarYear);
  }
  if (isLeap) {
    if (leap !== month) return null;
    offset += lunarMonthDays(lunarYear, month);
  }
  return fromDayNumber(BASE_DAY + offset + day - 1);
}

export const LUNAR_MONTH_NAMES = [
  "正月", "二月", "三月", "四月", "五月", "六月",
  "七月", "八月", "九月", "十月", "冬月", "腊月",
] as const;
const DAY_DIGITS = ["一", "二", "三", "四", "五", "六", "七", "八", "九", "十"] as const;

export function lunarMonthName(month: number, isLeap = false): string {
  return `${isLeap ? "闰" : ""}${LUNAR_MONTH_NAMES[month - 1] ?? ""}`;
}

export function lunarDayName(day: number): string {
  if (day === 10) return "初十";
  if (day === 20) return "二十";
  if (day === 30) return "三十";
  return `${day < 10 ? "初" : day < 20 ? "十" : "廿"}${DAY_DIGITS[(day % 10) - 1] ?? ""}`;
}

export const SOLAR_TERM_NAMES = [
  "小寒", "大寒", "立春", "雨水", "惊蛰", "春分", "清明", "谷雨",
  "立夏", "小满", "芒种", "夏至", "小暑", "大暑", "立秋", "处暑",
  "白露", "秋分", "寒露", "霜降", "立冬", "小雪", "大雪", "冬至",
] as const;
const SOLAR_TERM_C: readonly number[] = [
  5.4055, 20.12, 3.87, 18.73, 5.63, 20.646, 4.81, 20.1,
  5.52, 21.04, 5.678, 21.37, 7.108, 22.83, 7.5, 23.13,
  7.646, 23.042, 8.318, 23.438, 7.438, 22.36, 7.18, 21.94,
];
const SOLAR_TERM_CORRECTIONS: Readonly<Record<string, number>> = {
  "2019:0": -1,
  "2021:23": -1,
  "2026:3": -1,
};

export function solarTermDate(year: number, index: number): string {
  const y = year % 100;
  const month = Math.floor(index / 2) + 1;
  const c = SOLAR_TERM_C[index] ?? 0;
  const leapCount = index < 4 ? Math.floor((y - 1) / 4) : Math.floor(y / 4);
  const day =
    Math.floor(y * 0.2422 + c) -
    leapCount +
    (SOLAR_TERM_CORRECTIONS[`${year}:${index}`] ?? 0);
  return toIso(year, month, day);
}

const termCache = new Map<number, Map<string, string>>();
export function solarTermsOfYear(year: number): Map<string, string> {
  let map = termCache.get(year);
  if (!map) {
    map = new Map<string, string>();
    for (let i = 0; i < 24; i++) {
      map.set(solarTermDate(year, i), SOLAR_TERM_NAMES[i]!);
    }
    termCache.set(year, map);
  }
  return map;
}

export function solarTermOn(iso: string): string | null {
  const { y } = parseIso(iso);
  return y >= 2001 && y <= 2099 ? (solarTermsOfYear(y).get(iso) ?? null) : null;
}

const LUNAR_FESTIVALS: Readonly<Record<string, string>> = {
  "1-1": "春节",
  "1-15": "元宵节",
  "2-2": "龙抬头",
  "5-5": "端午节",
  "7-7": "七夕",
  "7-15": "中元节",
  "8-15": "中秋节",
  "9-9": "重阳节",
  "12-8": "腊八节",
  "12-23": "小年",
};
const SOLAR_FESTIVALS_CN: Readonly<Record<string, string>> = {
  "1-1": "元旦",
  "2-14": "情人节",
  "3-8": "妇女节",
  "3-12": "植树节",
  "5-1": "劳动节",
  "5-4": "青年节",
  "6-1": "儿童节",
  "7-1": "建党节",
  "8-1": "建军节",
  "9-10": "教师节",
  "10-1": "国庆节",
  "12-25": "圣诞节",
};

export function lunarFestivalOn(lunar: LunarDate): string | null {
  if (lunar.isLeap) return null;
  if (lunar.month === 12 && lunar.day === lunar.monthLength) return "除夕";
  return LUNAR_FESTIVALS[`${lunar.month}-${lunar.day}`] ?? null;
}

export function solarFestivalCnOn(iso: string): string | null {
  const { m, d } = parseIso(iso);
  return SOLAR_FESTIVALS_CN[`${m}-${d}`] ?? null;
}

export interface ChineseDayInfo {
  lunar: LunarDate | null;
  lunarLabel: string;
  lunarShort: string;
  solarTerm: string | null;
  festival: string | null;
}

export function chineseDayInfo(iso: string): ChineseDayInfo {
  const lunar = solarToLunar(iso);
  const solarTerm = solarTermOn(iso);
  const festival = (lunar ? lunarFestivalOn(lunar) : null) ?? solarFestivalCnOn(iso);
  if (!lunar) {
    return { lunar: null, lunarLabel: "", lunarShort: "", solarTerm, festival };
  }
  const monthName = lunarMonthName(lunar.month, lunar.isLeap);
  const dayName = lunarDayName(lunar.day);
  return {
    lunar,
    lunarLabel: `${monthName}${dayName}`,
    lunarShort: lunar.day === 1 ? monthName : dayName,
    solarTerm,
    festival,
  };
}

// --- Multi-region Holidays ---
export type HolidayRegion = "cn" | "jp" | "kr" | "us";
export const HOLIDAY_REGIONS: readonly HolidayRegion[] = ["cn", "jp", "kr", "us"] as const;
export const DEFAULT_HOLIDAY_REGIONS: readonly HolidayRegion[] = ["cn"] as const;
export type CnDayStatus = "off" | "work" | null;
export type DayBadge = CnDayStatus;

export interface HolidayEntry {
  region: HolidayRegion;
  zh: string;
  en: string;
  off: boolean;
  noteZh?: string;
  noteEn?: string;
}

type Named = { zh: string; en: string; noteZh?: string; noteEn?: string };
interface CnSchedule {
  off: readonly (readonly [string, string, string])[];
  work: readonly string[];
}

const CN_OFFICIAL: Readonly<Record<number, CnSchedule>> = {
  2023: {
    off: [
      ["元旦", "2022-12-31", "2023-01-02"],
      ["春节", "2023-01-21", "2023-01-27"],
      ["清明节", "2023-04-05", "2023-04-05"],
      ["劳动节", "2023-04-29", "2023-05-03"],
      ["端午节", "2023-06-22", "2023-06-24"],
      ["中秋国庆", "2023-09-29", "2023-10-06"],
    ],
    work: [
      "2023-01-28", "2023-01-29", "2023-04-23", "2023-05-06",
      "2023-06-25", "2023-10-07", "2023-10-08",
    ],
  },
  2024: {
    off: [
      ["元旦", "2023-12-30", "2024-01-01"],
      ["春节", "2024-02-10", "2024-02-17"],
      ["清明节", "2024-04-04", "2024-04-06"],
      ["劳动节", "2024-05-01", "2024-05-05"],
      ["端午节", "2024-06-08", "2024-06-10"],
      ["中秋节", "2024-09-15", "2024-09-17"],
      ["国庆节", "2024-10-01", "2024-10-07"],
    ],
    work: [
      "2024-02-04", "2024-02-18", "2024-04-07", "2024-04-28",
      "2024-05-11", "2024-09-14", "2024-09-29", "2024-10-12",
    ],
  },
  2025: {
    off: [
      ["元旦", "2025-01-01", "2025-01-01"],
      ["春节", "2025-01-28", "2025-02-04"],
      ["清明节", "2025-04-04", "2025-04-06"],
      ["劳动节", "2025-05-01", "2025-05-05"],
      ["端午节", "2025-05-31", "2025-06-02"],
      ["国庆中秋", "2025-10-01", "2025-10-08"],
    ],
    work: ["2025-01-26", "2025-02-08", "2025-04-27", "2025-09-28", "2025-10-11"],
  },
  2026: {
    off: [
      ["元旦", "2026-01-01", "2026-01-03"],
      ["春节", "2026-02-15", "2026-02-23"],
      ["清明节", "2026-04-04", "2026-04-06"],
      ["劳动节", "2026-05-01", "2026-05-05"],
      ["端午节", "2026-06-19", "2026-06-21"],
      ["中秋节", "2026-09-25", "2026-09-27"],
      ["国庆节", "2026-10-01", "2026-10-07"],
    ],
    work: [
      "2026-01-04", "2026-02-14", "2026-02-28",
      "2026-05-09", "2026-09-20", "2026-10-10",
    ],
  },
};

const CN_NAME_EN: Readonly<Record<string, string>> = {
  元旦: "New Year's Day",
  春节: "Spring Festival",
  清明节: "Qingming Festival",
  劳动节: "Labour Day",
  端午节: "Dragon Boat Festival",
  中秋节: "Mid-Autumn Festival",
  国庆节: "National Day",
  中秋国庆: "Mid-Autumn & National Day",
  国庆中秋: "National Day & Mid-Autumn",
};

const cnStatusCache = new Map<string, { status: CnDayStatus; name?: string }>();
function buildCnStatusIndex(): void {
  if (cnStatusCache.size > 0) return;
  for (const s of Object.values(CN_OFFICIAL)) {
    for (const [name, from, to] of s.off) {
      for (let d = from; d <= to; d = addDays(d, 1)) {
        cnStatusCache.set(d, { status: "off", name });
      }
    }
    for (const d of s.work) {
      cnStatusCache.set(d, { status: "work" });
    }
  }
}

export function cnDayStatus(iso: string): { status: CnDayStatus; name?: string } {
  if (!isIsoDate(iso)) return { status: null };
  buildCnStatusIndex();
  return cnStatusCache.get(iso) ?? { status: null };
}

export function cnOfficialYears(): number[] {
  return Object.keys(CN_OFFICIAL).map(Number);
}

function cnStatutoryCore(year: number): Map<string, string> {
  const out = new Map<string, string>([
    [toIso(year, 1, 1), "元旦"],
    [solarTermDate(year, 6), "清明节"],
    [toIso(year, 5, 1), "劳动节"],
    [toIso(year, 10, 1), "国庆节"],
  ]);
  const sf = lunarToSolar(year, 1, 1);
  if (sf) out.set(sf, "春节");
  const dw = lunarToSolar(year, 5, 5);
  if (dw) out.set(dw, "端午节");
  const ma = lunarToSolar(year, 8, 15);
  if (ma) out.set(ma, "中秋节");
  return out;
}

function cnHolidays(iso: string): HolidayEntry[] {
  const { y } = parseIso(iso);
  const official = CN_OFFICIAL[y] !== undefined || CN_OFFICIAL[y + 1] !== undefined;
  const st = cnDayStatus(iso);
  if (st.status === "off" && st.name) {
    return [{ region: "cn", zh: st.name, en: CN_NAME_EN[st.name] ?? st.name, off: true }];
  }
  if (!official) {
    const core = cnStatutoryCore(y).get(iso);
    if (core) return [{ region: "cn", zh: core, en: CN_NAME_EN[core] ?? core, off: true }];
  }
  return [];
}

const jpCache = new Map<number, Map<string, Named>>();
export function jpHolidaysOfYear(year: number): Map<string, Named> {
  const hit = jpCache.get(year);
  if (hit) return hit;
  const base = new Map<string, Named>();
  const add = (iso: string, zh: string, en: string, gw = false) =>
    base.set(iso, gw ? { zh, en, noteZh: "黄金周", noteEn: "Golden Week" } : { zh, en });
  add(toIso(year, 1, 1), "元日", "New Year's Day");
  add(nthWeekdayOfMonth(year, 1, 1, 2), "成人之日", "Coming of Age Day");
  add(toIso(year, 2, 11), "建国纪念日", "National Foundation Day");
  if (year >= 2020) add(toIso(year, 2, 23), "天皇诞生日", "Emperor's Birthday");
  add(solarTermDate(year, 5), "春分之日", "Vernal Equinox Day");
  add(toIso(year, 4, 29), "昭和之日", "Showa Day", true);
  add(toIso(year, 5, 3), "宪法纪念日", "Constitution Day", true);
  add(toIso(year, 5, 4), "绿之日", "Greenery Day", true);
  add(toIso(year, 5, 5), "儿童之日", "Children's Day", true);
  add(nthWeekdayOfMonth(year, 7, 1, 3), "海之日", "Marine Day");
  add(toIso(year, 8, 11), "山之日", "Mountain Day");
  add(nthWeekdayOfMonth(year, 9, 1, 3), "敬老之日", "Respect for the Aged Day");
  add(solarTermDate(year, 17), "秋分之日", "Autumnal Equinox Day");
  add(nthWeekdayOfMonth(year, 10, 1, 2), "体育之日", "Sports Day");
  add(toIso(year, 11, 3), "文化之日", "Culture Day");
  add(toIso(year, 11, 23), "勤劳感谢日", "Labour Thanksgiving Day");
  const all = new Map(base);
  for (const iso of [...base.keys()].sort()) {
    if (weekdayOf(iso) !== 0) continue;
    let next = addDays(iso, 1);
    while (all.has(next)) next = addDays(next, 1);
    const gw = base.get(iso)?.noteZh ? { noteZh: "黄金周", noteEn: "Golden Week" } : {};
    all.set(next, { zh: "振替休日", en: "Substitute Holiday", ...gw });
  }
  for (const iso of [...base.keys()].sort()) {
    const mid = addDays(iso, 1);
    if (!all.has(mid) && base.has(addDays(iso, 2)) && weekdayOf(mid) !== 0) {
      all.set(mid, { zh: "国民休日", en: "Citizens' Holiday" });
    }
  }
  jpCache.set(year, all);
  return all;
}

const krCache = new Map<number, Map<string, Named>>();
export function krHolidaysOfYear(year: number): Map<string, Named> {
  const hit = krCache.get(year);
  if (hit) return hit;
  const m = new Map<string, Named>();
  const weekendSub: string[] = [];
  const sundayBlocks: string[][] = [];
  const add = (iso: string, zh: string, en: string) => m.set(iso, { zh, en });
  add(toIso(year, 1, 1), "新正", "New Year's Day");
  const seollal = lunarToSolar(year, 1, 1);
  if (seollal) {
    const block = [addDays(seollal, -1), seollal, addDays(seollal, 1)];
    for (const d of block) add(d, "春节(설날)", "Seollal");
    sundayBlocks.push(block);
  }
  add(toIso(year, 3, 1), "三一节", "Independence Movement Day");
  weekendSub.push(toIso(year, 3, 1));
  add(toIso(year, 5, 5), "儿童节", "Children's Day");
  weekendSub.push(toIso(year, 5, 5));
  const buddha = lunarToSolar(year, 4, 8);
  if (buddha) {
    add(buddha, "佛诞日", "Buddha's Birthday");
    if (year >= 2023) weekendSub.push(buddha);
  }
  add(toIso(year, 6, 6), "显忠日", "Memorial Day");
  add(toIso(year, 8, 15), "光复节", "Liberation Day");
  weekendSub.push(toIso(year, 8, 15));
  const chuseok = lunarToSolar(year, 8, 15);
  if (chuseok) {
    const block = [addDays(chuseok, -1), chuseok, addDays(chuseok, 1)];
    for (const d of block) add(d, "中秋(추석)", "Chuseok");
    sundayBlocks.push(block);
  }
  add(toIso(year, 10, 3), "开天节", "National Foundation Day");
  weekendSub.push(toIso(year, 10, 3));
  add(toIso(year, 10, 9), "韩文节", "Hangul Day");
  weekendSub.push(toIso(year, 10, 9));
  add(toIso(year, 12, 25), "圣诞节", "Christmas Day");
  if (year >= 2023) weekendSub.push(toIso(year, 12, 25));

  const base = new Map(m);
  const nextFree = (from: string) => {
    let d = addDays(from, 1);
    while (m.has(d) || weekdayOf(d) === 0 || weekdayOf(d) === 6) d = addDays(d, 1);
    return d;
  };
  for (const iso of weekendSub) {
    const wd = weekdayOf(iso);
    if (wd === 0 || wd === 6) {
      m.set(nextFree(iso), { zh: "代休日", en: "Substitute Holiday" });
    }
  }
  for (const block of sundayBlocks) {
    const hitsSun = block.some((d) => weekdayOf(d) === 0);
    const overlaps = block.some(
      (d) => base.get(d)?.en !== "Seollal" && base.get(d)?.en !== "Chuseok" && base.has(d),
    );
    if (hitsSun || overlaps) {
      m.set(nextFree(block[block.length - 1]!), { zh: "代休日", en: "Substitute Holiday" });
    }
  }
  krCache.set(year, m);
  return m;
}

const usCache = new Map<number, Map<string, Named>>();
export function usHolidaysOfYear(year: number): Map<string, Named> {
  const hit = usCache.get(year);
  if (hit) return hit;
  const m = new Map<string, Named>();
  const fixed: [string, string, string][] = [
    [toIso(year, 1, 1), "新年", "New Year's Day"],
    [toIso(year, 6, 19), "六月节", "Juneteenth"],
    [toIso(year, 7, 4), "独立日", "Independence Day"],
    [toIso(year, 11, 11), "退伍军人节", "Veterans Day"],
    [toIso(year, 12, 25), "圣诞节", "Christmas Day"],
  ];
  for (const [iso, zh, en] of fixed) {
    m.set(iso, { zh, en });
    const wd = weekdayOf(iso);
    if (wd === 6) m.set(addDays(iso, -1), { zh: `${zh}(补假)`, en: `${en} (observed)` });
    if (wd === 0) m.set(addDays(iso, 1), { zh: `${zh}(补假)`, en: `${en} (observed)` });
  }
  m.set(nthWeekdayOfMonth(year, 1, 1, 3), { zh: "马丁路德金日", en: "Martin Luther King Jr. Day" });
  m.set(nthWeekdayOfMonth(year, 2, 1, 3), { zh: "总统日", en: "Presidents' Day" });
  m.set(nthWeekdayOfMonth(year, 5, 1, -1), { zh: "阵亡将士纪念日", en: "Memorial Day" });
  m.set(nthWeekdayOfMonth(year, 9, 1, 1), { zh: "劳工节", en: "Labor Day" });
  m.set(nthWeekdayOfMonth(year, 10, 1, 2), { zh: "哥伦布日", en: "Columbus Day" });
  m.set(nthWeekdayOfMonth(year, 11, 4, 4), { zh: "感恩节", en: "Thanksgiving Day" });
  usCache.set(year, m);
  return m;
}

export function holidaysOn(iso: string, regions: readonly HolidayRegion[]): HolidayEntry[] {
  if (!isIsoDate(iso)) return [];
  const { y } = parseIso(iso);
  const out: HolidayEntry[] = [];
  for (const region of HOLIDAY_REGIONS) {
    if (!regions.includes(region)) continue;
    if (region === "cn") {
      out.push(...cnHolidays(iso));
      continue;
    }
    const table =
      region === "jp"
        ? jpHolidaysOfYear(y)
        : region === "kr"
          ? krHolidaysOfYear(y)
          : usHolidaysOfYear(y);
    const hit = table.get(iso);
    if (hit) out.push({ region, off: true, ...hit });
  }
  return out;
}

export interface DayAnnotation {
  subtitle: string;
  highlight: boolean;
  badge: DayBadge;
  holidays: HolidayEntry[];
  lunarDetail: string;
}

export function annotateDay(
  iso: string,
  regions: readonly HolidayRegion[],
  locale: "zh" | "en",
): DayAnnotation {
  const holidays = holidaysOn(iso, regions);
  const cnOn = regions.includes("cn");
  let subtitle = "";
  let highlight = false;
  let badge: DayBadge = null;
  let lunarDetail = "";
  if (cnOn) {
    const info = chineseDayInfo(iso);
    badge = cnDayStatus(iso).status;
    const cnHoliday = holidays.find((h) => h.region === "cn");
    if (info.festival) {
      subtitle = info.festival;
      highlight = true;
    } else if (info.solarTerm) {
      subtitle = info.solarTerm;
      highlight = true;
    } else {
      subtitle = info.lunarShort;
      highlight = info.lunar?.day === 1;
    }
    lunarDetail = [info.lunarLabel, info.solarTerm, info.festival].filter(Boolean).join(" · ");
    if (!badge && cnHoliday?.off && !CN_OFFICIAL[parseIso(iso).y]) badge = "off";
  }
  const foreign = holidays.find((h) => h.region !== "cn");
  if (foreign && (!cnOn || !highlight)) {
    subtitle = locale === "zh" ? foreign.zh : foreign.en;
    highlight = true;
  }
  return { subtitle, highlight, badge, holidays, lunarDetail };
}

export const HOLIDAY_REGION_LABELS: Readonly<
  Record<HolidayRegion, { zh: string; en: string; short: string }>
> = {
  cn: { zh: "中国(农历)", en: "China (Lunar)", short: "CN" },
  jp: { zh: "日本", en: "Japan", short: "JP" },
  kr: { zh: "韩国", en: "Korea", short: "KR" },
  us: { zh: "美国", en: "United States", short: "US" },
};

export function normalizeHolidayRegions(raw: unknown): HolidayRegion[] {
  if (!Array.isArray(raw)) return [...DEFAULT_HOLIDAY_REGIONS];
  const set = new Set<HolidayRegion>();
  for (const r of raw) {
    if (r === "cn" || r === "jp" || r === "kr" || r === "us") set.add(r);
  }
  return HOLIDAY_REGIONS.filter((r) => set.has(r));
}

export interface MobileDayAnnotation {
  subtitle: string;
  highlight: boolean;
  badge: CnDayStatus;
  holidayName: string | null;
  lunarDetail: string;
}

export function annotateCnDay(iso: string): MobileDayAnnotation {
  if (!isIsoDate(iso)) {
    return { subtitle: "", highlight: false, badge: null, holidayName: null, lunarDetail: "" };
  }
  const ann = annotateDay(iso, ["cn"], "zh");
  const cnHoliday = ann.holidays.find((h) => h.region === "cn");
  return {
    subtitle: ann.subtitle,
    highlight: ann.highlight,
    badge: ann.badge,
    holidayName: cnHoliday?.zh ?? null,
    lunarDetail: ann.lunarDetail,
  };
}

export interface SelectedHolidayPill {
  kind: "off" | "work";
  text: string;
}

export function buildSelectedHolidayPill(ann: MobileDayAnnotation): SelectedHolidayPill | null {
  if (ann.badge === "off") {
    return {
      kind: "off",
      text: ann.holidayName ? `休 · ${ann.holidayName}` : "休 · 法定节假日",
    };
  }
  if (ann.badge === "work") {
    return { kind: "work", text: "班 · 调休上班" };
  }
  return null;
}
