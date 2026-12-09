// Timezones offered in onboarding; the browser's own zone is added when it isn't listed.
export const TIMEZONES = [
  "Europe/Madrid",
  "Europe/London",
  "Europe/Dublin",
  "Europe/Lisbon",
  "Europe/Paris",
  "Europe/Berlin",
  "Europe/Amsterdam",
  "Europe/Rome",
  "America/New_York",
  "America/Chicago",
  "America/Denver",
  "America/Los_Angeles",
  "America/Mexico_City",
  "America/Costa_Rica",
  "America/Bogota",
  "America/Sao_Paulo",
  "Asia/Tokyo",
  "Australia/Sydney",
  "UTC",
];

export function timezoneOptions(extra?: string): { value: string; label: string }[] {
  const list = extra && !TIMEZONES.includes(extra) ? [extra, ...TIMEZONES] : TIMEZONES;
  return list.map((tz) => ({ value: tz, label: tz.replace(/_/g, " ").replace("/", " / ") }));
}

/** The market a timezone suggests for the first prompts. */
export function countryOf(timezone: string): string {
  const map: Record<string, string> = {
    "Europe/Madrid": "ES",
    "Europe/London": "GB",
    "Europe/Dublin": "IE",
    "Europe/Paris": "FR",
    "Europe/Berlin": "DE",
    "Europe/Amsterdam": "NL",
    "Europe/Rome": "IT",
    "America/Mexico_City": "MX",
  };
  return map[timezone] ?? "US";
}
