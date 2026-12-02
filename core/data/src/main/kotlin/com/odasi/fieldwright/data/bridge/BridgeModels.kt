package com.odasi.fieldwright.data.bridge

import kotlinx.serialization.json.JsonObject

/** Marker interface for all bridge API result types. */
sealed interface BridgeResult

/** Event to submit in a sync batch. */
data class SyncEvent(
    val eventType: String,
    val eventKey: String,
    val timestamp: String,
    val payload: Map<String, String>,
)

/** Per-event result from a batch sync. */
data class EventResult(
    val eventKey: String,
    val status: String,
    val reason: String? = null,
    val entityId: String? = null,
) {
    val applied: Boolean get() = status == "APPLIED"
    val duplicate: Boolean get() = status == "DUPLICATE"
    val retryable: Boolean get() = status == "RETRY"
}

// ── Pair ──────────────────────────────────────────────────────────────

sealed interface PairResult : BridgeResult {
    data class Success(
        val deviceId: String,
        val deviceToken: String,
        val userId: String,
        val companyId: String,
    ) : PairResult

    data class Rejected(val code: Int, val reason: String) : PairResult
    data class NetworkError(val reason: String) : PairResult
}

// ── Batch ─────────────────────────────────────────────────────────────

sealed interface BatchResult : BridgeResult {
    data class Success(
        val results: List<EventResult>,
        val applied: Int,
        val total: Int,
    ) : BatchResult

    data class Rejected(val code: Int, val reason: String) : BatchResult
    data class Retryable(val reason: String) : BatchResult
    data class NetworkError(val reason: String) : BatchResult
}

// ── Media ─────────────────────────────────────────────────────────────

sealed interface MediaResult : BridgeResult {
    data class Success(
        val id: String,
        val sha256: String,
        val url: String,
        val duplicate: Boolean,
    ) : MediaResult

    data class Rejected(val code: Int, val reason: String) : MediaResult
    data class Retryable(val reason: String) : MediaResult
    data class NetworkError(val reason: String) : MediaResult
}

// ── Verify ────────────────────────────────────────────────────────────

sealed interface VerifyResult : BridgeResult {
    data class Success(
        val passed: Boolean,
        val tier: Int?,
        val sealState: String?,
        val merkleRoot: String?,
        val stepCount: Int,
    ) : VerifyResult

    data class Rejected(val code: Int, val reason: String) : VerifyResult
    data class Retryable(val reason: String) : VerifyResult
    data class NetworkError(val reason: String) : VerifyResult
}

// ── Passport ──────────────────────────────────────────────────────────

sealed interface PassportResult : BridgeResult {
    data class Success(val raw: JsonObject) : PassportResult
    data class Rejected(val code: Int, val reason: String) : PassportResult
    data class Retryable(val reason: String) : PassportResult
    data class NetworkError(val reason: String) : PassportResult
}
