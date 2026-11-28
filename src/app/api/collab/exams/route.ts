import { NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { getAcademicSemester, getAcademicYear, getDefaultExamType } from "@/lib/academic-calendar"
import { getApprovedSession } from "@/lib/auth"
import { logger } from "@/lib/logger"
import { toManilaTime } from "@/lib/utils"

/**
 * Parses an ExamSchedule date string ("M/D" or "YYYY-MM-DD") into a UTC-midnight
 * timestamp for the given academic year and semester.
 */
function parseExamDateMs(dateStr: string, academicYear: number, semester: string): number | null {
    if (dateStr.includes("-")) {
        const [y, m, d] = dateStr.split("-").map(Number)
        if (!y || !m || !d) return null
        return Date.UTC(y, m - 1, d)
    }
    const [m, d] = dateStr.split("/").map(Number)
    if (!m || !d) return null
    const calendarYear = m <= 2 && semester === "2" ? academicYear + 1 : academicYear
    return Date.UTC(calendarYear, m - 1, d)
}

/**
 * Resolves which examType ("MIDTERM" | "FINALS") is currently active or closest
 * to today's date in Asia/Manila time based on persisted ExamSchedule dates.
 */
async function resolveClosestExamType(year: number, semester: string): Promise<"MIDTERM" | "FINALS"> {
    const candidates = await prisma.examSchedule.findMany({
        where: { year, semester },
        select: { examType: true, date: true },
    })

    if (candidates.length === 0) {
        return getDefaultExamType()
    }

    const manilaNow = toManilaTime()
    const todayMs = Date.UTC(manilaNow.getFullYear(), manilaNow.getMonth(), manilaNow.getDate())

    const ranges = new Map<string, { min: number; max: number }>()
    for (const row of candidates) {
        const ms = parseExamDateMs(row.date, year, semester)
        if (ms === null) continue
        const existing = ranges.get(row.examType)
        if (!existing) {
            ranges.set(row.examType, { min: ms, max: ms })
        } else {
            if (ms < existing.min) existing.min = ms
            if (ms > existing.max) existing.max = ms
        }
    }

    if (ranges.size === 0) {
        return getDefaultExamType()
    }

    let bestType: "MIDTERM" | "FINALS" | null = null
    let bestScore = Number.POSITIVE_INFINITY

    for (const [examType, range] of ranges.entries()) {
        if (examType !== "MIDTERM" && examType !== "FINALS") continue

        // Rank: 0 = ongoing, 1..N = upcoming (closer is better), 1e15+ = past (more recent is better)
        let score: number
        if (todayMs >= range.min && todayMs <= range.max) {
            score = 0
        } else if (todayMs < range.min) {
            score = range.min - todayMs
        } else {
            score = 1e15 + (todayMs - range.max)
        }

        if (score < bestScore) {
            bestScore = score
            bestType = examType
        }
    }

    return bestType ?? getDefaultExamType()
}

/**
 * Handle GET: Fetch exam schedule for students
 * Filters for the current academic year and semester.
 * When `type` is "auto" or omitted, resolves the closest upcoming/active exam type.
 */
export async function GET(req: Request) {
    try {
        const session = await getApprovedSession()
        if (!session) {
            return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
        }

        const { searchParams } = new URL(req.url)
        const year = Number(searchParams.get("year") || getAcademicYear())
        const semester = searchParams.get("semester") || getAcademicSemester()
        const rawType = searchParams.get("type")
        const type = !rawType || rawType === "auto"
            ? await resolveClosestExamType(year, String(semester))
            : rawType

        let exams = await prisma.examSchedule.findMany({
            where: {
                year,
                semester: String(semester),
                examType: String(type),
            },
            orderBy: [
                { date: 'asc' },
                { period: 'asc' }
            ]
        })

        if (exams.length === 0 && !searchParams.get("year")) {
            const latestCycle = await prisma.examSchedule.findFirst({
                where: { examType: String(type) },
                select: { year: true, semester: true },
                orderBy: [
                    { year: "desc" },
                    { semester: "desc" },
                    { date: "desc" },
                    { period: "desc" },
                ],
            })

            if (latestCycle) {
                exams = await prisma.examSchedule.findMany({
                    where: {
                        year: latestCycle.year,
                        semester: latestCycle.semester,
                        examType: String(type),
                    },
                    orderBy: [
                        { date: "asc" },
                        { period: "asc" },
                    ],
                })
            }
        }

        return NextResponse.json({ exams, resolvedType: type })
    } catch (error) {
        logger.error("Error fetching exams", error)
        return NextResponse.json({ error: "Failed to fetch exams" }, { status: 500 })
    }
}
