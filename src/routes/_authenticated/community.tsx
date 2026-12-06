import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { listCivicRecords, createCivicRecords, deleteCivicRecords } from "@/lib/civic-data.functions";
import { useAuth } from "@/lib/auth";
import { StatusBadge, SeverityBadge, PriorityPill } from "@/components/civic/badges";
import { computePriority } from "@/lib/priority";
import { formatDate, type Severity, type Status } from "@/lib/civic";

export const Route = createFileRoute("/_authenticated/community")({
  head: () => ({
    meta: [
      { title: "Community reports — CivicPulse AI" },
      { name: "description", content: "Browse civic issues reported across the city, ranked by live priority." },
      { property: "og:title", content: "Community reports — CivicPulse AI" },
      { property: "og:description", content: "See what your neighbours reported and add your support." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: Community,
});

type SortMode = "priority" | "supported" | "recent" | "unresolved";

function Community() {
  const { user } = useAuth();
  const client = useQueryClient();
  const readRecords = useServerFn(listCivicRecords);
  const createRecords = useServerFn(createCivicRecords);
  const deleteRecords = useServerFn(deleteCivicRecords);
  const [sort, setSort] = useState<SortMode>("priority");
  const query = useQuery({
    queryKey: ["community", user?.id],
    queryFn: async () => {
      const [complaints, supports] = await Promise.all([
        readRecords({ data: { table: "complaints", orderBy: "created_at", ascending: false, limit: 100 } }),
        user ? readRecords({ data: { table: "community_support", filters: [{ column: "user_id", op: "eq", value: user.id }] } }) : Promise.resolve([]),
      ]);
      return { complaints, supportedIds: new Set(supports.map((record) => record.complaint_id as string)) };
    },
  });

  const rows = (query.data?.complaints ?? []).map((row) => ({
    row,
    priority: computePriority({
      severity: row.severity as Severity,
      category: row.category,
      risk: row.emergency_assessment?.risk,
      address: row.address,
      description: row.description,
      supportCount: row.support_count,
      createdAt: row.created_at,
      reopenCount: row.reopen_count,
    }).score,
  })).filter(({ row }) => sort !== "unresolved" || row.status !== "RESOLVED");

  rows.sort((a, b) => {
    if (sort === "supported") return Number(b.row.support_count ?? 0) - Number(a.row.support_count ?? 0);
    if (sort === "recent") return b.row.created_at.localeCompare(a.row.created_at);
    return b.priority - a.priority;
  });

  async function toggleSupport(complaintId: string) {
    if (!user) { toast.error("Sign in to support a report."); return; }
    const supported = query.data?.supportedIds.has(complaintId);
    try {
      if (supported) {
        await deleteRecords({ data: { table: "community_support", filters: [
          { column: "complaint_id", op: "eq", value: complaintId },
          { column: "user_id", op: "eq", value: user.id },
        ] } });
      } else {
        await createRecords({ data: { table: "community_support", values: { complaint_id: complaintId, user_id: user.id } } });
      }
      await client.invalidateQueries({ queryKey: ["community"] });
      await client.invalidateQueries({ queryKey: ["complaint", complaintId] });
      toast.success(supported ? "Support removed." : "Report supported.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not update support.");
    }
  }

  return (
    <div className="page-shell max-w-6xl">
      <p className="page-kicker">City ledger</p>
      <h1 className="page-title">Community reports</h1>
      <p className="page-subtitle">Ranked by the live priority engine. Support reports that affect your neighbourhood.</p>
      <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">Support counts contribute to municipal priority.</p>
        <label className="flex items-center gap-2 text-sm font-medium">Sort and filter
          <select className="rounded-md border bg-background px-3 py-2" value={sort} onChange={(event) => setSort(event.target.value as SortMode)}>
            <option value="priority">Highest priority</option>
            <option value="supported">Most supported</option>
            <option value="recent">Recently reported</option>
            <option value="unresolved">Unresolved reports</option>
          </select>
        </label>
      </div>
      <div className="mt-4 space-y-3">
        {query.isLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : null}
        {!query.isLoading && rows.length === 0 ? <p className="empty-state">No civic reports match this view.</p> : null}
        {rows.map(({ row, priority }) => {
          const supported = query.data?.supportedIds.has(row.id) ?? false;
          return (
            <article key={row.id} className="rounded-xl border border-border bg-card p-5 shadow-[0_8px_22px_-24px_oklch(.29_.08_254_/_70%)] transition-all hover:border-primary/30">
              <Link to="/complaint/$id" params={{ id: row.id }} className="block rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-xs text-muted-foreground">{row.display_id}</span>
                  {row.is_emergency ? <span className="border border-destructive bg-destructive/10 px-2 py-0.5 text-xs font-bold text-destructive">URGENT</span> : null}
                  <StatusBadge status={row.status as Status} />
                  <SeverityBadge severity={row.severity as Severity} />
                  <PriorityPill score={priority} />
                </div>
                <p className="mt-2 font-bold">{row.title}</p>
                <p className="text-sm text-muted-foreground">{row.address} · {formatDate(row.created_at)} · {row.support_count ?? 0} supporters</p>
              </Link>
              <Button className="mt-3" size="sm" variant={supported ? "secondary" : "outline"} onClick={() => void toggleSupport(row.id)}>
                {supported ? "Supported" : "Support this report"} · {row.support_count ?? 0}
              </Button>
            </article>
          );
        })}
      </div>
    </div>
  );
}
