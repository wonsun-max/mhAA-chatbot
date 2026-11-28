import { toManilaTime } from "./utils";

/**
 * Computes the school academic year in Asia/Manila time.
 * Months Jan-Feb belong to the previous academic year.
 */
export function getAcademicYear(date = toManilaTime()): number {
    const month = date.getMonth() + 1;
    return month <= 2 ? date.getFullYear() - 1 : date.getFullYear();
}

/**
 * Computes the current academic semester ("1" or "2") in Asia/Manila time.
 */
export function getAcademicSemester(date = toManilaTime()): "1" | "2" {
    const month = date.getMonth() + 1;
    return month >= 8 || month <= 2 ? "2" : "1";
}

/**
 * Estimates the closest exam type ("MIDTERM" | "FINALS") from the current calendar month
 * as an immediate fallback before DB exam dates are resolved.
 */
export function getDefaultExamType(date = toManilaTime()): "MIDTERM" | "FINALS" {
    const month = date.getMonth() + 1;
    const semester = getAcademicSemester(date);
    if (semester === "1") {
        return month >= 6 ? "FINALS" : "MIDTERM";
    }
    return month >= 11 || month <= 2 ? "FINALS" : "MIDTERM";
}
