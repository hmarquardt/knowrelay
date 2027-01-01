/**
 * Browser Gemini Live coaching driver (Phase 3C/3D).
 *
 * Uses @google/genai InteractionWebRTCTransport with an interaction-scoped ephemeral
 * auth_token minted by the authenticated server broker (/api/live/sessions).
 *
 * Security invariants:
 * - Long-lived GEMINI_API_KEY is never present in browser code.
 * - Owner token and ephemeral auth_token live strictly in memory (never localStorage/URL/logs).
 * - Camera and microphone are requested ONLY following explicit learner action.
 * - AI observations are validated deterministically via coachingEngine.ts; learner retains
 *   exclusive authority to confirm step completion.
 */

import { GoogleGenAI, InteractionWebRTCTransport } from "@google/genai";
import type {
  AppPackageView,
  CoachingObserverAdapter,
  LiveObservation,
  LiveObservationCategory,
  LiveSessionGrant,
  ValidatedObservationResult,
} from "../types/contract";
import {
  buildBoundedStepContext,
  buildCoachSystemInstruction,
  validateLiveObservation,
} from "./coachingEngine";

export type LiveSessionStatus =
  | "idle"
  | "requesting_media"
  | "creating_session"
  | "connecting"
  | "active"
  | "stopping"
  | "error"
  | "ended";

export interface LiveAdapterCallbacks {
  onStatus: (status: LiveSessionStatus, message?: string) => void;
  onTranscript: (entry: { speaker: "coach" | "learner" | "system"; text: string; final: boolean }) => void;
  onObservation: (result: ValidatedObservationResult) => void;
  onRequestEvidenceClip?: (evidenceId: string) => void;
  getCurrentActionId: () => string;
  getCompletedActionIds: () => string[];
}

export interface LiveStartOptions {
  packageView: AppPackageView;
  ownerToken?: string;
  model: "gemini-live-1" | "gemini-live-duplex-1";
  enableCamera: boolean;
  enableMicrophone: boolean;
  cameraDeviceId?: string;
  videoPreviewEl: HTMLVideoElement;
  audioOutputEl: HTMLAudioElement;
  maxDurationSeconds?: number;
}

const VALID_CATEGORIES = new Set<LiveObservationCategory>([
  "consistent_with_expected_state",
  "possible_mismatch",
  "insufficient_visibility",
  "unable_to_determine",
  "learner_question",
  "recovery_suggested",
]);

function coerceObservation(
  args: Record<string, unknown>,
  sessionId: string,
  actionId: string,
): LiveObservation {
  const rawCat = String(args.category || "unable_to_determine");
  const category: LiveObservationCategory = VALID_CATEGORIES.has(rawCat as LiveObservationCategory)
    ? (rawCat as LiveObservationCategory)
    : "unable_to_determine";
  const strList = (v: unknown): string[] =>
    Array.isArray(v) ? v.map((x) => String(x)).filter(Boolean).slice(0, 12) : [];

  return {
    schema_version: "1.0.0",
    session_id: sessionId,
    current_action_id: actionId,
    observed_at_utc: new Date().toISOString(),
    category,
    observation_summary: String(args.observation_summary || "No summary provided.").slice(0, 1200),
    expected_conditions_checked: strList(args.expected_conditions_checked),
    likely_mismatches: strList(args.likely_mismatches),
    evidence_ids: strList(args.evidence_ids),
    uncertainty_note: args.uncertainty_note ? String(args.uncertainty_note).slice(0, 800) : null,
    recommended_feedback: String(args.recommended_feedback || "Check the reference clip.").slice(
      0,
      1200,
    ),
    requested_camera_view: args.requested_camera_view
      ? String(args.requested_camera_view).slice(0, 400)
      : null,
    proposed_next_action_id: args.proposed_next_action_id
      ? String(args.proposed_next_action_id)
      : null,
    proposed_recovery_action_id: args.proposed_recovery_action_id
      ? String(args.proposed_recovery_action_id)
      : null,
    source: "live_model",
  };
}

export const COACH_TOOL_DECLARATIONS = [
  {
    type: "function",
    name: "report_observation",
    description:
      "Report a structured visual observation of the learner workspace using canonical action and evidence IDs.",
    parameters: {
      type: "object",
      properties: {
        category: {
          type: "string",
          enum: [...VALID_CATEGORIES],
        },
        observation_summary: { type: "string" },
        expected_conditions_checked: { type: "array", items: { type: "string" } },
        likely_mismatches: { type: "array", items: { type: "string" } },
        evidence_ids: { type: "array", items: { type: "string" } },
        uncertainty_note: { type: "string" },
        recommended_feedback: { type: "string" },
        requested_camera_view: { type: "string" },
        proposed_next_action_id: { type: "string" },
        proposed_recovery_action_id: { type: "string" },
      },
      required: ["category", "observation_summary", "recommended_feedback"],
    },
  },
  {
    type: "function",
    name: "get_step_context",
    description: "Fetch approved context for the active canonical step.",
    parameters: { type: "object", properties: {} },
  },
  {
    type: "function",
    name: "get_recovery_guidance",
    description: "Fetch documented recovery targets for the active step.",
    parameters: { type: "object", properties: {} },
  },
  {
    type: "function",
    name: "get_source_evidence",
    description: "Highlight a source-video evidence interval for the learner.",
    parameters: {
      type: "object",
      properties: { evidence_id: { type: "string" } },
      required: ["evidence_id"],
    },
  },
];

export class GeminiLiveAdapter implements CoachingObserverAdapter {
  readonly mode = "gemini_live" as const;
  readonly available = true;

  private callbacks: LiveAdapterCallbacks;
  private mediaStream: MediaStream | null = null;
  private transport: InteractionWebRTCTransport | null = null;
  private session: {
    send: (ev: Record<string, unknown>) => Promise<void>;
    receive: () => AsyncGenerator<Record<string, unknown>>;
    cancel: () => Promise<void>;
    detach: () => void;
  } | null = null;
  private grant: LiveSessionGrant | null = null;
  private ownerTokenInMemory: string | null = null;
  private activePackageView: AppPackageView | null = null;
  private previewEl: HTMLVideoElement | null = null;
  private videoPaused = false;
  private audioMuted = false;
  private stopping = false;
  private durationTimer: number | null = null;
  private transcriptBuffer = "";

  constructor(callbacks: LiveAdapterCallbacks) {
    this.callbacks = callbacks;
  }

  get isActive(): boolean {
    return this.session !== null && !this.stopping;
  }

  async start(opts: LiveStartOptions): Promise<void> {
    if (this.session) {
      await this.stopSession();
    }
    this.stopping = false;
    this.ownerTokenInMemory = opts.ownerToken?.trim() || null;
    this.activePackageView = opts.packageView;
    this.previewEl = opts.videoPreviewEl;
    this.videoPaused = false;
    this.audioMuted = false;

    const currentActionId = this.callbacks.getCurrentActionId();
    const ctx = buildBoundedStepContext(
      opts.packageView,
      currentActionId,
      this.callbacks.getCompletedActionIds(),
    );

    if (opts.enableCamera || opts.enableMicrophone) {
      this.callbacks.onStatus("requesting_media", "Waiting for camera/microphone permission…");
      try {
        const videoConstraint: boolean | MediaTrackConstraints = opts.enableCamera
          ? {
              width: { ideal: 640 },
              height: { ideal: 480 },
              frameRate: { ideal: 1, max: 5 },
              ...(opts.cameraDeviceId ? { deviceId: { exact: opts.cameraDeviceId } } : {}),
            }
          : false;
        const audioConstraint: boolean | MediaTrackConstraints = opts.enableMicrophone
          ? { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
          : false;
        this.mediaStream = await navigator.mediaDevices.getUserMedia({
          video: videoConstraint,
          audio: audioConstraint,
        });
        if (opts.enableCamera) {
          opts.videoPreviewEl.srcObject = this.mediaStream;
          await opts.videoPreviewEl.play().catch(() => {});
        }
      } catch (err) {
        this.cleanupTracks();
        const name = err instanceof Error ? err.name : "PermissionError";
        this.callbacks.onStatus(
          "error",
          name === "NotAllowedError"
            ? "Camera or microphone permission was denied. Continuing in deterministic practice mode."
            : `Unable to access camera/microphone (${name}). Continuing in deterministic practice mode.`,
        );
        return;
      }
    }

    this.callbacks.onStatus("creating_session", "Requesting authenticated ephemeral session…");
    let grant: LiveSessionGrant;
    try {
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        "X-KnowRelay-CSRF": "1",
      };
      if (this.ownerTokenInMemory) {
        headers.Authorization = `Bearer ${this.ownerTokenInMemory}`;
      }
      const res = await fetch("/api/live/sessions", {
        method: "POST",
        credentials: "same-origin",
        headers,
        body: JSON.stringify({
          package_id: opts.packageView.package_id,
          action_id: currentActionId,
          model: opts.model,
          max_duration_seconds: opts.maxDurationSeconds ?? 180,
          system_instruction: buildCoachSystemInstruction(ctx),
          tools: COACH_TOOL_DECLARATIONS,
        }),
      });
      if (!res.ok) {
        const errBody = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
        this.cleanupTracks();
        const reason = errBody.message || errBody.error || `HTTP ${res.status}`;
        this.callbacks.onStatus(
          "error",
          `Live coaching unavailable: ${reason} Continuing in deterministic practice mode.`,
        );
        return;
      }
      grant = (await res.json()) as LiveSessionGrant;
    } catch {
      this.cleanupTracks();
      this.callbacks.onStatus(
        "error",
        "Network error reaching the local Live session broker. Continuing in deterministic practice mode.",
      );
      return;
    }

    this.grant = grant;
    this.callbacks.onStatus("connecting", `Connecting WebRTC session to ${grant.model}…`);

    try {
      const ai = new GoogleGenAI({
        apiKey: grant.auth_token,
        apiVersion: "v1beta",
      });
      this.transport = new InteractionWebRTCTransport({
        mediaStream: this.mediaStream,
        audioElement: opts.audioOutputEl,
      });
      const conn = await ai.interactions.connect(
        grant.interaction_id,
        { transport: this.transport, api_version: "v1beta" },
        { timeout: 25_000 },
      );
      this.session = conn as unknown as typeof this.session;
      this.callbacks.onStatus(
        "active",
        `Live session active (${grant.model}, max ${grant.max_duration_seconds}s).`,
      );

      this.durationTimer = window.setTimeout(() => {
        this.callbacks.onTranscript({
          speaker: "system",
          text: "Maximum session duration reached. Closing Live session cleanly.",
          final: true,
        });
        void this.stopSession();
      }, grant.max_duration_seconds * 1000);

      void this.consumeEvents();
    } catch (err) {
      await this.stopSession();
      this.callbacks.onStatus(
        "error",
        `Could not connect WebRTC session (${err instanceof Error ? err.message : "unknown error"}). Continuing in deterministic practice mode.`,
      );
    }
  }

  private async consumeEvents(): Promise<void> {
    if (!this.session) return;
    try {
      for await (const ev of this.session.receive()) {
        if (this.stopping) break;
        const etype = String(ev.event_type || ev.type || "");
        if (etype === "output.transcript.delta" && typeof ev.text === "string") {
          this.transcriptBuffer += ev.text;
          this.callbacks.onTranscript({
            speaker: "coach",
            text: this.transcriptBuffer,
            final: false,
          });
        } else if (etype === "output.transcript.stop") {
          if (this.transcriptBuffer.trim()) {
            this.callbacks.onTranscript({
              speaker: "coach",
              text: this.transcriptBuffer.trim(),
              final: true,
            });
          }
          this.transcriptBuffer = "";
        } else if (etype === "function_call") {
          await this.handleFunctionCall(ev);
        } else if (etype === "interaction.cancelled" || etype === "interaction.completed") {
          this.callbacks.onTranscript({
            speaker: "system",
            text: "Live session ended.",
            final: true,
          });
          break;
        } else if (etype === "error") {
          const errObj = ev.error as { message?: string } | undefined;
          this.callbacks.onTranscript({
            speaker: "system",
            text: `Live error: ${errObj?.message || "Unknown upstream error"}`,
            final: true,
          });
        }
      }
    } catch {
      if (!this.stopping) {
        this.callbacks.onStatus(
          "error",
          "Live connection interrupted. Returned to deterministic practice mode.",
        );
      }
    } finally {
      if (!this.stopping) {
        await this.stopSession();
      }
    }
  }

  private async handleFunctionCall(ev: Record<string, unknown>): Promise<void> {
    if (!this.session || !this.activePackageView || !this.grant) return;
    const callId = String(ev.call_id || ev.id || "");
    const name = String(ev.name || "");
    const args =
      ev.arguments && typeof ev.arguments === "object"
        ? (ev.arguments as Record<string, unknown>)
        : ev.args && typeof ev.args === "object"
          ? (ev.args as Record<string, unknown>)
          : {};
    const curAction = this.callbacks.getCurrentActionId();
    const completed = this.callbacks.getCompletedActionIds();

    let result: Record<string, unknown> = { ok: false, error: "unknown_tool" };
    if (name === "report_observation") {
      const obs = coerceObservation(args, this.grant.session_id, curAction);
      const validated = validateLiveObservation(obs, this.activePackageView, curAction, completed);
      this.callbacks.onObservation(validated);
      result = {
        accepted: validated.accepted,
        valid_evidence_ids: validated.valid_evidence_ids,
        rejected_evidence_ids: validated.rejected_evidence_ids,
        valid_proposed_next_action_id: validated.valid_proposed_next_action_id,
        valid_proposed_recovery_action_id: validated.valid_proposed_recovery_action_id,
        rejection_reasons: validated.rejection_reasons,
        requires_learner_confirmation: true,
      };
    } else if (name === "get_step_context") {
      result = buildBoundedStepContext(
        this.activePackageView,
        curAction,
        completed,
      ) as unknown as Record<string, unknown>;
    } else if (name === "get_recovery_guidance") {
      const ctx = buildBoundedStepContext(this.activePackageView, curAction, completed);
      result = { recovery_targets: ctx.recovery_targets, open_uncertainties: ctx.open_uncertainties };
    } else if (name === "get_source_evidence") {
      const evId = String(args.evidence_id || "");
      const exists = this.activePackageView.evidence_explorer.some((e) => e.evidence_id === evId);
      if (exists) {
        this.callbacks.onRequestEvidenceClip?.(evId);
        result = { ok: true, highlighted_evidence_id: evId };
      } else {
        result = { ok: false, error: "unknown_evidence_id" };
      }
    }

    if (callId) {
      await this.session
        .send({
          event_type: "function_result",
          call_id: callId,
          name,
          result,
        })
        .catch(() => {});
    }
  }

  captureSnapshotJpeg(): string | null {
    const v = this.previewEl;
    if (!v || !this.mediaStream || this.videoPaused || v.videoWidth === 0 || v.videoHeight === 0) {
      return null;
    }
    const maxW = 640;
    const scale = Math.min(1, maxW / v.videoWidth);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(v.videoWidth * scale));
    canvas.height = Math.max(1, Math.round(v.videoHeight * scale));
    const ctx2d = canvas.getContext("2d");
    if (!ctx2d) return null;
    ctx2d.drawImage(v, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL("image/jpeg", 0.72);
    const comma = dataUrl.indexOf(",");
    const b64 = comma >= 0 ? dataUrl.slice(comma + 1) : null;
    if (!b64) return null;
    // Enforce safe SCTP DataChannel message ceiling (< 48 KiB raw / ~64 KiB base64).
    if (b64.length > 62_000) {
      const compactUrl = canvas.toDataURL("image/jpeg", 0.48);
      const idx = compactUrl.indexOf(",");
      return idx >= 0 ? compactUrl.slice(idx + 1) : null;
    }
    return b64;
  }

  async sendLearnerTurn(text: string, includeSnapshot = true): Promise<boolean> {
    if (!this.session || this.stopping) return false;
    const b64 = includeSnapshot ? this.captureSnapshotJpeg() : null;
    if (b64) {
      // Verified in Phase 3B/3F spike: gemini-live-1 sees frames sent via input.video.append
      // (max 1 FPS, raw JPEG < 48 KiB for SCTP DataChannel) prior to discrete text input.
      await this.session.send({
        event_type: "input.video.append",
        mime_type: "image/jpeg",
        stream_id: "camera",
        data: b64,
      });
      await new Promise((r) => window.setTimeout(r, 1100));
    }
    this.callbacks.onTranscript({ speaker: "learner", text, final: true });
    await this.session.send({
      event_type: "input",
      mode: "immediate",
      content: [{ type: "text", text }],
    });
    return true;
  }

  toggleVideoPaused(): boolean {
    this.videoPaused = !this.videoPaused;
    if (this.transport) {
      this.transport.setVideoEnabled(!this.videoPaused);
    } else if (this.mediaStream) {
      for (const t of this.mediaStream.getVideoTracks()) t.enabled = !this.videoPaused;
    }
    return this.videoPaused;
  }

  toggleAudioMuted(): boolean {
    this.audioMuted = !this.audioMuted;
    if (this.transport) {
      this.transport.setAudioEnabled(!this.audioMuted);
    } else if (this.mediaStream) {
      for (const t of this.mediaStream.getAudioTracks()) t.enabled = !this.audioMuted;
    }
    return this.audioMuted;
  }

  private cleanupTracks(): void {
    if (this.mediaStream) {
      for (const track of this.mediaStream.getTracks()) {
        track.stop();
      }
      this.mediaStream = null;
    }
    if (this.previewEl) {
      this.previewEl.srcObject = null;
    }
  }

  async stopSession(): Promise<void> {
    if (this.stopping) return;
    this.stopping = true;
    this.callbacks.onStatus("stopping", "Ending Live session and releasing camera/mic…");
    if (this.durationTimer !== null) {
      window.clearTimeout(this.durationTimer);
      this.durationTimer = null;
    }

    const activeSess = this.session;
    this.session = null;
    if (activeSess) {
      await activeSess.cancel().catch(() => {});
      try {
        activeSess.detach();
      } catch {
        // Ignore already-closed transport
      }
    }
    this.transport = null;
    this.cleanupTracks();

    const activeGrant = this.grant;
    const ownerTok = this.ownerTokenInMemory;
    this.grant = null;
    this.ownerTokenInMemory = null;

    if (activeGrant) {
      const termHeaders: Record<string, string> = {
        "X-KnowRelay-CSRF": "1",
      };
      if (ownerTok) {
        termHeaders.Authorization = `Bearer ${ownerTok}`;
      }
      await fetch(`/api/live/sessions/${encodeURIComponent(activeGrant.session_id)}/terminate`, {
        method: "POST",
        credentials: "same-origin",
        headers: termHeaders,
      }).catch(() => {});
    }

    this.callbacks.onStatus("ended", "Live session stopped. Camera and microphone released.");
  }
}
