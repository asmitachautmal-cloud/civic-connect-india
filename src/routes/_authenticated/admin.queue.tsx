import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import {
  Camera,
  CheckCircle2,
  ChevronRight,
  ClipboardList,
  ImagePlus,
  HardHat,
  Loader2,
  Send,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { StatusBadge, SeverityBadge, PriorityPill } from "@/components/civic/badges";
import { StoredImage } from "@/components/civic/StoredImage";
import {
  createCivicRecords,
  listCivicRecords,
  updateCivicRecords,
  requestCitizenApproval,
} from "@/lib/civic-data.functions";
import { usePortal } from "@/lib/portal";
import { assessResolution } from "@/lib/ai.functions";
import { computePriority } from "@/lib/priority";
import { type Severity, type Status } from "@/lib/civic";
import { blobToDataUrl, compressImage, uploadImage, validateImage } from "@/lib/storage";

export const Route = createFileRoute("/_authenticated/admin/queue")({ component: AdminQueue });

type Files = { before: File | undefined; after: File | undefined };

function AdminQueue() {
  const { user } = usePortal();
  const client = useQueryClient();
  const assess = useServerFn(assessResolution);
  const readRecords = useServerFn(listCivicRecords);
  const createRecords = useServerFn(createCivicRecords);
  const updateRecords = useServerFn(updateCivicRecords);
  const requestApproval = useServerFn(requestCitizenApproval);

  const [busy, setBusy] = useState<string | null>(null);
  const [department, setDepartment] = useState<Record<string, string>>({});
  const [files, setFiles] = useState<Record<string, Files>>({});
  const [notes, setNotes] = useState<Record<string, string>>({});

  const queue = useQuery({
    queryKey: ["admin-queue"],
    queryFn: async () => {
      return readRecords({
        data: {
          table: "complaints",
          filters: [{ column: "status", op: "neq", value: "RESOLVED" }, { column: "status", op: "neq", value: "CLOSED" }],
          include: ["complaint_images", "ai_analyses"],
        },
      });
    },
  });

  const departments = useQuery({
    queryKey: ["departments"],
    queryFn: async () => {
      return readRecords({ data: { table: "departments", orderBy: "name" } });
    },
  });

  const rows = (queue.data ?? [])
    .map((row) => ({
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
      }),
    }))
    .sort((a, b) => b.priority.score - a.priority.score);

  const refresh = () => void client.invalidateQueries({ queryKey: ["admin-queue"] });

  async function citizen(row: (typeof rows)[number]["row"], event: string, body: string) {
    await createRecords({
      data: {
        table: "notifications",
        values: {
          user_id: row.user_id,
          complaint_id: row.id,
          event,
          title: `${row.display_id}: ${body}`,
          body,
          is_read: false,
        },
      },
    });
  }

  async function statusUpdate(row: (typeof rows)[number]["row"], value: Status, body: string) {
    await updateRecords({
      data: { table: "complaints", filters: [{ column: "id", op: "eq", value: row.id }], values: { status: value } },
    });
    await citizen(row, value, body);
  }

  async function assign(row: (typeof rows)[number]["row"]) {
    const id = department[row.id] ?? row.department_id;
    if (!id) {
      toast.error("Please select a department.");
      return;
    }
    const selected = (departments.data ?? []).find((d) => d.id === id);
    setBusy(row.id);
    try {
      await updateRecords({
        data: {
          table: "complaints",
          filters: [{ column: "id", op: "eq", value: row.id }],
          values: { department_id: id, suggested_department: selected?.name ?? row.suggested_department },
        },
      });
      await createRecords({
        data: {
          table: "assignments",
          values: {
            complaint_id: row.id,
            department_id: id,
            assigned_by: user.id,
            note: `Assigned to ${selected?.name ?? "department"}`,
          },
        },
      });

      await statusUpdate(row, "ASSIGNED", `Assigned to ${selected?.name ?? "the department"}.`);
      toast.success("Department assigned successfully.");
      refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Assignment failed.");
    } finally {
      setBusy(null);
    }
  }

  async function start(row: (typeof rows)[number]["row"]) {
    setBusy(row.id);
    try {
      await statusUpdate(row, "IN_PROGRESS", "Work has started on site.");
      toast.success("Work marked as started.");
      refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not start work.");
    } finally {
      setBusy(null);
    }
  }

  async function progress(row: (typeof rows)[number]["row"], file: File) {
    const problem = validateImage(file);
    if (problem) {
      toast.error(problem);
      return;
    }
    setBusy(row.id);
    try {
      const path = await uploadImage("complaint-images", user.id, await compressImage(file));
      await createRecords({
        data: { table: "complaint_images", values: { complaint_id: row.id, image_url: path, kind: "PROGRESS", uploaded_by: user.id } },
      });
      await citizen(row, "WORK_PROGRESS", "The department added a work-progress photo.");
      toast.success("Progress evidence saved.");
      refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Progress upload failed.");
    } finally {
      setBusy(null);
    }
  }

  async function resolve(row: (typeof rows)[number]["row"]) {
    const selected = files[row.id];
    if (!selected?.before || !selected.after) {
      toast.error("Please add both final before and after photos.");
      return;
    }
    const issue = validateImage(selected.before) || validateImage(selected.after);
    if (issue) {
      toast.error(issue);
      return;
    }
    setBusy(row.id);
    try {
      const [before, after] = await Promise.all([
        compressImage(selected.before),
        compressImage(selected.after),
      ]);
      const [beforePath, afterPath, beforeData, afterData] = await Promise.all([
        uploadImage("resolution-evidence", user.id, before),
        uploadImage("resolution-evidence", user.id, after),
        blobToDataUrl(before),
        blobToDataUrl(after),
      ]);
      const verdict = await assess({
        data: { beforeDataUrl: beforeData, afterDataUrl: afterData, issueTitle: row.title },
      });
      await createRecords({
        data: {
          table: "resolution_evidence",
          values: {
            complaint_id: row.id,
            before_image_url: beforePath,
            after_image_url: afterPath,
            submitted_by: user.id,
            notes: notes[row.id] ?? "",
            ai_assessment: verdict.assessment,
            ai_reason: verdict.reason,
            ai_confidence: verdict.confidence_label,
          },
        },
      });
      await requestApproval({ data: { complaintId: row.id, authorityId: user.id } });
      await citizen(row, "AWAITING_CITIZEN_APPROVAL", "Resolution evidence is ready. Review it and enter the SMS OTP to close the complaint.");
      toast.success("Resolution evidence submitted. The complaint remains open until the citizen approves by OTP.");
      refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Resolution upload failed.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="page-shell max-w-6xl authority-page">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="page-kicker flex items-center gap-1.5">
            <ClipboardList className="h-4 w-4" /> Municipal Operations
          </p>
          <h1 className="page-title mt-1">Action Queue</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            {rows.length} active {rows.length === 1 ? "report" : "reports"}, sorted by priority including severity, safety, community support and wait time.
          </p>
        </div>
      </div>

      <div className="mt-8 space-y-6">
        {rows.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed py-24 text-center">
            <div className="rounded-full bg-primary/10 p-4 text-primary">
              <CheckCircle2 className="h-8 w-8" />
            </div>
            <h3 className="mt-4 text-lg font-bold">All caught up!</h3>
            <p className="mt-1 text-sm text-muted-foreground">
              There are no active reports in the queue right now.
            </p>
          </div>
        ) : null}

        {rows.map(({ row, priority }) => {
          const progressPhotos = row.complaint_images?.filter((i) => i.kind === "PROGRESS") ?? [];
          const current = files[row.id] ?? { before: undefined, after: undefined };
          const integrity = row.ai_analyses?.find((analysis) => analysis.kind === "ISSUE")?.raw as
            | {
                report_integrity?: {
                  level?: string;
                  reasons?: string[];
                  requires_authority_review?: boolean;
                };
                image_authenticity?: { assessment?: string; explanation?: string };
                duplicate_signal?: { similarity?: number; matchedComplaintId?: string };
              }
            | undefined;
          const reportIntegrity = integrity?.report_integrity;

          return (
            <article
              key={row.id}
              className={`overflow-hidden rounded-xl border bg-card shadow-sm transition-shadow hover:shadow-md ${Number(row.support_count ?? 0) >= 5 ? "border-primary/50 ring-1 ring-primary/15" : ""}`}
            >
              {/* Header Info */}
              <div className="flex flex-col gap-4 p-5 sm:flex-row sm:items-start">
                <StoredImage
                  path={row.complaint_images?.[0]?.image_url}
                  alt={row.title}
                  className="h-28 w-28 shrink-0 rounded-lg object-cover shadow-sm"
                />
                <div className="flex-1 space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded bg-muted px-2 py-0.5 font-mono text-xs font-semibold text-muted-foreground">
                      {row.display_id}
                    </span>
                    <PriorityPill score={priority.score} />
                    <StatusBadge status={row.status as Status} />
                    <SeverityBadge severity={row.severity as Severity} />
                    <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${Number(row.support_count ?? 0) >= 5 ? "bg-primary/10 text-primary" : "bg-muted text-muted-foreground"}`}>
                      {row.support_count ?? 0} community supporters
                    </span>
                  </div>
                  <Link
                    to="/complaint/$id"
                    params={{ id: row.id }}
                    className="group flex w-fit items-center gap-1 text-lg font-bold text-foreground transition-colors hover:text-primary"
                  >
                    {row.title}
                    <ChevronRight className="h-4 w-4 opacity-0 transition-all group-hover:translate-x-1 group-hover:opacity-100" />
                  </Link>
                  <p className="text-sm text-muted-foreground">{row.address}</p>
                  {reportIntegrity ? (
                    <div
                      className={`rounded-md border px-3 py-2 text-xs ${reportIntegrity.level === "HIGH" ? "border-destructive/50 bg-destructive/10 text-destructive" : "border-border bg-muted/40 text-muted-foreground"}`}
                    >
                      <strong>Report integrity: {reportIntegrity.level ?? "UNDER REVIEW"}</strong>
                      {reportIntegrity.requires_authority_review
                        ? " · Authority review required"
                        : ""}
                      {reportIntegrity.reasons?.length ? ` · ${reportIntegrity.reasons.join(" · ")}` : ""}
                    </div>
                  ) : null}
                  {integrity?.image_authenticity ? (
                    <div className="rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
                      <strong>Image authenticity: {integrity.image_authenticity.assessment ?? "Inconclusive"}</strong>
                      {integrity.image_authenticity.explanation ? ` · ${integrity.image_authenticity.explanation}` : ""}
                    </div>
                  ) : null}
                  {integrity?.duplicate_signal && (integrity.duplicate_signal.similarity ?? 0) >= 85 ? (
                    <div className="rounded-md border border-warning/50 bg-warning/10 px-3 py-2 text-xs">
                      <strong>Possible duplicate evidence: {integrity.duplicate_signal.similarity}% image similarity</strong>
                      {integrity.duplicate_signal.matchedComplaintId ? ` · matched report ${integrity.duplicate_signal.matchedComplaintId}` : ""}
                    </div>
                  ) : null}
                  <div className="rounded-md bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
                    Priority factors: {priority.breakdown.map((factor) => `${factor.label} (+${factor.points})`).join(" · ")}
                  </div>
                </div>
              </div>

              {/* Contextual Actions Panel */}
              <div className="border-t bg-muted/20 p-5">
                {/* State: Assign Department */}
                {["SUBMITTED", "AI_VERIFIED", "REOPENED"].includes(row.status) && (
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
                    <div className="w-full max-w-xs space-y-1.5">
                      <Label className="text-xs text-muted-foreground">Route to Department</Label>
                      <Select
                        value={department[row.id] ?? row.department_id ?? ""}
                        onValueChange={(value) => setDepartment((v) => ({ ...v, [row.id]: value }))}
                      >
                        <SelectTrigger className="bg-background">
                          <SelectValue placeholder="Select a department" />
                        </SelectTrigger>
                        <SelectContent>
                          {(departments.data ?? []).map((d) => (
                            <SelectItem key={d.id} value={d.id}>
                              {d.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <Button
                      disabled={busy === row.id}
                      onClick={() => void assign(row)}
                      className="w-full sm:w-auto"
                    >
                      {busy === row.id ? (
                        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                      ) : (
                        <Send className="mr-2 h-4 w-4" />
                      )}
                      Assign & Notify
                    </Button>
                  </div>
                )}

                {/* State: Start Work */}
                {row.status === "ASSIGNED" && (
                  <div className="flex items-center justify-between rounded-lg border bg-background p-4">
                    <div>
                      <p className="font-medium">Ready for deployment</p>
                      <p className="text-xs text-muted-foreground">
                        Mark as started to notify the citizen.
                      </p>
                    </div>
                    <Button disabled={busy === row.id} onClick={() => void start(row)}>
                      {busy === row.id ? (
                        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                      ) : (
                        <HardHat className="mr-2 h-4 w-4" />
                      )}
                      Start Work
                    </Button>
                  </div>
                )}

                {row.status === "AWAITING_CITIZEN_APPROVAL" && (
                  <div className="flex flex-col gap-3 rounded-lg border border-warning/40 bg-warning/5 p-4 sm:flex-row sm:items-center sm:justify-between">
                    <div><p className="font-medium">Awaiting citizen approval</p><p className="text-xs text-muted-foreground">The case remains open. Resend an SMS OTP if the citizen needs a fresh code. The code is never shown to staff.</p></div>
                    <Button disabled={busy === row.id} onClick={async () => { setBusy(row.id); try { await requestApproval({ data: { complaintId: row.id, authorityId: user.id } }); await citizen(row, "AWAITING_CITIZEN_APPROVAL", "A fresh approval OTP was sent to your registered mobile number."); toast.success("A fresh citizen approval OTP was sent."); refresh(); } catch (error) { toast.error(error instanceof Error ? error.message : "Could not resend approval OTP."); } finally { setBusy(null); } }}>Resend citizen OTP</Button>
                  </div>
                )}

                {/* State: In Progress */}
                {row.status === "IN_PROGRESS" && (
                  <div className="grid gap-6 md:grid-cols-2">
                    {/* Left Col: Progress Photos */}
                    <div className="space-y-3 rounded-lg border bg-background p-4">
                      <div className="flex items-center gap-2 font-semibold">
                        <Camera className="h-4 w-4 text-primary" /> Intermediate Progress
                      </div>
                      <p className="text-xs text-muted-foreground">
                        Upload photos while work is ongoing to keep the citizen informed.
                      </p>
                      <Label
                        htmlFor={`progress-${row.id}`}
                        className="inline-flex cursor-pointer items-center justify-center rounded-md border border-dashed border-primary/50 bg-primary/5 px-4 py-2 text-sm font-medium text-primary hover:bg-primary/10"
                      >
                        <ImagePlus className="mr-2 h-4 w-4" /> Add Photo
                      </Label>
                      <Input
                        id={`progress-${row.id}`}
                        type="file"
                        accept="image/*"
                        className="hidden"
                        disabled={busy === row.id}
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (f) void progress(row, f);
                        }}
                      />
                      {progressPhotos.length > 0 && (
                        <div className="mt-3 flex flex-wrap gap-2">
                          {progressPhotos.map((p, i) => (
                            <StoredImage
                              key={p.image_url}
                              path={p.image_url}
                              alt={`Progress ${i + 1}`}
                              className="h-14 w-14 rounded-md border object-cover shadow-sm"
                            />
                          ))}
                        </div>
                      )}
                    </div>

                    {/* Right Col: Final Resolution */}
                    <div className="space-y-4 rounded-lg border border-primary/20 bg-primary/5 p-4">
                      <div className="flex items-center gap-2 font-semibold">
                        <CheckCircle2 className="h-4 w-4 text-primary" /> Submit Resolution
                      </div>
                      <div className="grid gap-3 sm:grid-cols-2">
                        <div className="space-y-1.5">
                          <Label className="text-xs text-muted-foreground">
                            Final Before Photo
                          </Label>
                          <Label
                            htmlFor={`before-${row.id}`}
                            className="flex cursor-pointer items-center justify-center rounded border bg-background py-1.5 text-xs hover:bg-accent"
                          >
                            {current.before ? current.before.name : "Choose File"}
                          </Label>
                          <Input
                            id={`before-${row.id}`}
                            type="file"
                            accept="image/*"
                            className="hidden"
                            onChange={(e) =>
                              setFiles((v) => ({
                                ...v,
                                [row.id]: {
                                  ...(v[row.id] ?? { before: undefined, after: undefined }),
                                  before: e.target.files?.[0],
                                },
                              }))
                            }
                          />
                        </div>
                        <div className="space-y-1.5">
                          <Label className="text-xs text-muted-foreground">Final After Photo</Label>
                          <Label
                            htmlFor={`after-${row.id}`}
                            className="flex cursor-pointer items-center justify-center rounded border bg-background py-1.5 text-xs hover:bg-accent"
                          >
                            {current.after ? current.after.name : "Choose File"}
                          </Label>
                          <Input
                            id={`after-${row.id}`}
                            type="file"
                            accept="image/*"
                            className="hidden"
                            onChange={(e) =>
                              setFiles((v) => ({
                                ...v,
                                [row.id]: {
                                  ...(v[row.id] ?? { before: undefined, after: undefined }),
                                  after: e.target.files?.[0],
                                },
                              }))
                            }
                          />
                        </div>
                      </div>
                      <div className="space-y-1.5">
                        <Label className="text-xs text-muted-foreground">Official Note</Label>
                        <Textarea
                          placeholder="Detail the work completed..."
                          rows={2}
                          value={notes[row.id] ?? ""}
                          onChange={(e) => setNotes((v) => ({ ...v, [row.id]: e.target.value }))}
                          className="bg-background text-sm"
                        />
                      </div>
                      <Button
                        className="w-full"
                        disabled={busy === row.id || !current.before || !current.after}
                        onClick={() => void resolve(row)}
                      >
                        {busy === row.id && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                        Submit for Verification
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            </article>
          );
        })}
      </div>
    </div>
  );
}




