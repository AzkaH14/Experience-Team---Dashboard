import { getMergedProfileById } from "../client-registry/merge";
import { getUpcomingUniversalSuggestions } from "../client-registry/calendar-suggestions";
import { UNDERUTILISING_INACTIVE_DAYS } from "./constants";

/**
 * One short prompt per client — only when it helps scheduling.
 * Avoids hobby/capacity noise from the old Engagement Hub.
 */
export function calendarPromptForClient(input: {
  registryId: string;
  underutilising: boolean;
  daysSinceTouch: number | null;
}): string | null {
  if (input.underutilising) {
    const days = input.daysSinceTouch;
    if (days == null) return "No touch on record — schedule a check-in";
    return `No touch in ${days}d — re-engage`;
  }

  const profile = getMergedProfileById(input.registryId);
  const bday = profile?.resolvedBeneficiaryBirthday;
  if (bday) {
    const d = new Date(bday);
    if (!Number.isNaN(d.getTime())) {
      const now = new Date();
      const thisYear = new Date(now.getFullYear(), d.getMonth(), d.getDate());
      const diff = Math.round(
        (thisYear.getTime() - now.getTime()) / (1000 * 60 * 60 * 24)
      );
      if (diff >= 0 && diff <= 14) {
        return `Birthday in ${diff}d`;
      }
    }
  }

  return null;
}

/** Portfolio-wide observances within a week — shown once at the top of the calendar */
export function calendarWeekObservanceBanner(now = new Date()): string | null {
  const upcoming = getUpcomingUniversalSuggestions(now, 7);
  const high = upcoming.find((s) => s.priority === "high") ?? upcoming[0];
  return high?.title ?? null;
}

export function isUnderutilisingByDays(
  daysSinceTouch: number | null,
  inactiveDays = UNDERUTILISING_INACTIVE_DAYS
): boolean {
  if (daysSinceTouch == null) return true;
  return daysSinceTouch >= inactiveDays;
}
