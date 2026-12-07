import { createFileRoute, useParams } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Download, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { StatusBadge, SeverityBadge, PriorityPill } from "@/components/civic/badges";
import { StoredImage } from "@/components/civic/StoredImage";
import { CivicMap } from "@/components/civic/CivicMap";
import {
  civicRewardsAction,
  createCivicRecords,
  deleteCivicRecords,
  listCivicRecords,
  updateCivicRecords,
  verifyCitizenApproval,
  rejectCitizenApproval,
} from "@/lib/civic-data.functions";
import { usePortal } from "@/lib/portal";
import { computePriority } from "@/lib/priority";
import { downloadComplaintReceipt } from "@/lib/receipt";
import { compressImage, uploadImage, validateImage } from "@/lib/storage";
import { resolveImageUrl } from "@/lib/storage";
import {
  STATUS_LABELS,
  TIMELINE_STEPS,
  formatDateTime,
  type Severity,
  type Status,
} from "@/lib/civic";

export const Route = createFileRoute("/_authenticated/complaint/$id")({
  head: () => ({
    meta: [
      { title: "Report tracking — CivicPulse AI" },
      {
        name: "description",
        content: "Follow a civic report through triage, repair and citizen verification.",
      },
      { property: "og:title", content: "Report tracking — CivicPulse AI" },
      {
        property: "og:description",
        content: "Live status, AI analysis and resolution proof for a civic report.",
      },
      { property: "og:type", content: "article" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: ComplaintPage,
});

function ComplaintPage() {
  const { id } = useParams({ from: "/_authenticated/complaint/$id" });
  const { user, fullName } = usePortal();
  const queryClient = useQueryClient();
  const readRecords = useServerFn(listCivicRecords);
  const createRecords = useServerFn(createCivicRecords);
  const updateRecords = useServerFn(updateCivicRecords);
  const deleteRecords = useServerFn(deleteCivicRecords);
  const rewardAction = useServerFn(civicRewardsAction);
  const approveByOtp = useServerFn(verifyCitizenApproval);
  const rejectResolution = useServerFn(rejectCitizenApproval);
  const [downloading, setDownloading] = useState(false);
  const [reopenMode, setReopenMode] = useState(false);
  const [reopenReason, setReopenReason] = useState("");
  const [reopenPhoto, setReopenPhoto] = useState<File | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [approvalOtp, setApprovalOtp] = useState("");

  const query = useQuery({
    queryKey: ["complaint", id],
    queryFn: async () => {
      const filters = [{ column: "complaint_id", op: "eq" as const, value: id }];
      const [complaints, images, history, evidence, support, verifications, analyses] = await Promise.all([
        readRecords({ data: { table: "complaints", filters: [{ column: "id", op: "eq", value: id }], limit: 1 } }),
        readRecords({ data: { table: "complaint_images", filters } }),
        readRecords({ data: { table: "status_history", filters, orderBy: "created_at" } }),
        readRecords({ data: { table: "resolution_evidence", filters, orderBy: "created_at" } }),
        readRecords({ data: { table: "community_support", filters } }),
        readRecords({ data: { table: "citizen_verifications", filters } }),
        readRecords({ data: { table: "ai_analyses", filters } }),
      ]);
      const complaint = complaints[0] ?? null;
      const voiceUrl = complaint?.voice_note_url
        ? await resolveImageUrl(complaint.voice_note_url)
        : null;
      return {
        complaint,
        voiceUrl,
        images,
        history,
        evidence,
        support,
        verifications,
        analyses,
      };
    },
    refetchInterval: 5_000,
  });

  const data = query.data;
  const complaint = data?.complaint;
  if (query.isLoading) return <p className="p-8 text-sm text-muted-foreground">Loading report…</p>;
  if (!complaint) return <p className="p-8 text-sm text-muted-foreground">Report not found.</p>;

  const isOwner = complaint.user_id === user?.id;
  const supported = (data?.support ?? []).some((s) => s.user_id === user?.id);
  const priority = computePriority({
    severity: complaint.severity as Severity,
    category: complaint.category,
    risk: complaint.emergency_assessment?.risk,
    address: complaint.address,
    description: complaint.description,
    supportCount: complaint.support_count,
    createdAt: complaint.created_at,
    reopenCount: complaint.reopen_count,
  });
  const before = data?.images.find((i) => i.kind === "BEFORE")?.image_url;
  const latestEvidence = data?.evidence.at(-1);
  const progressPhotos = data?.images.filter((image) => image.kind === "PROGRESS") ?? [];
  const reachedIndex = TIMELINE_STEPS.findIndex((s) => s.status === complaint.status);
  const integrity = data?.analyses.find((analysis) => analysis.kind === "ISSUE")?.raw as
    | {
        report_integrity?: {
          level?: string;
          reasons?: string[];
          disclaimer?: string;
          requires_authority_review?: boolean;
        };
      }
    | undefined;
  const reportIntegrity = integrity?.report_integrity;

  async function handleDownloadReceipt() {
    if (!complaint) return;
    setDownloading(true);
    try {
      await downloadComplaintReceipt({
        displayId: complaint.display_id,
        title: complaint.title,
        category: complaint.category,
        description: complaint.description,
        severity: complaint.severity,
        priority: priority.score,
        address: complaint.address,
        latitude: complaint.latitude,
        longitude: complaint.longitude,
        createdAt: complaint.created_at,
        status: complaint.status,
        department: complaint.suggested_department,
        trackingUrl: `${window.location.origin}/complaint/${complaint.id}`,
        reporter: isOwner ? fullName || user?.email || "Citizen" : "Citizen",
      });
      toast.success("Receipt downloaded.");
    } catch {
      toast.error("Could not generate the receipt. Please try again.");
    } finally {
      setDownloading(false);
    }
  }

  async function toggleSupport() {
    if (supported) {
      await deleteRecords({
        data: { table: "community_support", filters: [
          { column: "complaint_id", op: "eq", value: id },
          { column: "user_id", op: "eq", value: user.id },
        ] },
      });
    } else {
      try {
        await createRecords({ data: { table: "community_support", values: { complaint_id: id, user_id: user.id } } });
        const rewardResult = await rewardAction({
          data: { action: "award", input: { user_id: user.id, action: "GENUINE_SUPPORT", complaint_id: id } },
        }) as { awarded?: number };
        if (rewardResult.awarded) toast.success(`+${rewardResult.awarded} CivicPoints for supporting this report.`);
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "Could not support this report.");
      }
    }
    void queryClient.invalidateQueries({ queryKey: ["complaint", id] });
  }

  async function verify(isVerified: boolean) {
    if (!isVerified && !reopenReason.trim()) {
      toast.error("Tell the municipal team what still needs attention.");
      return;
    }
    setVerifying(true);
    try {
      if (isVerified) {
        await approveByOtp({ data: { complaintId: id, citizenId: user.id, otp: approvalOtp.trim() } });
        setApprovalOtp("");
        toast.success("Resolution approved. The complaint is now closed.");
        void queryClient.invalidateQueries({ queryKey: ["complaint", id] });
        return;
      }
      if (complaint.status === "AWAITING_CITIZEN_APPROVAL") {
        await rejectResolution({ data: { complaintId: id, citizenId: user.id, reason: reopenReason.trim() } });
        toast.success("Resolution rejected. The complaint is open for further action.");
        void queryClient.invalidateQueries({ queryKey: ["complaint", id] });
        setReopenMode(false); setReopenReason("");
        return;
      }
      let evidenceUrl: string | undefined;
      if (!isVerified && reopenPhoto) {
        const problem = validateImage(reopenPhoto);
        if (problem) throw new Error(problem);
        evidenceUrl = await uploadImage(
          "complaint-images",
          user.id,
          await compressImage(reopenPhoto),
        );
      }
      await createRecords({
        data: { table: "citizen_verifications", values: {
          complaint_id: id,
          user_id: user.id,
          is_verified: isVerified,
          reason: isVerified ? "Citizen confirmed the fix" : "Citizen reported the issue persists",
          comment: isVerified ? "" : reopenReason.trim(),
          evidence_url: evidenceUrl ?? null,
        } },
      });
      await updateRecords({
        data: { table: "complaints", filters: [{ column: "id", op: "eq", value: id }], values: { status: isVerified ? "RESOLVED" : "REOPENED" } },
      });
      toast.success(isVerified ? "Thanks for confirming the fix." : "Report reopened.");
      if (isVerified) {
        const rewardResult = await rewardAction({
          data: { action: "award", input: { user_id: user.id, action: "RESOLUTION_VERIFICATION", complaint_id: id } },
        }) as { awarded?: number };
        if (rewardResult.awarded) toast.success(`+${rewardResult.awarded} CivicPoints for completing verification.`);
      }
      void queryClient.invalidateQueries({ queryKey: ["complaint", id] });
      setReopenMode(false);
      setReopenReason("");
      setReopenPhoto(null);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not submit your response.");
    } finally {
      setVerifying(false);
    }
  }

  return (
    <div className="page-shell max-w-6xl space-y-6">
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-card p-3 shadow-[0_8px_22px_-24px_oklch(.29_.08_254_/_70%)]">
        <span className="font-mono text-sm text-muted-foreground">{complaint.display_id}</span>
        <StatusBadge status={complaint.status as Status} />
        <SeverityBadge severity={complaint.severity as Severity} />
        <PriorityPill score={priority.score} />
        <Button
          className="ml-auto"
          onClick={() => void handleDownloadReceipt()}
          disabled={downloading}
        >
          {downloading ? (
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
          ) : (
            <Download className="mr-2 h-4 w-4" />
          )}
          Download Receipt
        </Button>
      </div>
      <div className="max-w-3xl">
        <p className="page-kicker">Public case file</p>
        <h1 className="page-title">{complaint.title}</h1>
      </div>
      <p className="max-w-3xl text-base leading-7 text-muted-foreground">{complaint.description}</p>
      <p className="text-sm text-muted-foreground">
        {complaint.address} · Assigned department: {complaint.suggested_department}
      </p>
      {complaint.is_emergency ? (
        <section className="rounded-xl border border-warning bg-warning/10 p-5">
          <p className="font-semibold">URGENT ISSUE</p>
          <p className="text-sm">
            Emergency Risk:{" "}
            {String((complaint.emergency_assessment as { risk?: string }).risk ?? "UNDER REVIEW")}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            This is a CivicPulse AI prototype assessment and does not guarantee an emergency
            response.
          </p>
        </section>
      ) : null}
      {reportIntegrity ? (
        <section
          className={`rounded-xl border p-5 ${reportIntegrity.level === "HIGH" ? "border-destructive/50 bg-destructive/10" : reportIntegrity.level === "MEDIUM" ? "border-warning/50 bg-warning/10" : "border-success/40 bg-success/10"}`}
        >
          <p className="font-semibold">
            Report integrity check: {reportIntegrity.level ?? "UNDER REVIEW"} risk
          </p>
          {reportIntegrity.requires_authority_review ? (
            <p className="mt-1 text-sm font-medium text-destructive">
              Flagged for authority review. Submission remains active.
            </p>
          ) : null}
          <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-muted-foreground">
            {reportIntegrity.reasons?.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
          {reportIntegrity.disclaimer ? (
            <p className="mt-3 text-xs text-muted-foreground">{reportIntegrity.disclaimer}</p>
          ) : null}
        </section>
      ) : null}
      {data?.voiceUrl ? (
        <section className="civic-panel-soft">
          <h2 className="text-lg font-semibold">Citizen voice note</h2>
          <audio className="mt-3 w-full" controls src={data.voiceUrl} />
          {complaint.voice_transcript ? (
            <p className="mt-3 text-sm">
              <strong>Voice transcript:</strong> {complaint.voice_transcript}
            </p>
          ) : (
            <p className="mt-2 text-xs text-muted-foreground">
              Voice transcript unavailable. The original recording is preserved.
            </p>
          )}
        </section>
      ) : null}

      <div className="grid gap-6 md:grid-cols-2">
        <StoredImage path={before} alt="Reported issue" className="h-64 w-full rounded-xl border" />
        <CivicMap
          center={[complaint.latitude, complaint.longitude]}
          zoom={16}
          points={[
            {
              id: complaint.id,
              lat: complaint.latitude,
              lng: complaint.longitude,
              status: complaint.status as Status,
              severity: complaint.severity as Severity,
              title: complaint.title,
              displayId: complaint.display_id,
              priority: priority.score,
            },
          ]}
          className="h-64 w-full rounded-xl border"
        />
      </div>

      <section className="civic-panel-soft">
        <h2 className="text-lg font-semibold">Priority breakdown</h2>
        <ul className="mt-2 space-y-1 text-sm text-muted-foreground">
          {priority.breakdown.map((factor) => (
            <li key={factor.label}>
              +{factor.points} · {factor.label}
            </li>
          ))}
        </ul>
        <p className="mt-2 text-sm font-medium">Total: {priority.score}/100</p>
      </section>

      <section className="civic-panel-soft">
        <h2 className="text-lg font-semibold">Tracking timeline</h2>
        <ol className="mt-3 space-y-3">
          {TIMELINE_STEPS.map((step, index) => {
            const entry = data?.history.find((h) => h.to_status === step.status);
            const done = Boolean(entry) || (reachedIndex >= 0 && index <= reachedIndex);
            return (
              <li key={step.status} className="flex gap-3 text-sm">
                <span
                  className={
                    done
                      ? "mt-1 h-3 w-3 shrink-0 rounded-full bg-primary ring-4 ring-primary/10"
                      : "mt-1 h-3 w-3 shrink-0 rounded-full bg-muted"
                  }
                />
                <div>
                  <p className={done ? "font-medium" : "text-muted-foreground"}>{step.label}</p>
                  {entry ? (
                    <p className="text-xs text-muted-foreground">
                      {formatDateTime(entry.created_at)}
                    </p>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ol>
      </section>

      {latestEvidence ? (
        <section className="civic-panel-soft">
          <h2 className="text-lg font-semibold">Resolution evidence</h2>
          <div className="mt-3 grid gap-4 sm:grid-cols-2">
            <StoredImage
              path={latestEvidence.before_image_url}
              alt="Before"
              className="h-48 w-full rounded-md"
            />
            <StoredImage
              path={latestEvidence.after_image_url}
              alt="After"
              className="h-48 w-full rounded-md"
            />
          </div>
          {latestEvidence.ai_assessment ? (
            <p className="mt-3 text-sm">
              AI assessment: <strong>{latestEvidence.ai_assessment.replaceAll("_", " ")}</strong> (
              {latestEvidence.ai_confidence ?? "MEDIUM"} confidence) — {latestEvidence.ai_reason}
            </p>
          ) : null}
          {latestEvidence.notes ? (
            <p className="mt-1 text-sm text-muted-foreground">
              Department note: {latestEvidence.notes}
            </p>
          ) : null}
        </section>
      ) : null}

      {progressPhotos.length > 0 ? (
        <section className="civic-panel-soft">
          <h2 className="text-lg font-semibold">Work progress</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Photos added by the assigned department while work was in progress.
          </p>
          <div className="mt-3 flex flex-wrap gap-3">
            {progressPhotos.map((photo, index) => (
              <StoredImage
                key={photo.id}
                path={photo.image_url}
                alt={`Work progress ${index + 1}`}
                className="h-28 w-28"
              />
            ))}
          </div>
        </section>
      ) : null}

      <div className="flex flex-wrap gap-3">
        {!isOwner ? (
          <Button variant={supported ? "outline" : "default"} onClick={() => void toggleSupport()}>
            {supported ? "Remove support" : "Support this report"} ({complaint.support_count})
          </Button>
        ) : null}
        {isOwner && ["CITIZEN_VERIFICATION", "AWAITING_CITIZEN_APPROVAL"].includes(complaint.status) ? (
          <section className="w-full civic-panel-soft">
            <h2 className="text-xl font-bold">Citizen resolution approval</h2>
            {complaint.status === "AWAITING_CITIZEN_APPROVAL" ? <p className="mt-2 text-sm text-muted-foreground">Work evidence is available above. The complaint remains open until you enter the OTP sent to your registered mobile number.</p> : <p className="mt-2 text-sm text-muted-foreground">Review the evidence. Ask the authority to resubmit using the citizen approval flow if this older report has no OTP.</p>}
            {!reopenMode ? (
              <div className="mt-4 flex flex-wrap gap-3">
                <Input aria-label="Six digit SMS OTP" inputMode="numeric" autoComplete="one-time-code" maxLength={6} placeholder="Enter SMS OTP" value={approvalOtp} onChange={(event) => setApprovalOtp(event.target.value.replace(/\D/g, "").slice(0, 6))} />
                <Button disabled={verifying || approvalOtp.length !== 6 || complaint.status !== "AWAITING_CITIZEN_APPROVAL"} onClick={() => void verify(true)}>
                  YES — CONFIRM RESOLUTION
                </Button>
                <Button variant="destructive" onClick={() => setReopenMode(true)}>
                  NO — REOPEN ISSUE
                </Button>
              </div>
            ) : (
              <div className="mt-4 space-y-3">
                <Textarea
                  value={reopenReason}
                  onChange={(e) => setReopenReason(e.target.value)}
                  placeholder="What still needs attention?"
                />
                <label className="block text-sm font-medium">
                  Optional photo evidence
                  <Input
                    type="file"
                    accept="image/*"
                    onChange={(e) => setReopenPhoto(e.target.files?.[0] ?? null)}
                  />
                </label>
                <div className="flex gap-2">
                  <Button variant="outline" onClick={() => setReopenMode(false)}>
                    Cancel
                  </Button>
                  <Button
                    variant="destructive"
                    disabled={verifying}
                    onClick={() => void verify(false)}
                  >
                    {verifying ? <Loader2 className="animate-spin" /> : null}Submit reopen request
                  </Button>
                </div>
              </div>
            )}
          </section>
        ) : null}
      </div>

      {(data?.verifications.length ?? 0) > 0 ? (
        <section className="civic-panel-soft text-sm">
          <h2 className="font-semibold">Citizen verification</h2>
          {data?.verifications.map((v) => (
            <p key={v.id} className="mt-1 text-muted-foreground">
              {v.is_verified ? "Confirmed fixed" : "Reported still open"} ·{" "}
              {formatDateTime(v.created_at)} · {v.reason}
            </p>
          ))}
        </section>
      ) : null}

      <p className="text-xs text-muted-foreground">
        Current status: {STATUS_LABELS[complaint.status as Status]}
      </p>
    </div>
  );
}





