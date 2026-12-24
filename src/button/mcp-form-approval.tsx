import { useEffect, useMemo, useRef } from "react";
import {
  useApprovalAwaiting,
  useExtensionSlots,
  useStatus,
  type ParakeetSession,
} from "@fungi.computer/parakeet/headless";
import { mcpFormApprovalContract } from "@fungi.computer/truffle";
import * as Schema from "effect/Schema";
import type { McpApprovalSource } from "./mcp-approval-source.js";
import { useToast } from "./toast.js";

const decodeProjection = Schema.decodeUnknownSync(
  mcpFormApprovalContract.projection.schema,
);
const decodeAnswerResult = Schema.decodeUnknownSync(
  mcpFormApprovalContract.commands.answer.output,
);
const noSubscription = () => () => undefined;

export type FormApprovalAwaiting = Omit<
  Parameters<typeof useApprovalAwaiting>[0],
  "source"
>;
type Pending = ReturnType<typeof decodeProjection>["pending"][number];

/** Every form a Local host waits on, each on its own approval card. */
export function McpFormApprovals({
  session,
  awaiting,
}: Readonly<{ session: ParakeetSession; awaiting: FormApprovalAwaiting }>) {
  const slots = useExtensionSlots();
  const { observation } = useStatus();
  const toast = useToast();
  const slot = slots[mcpFormApprovalContract.id];
  const projection = useMemo(() => {
    if (slot?.status !== "running") return { pending: [], invalid: false };
    try {
      return { pending: decodeProjection(slot.value).pending, invalid: false };
    } catch {
      return { pending: [], invalid: true };
    }
  }, [slot]);
  const available = observation.status === "live";
  useEffect(() => {
    if (available && projection.invalid)
      toast.show({
        variant: "error",
        message: "Invalid MCP form approval projection.",
      });
  }, [available, projection.invalid, toast]);
  return projection.pending.map((pending) => (
    <McpFormApproval
      key={pending.id}
      session={session}
      pending={pending}
      available={available}
      awaiting={awaiting}
    />
  ));
}

/**
 * Adapt one canonical view of the watched Session into an approval source;
 * Local owns attachment and apply.
 */
function McpFormApproval({
  session,
  pending,
  available,
  awaiting,
}: Readonly<{
  session: ParakeetSession;
  pending: Pending;
  available: boolean;
  awaiting: FormApprovalAwaiting;
}>) {
  const { record, fingerprint, canAnswer, canSetAutoApprove } =
    pending.approval;
  const presentationKey = JSON.stringify([
    pending.id,
    record.recordId,
    record.revision,
    fingerprint,
    canAnswer,
    canSetAutoApprove,
  ]);
  const latest = useRef({ session, pending, available, presentationKey });
  latest.current = { session, pending, available, presentationKey };
  const source = useMemo<McpApprovalSource | undefined>(() => {
    const selected = latest.current.pending;
    if (!available) return undefined;
    const view = selected.approval;
    // Keep the presentation stable when another queued record is appended.
    // Revision/rights/session replacement fences the old source immediately.
    const snapshot = () => {
      const current = latest.current;
      return current.available &&
        current.session === session &&
        current.presentationKey === presentationKey
        ? view
        : undefined;
    };
    const result: McpApprovalSource = {
      snapshot,
      subscribe: noSubscription,
      answer: async (input) => {
        if (
          !snapshot()?.canAnswer ||
          input.recordId !== view.record.recordId ||
          input.expectedRevision !== view.record.revision
        )
          return { kind: "refused", reason: "not-pending" };
        const request = {
          id: selected.id,
          decision: input.decision,
          expectedRevision: input.expectedRevision,
          fingerprint: input.fingerprint ?? null,
        };
        const result = decodeAnswerResult(
          await session
            .extension(mcpFormApprovalContract.id)
            .call(
              "answer",
              input.denialNote === undefined
                ? request
                : { ...request, denialNote: input.denialNote },
            ),
        );
        if (result.kind === "submitted")
          throw new Error("The host has not confirmed the approval decision.");
        return result;
      },
    };
    return selected.review === undefined
      ? result
      : { ...result, review: selected.review };
  }, [session, available, presentationKey]);
  useApprovalAwaiting({ ...awaiting, source });
  return null;
}
