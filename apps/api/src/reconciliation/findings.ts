import {
  graceSeconds,
  type IntegrationEvidence,
  type Intent,
} from "./integration.js";
import type { InventoryEvidence } from "./inventory.js";

export type Finding = {
  category: string;
  severity: "info" | "warning" | "critical";
  state: "mismatched" | "pending";
  scope: "inventory" | "integration";
  detectedAt: Date;
  recordIds: Record<string, string>;
  evidence: Record<string, string | number | boolean | null>;
  explanation: string;
  action: string;
};

export function inventoryFindings(row: InventoryEvidence, now: Date) {
  const findings: Finding[] = [];
  const { warehouseId, skuId, onHand, reserved, available, ledger, allocated } =
    row;
  const maxQuantity = 2_147_483_647;
  function add(
    category: string,
    explanation: string,
    action: string,
    recordIds: Record<string, string> = {},
  ) {
    findings.push({
      category,
      severity: "critical",
      state: "mismatched",
      scope: "inventory",
      detectedAt: now,
      recordIds: { warehouseId, skuId, ...recordIds },
      evidence: { onHand, reserved, available, ledger, allocated },
      explanation,
      action,
    });
  }

  if (onHand === null || reserved === null || available === null) {
    add(
      "BALANCE_MISSING",
      "Inventory history exists without a warehouse/SKU balance.",
      "Compare the ledger and order history with the warehouse/SKU. Preserve existing records and escalate for an audited correction.",
    );
  } else {
    if (BigInt(onHand) !== BigInt(ledger)) {
      add(
        "ON_HAND_LEDGER_MISMATCH",
        "On-hand stock differs from signed physical movements.",
        "Review receipt, fulfillment and adjustment movements for this warehouse/SKU and reconcile them with their source records.",
      );
    }
    if (BigInt(reserved) !== BigInt(allocated)) {
      add(
        "RESERVATION_BALANCE_MISMATCH",
        "Reserved stock differs from allocations on reserved sales orders.",
        "Compare the reservation records and lifecycle history for this warehouse/SKU.",
      );
    }
    if (
      BigInt(available) !== BigInt(onHand) - BigInt(reserved) ||
      reserved > onHand ||
      onHand < 0 ||
      reserved < 0 ||
      onHand > maxQuantity ||
      reserved > maxQuantity
    ) {
      add(
        "QUANTITY_INVARIANT_VIOLATION",
        "The stored quantities violate inventory bounds or the available-stock equation.",
        "Escalate the warehouse/SKU for a database integrity review before any corrective operation.",
      );
    }
  }
  if (row.invalidMovementId) {
    add(
      "MOVEMENT_REFERENCE_MISMATCH",
      "A physical movement disagrees with its tenant-qualified business reference or quantity.",
      "Inspect the immutable movement and matching business record for this warehouse/SKU.",
      { movementId: row.invalidMovementId },
    );
  }
  if (row.missingReceiptLineId) {
    add(
      "RECEIPT_MOVEMENT_MISSING",
      "A receipt line has no matching physical stock movement.",
      "Review the purchase and receipt history and escalate for an audited correction.",
      { receiptLineId: row.missingReceiptLineId },
    );
  }
  if (row.invalidReservationId) {
    add(
      "RESERVATION_REFERENCE_MISMATCH",
      "A reservation or its fulfillment movement disagrees with the corresponding order state or line.",
      "Compare the order lifecycle and movement history against the identified reservation.",
      { reservationId: row.invalidReservationId },
    );
  }
  if (row.missingReservationLineId) {
    add(
      "RESERVATION_MISSING",
      "A reserved or fulfilled sales line has no matching allocation record.",
      "Compare the sales order lifecycle and stock movements with the original order line.",
      { salesOrderLineId: row.missingReservationLineId },
    );
  }
  if (row.missingAdjustmentId) {
    add(
      "ADJUSTMENT_MOVEMENT_MISSING",
      "An adjustment has no matching physical stock movement.",
      "Review the adjustment and audit records for this warehouse/SKU before authorizing any correction.",
      { adjustmentId: row.missingAdjustmentId },
    );
  }
  return findings;
}

const rejectionCodes = new Set([
  "INVALID_PAYLOAD",
  "CONNECTOR_INACTIVE",
  "SKU_NOT_MAPPED",
  "DUPLICATE_SKU_MAPPING",
  "INACTIVE_REFERENCE",
  "EXTERNAL_ORDER_CONFLICT",
]);

export function integrationFindings(row: IntegrationEvidence, now: Date) {
  const findings: Finding[] = [];
  const { process, ack } = row;
  const pending = row.status === "PENDING";
  const staleBefore = now.getTime() - graceSeconds * 1_000;
  function add(
    category: string,
    explanation: string,
    action: string,
    intent?: Intent,
    state: Finding["state"] = "mismatched",
    severity: Finding["severity"] = "critical",
  ) {
    const recordIds: Record<string, string> = {
      eventId: row.id,
      connectorId: row.connectorId,
    };
    if (row.salesOrderId) recordIds.salesOrderId = row.salesOrderId;
    if (row.mappedEventId) recordIds.mappedEventId = row.mappedEventId;
    if (intent) {
      recordIds.outboxId = intent.id;
      if (intent.attemptId) recordIds.attemptId = intent.attemptId;
    }
    findings.push({
      category,
      severity,
      state,
      scope: "integration",
      detectedAt: now,
      recordIds,
      evidence: {
        receiptStatus: row.status,
        mappedReceiptStatus: row.mappedStatus,
        ...(intent && {
          generation: intent.generation,
          attemptCount: intent.attempts,
          lastAttemptStatus: intent.attemptStatus,
          availableAt: intent.availableAt,
          leaseUntil: intent.leaseUntil,
          completedAt: intent.completedAt,
          failedAt: intent.failedAt,
          deliveryUncertain: intent.deliveryUncertain,
        }),
      },
      explanation,
      action,
    });
  }

  if (!row.connectorExists) {
    add(
      "CONNECTOR_REFERENCE_MISMATCH",
      "The receipt has no matching tenant-qualified connector.",
      "Escalate the receipt and connector identities for an integrity review.",
    );
  }
  if (!process) {
    add(
      "PROCESS_INTENT_MISSING",
      "An accepted receipt has no matching durable PROCESS intent.",
      "Review the receipt transaction and outbox history before authorizing recovery.",
    );
  }
  if (
    pending
      ? !!row.processedAt || !!process?.completedAt
      : !row.processedAt || !process?.completedAt
  ) {
    add(
      "PROCESS_RESULT_MISMATCH",
      "The inbound state and PROCESS outcome disagree.",
      "Compare the processing attempts with the stored receipt status and business result.",
      process ?? undefined,
    );
  }
  if (!pending && !ack) {
    add(
      "ACK_INTENT_MISSING",
      "A completed business result has no matching durable ACK intent.",
      "Review the receipt transaction and compare the partner acknowledgement history before authorizing recovery.",
    );
  } else if (pending && ack) {
    add(
      "ACK_INTENT_PREMATURE",
      "An acknowledgement intent exists before business processing finished.",
      "Inspect the inbound business result and the acknowledgement intent together.",
      ack,
    );
  }
  if (row.status === "RESERVED" || row.status === "INSUFFICIENT_STOCK") {
    const expectedCode =
      row.status === "RESERVED" ? null : "INSUFFICIENT_STOCK";
    if (
      !row.mappedOrderExists ||
      row.mappedStatus !== row.status ||
      row.outcomeCode !== expectedCode
    ) {
      add(
        "ORDER_MAPPING_MISMATCH",
        "The business outcome disagrees with its tenant-qualified order mapping.",
        "Compare the original receipt, external-order mapping and internal sales history.",
        process ?? undefined,
      );
    }
  } else if (row.status === "REJECTED") {
    const externalConflict = row.outcomeCode === "EXTERNAL_ORDER_CONFLICT";
    if (
      !rejectionCodes.has(row.outcomeCode ?? "") ||
      !row.mappedEventId ||
      (!externalConflict &&
        (row.mappedOrderExists || row.mappedStatus !== "REJECTED"))
    ) {
      add(
        "BUSINESS_REJECTION_MISMATCH",
        "The rejected receipt lacks a consistent recorded business outcome.",
        "Inspect the redacted business outcome and original external-order mapping.",
        process ?? undefined,
      );
    }
  }

  for (const intent of [process, ack]) {
    if (!intent) continue;
    const expectedSuccess = intent.attemptStatus === "SUCCEEDED";
    const hasCurrentAttempt = intent.attempts > intent.cycleStartAttempt;
    if (intent === ack && intent.completedAt && !expectedSuccess) {
      add(
        "ACK_CONFIRMATION_MISMATCH",
        "A completed acknowledgement lacks a matching successful attempt for the stable outbox identity and current generation.",
        "Compare this acknowledgement identity with partner evidence before authorizing any recovery.",
        intent,
      );
    } else if (
      hasCurrentAttempt !== !!intent.attemptId ||
      !!intent.completedAt !== expectedSuccess ||
      !!intent.failedAt !== (intent.attemptStatus === "FAILED") ||
      (!!intent.failedAt && !!intent.completedAt)
    ) {
      add(
        "OUTBOX_ATTEMPT_MISMATCH",
        "Durable outbox state disagrees with the attempt for its current generation.",
        "Inspect the attempt history for this outbox intent and escalate any inconsistent state.",
        intent,
      );
    }

    if (intent.failedAt) {
      if (intent.deliveryUncertain) {
        add(
          "ACK_OUTCOME_UNKNOWN",
          "Delivery ended without confirming the partner's outcome.",
          "Use the stable acknowledgement identity to request partner confirmation. Authorize replay only when the partner can safely deduplicate or confirm the outcome.",
          intent,
          "pending",
          "warning",
        );
      } else {
        add(
          "OUTBOX_TERMINAL_FAILURE",
          "The intent ended in a recorded terminal failure.",
          "Review the attempt history and resolve its cause before using an eligible recovery action.",
          intent,
          "pending",
          "warning",
        );
      }
    } else if (!intent.completedAt) {
      const leaseUntil = intent.leaseUntil ? Date.parse(intent.leaseUntil) : 0;
      if (leaseUntil && leaseUntil <= staleBefore) {
        add(
          "OUTBOX_LEASE_EXPIRED",
          "The work lease expired and remains unreclaimed beyond the grace period.",
          "Check worker and Redis readiness and inspect the latest attempt before intervening.",
          intent,
          "pending",
          "warning",
        );
      } else if (
        Math.max(leaseUntil, Date.parse(intent.availableAt)) <= staleBefore
      ) {
        add(
          "OUTBOX_WORK_STRANDED",
          "Eligible durable work has remained unclaimed beyond the grace period.",
          "Check worker and Redis readiness and review the durable outbox state.",
          intent,
          "pending",
          "warning",
        );
      }
    }
  }
  if (!findings.length && (pending || !ack?.completedAt)) {
    add(
      "IN_FLIGHT",
      "Processing or acknowledgement remains in progress within the expected state transitions.",
      "Recheck later if this receipt remains pending.",
      (pending ? process : ack) ?? undefined,
      "pending",
      "info",
    );
  }
  return findings;
}
