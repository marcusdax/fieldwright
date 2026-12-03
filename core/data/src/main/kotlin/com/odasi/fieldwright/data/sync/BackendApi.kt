package com.odasi.fieldwright.data.sync

import com.odasi.fieldwright.data.db.OutboxKind
import com.odasi.fieldwright.model.ChainRule
import java.io.IOException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

/**
 * The transport seam between the outbox and the Fieldwright backend.
 *
 * The repositories never see HTTP: they enqueue an event with an idempotency key, and a
 * [BackendApi] implementation decides what the server said. Sprint 1 ships [FakeBackend]
 * (in-process, deterministic) so the demo has no network dependency; the real adapter is
 * [HttpBackendApi], which speaks the `POST /v1/sync/batch` contract in
 * `docs/api/fieldwright.openapi.yaml` (verified against `backend/mock-server.mjs`).
 */
data class SyncEnvelope(
    /** Stable across every retry of the same logical mutation (server dedupes on it). */
    val idempotencyKey: String,
    val kind: OutboxKind,
    val method: String,
    val path: String,
    val payload: Map<String, String>,
    val createdAtEpochMs: Long,
    /** Demo events are never uploaded to the live log; the backend must reject/ignore them. */
    val demo: Boolean,
)

sealed interface BackendResponse {

    /** The mutation was applied. [serverRef] is the server-side id, when one is returned. */
    data class Accepted(val serverRef: String? = null) : BackendResponse

    /** A transient failure (5xx, timeout, no network). Retry with the same idempotency key. */
    data class Retryable(val reason: String) : BackendResponse

    /** A permanent failure (4xx validation). Retrying cannot fix it; dead-letter it. */
    data class Rejected(val reason: String) : BackendResponse
}

interface BackendApi {
    /**
     * Submits one event. Implementations **must** be idempotent per [SyncEnvelope.idempotencyKey]:
     * submitting the same envelope twice returns the first response and applies the mutation once.
     */
    suspend fun submit(envelope: SyncEnvelope): BackendResponse
}

/**
 * Real OkHttp adapter for the Fieldwright sync backend.
 *
 * Each envelope is flushed as a single-event `POST $baseUrl/v1/sync/batch` request
 * (`SyncBatchRequest` in `docs/api/fieldwright.openapi.yaml`), with the outbox idempotency
 * key sent both as the event's `idempotencyKey` and as the `Idempotency-Key` header so the
 * server dedupes retries of the same logical mutation.
 *
 * Response mapping (matching the mock server in `backend/mock-server.mjs`):
 * - 2xx with event status APPLIED or DUPLICATE → [BackendResponse.Accepted]
 * - 2xx with event status RETRY → [BackendResponse.Retryable]
 * - 2xx with event status REJECTED or CONFLICT → [BackendResponse.Rejected]
 * - HTTP 408 / 429 / 5xx and transport failures → [BackendResponse.Retryable]
 * - other HTTP 4xx → [BackendResponse.Rejected]
 */
class HttpBackendApi(
    private val baseUrl: String,
    private val authTokenProvider: () -> String? = { null },
    private val deviceIdProvider: () -> String = { "fieldwright-android" },
    private val client: OkHttpClient = OkHttpClient(),
    private val clock: () -> Long = { System.currentTimeMillis() },
) : BackendApi {

    /** The batch sync endpoint this adapter posts to. */
    val endpoint: String get() = "${baseUrl.trimEnd('/')}/v1/sync/batch"

    /** Bearer header for the configured backend token, when one is available. */
    fun authorizationHeader(): String? = authTokenProvider()?.let { "Bearer $it" }

    override suspend fun submit(envelope: SyncEnvelope): BackendResponse {
        val eventType = eventTypeFor(envelope)
            ?: return BackendResponse.Rejected(
                "No sync event type in docs/api/fieldwright.openapi.yaml maps to " +
                    "${envelope.kind} (${envelope.method} ${envelope.path}); dead-lettering instead of sending garbage.",
            )

        val requestBody = buildJsonObject {
            put("deviceId", JsonPrimitive(deviceIdProvider()))
            put("sentAt", JsonPrimitive(ChainRule.isoAt(clock())))
            put(
                "events",
                buildJsonArray {
                    add(
                        buildJsonObject {
                            put("eventId", JsonPrimitive("evt-${envelope.idempotencyKey}"))
                            put("idempotencyKey", JsonPrimitive(envelope.idempotencyKey))
                            put("type", JsonPrimitive(eventType))
                            put("occurredAt", JsonPrimitive(ChainRule.isoAt(envelope.createdAtEpochMs)))
                            put(
                                "payload",
                                buildJsonObject {
                                    envelope.payload.toSortedMap().forEach { (key, value) ->
                                        put(key, JsonPrimitive(value))
                                    }
                                },
                            )
                        },
                    )
                },
            )
        }.toString()

        val request = Request.Builder()
            .url(endpoint)
            .header("Idempotency-Key", envelope.idempotencyKey)
            .apply { authorizationHeader()?.let { header("Authorization", it) } }
            .post(requestBody.toRequestBody(JSON_MEDIA_TYPE))
            .build()

        val response = try {
            withContext(Dispatchers.IO) { client.newCall(request).execute() }
        } catch (failure: IOException) {
            return BackendResponse.Retryable(
                "Transport failure posting to $endpoint: ${failure.message ?: failure.javaClass.simpleName}",
            )
        }

        response.use { resp ->
            val responseText = resp.body?.string().orEmpty()
            return when {
                resp.isSuccessful -> mapBatchResult(responseText)
                resp.code == 408 || resp.code == 429 || resp.code >= 500 ->
                    BackendResponse.Retryable("HTTP ${resp.code} from $endpoint — retry with the same idempotency key")
                else ->
                    BackendResponse.Rejected("HTTP ${resp.code} from $endpoint: ${responseText.take(200)}")
            }
        }
    }

    /** Maps the per-event result of a 2xx `SyncBatchResponse` onto the outbox vocabulary. */
    private fun mapBatchResult(responseText: String): BackendResponse {
        val result = try {
            Json.parseToJsonElement(responseText).jsonObject["results"]
                ?.jsonArray?.firstOrNull()?.jsonObject
        } catch (failure: Exception) {
            null
        } ?: return BackendResponse.Retryable("Sync response from $endpoint carried no per-event result")

        val status = result["status"]?.jsonPrimitive?.contentOrNull
        val errorMessage = (result["error"] as? JsonObject)?.get("message")?.jsonPrimitive?.contentOrNull
        return when (status) {
            "APPLIED", "DUPLICATE" ->
                BackendResponse.Accepted(serverRef = result["eventId"]?.jsonPrimitive?.contentOrNull)
            "RETRY" ->
                BackendResponse.Retryable(errorMessage ?: "Server asked for a retry with the same idempotency key")
            else ->
                BackendResponse.Rejected(errorMessage ?: "Server rejected the event (status ${status ?: "missing"})")
        }
    }

    private companion object {
        val JSON_MEDIA_TYPE = "application/json; charset=utf-8".toMediaType()

        /**
         * Maps an outbox event onto a `SyncEventType` from the OpenAPI contract. Returns null
         * when the contract has no honest mapping — the event is then rejected locally rather
         * than sent under a wrong type.
         */
        fun eventTypeFor(envelope: SyncEnvelope): String? = when (envelope.kind) {
            OutboxKind.PACKET_SEALED -> "packet.submit"
            OutboxKind.PACKET_CORRECTION -> "correction.append"
            OutboxKind.PAYOUT -> "payout.request"
            OutboxKind.AVAILABILITY -> "availability.upsert"
            OutboxKind.OFFER ->
                if (envelope.path.endsWith("/decline")) "offer.decline" else "offer.accept"
            OutboxKind.JOB_STATUS -> when (envelope.payload["status"]) {
                "EN_ROUTE" -> "job.en_route"
                "ON_SITE" -> "arrival.confirm"
                "IN_PROGRESS" -> "capture.start"
                else -> null
            }
            OutboxKind.LEDGER, OutboxKind.ANCHOR -> null
        }
    }
}
