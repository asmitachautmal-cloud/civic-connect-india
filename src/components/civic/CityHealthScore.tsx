import { HeartPulse } from "lucide-react";

type CityReport = {
  status?: string;
  severity?: string;
  is_emergency?: boolean;
  emergency_assessment?: { risk?: string };
  created_at?: string;
};

const SEVERITY_BURDEN: Record<string, number> = {
  LOW: 3,
  MEDIUM: 6,
  HIGH: 12,
  CRITICAL: 20,
};

export function CityHealthScore({ reports }: { reports: CityReport[] }) {
  const activeReports = reports.filter((report) => report.status !== "RESOLVED");
  const urgentReports = activeReports.filter((report) =>
    report.is_emergency || report.severity === "HIGH" || report.severity === "CRITICAL" ||
    report.emergency_assessment?.risk === "HIGH" || report.emergency_assessment?.risk === "CRITICAL",
  ).length;
  const burden = activeReports.reduce((total, report) => {
    const base = SEVERITY_BURDEN[report.severity ?? ""] ?? SEVERITY_BURDEN.MEDIUM;
    const risk = report.emergency_assessment?.risk;
    const urgencyWeight = risk === "CRITICAL" ? 1.4 : risk === "HIGH" || report.is_emergency ? 1.2 : 1;
    const daysOpen = report.created_at
      ? Math.max(0, (Date.now() - new Date(report.created_at).getTime()) / 86_400_000)
      : 0;
    const ageWeight = 1 + Math.min(daysOpen, 30) / 60;
    const workStarted = ["ASSIGNED", "IN_PROGRESS", "RESOLUTION_SUBMITTED", "CITIZEN_VERIFICATION"].includes(report.status ?? "");
    return total + base * urgencyWeight * ageWeight * (workStarted ? 0.65 : 1);
  }, 0);
  const score = reports.length ? Math.max(0, Math.round(100 - Math.min(100, burden))) : null;
  const healthLabel = score == null
    ? "Awaiting reports"
    : score >= 85 ? "Healthy" : score >= 65 ? "Needs attention" : score >= 40 ? "Poor" : "Critical";

  return (
    <section className="civic-panel mt-8 grid gap-5 p-5 sm:grid-cols-[auto_1fr] sm:items-center" aria-label="AI City Health Score">
      <div className="grid h-24 w-24 place-items-center rounded-2xl bg-primary/10 text-primary">
        <div className="text-center">
          <HeartPulse className="mx-auto h-5 w-5" aria-hidden="true" />
          <p className="mt-1 text-2xl font-bold tabular-nums">{score ?? "—"}</p>
          {score != null ? <p className="text-[10px] font-semibold">/ 100</p> : null}
        </div>
      </div>
      <div>
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-lg font-bold">AI City Health Score</h2>
          <span className="rounded-full bg-muted px-2.5 py-1 text-xs font-semibold text-muted-foreground">{healthLabel}</span>
        </div>
        <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
          AI City Health Score transforms individual civic complaints into a measurable neighbourhood health indicator, helping citizens and authorities understand and improve the overall condition of their area.
        </p>
        {score != null ? (
          <>
            <div className="mt-3 h-2 overflow-hidden rounded-full bg-muted" role="progressbar" aria-label="City health score" aria-valuemin={0} aria-valuemax={100} aria-valuenow={score}>
              <div className="h-full rounded-full bg-primary transition-all" style={{ width: `${score}%` }} />
            </div>
            <p className="mt-2 text-xs text-muted-foreground">
              Based on {activeReports.length} active {activeReports.length === 1 ? "report" : "reports"} and {urgentReports} high-risk {urgentReports === 1 ? "issue" : "issues"}. Severity, urgency, time open, and work progress affect the score.
            </p>
          </>
        ) : (
          <p className="mt-2 text-xs text-muted-foreground">A score will appear when city reports are available.</p>
        )}
      </div>
    </section>
  );
}
