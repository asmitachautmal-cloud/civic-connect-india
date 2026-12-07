import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { FileImage, ImagePlus, Loader2, Mic, Plus, Square, Trash2, Upload, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { CivicMap } from "@/components/civic/CivicMap";
import { StoredImage } from "@/components/civic/StoredImage";
import { Chip } from "@/components/civic/badges";
import {
  civicRewardsAction,
  createCivicRecords,
  listCivicRecords,
  updateCivicRecords,
} from "@/lib/civic-data.functions";
import { usePortal } from "@/lib/portal";
import { analyzeIssueImage, assessEmergency } from "@/lib/ai.functions";
import type { EmergencyAssessment, ReportIntegrity } from "@/lib/ai.functions";
import { blobToDataUrl, compressImage, uploadImage, validateImage } from "@/lib/storage";
import {
  normalizeMobileNumber,
  CATEGORIES,
  CATEGORY_DEPARTMENT,
  CATEGORY_LABELS,
  SEVERITIES,
  distanceMeters,
  formatDistance,
  formatDate,
  type Category,
  type Severity,
} from "@/lib/civic";
import { computePriority } from "@/lib/priority";
import {
  assessImageAuthenticity,
  findSimilarImage,
  readImageMetadata,
  type AuthenticityAssessment,
  type ImageMetadata,
} from "@/lib/image-forensics";

export const Route = createFileRoute("/_authenticated/report")({
  head: () => ({
    meta: [
      { title: "Report a civic issue — CivicPulse AI" },
      {
        name: "description",
        content:
          "Upload a photo, let AI classify the issue, pin the location and file a tracked civic report.",
      },
      { property: "og:title", content: "Report a civic issue — CivicPulse AI" },
      { property: "og:description", content: "AI-assisted civic issue reporting in four steps." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: ReportPage,
});

type Nearby = { id: string; display_id: string; title: string; distance: number };
type DuplicateReport = {
  id: string; display_id: string; title: string; description: string; address: string;
  status: string; support_count: number; created_at: string; image_url?: string;
  distance: number; reason: string; confidence: "strong" | "potential";
  exactMatch: boolean;
};

function IntegrityNotice({ integrity }: { integrity: ReportIntegrity }) {
  const tone =
    integrity.level === "HIGH"
      ? "border-destructive/50 bg-destructive/10"
      : integrity.level === "MEDIUM"
        ? "border-warning/50 bg-warning/10"
        : "border-success/40 bg-success/10";
  return (
    <section className={`rounded-xl border p-4 ${tone}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-semibold">Report integrity check: {integrity.level} risk</p>
        {integrity.requires_authority_review ? (
          <span className="text-xs font-bold text-destructive">FLAGGED FOR AUTHORITY REVIEW</span>
        ) : null}
      </div>
      <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-muted-foreground">
        {integrity.reasons.map((reason) => (
          <li key={reason}>{reason}</li>
        ))}
      </ul>
      <p className="mt-3 text-xs text-muted-foreground">{integrity.disclaimer}</p>
    </section>
  );
}

function AuthenticityNotice({ assessment }: { assessment: AuthenticityAssessment }) {
  return (
    <section className="rounded-xl border border-border bg-card p-4" aria-live="polite">
      <p className="font-semibold">Image authenticity: {assessment.assessment}</p>
      <p className="mt-1 text-sm text-muted-foreground">{assessment.explanation}</p>
      <p className="mt-2 text-xs text-muted-foreground">
        Issue relevance: {assessment.issueRelevance}.
      </p>
      <p className="mt-2 text-xs text-muted-foreground">
        Metadata {assessment.metadataAvailable ? "available" : "not available"}. Missing metadata
        alone is not a reason to suspect an image.
      </p>
      {assessment.duplicateMatches.map((match) => (
        <p key={match.complaintId} className="mt-1 text-xs text-muted-foreground">
          Similar evidence on complaint {match.complaintId} ({match.similarity}% perceptual-hash similarity).
        </p>
      ))}
    </section>
  );
}

function ReportPage() {
  const { user } = usePortal();
  const navigate = useNavigate();
  const analyze = useServerFn(analyzeIssueImage);
  const triage = useServerFn(assessEmergency);
  const readRecords = useServerFn(listCivicRecords);
  const createRecords = useServerFn(createCivicRecords);
  const updateRecords = useServerFn(updateCivicRecords);
  const rewardAction = useServerFn(civicRewardsAction);

  const [step, setStep] = useState(1);
  const [preview, setPreview] = useState<string | null>(null);
  const [blob, setBlob] = useState<Blob | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [aiAnalysisMode, setAiAnalysisMode] = useState(true);
  const [aiAnalysisError, setAiAnalysisError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [isDragging, setIsDragging] = useState(false);

  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [visualDetails, setVisualDetails] = useState("");
  const [category, setCategory] = useState<Category>("OTHER");
  const [severity, setSeverity] = useState<Severity>("MEDIUM");
  const [risk, setRisk] = useState("");
  const [confidence, setConfidence] = useState("");
  const [department, setDepartment] = useState("Road Maintenance");
  const [address, setAddress] = useState("");
  const [citizenMobile, setCitizenMobile] = useState("");
  const [coords, setCoords] = useState<{ lat: number; lng: number } | null>(null);
  const [nearby, setNearby] = useState<Nearby[]>([]);
  const [duplicateReports, setDuplicateReports] = useState<DuplicateReport[]>([]);
  const [potentialDuplicateConfirmed, setPotentialDuplicateConfirmed] = useState(false);
  const [isEmergency, setIsEmergency] = useState(false);
  const [dangerNow, setDangerNow] = useState(false);
  const [peopleAtRisk, setPeopleAtRisk] = useState(false);
  const [accessBlocked, setAccessBlocked] = useState(false);
  const [hazardType, setHazardType] = useState("");
  const [extraImages, setExtraImages] = useState<File[]>([]);
  const [voiceBlob, setVoiceBlob] = useState<Blob | null>(null);
  const [voiceUrl, setVoiceUrl] = useState<string | null>(null);
  const [recorder, setRecorder] = useState<MediaRecorder | null>(null);
  const [imageMetadata, setImageMetadata] = useState<ImageMetadata>({ available: false });
  const [authenticity, setAuthenticity] = useState<AuthenticityAssessment | null>(null);
  const [imageIntegrity, setImageIntegrity] = useState<ReportIntegrity | null>(null);
  const [duplicateSignal, setDuplicateSignal] = useState<{
    similarity: number;
    matchedComplaintId?: string;
  }>({ similarity: 0 });

  function textSimilarity(left: string, right: string) {
    const stopWords = new Set(["the", "and", "for", "near", "with", "from", "there", "this", "that", "issue", "problem"]);
    const terms = (value: string) => new Set(value.toLowerCase().match(/[a-z0-9]+/g)?.filter((word) => word.length > 2 && !stopWords.has(word)) ?? []);
    const a = terms(left);
    const b = terms(right);
    if (!a.size || !b.size) return 0;
    const overlap = [...a].filter((word) => b.has(word)).length;
    return overlap / new Set([...a, ...b]).size;
  }

  async function imageFingerprint(image: Blob) {
    if (!globalThis.crypto?.subtle) return "";
    const digest = await crypto.subtle.digest("SHA-256", await image.arrayBuffer());
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  }

  async function findDuplicateReports() {
    if (!coords) return [] as DuplicateReport[];
    const records = await readRecords({ data: { table: "complaints", include: ["complaint_images"] } });
    const candidates = records.filter((row) =>
      row.status !== "RESOLVED" && row.status !== "CLOSED" &&
      Number.isFinite(Number(row.latitude)) && Number.isFinite(Number(row.longitude)) &&
      distanceMeters(coords.lat, coords.lng, row.latitude, row.longitude) <= 150,
    );
    let imageMatch: { similarity: number; matchedComplaintId?: string } = { similarity: 0 };
    if (preview && candidates.length) {
      const imageCandidates = candidates.flatMap((row) => (row.complaint_images ?? [])
        .filter((image) => image.kind === "BEFORE")
        .map((image) => ({ complaintId: row.id, imageUrl: image.image_url })));
      imageMatch = await findSimilarImage(preview, imageCandidates);
    }
    return candidates.flatMap((row) => {
      const distance = distanceMeters(coords.lat, coords.lng, row.latitude, row.longitude);
      const similarity = textSimilarity(
        `${title} ${description} ${visualDetails}`,
        `${row.title} ${row.description}`,
      );
      const imageSimilarity = imageMatch.matchedComplaintId === row.id ? imageMatch.similarity : 0;
      const sameCategory = row.category === category;
      const normalize = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
      const exactMatch = Boolean(
        normalize(`${title} ${description} ${visualDetails}`) &&
        normalize(`${title} ${description} ${visualDetails}`) === normalize(`${row.title ?? ""} ${row.description ?? ""}`),
      );
      if (imageSimilarity < 80 && (similarity < 0.35 || (!sameCategory && distance > 50 && similarity < 0.9))) return [];
      const sameImage = imageSimilarity >= 90;
      const confidence = exactMatch || sameImage || (sameCategory && similarity >= 0.6) || similarity >= 0.75 && distance <= 50 || similarity >= 0.9 && distance <= 150
        ? "strong"
        : "potential";
      const beforeImage = row.complaint_images?.find((image) => image.kind === "BEFORE");
      return [{
        id: row.id, display_id: row.display_id, title: row.title,
        description: row.description ?? "", address: row.address ?? "",
        status: row.status, support_count: Number(row.support_count ?? 0),
        created_at: row.created_at, image_url: beforeImage?.image_url,
        distance,
        confidence,
        exactMatch,
        reason: imageSimilarity >= 80
          ? `Image similarity ${imageSimilarity}%${sameCategory ? "" : "; category differs"}`
          : `Description keyword similarity ${Math.round(similarity * 100)}%${sameCategory ? "" : "; category differs"}`,
      }];
    }).sort((a, b) => a.distance - b.distance);
  }

  useEffect(() => {
    if (step !== 3 || coords) return;
    navigator.geolocation?.getCurrentPosition(
      (pos) => setCoords({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
      () => setCoords({ lat: 19.076, lng: 72.8777 }),
      { timeout: 8000 },
    );
  }, [step, coords]);

  async function handleFile(file: File) {
    const problem = validateImage(file);
    if (problem) {
      toast.error(problem);
      return;
    }
    const metadata = await readImageMetadata(file);
    setImageMetadata(metadata);
    const compressed = await compressImage(file);
    const dataUrl = await blobToDataUrl(compressed);
    setBlob(compressed);
    setPreview(dataUrl);
    setAuthenticity(null);
    setImageIntegrity(null);
    setAiAnalysisError(null);
    setDuplicateReports([]);
    setPotentialDuplicateConfirmed(false);
    setDuplicateSignal({ similarity: 0 });
    setTitle("");
    setDescription("");
    setVisualDetails("");
    setCategory("OTHER");
    setSeverity("MEDIUM");
    setRisk("");
    setConfidence("");
    setDepartment("Road Maintenance");
    // Start local authenticity checks with the same uploaded image. This is
    // independent of the Gemini vision analysis below, which creates the form details.
    void (async () => {
      try {
        const existing = await readRecords({
          data: { table: "complaints", include: ["complaint_images"] },
        });
        const candidates = existing.flatMap((row) =>
          (row.complaint_images ?? [])
            .filter((image) => image.kind === "BEFORE")
            .map((image) => ({ complaintId: row.id, imageUrl: image.image_url })),
        );
        setAuthenticity(
          await assessImageAuthenticity({
            imageDataUrl: dataUrl,
            metadata,
            candidates,
          }),
        );
      } catch {
        setAuthenticity({
          assessment: "Inconclusive",
          method: "local metadata and perceptual hash checks",
          explanation: "Local authenticity checks were unavailable for this image.",
          metadataAvailable: metadata.available,
          duplicateMatches: [],
          issueRelevance: "not assessed",
        });
      }
    })();
    if (!aiAnalysisMode) {
      setStep(2);
      return;
    }
    setAnalyzing(true);
    try {
      const result = await analyze({ data: { imageDataUrl: dataUrl, metadata } });
      if (!result.is_civic_issue) {
        toast.warning(
          "AI could not find a civic issue in this photo. You can still edit and submit.",
        );
      }
      const cat = (CATEGORIES as readonly string[]).includes(result.category)
        ? (result.category as Category)
        : "OTHER";
      const sev = (SEVERITIES as readonly string[]).includes(result.severity)
        ? (result.severity as Severity)
        : "MEDIUM";
      setCategory(cat);
      setSeverity(sev);
      setTitle(result.issue_type || CATEGORY_LABELS[cat]);
      setDescription(result.description || "");
      setVisualDetails(result.visual_details || "");
      const aiUrgency = String(result.risk || "LOW").toUpperCase();
      setRisk(["LOW", "MEDIUM", "HIGH", "CRITICAL"].includes(aiUrgency) ? aiUrgency : "LOW");
      setConfidence(result.confidence || "");
      setDepartment(result.suggested_department || CATEGORY_DEPARTMENT[cat]);
      setImageIntegrity(result.integrity);
      setStep(2);
    } catch (error) {
      const message = error instanceof Error ? error.message : "AI analysis failed.";
      const missingKey = message.includes("GEMINI_API_KEY");
      const help = missingKey
        ? "AI analysis requires Gemini API configuration. Add GEMINI_API_KEY to the project-root .env file, then restart the app. No AI analysis was performed; you can enter the complaint details manually."
        : message;
      setAiAnalysisError(help);
      toast.error(help);
      setStep(2);
    } finally {
      setAnalyzing(false);
    }
  }

  function handleExtraFiles(files: FileList | null) {
    if (!files) return;
    const newFiles = Array.from(files);
    setExtraImages((prev) => [...prev, ...newFiles]);
  }

  function removeExtraImage(index: number) {
    setExtraImages((prev) => prev.filter((_, i) => i !== index));
  }

  function handleDrop(e: React.DragEvent) {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) void handleFile(file);
  }

  async function checkDuplicates() {
    if (!coords) return;
    setPotentialDuplicateConfirmed(false);
    const data = await readRecords({ data: { table: "complaints", include: ["complaint_images"] } });
    const list = data
      .filter((row) => row.category === category && row.status !== "RESOLVED" && row.status !== "CLOSED")
      .map((row) => ({
        id: row.id,
        display_id: row.display_id,
        title: row.title,
        distance: distanceMeters(coords.lat, coords.lng, row.latitude, row.longitude),
      }))
      .filter((row) => row.distance <= 150)
      .sort((a, b) => a.distance - b.distance);
    setNearby(list);
    try {
      const matches = await findDuplicateReports();
      setDuplicateReports(matches);
    } catch {
      setDuplicateReports([]);
      toast.warning("Duplicate matching was unavailable. Please review nearby reports carefully.");
    }
    if (preview) {
      try {
        const imageCandidates = data.flatMap((row) =>
          (row.complaint_images ?? [])
            .filter((image) => image.kind === "BEFORE")
            .map((image) => ({ complaintId: row.id, imageUrl: image.image_url })),
        );
        const duplicate = await findSimilarImage(
          preview,
          imageCandidates,
        );
        setDuplicateSignal(duplicate);
        const refreshed = await analyze({
          data: {
            imageDataUrl: preview,
            metadata: imageMetadata,
            duplicate,
            claim: {
              title: title.trim(),
              description: [description.trim(), visualDetails.trim()].filter(Boolean).join("\n\n"),
              category,
              latitude: coords.lat,
              longitude: coords.lng,
            },
          },
        });
        setImageIntegrity(refreshed.integrity);
        setAuthenticity((current) => {
          if (!current) return current;
          const unrelated = refreshed.integrity.vision_match === "MISMATCH";
          const relevant = refreshed.integrity.vision_match === "MATCH";
          const previouslySubmitted = current.assessment === "Previously Submitted";
          return {
            ...current,
            assessment: unrelated && !previouslySubmitted ? "Unrelated Evidence" : current.assessment,
            issueRelevance: unrelated
              ? "possible mismatch"
              : relevant
                ? "matches complaint"
                : "not assessed",
            explanation: unrelated
              ? `${current.explanation} The image analysis also found that the photo may not support the complaint details.`
              : relevant
                ? `${current.explanation} The image analysis found the visible issue consistent with the complaint details.`
                : current.explanation,
          };
        });
      } catch {
        toast.warning("Some report-integrity checks were unavailable. You can still submit.");
      }
    }
    setStep(4);
  }

  async function startVoiceRecording() {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const chunks: BlobPart[] = [];
      const next = new MediaRecorder(stream);
      next.ondataavailable = (event) => chunks.push(event.data);
      next.onstop = () => {
        const audio = new Blob(chunks, { type: "audio/webm" });
        setVoiceBlob(audio);
        setVoiceUrl(URL.createObjectURL(audio));
        stream.getTracks().forEach((track) => track.stop());
      };
      next.start();
      setRecorder(next);
    } catch {
      toast.error("Microphone access was not available. You can continue without a voice note.");
    }
  }

  function stopVoiceRecording() {
    recorder?.stop();
    setRecorder(null);
  }

  async function submit(confirmedDifferentIssue = false) {
    if (!coords || !blob) return;
    const normalizedMobile = normalizeMobileNumber(citizenMobile);
    if (!normalizedMobile) {
      toast.error("Enter a valid mobile number in international format for resolution verification.");
      return;
    }
    setSubmitting(true);
    const finalDescription = [
      description.trim(),
      visualDetails.trim() ? `Visible details: ${visualDetails.trim()}` : "",
    ]
      .filter(Boolean)
      .join("\n\n");
    try {
      const matches = await findDuplicateReports();
      const strongMatches = matches.filter((match) => match.confidence === "strong");
      const potentialMatches = matches.filter((match) => match.confidence === "potential");
      if (strongMatches.length) {
        setDuplicateReports(matches);
        await supportExisting(strongMatches[0]);
        return;
      }
      if (potentialMatches.length && !confirmedDifferentIssue && !potentialDuplicateConfirmed) {
        setDuplicateReports(matches);
        setStep(4);
        toast.error("Please confirm whether this potentially matching report is a different issue.");
        return;
      }
      const fingerprint = await imageFingerprint(blob);
      const priority = computePriority({
        severity,
        category,
        risk,
        address,
        description: finalDescription,
        supportCount: 0,
        createdAt: new Date().toISOString(),
      });

      const path = await uploadImage("complaint-images", user.id, blob);

      const fallbackRisk =
        dangerNow && (peopleAtRisk || accessBlocked || severity === "CRITICAL")
          ? "HIGH"
          : peopleAtRisk || accessBlocked
            ? "MEDIUM"
            : "LOW";
      let triaged: EmergencyAssessment | null = null;
      try {
        triaged = await triage({
          data: {
            imageDataUrl: preview ?? (await blobToDataUrl(blob)),
            title: title.trim(),
            description: finalDescription,
            category,
            severity,
            address: address.trim(),
            citizenFlags: {
              markedEmergency: isEmergency,
              dangerNow,
              peopleAtRisk,
              accessBlocked,
              hazardType,
            },
          },
        });
      } catch (triageError) {
        console.error("[AI] Emergency triage unavailable", triageError);
      }
      const finalRisk = triaged?.risk ?? fallbackRisk;
      const finalEmergency = triaged
        ? triaged.is_emergency || isEmergency
        : isEmergency && fallbackRisk !== "LOW";

      const complaint = await createRecords({
        data: {
          table: "complaints",
          values: {
          user_id: user.id,
          citizen_mobile: normalizedMobile,
          title: title.trim() || CATEGORY_LABELS[category],
          description: finalDescription,
          image_fingerprint: fingerprint,
          category,
          severity,
          address: address.trim(),
          latitude: coords.lat,
          longitude: coords.lng,
          suggested_department: department,
          priority_score: priority.score,
          priority_breakdown: priority.breakdown,
          status: "AI_VERIFIED",
          is_emergency: finalEmergency,
          emergency_assessment: {
            source: triaged ? "AI" : "RULES",
            risk: finalRisk,
            hazard: triaged?.hazard ?? hazardType,
            explanation:
              triaged?.explanation ??
              "Risk derived from the citizen's safety answers and the issue severity because AI triage was unavailable.",
            recommended_action: triaged?.recommended_action ?? "",
            confidence: triaged?.confidence_label ?? "LOW",
            citizen_flags: {
              markedEmergency: isEmergency,
              dangerNow,
              peopleAtRisk,
              accessBlocked,
              hazardType,
            },
            factors: {
              severity,
              hasPhoto: Boolean(blob),
              extraEvidence: extraImages.length,
            },
          },
          },
        },
      }) as { id: string; display_id: string };
      await createRecords({
        data: { table: "complaint_images", values: { complaint_id: complaint.id, image_url: path, kind: "BEFORE", uploaded_by: user.id } },
      });
      for (const image of extraImages) {
        const imagePath = await uploadImage(
          "complaint-images",
          user.id,
          await compressImage(image),
        );
        await createRecords({
          data: {
            table: "complaint_images",
            values: { complaint_id: complaint.id, image_url: imagePath, kind: "SUPPORTING", uploaded_by: user.id },
          },
        });
      }
      if (voiceBlob) {
        const voicePath = await uploadImage("voice-notes", user.id, voiceBlob);
        await updateRecords({
          data: { table: "complaints", filters: [{ column: "id", op: "eq", value: complaint.id }], values: { voice_note_url: voicePath } },
        });
      }

      await createRecords({
        data: { table: "ai_analyses", values: {
        complaint_id: complaint.id,
        kind: "ISSUE",
        issue_type: title,
        category,
        severity,
        risk: imageIntegrity?.level ?? risk,
        description: finalDescription,
        suggested_department: department,
        confidence: confidence || "MEDIUM",
        raw: {
          title,
          description: finalDescription,
          visual_details: visualDetails,
          risk,
          confidence,
          report_integrity: imageIntegrity,
          image_authenticity: authenticity,
          exif_metadata: imageMetadata,
          duplicate_signal: duplicateSignal,
        },
        } },
      });

      const rewardResult = await rewardAction({
        data: { action: "award", input: { user_id: user.id, action: "VALID_COMPLAINT", complaint_id: complaint.id } },
      }) as { awarded?: number };
      if (rewardResult.awarded)
        toast.success(`+${rewardResult.awarded} CivicPoints for your verified report.`);

      await createRecords({
        data: { table: "notifications", values: {
          user_id: user.id,
          complaint_id: complaint.id,
          event: "SUBMITTED",
          title: `Report ${complaint.display_id} filed`,
          body: `Your ${CATEGORY_LABELS[category]} report was routed to ${department}.`,
          is_read: false,
        } },
      });

      if (finalEmergency && !isEmergency) {
        toast.warning(
          `AI triage flagged this as an emergency (${finalRisk} risk). It has been escalated for priority attention.`,
        );
      }
      toast.success(`Report ${complaint.display_id} submitted.`);
      void navigate({ to: "/complaint/$id", params: { id: complaint.id } });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not submit the report.";
      const duplicateId = message.startsWith("DUPLICATE_COMPLAINT:")
        ? message.slice("DUPLICATE_COMPLAINT:".length)
        : "";
      if (duplicateId) {
        try {
          const rows = await readRecords({ data: {
            table: "complaints",
            filters: [{ column: "id", op: "eq", value: duplicateId }],
            include: ["complaint_images"],
            limit: 1,
          } });
          const row = rows[0];
          const image = row?.complaint_images?.find((item) => item.kind === "BEFORE");
          if (row) {
            await supportExisting({
              id: row.id,
              display_id: row.display_id,
              title: row.title,
              description: row.description ?? "",
              address: row.address ?? "",
              status: row.status,
              support_count: Number(row.support_count ?? 0),
              created_at: row.created_at,
              image_url: image?.image_url,
              distance: distanceMeters(coords.lat, coords.lng, row.latitude, row.longitude),
              reason: "Exact image or issue match",
              confidence: "strong",
              exactMatch: true,
            });
            return;
          }
        } catch {
          // If the original record cannot be loaded, keep the complaint blocked and report the issue.
        }
      }
      toast.error(message.startsWith("DUPLICATE_COMPLAINT:")
        ? "This complaint already exists. No new complaint was created."
        : message);
    } finally {
      setSubmitting(false);
    }
  }

  async function supportExisting(report: DuplicateReport) {
    try {
      const existing = await readRecords({ data: { table: "community_support", filters: [
        { column: "complaint_id", op: "eq", value: report.id },
        { column: "user_id", op: "eq", value: user.id },
      ] } });
      if (!existing.length) {
        await createRecords({ data: { table: "community_support", values: { complaint_id: report.id, user_id: user.id } } });
      }
      toast.success(existing.length ? "You already support this report." : "You have successfully supported this complaint!");
      void navigate({ to: "/complaint/$id", params: { id: report.id } });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not support this report.");
    }
  }

  const priorityPreview = computePriority({
    severity,
    category,
    risk,
    address,
    description: [description, visualDetails].filter(Boolean).join("\n\n"),
    supportCount: 0,
    createdAt: new Date().toISOString(),
  });

  return (
    <div className="page-shell max-w-4xl">
      <p className="page-kicker">New case</p>
      <h1 className="page-title">Report a civic issue</h1>
      <ol className="mt-7 grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
        {["Photo", "AI details", "Location", "Confirm"].map((label, index) => (
          <li
            key={label}
            className={
              step === index + 1
                ? "rounded-lg border border-primary bg-primary px-3 py-3 text-center font-bold text-primary-foreground shadow-sm"
                : "rounded-lg border border-border bg-card px-3 py-3 text-center font-bold text-muted-foreground"
            }
          >
            {index + 1}. {label}
          </li>
        ))}
      </ol>

      {step === 1 ? (
        <div className="mt-6 space-y-6">
          <section className="rounded-xl border border-primary/25 bg-primary/5 p-4">
            <label className="flex cursor-pointer items-center gap-2 font-semibold text-foreground">
              <input
                type="checkbox"
                checked={aiAnalysisMode}
                onChange={(event) => setAiAnalysisMode(event.target.checked)}
                className="accent-primary"
              />
              AI Analysis Mode
            </label>
            <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
              Just upload a photo! Our AI will analyze it and automatically fill in your complaint
              details, including the issue description, category, severity, urgency and responsible
              department. You can review and edit everything before submitting.
            </p>
            {!aiAnalysisMode ? (
              <p className="mt-2 text-xs text-muted-foreground">
                AI form analysis is off. You can enter the complaint details yourself.
              </p>
            ) : null}
          </section>
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={handleDrop}
            className={`group relative flex flex-col items-center justify-center rounded-2xl border-2 border-dashed p-8 transition-all duration-200 md:p-12 ${
              isDragging
                ? "border-primary bg-primary/10 scale-[0.99]"
                : "border-muted-foreground/25 bg-card hover:border-primary/50 hover:bg-muted/30"
            }`}
          >
            {analyzing ? (
              <div className="flex flex-col items-center justify-center space-y-3 py-6">
                <div className="relative">
                  <div className="h-12 w-12 rounded-full border-4 border-primary/20 animate-pulse" />
                  <Loader2 className="absolute inset-0 m-auto h-6 w-6 animate-spin text-primary" />
                </div>
                <p className="text-sm font-medium text-foreground">Analyzing image with AI...</p>
                <p className="text-xs text-muted-foreground">
                  Classifying issue and severity details
                </p>
              </div>
            ) : preview ? (
              <div className="relative w-full overflow-hidden rounded-xl border bg-background shadow-md">
                <img
                  src={preview}
                  alt="Main issue preview"
                  className="max-h-80 w-full object-cover"
                />
                <div className="absolute inset-0 flex items-center justify-center bg-black/40 opacity-0 transition-opacity group-hover:opacity-100">
                  <Label
                    htmlFor="primary-image-input"
                    className="cursor-pointer rounded-lg bg-background/90 px-4 py-2 text-xs font-semibold text-foreground shadow-sm backdrop-blur transition hover:bg-background"
                  >
                    Replace Photo
                  </Label>
                </div>
              </div>
            ) : (
              <div className="flex flex-col items-center text-center">
                <div className="mb-4 rounded-full bg-primary/10 p-4 text-primary transition-transform group-hover:scale-110">
                  <Upload className="h-7 w-7" />
                </div>
                <p className="text-base font-semibold text-foreground">
                  Drag and drop your primary photo here
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  Supports JPG, PNG or WEBP up to 8MB
                </p>
                <Label
                  htmlFor="primary-image-input"
                  className="mt-5 inline-flex cursor-pointer items-center justify-center rounded-md bg-primary px-4 py-2 text-xs font-medium text-primary-foreground shadow hover:bg-primary/90"
                >
                  Browse Files
                </Label>
              </div>
            )}
            <Input
              id="primary-image-input"
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void handleFile(file);
              }}
            />
          </div>

          <div className="rounded-xl border bg-card p-5 shadow-sm">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm font-semibold text-foreground">
                  Supporting Photos (Optional)
                </p>
                <p className="text-xs text-muted-foreground">Add extra angles or close-ups</p>
              </div>
              <Label
                htmlFor="extra-images-input"
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-input bg-background px-3 py-1.5 text-xs font-medium hover:bg-accent hover:text-accent-foreground"
              >
                <Plus className="h-3.5 w-3.5" /> Add Images
              </Label>
              <Input
                id="extra-images-input"
                type="file"
                accept="image/*"
                multiple
                className="hidden"
                onChange={(e) => handleExtraFiles(e.target.files)}
              />
            </div>

            {extraImages.length > 0 && (
              <div className="mt-4 grid grid-cols-3 gap-3 sm:grid-cols-4 md:grid-cols-6">
                {extraImages.map((file, index) => (
                  <div
                    key={index}
                    className="group relative aspect-square overflow-hidden rounded-lg border bg-muted"
                  >
                    <img
                      src={URL.createObjectURL(file)}
                      alt={`Supporting item ${index + 1}`}
                      className="h-full w-full object-cover transition-transform group-hover:scale-105"
                    />
                    <button
                      type="button"
                      onClick={() => removeExtraImage(index)}
                      className="absolute right-1 top-1 rounded-full bg-black/60 p-1 text-white opacity-0 transition-opacity hover:bg-destructive group-hover:opacity-100"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      ) : null}

      {step === 2 ? (
        <div className="mt-6 space-y-4">
          {preview ? (
            <img
              src={preview}
              alt="Uploaded issue"
              className="max-h-72 w-full rounded-xl border object-cover shadow-sm"
            />
          ) : null}
          <div className="space-y-2">
            <Label htmlFor="citizen-mobile">Mobile number for resolution verification</Label>
            <Input id="citizen-mobile" type="tel" inputMode="tel" autoComplete="tel" placeholder="9876543210 or +919876543210" value={citizenMobile} onChange={(event) => setCitizenMobile(event.target.value)} />
            <p className="text-xs text-muted-foreground">Enter a 10-digit Indian mobile number, or include +91 (for example, 9876543210 or +919876543210). An OTP will be sent here if the authority reports the issue resolved.</p>
          </div>
          {aiAnalysisError ? (
            <p role="alert" className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">
              {aiAnalysisError}
            </p>
          ) : null}
          {confidence ? <Chip tone="info">AI confidence: {confidence}</Chip> : null}
          <div className="space-y-2">
            <Label htmlFor="title">Title</Label>
            <Input id="title" value={title} onChange={(e) => setTitle(e.target.value)} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="desc">Description</Label>
            <Textarea
              id="desc"
              rows={4}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>
          <div className="grid gap-4 sm:grid-cols-3">
            <div className="space-y-2">
              <Label>Category</Label>
              <Select
                value={category}
                onValueChange={(value) => {
                  setCategory(value as Category);
                  setDepartment(CATEGORY_DEPARTMENT[value as Category]);
                }}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {CATEGORIES.map((c) => (
                    <SelectItem key={c} value={c}>
                      {CATEGORY_LABELS[c]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>Severity</Label>
              <Select value={severity} onValueChange={(value) => setSeverity(value as Severity)}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {SEVERITIES.map((s) => (
                    <SelectItem key={s} value={s}>
                      {s}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>Urgency</Label>
              <Select value={risk || "LOW"} onValueChange={setRisk}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {["LOW", "MEDIUM", "HIGH", "CRITICAL"].map((level) => (
                    <SelectItem key={level} value={level}>
                      {level}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="space-y-2">
            <Label htmlFor="visual-details">Visible details</Label>
            <Textarea
              id="visual-details"
              rows={3}
              value={visualDetails}
              onChange={(event) => setVisualDetails(event.target.value)}
              placeholder="Details visible in the photo that may help the response team"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="responsible-department">Responsible department</Label>
            <Input
              id="responsible-department"
              value={department}
              onChange={(event) => setDepartment(event.target.value)}
            />
          </div>
          {imageIntegrity ? <IntegrityNotice integrity={imageIntegrity} /> : null}
          {authenticity ? <AuthenticityNotice assessment={authenticity} /> : null}
          <p className="text-sm text-muted-foreground">Routing to: {department}</p>
          <section className="rounded-xl border bg-card p-5 shadow-[0_8px_22px_-24px_oklch(.29_.08_254_/_70%)]">
            <p className="font-semibold">Add a voice note (optional)</p>
            <p className="mt-1 text-sm text-muted-foreground">
              Explain anything the photo may not show. This will be attached to this complaint.
            </p>
            {voiceUrl ? (
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <audio controls src={voiceUrl} />
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setVoiceBlob(null);
                    setVoiceUrl(null);
                  }}
                >
                  <Trash2 />
                  Delete and re-record
                </Button>
              </div>
            ) : recorder ? (
              <Button className="mt-3" variant="destructive" onClick={stopVoiceRecording}>
                <Square />
                Stop recording
              </Button>
            ) : (
              <Button className="mt-3" variant="outline" onClick={() => void startVoiceRecording()}>
                <Mic />
                Record voice note
              </Button>
            )}
          </section>
          <section className="rounded-xl border-2 border-destructive/70 bg-destructive/10 p-5">
            <label className="flex items-center gap-2 text-lg font-black text-destructive">
              <input
                type="checkbox"
                checked={isEmergency}
                onChange={(e) => setIsEmergency(e.target.checked)}
              />
              Emergency / Urgent Issue
            </label>
            <p className="mt-1 text-sm text-muted-foreground">
              For immediate danger to life or safety, contact your local emergency services. AI also
              reviews your photo on submission and can escalate the report even if you leave this
              unticked.
            </p>
            {isEmergency ? (
              <div className="mt-3 grid gap-2 text-sm">
                <label>
                  <input
                    type="checkbox"
                    checked={dangerNow}
                    onChange={(e) => setDangerNow(e.target.checked)}
                  />{" "}
                  This creates immediate danger to people
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={peopleAtRisk}
                    onChange={(e) => setPeopleAtRisk(e.target.checked)}
                  />{" "}
                  Someone is currently at risk
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={accessBlocked}
                    onChange={(e) => setAccessBlocked(e.target.checked)}
                  />{" "}
                  Major road or public access is blocked
                </label>
                <Input
                  value={hazardType}
                  onChange={(e) => setHazardType(e.target.value)}
                  placeholder="Injury, fire, electrocution, flooding, collapse, or other risk"
                />
                <p className="font-bold text-destructive">
                  Emergency Risk:{" "}
                  {dangerNow && (peopleAtRisk || accessBlocked || severity === "CRITICAL")
                    ? "HIGH"
                    : peopleAtRisk || accessBlocked
                      ? "MEDIUM"
                      : "LOW"}
                </p>
              </div>
            ) : null}
          </section>
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => setStep(1)}>
              Back
            </Button>
            <Button onClick={() => setStep(3)} disabled={!title.trim()}>
              Continue
            </Button>
          </div>
        </div>
      ) : null}

      {step === 3 ? (
        <div className="mt-6 space-y-4">
          <p className="text-sm text-muted-foreground">
            Use your current location only if you are reporting from where the issue is happening.
            Otherwise move the marker or enter the issue address.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              onClick={() =>
                navigator.geolocation?.getCurrentPosition(
                  (pos) => setCoords({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
                  () => toast.error("Location permission was not available."),
                )
              }
            >
              USE MY CURRENT LOCATION
            </Button>
            <Button variant="outline" onClick={() => setCoords(null)}>
              SELECT ON MAP
            </Button>
          </div>
          <CivicMap
            center={[coords?.lat ?? 19.076, coords?.lng ?? 72.8777]}
            zoom={16}
            picked={coords}
            onPick={(lat, lng) => setCoords({ lat, lng })}
            className="h-[360px] w-full rounded-lg border"
          />
          <div className="space-y-2">
            <Label htmlFor="address">Landmark / address</Label>
            <Input
              id="address"
              value={address}
              placeholder="e.g. Near City School, MG Road"
              onChange={(e) => setAddress(e.target.value)}
            />
          </div>
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => setStep(2)}>
              Back
            </Button>
            <Button onClick={() => void checkDuplicates()} disabled={!coords || !address.trim()}>
              Check for duplicates
            </Button>
          </div>
        </div>
      ) : null}

      {step === 4 ? (
        <div className="mt-6 space-y-4">
          {duplicateReports.length > 0 ? (
            <section className="rounded-xl border-2 border-warning/60 bg-warning/10 p-4" role="alert">
              <p className="font-semibold">
                {duplicateReports.some((item) => item.confidence === "strong")
                  ? "A similar complaint already exists! You can support the existing complaint instead of submitting a duplicate."
                  : "A potentially matching report exists nearby. Review it and confirm whether it is the same issue."}
              </p>
              <div className="mt-3 space-y-3">
                {duplicateReports.map((item) => (
                  <article key={item.id} className="rounded-lg border bg-card p-4">
                    <div className="flex gap-3">
                      {item.image_url ? <StoredImage path={item.image_url} alt={item.title} className="h-20 w-20 shrink-0 rounded-md object-cover" /> : null}
                      <div className="min-w-0 flex-1">
                        <p className="font-semibold">{item.display_id} · {item.title}</p>
                        <p className="mt-1 line-clamp-3 text-sm text-muted-foreground">{item.description}</p>
                        <p className="mt-1 text-xs text-muted-foreground">{item.address} · {formatDistance(item.distance)} away · {item.status.replaceAll("_", " ")} · {item.support_count} supporters · {formatDate(item.created_at)}</p>
                        <p className="mt-1 text-xs font-medium text-warning-foreground">{item.confidence === "strong" ? "Strong match" : "Potential match"}: {item.reason}</p>
                      </div>
                    </div>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <Button size="sm" onClick={() => void supportExisting(item)}>Support Existing Report</Button>
                      <Button asChild size="sm" variant="outline"><Link to="/complaint/$id" params={{ id: item.id }}>View Complaint</Link></Button>
                    </div>
                  </article>
                ))}
              </div>
              <p className="mt-3 text-sm font-medium">
                {duplicateReports.some((item) => item.confidence === "strong")
                  ? "Submission is blocked because this appears to be the same active issue."
                  : "If this is a different incident, confirm below to continue with a new complaint."}
              </p>
            </section>
          ) : null}
          {nearby.length > 0 ? (
            <div className="rounded-lg border border-warning/40 bg-warning/10 p-4">
              <p className="font-medium">Other open reports nearby</p>
              <ul className="mt-2 space-y-1 text-sm">
                {nearby.map((item) => (
                  <li key={item.id}>
                    {item.display_id} · {item.title} · {formatDistance(item.distance)} away
                  </li>
                ))}
              </ul>
              <p className="mt-2 text-xs text-muted-foreground">These reports are nearby in the same category. Only closely matching descriptions or a highly similar image block a duplicate submission.</p>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">No similar open reports within 150m.</p>
          )}

          <div className="rounded-xl border bg-card p-5 shadow-[0_8px_22px_-24px_oklch(.29_.08_254_/_70%)]">
            <p className="font-medium">Priority preview: {priorityPreview.score}/100</p>
            <ul className="mt-2 space-y-1 text-sm text-muted-foreground">
              {priorityPreview.breakdown.map((factor) => (
                <li key={factor.label}>
                  +{factor.points} · {factor.label}
                </li>
              ))}
            </ul>
          </div>
          {imageIntegrity ? <IntegrityNotice integrity={imageIntegrity} /> : null}
          {authenticity ? <AuthenticityNotice assessment={authenticity} /> : null}

          <div className="flex gap-2">
            <Button variant="outline" onClick={() => setStep(3)}>
              Back
            </Button>
            {duplicateReports.length > 0 ? <Button variant="outline" onClick={() => setStep(2)}>Cancel</Button> : null}
            {duplicateReports.length > 0 && duplicateReports.every((item) => item.confidence === "potential") ? (
              <Button variant="secondary" disabled={submitting} onClick={() => {
                setPotentialDuplicateConfirmed(true);
                void submit(true);
              }}>
                This is a different issue — continue
              </Button>
            ) : null}
            <Button onClick={() => void submit()} disabled={submitting || (duplicateReports.some((item) => item.confidence === "potential") && !duplicateReports.some((item) => item.confidence === "strong") && !potentialDuplicateConfirmed)}>
              {submitting ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
              {duplicateReports.some((item) => item.confidence === "strong") ? "Support Existing Report" : "Submit report"}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}








