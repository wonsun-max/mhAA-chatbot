import "dotenv/config";
import { PrismaClient } from "@prisma/client";

const databaseUrl = new URL(process.env.DATABASE_URL ?? "");
if (databaseUrl.searchParams) {
  databaseUrl.searchParams.set("connect_timeout", "30");
}

const prisma = new PrismaClient(
  process.env.DATABASE_URL ? { datasources: { db: { url: databaseUrl.toString() } } } : undefined
);

const GRADES = ["7", "8", "9", "10", "11", "12-1", "12-2"] as const;
const EXPECTED_ACADEMIC_CREDITS_PER_GRADE = 37;

const TIMETABLE_NON_ACADEMIC_SUBJECTS = new Set([
  "Korean QT",
  "English QT",
  "전체 QT",
  "Worship Service",
  "CA (Club Activity)",
  "창의적 체험활동(자율)",
]);

const EXPECTED_NON_ACADEMIC_GPA_SUBJECTS = [
  "Chapel",
  "Club Activity",
  "Self-governing & Volunteer Work",
];

function getCurrentAcademicYearAndSemester(): { year: number; semester: "1" | "2" } {
  const now = new Date(
    new Date().toLocaleString("en-US", { timeZone: "Asia/Manila" })
  );
  const month = now.getMonth() + 1;
  return {
    year: month <= 2 ? now.getFullYear() - 1 : now.getFullYear(),
    semester: month >= 8 || month <= 2 ? "2" : "1",
  };
}

/**
 * Checks whether a same-slot multi-grade teacher assignment is an intentional
 * joint class (e.g. G12-1 + G12-2 shared classes, or joint P.E. classes).
 */
function isExpectedJointClass(entries: Array<{ grade: string; subject: string }>): boolean {
  const grades = entries.map((e) => e.grade).sort();
  const subjects = new Set(entries.map((e) => e.subject));
  if (subjects.size !== 1) return false;

  // G12-1 & G12-2 joint classes
  if (grades.length === 2 && grades[0] === "12-1" && grades[1] === "12-2") {
    return true;
  }

  // Joint P.E. across adjacent middle-school grades
  if (subjects.has("체육") || subjects.has("P.E.")) {
    return true;
  }

  return false;
}

async function main() {
  const { year, semester } = getCurrentAcademicYearAndSemester();
  console.log(`Cross-checking Timetable vs SubjectCredit (year=${year}, semester=${semester})...\n`);

  const [timetables, credits] = await Promise.all([
    prisma.timetable.findMany({ orderBy: [{ grade: "asc" }, { dayOfWeek: "asc" }, { period: "asc" }] }),
    prisma.subjectCredit.findMany({ where: { year, semester }, orderBy: [{ grade: "asc" }, { subject: "asc" }] }),
  ]);

  let errorCount = 0;

  // 1. Check teacher double-bookings across Timetable
  const slotMap = new Map<string, Array<{ grade: string; subject: string }>>();
  for (const row of timetables) {
    if (!row.teacher || row.teacher === "-" || row.teacher.includes("/")) continue;
    const key = `${row.dayOfWeek}-${row.period}-${row.teacher}`;
    const list = slotMap.get(key) ?? [];
    list.push({ grade: row.grade, subject: row.subject });
    slotMap.set(key, list);
  }

  for (const [slotKey, entries] of [...slotMap.entries()].sort()) {
    if (entries.length > 1 && !isExpectedJointClass(entries)) {
      console.error(
        `[ERROR] Teacher conflict at ${slotKey}: ${entries.map((e) => `G${e.grade}:${e.subject}`).join(", ")}`
      );
      errorCount++;
    }
  }

  // 2. Per-grade Timetable vs SubjectCredit parity check
  for (const grade of GRADES) {
    const ttAcademic = new Map<string, number>();
    let ttAcademicSum = 0;

    for (const row of timetables.filter((t) => t.grade === grade)) {
      if (TIMETABLE_NON_ACADEMIC_SUBJECTS.has(row.subject)) continue;
      ttAcademic.set(row.subject, (ttAcademic.get(row.subject) ?? 0) + 1);
      ttAcademicSum++;
    }

    if (ttAcademicSum !== EXPECTED_ACADEMIC_CREDITS_PER_GRADE) {
      console.error(
        `[ERROR] Grade ${grade}: Timetable academic periods = ${ttAcademicSum} (expected ${EXPECTED_ACADEMIC_CREDITS_PER_GRADE})`
      );
      errorCount++;
    }

    const gradeCredits = credits.filter((c) => c.grade === grade);
    const scAcademic = new Map<string, number>();
    const scNonAcademic = new Set<string>();

    for (const c of gradeCredits) {
      if (c.isAcademic) {
        scAcademic.set(c.subject, c.credits);
      } else {
        scNonAcademic.add(c.subject);
      }
    }

    const allSubjects = new Set([...ttAcademic.keys(), ...scAcademic.keys()]);
    let gradeMismatches = 0;

    for (const subject of [...allSubjects].sort()) {
      const ttCount = ttAcademic.get(subject);
      const scCount = scAcademic.get(subject);
      if (ttCount !== scCount) {
        console.error(
          `[ERROR] Grade ${grade} "${subject}": Timetable=${ttCount ?? "MISSING"} vs SubjectCredit=${scCount ?? "MISSING"}`
        );
        gradeMismatches++;
        errorCount++;
      }
    }

    for (const nonAcad of EXPECTED_NON_ACADEMIC_GPA_SUBJECTS) {
      if (!scNonAcademic.has(nonAcad)) {
        console.error(`[ERROR] Grade ${grade}: Missing non-academic SubjectCredit "${nonAcad}"`);
        gradeMismatches++;
        errorCount++;
      }
    }

    if (gradeMismatches === 0) {
      console.log(
        `[OK] Grade ${grade}: ${ttAcademic.size} academic subjects (${ttAcademicSum} credits) + ${scNonAcademic.size} non-academic match 1:1.`
      );
    }
  }

  console.log("");
  if (errorCount > 0) {
    console.error(`Cross-check FAILED with ${errorCount} issue(s).`);
    process.exit(1);
  }
  console.log("Cross-check PASSED: all grades match Timetable 1:1 with 0 conflicts.");
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
