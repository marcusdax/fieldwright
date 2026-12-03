package com.odasi.fieldwright.data.bridge

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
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
import okhttp3.Response
import java.io.IOException
import java.util.concurrent.TimeUnit

/**
 * HTTP client for the Atlas Bridge API (`/v1/bridge/...` endpoints).
 *
 * Handles device pairing, batch sync, media upload, verification, and passport retrieval.
 * Uses device JWT auth (separate from user JWT) on all endpoints except pairing.
 */
class BridgeClient(
    private val baseUrl: String,
    private val client: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(30, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .writeTimeout(60, TimeUnit.SECONDS)
        .build(),
    private val json: Json = Json { ignoreUnknownKeys = true },
) {
    private var deviceToken: String? = null

    fun setDeviceToken(token: String) {
        deviceToken = token
    }

    val isAuthenticated: Boolean get() = deviceToken != null

    // ── Device Pairing ───────────────────────────────────────────────────

    suspend fun pairDevice(
        pairingCode: String,
        publicKey: String,
        appVersion: String,
        platform: String = "ANDROID",
        deviceModel: String? = null,
        osVersion: String? = null,
    ): PairResult = withContext(Dispatchers.IO) {
        val body = buildJsonObject {
            put("pairingCode", JsonPrimitive(pairingCode))
            put("publicKey", JsonPrimitive(publicKey))
            put("appVersion", JsonPrimitive(appVersion))
            put("platform", JsonPrimitive(platform))
            deviceModel?.let { put("deviceModel", JsonPrimitive(it)) }
            osVersion?.let { put("osVersion", JsonPrimitive(it)) }
        }.toString()

        val request = Request.Builder()
            .url("${bridgeUrl()}/auth/device")
            .post(body.toRequestBody(JSON_TYPE))
            .build()

        val response = try {
            client.newCall(request).execute()
        } catch (e: IOException) {
            return@withContext PairResult.NetworkError(e.message ?: "Connection failed")
        }

        response.use { resp ->
            val text = resp.body?.string().orEmpty()
            if (resp.code == 201) {
                val data = json.parseToJsonElement(text).jsonObject["data"]!!.jsonObject
                val token = data["deviceToken"]!!.jsonPrimitive.content
                deviceToken = token
                PairResult.Success(
                    deviceId = data["deviceId"]!!.jsonPrimitive.content,
                    deviceToken = token,
                    userId = data["userId"]!!.jsonPrimitive.content,
                    companyId = data["companyId"]!!.jsonPrimitive.content,
                )
            } else {
                PairResult.Rejected(resp.code, errorFrom(text))
            }
        }
    }

    // ── Batch Sync ───────────────────────────────────────────────────────

    suspend fun syncBatch(events: List<SyncEvent>): BatchResult = withContext(Dispatchers.IO) {
        val body = buildJsonObject {
            put("events", buildJsonArray {
                events.forEach { event ->
                    add(buildJsonObject {
                        put("eventType", JsonPrimitive(event.eventType))
                        put("eventKey", JsonPrimitive(event.eventKey))
                        put("timestamp", JsonPrimitive(event.timestamp))
                        put("payload", buildJsonObject {
                            event.payload.forEach { (k, v) -> put(k, JsonPrimitive(v)) }
                        })
                    })
                }
            })
        }.toString()

        val request = authedRequest("${bridgeUrl()}/sync/batch")
            .post(body.toRequestBody(JSON_TYPE))
            .build()

        val response = try {
            client.newCall(request).execute()
        } catch (e: IOException) {
            return@withContext BatchResult.NetworkError(e.message ?: "Connection failed")
        }

        response.use { resp ->
            val text = resp.body?.string().orEmpty()
            if (!resp.isSuccessful) {
                return@use if (isRetryable(resp.code)) BatchResult.Retryable(errorFrom(text))
                else BatchResult.Rejected(resp.code, errorFrom(text))
            }
            val data = json.parseToJsonElement(text).jsonObject["data"]!!.jsonObject
            val results = data["results"]!!.jsonArray.map { el ->
                val r = el.jsonObject
                EventResult(
                    eventKey = r["eventKey"]!!.jsonPrimitive.content,
                    status = r["status"]!!.jsonPrimitive.content,
                    reason = r["reason"]?.jsonPrimitive?.contentOrNull,
                    entityId = r["entityId"]?.jsonPrimitive?.contentOrNull,
                )
            }
            val summary = data["summary"]!!.jsonObject
            BatchResult.Success(
                results = results,
                applied = summary["applied"]!!.jsonPrimitive.content.toInt(),
                total = summary["total"]!!.jsonPrimitive.content.toInt(),
            )
        }
    }

    // ── Media Upload ─────────────────────────────────────────────────────

    suspend fun uploadMedia(
        packetId: String,
        buffer: ByteArray,
        mimeType: String = "image/jpeg",
        capturedAt: String? = null,
        lat: Double? = null,
        lng: Double? = null,
        width: Int? = null,
        height: Int? = null,
    ): MediaResult = withContext(Dispatchers.IO) {
        val requestBuilder = authedRequest("${bridgeUrl()}/media/upload")
            .header("X-Packet-Id", packetId)
            .header("X-Media-Type", mimeType)
        capturedAt?.let { requestBuilder.header("X-Captured-At", it) }
        lat?.let { requestBuilder.header("X-Lat", it.toString()) }
        lng?.let { requestBuilder.header("X-Lng", it.toString()) }
        width?.let { requestBuilder.header("X-Width", it.toString()) }
        height?.let { requestBuilder.header("X-Height", it.toString()) }

        val request = requestBuilder
            .post(buffer.toRequestBody("application/octet-stream".toMediaType()))
            .build()

        val response = try {
            client.newCall(request).execute()
        } catch (e: IOException) {
            return@withContext MediaResult.NetworkError(e.message ?: "Connection failed")
        }

        response.use { resp ->
            val text = resp.body?.string().orEmpty()
            if (!resp.isSuccessful) {
                return@use if (isRetryable(resp.code)) MediaResult.Retryable(errorFrom(text))
                else MediaResult.Rejected(resp.code, errorFrom(text))
            }
            val data = json.parseToJsonElement(text).jsonObject["data"]!!.jsonObject
            MediaResult.Success(
                id = data["id"]!!.jsonPrimitive.content,
                sha256 = data["sha256"]!!.jsonPrimitive.content,
                url = data["url"]!!.jsonPrimitive.content,
                duplicate = data["duplicate"]!!.jsonPrimitive.content.toBoolean(),
            )
        }
    }

    // ── Verification ─────────────────────────────────────────────────────

    suspend fun verify(
        jobId: String,
        mediaHashes: List<String> = emptyList(),
    ): VerifyResult = withContext(Dispatchers.IO) {
        val body = buildJsonObject {
            if (mediaHashes.isNotEmpty()) {
                put("mediaHashes", buildJsonArray {
                    mediaHashes.forEach { add(JsonPrimitive(it)) }
                })
            }
        }.toString()

        val request = authedRequest("${bridgeUrl()}/verify/$jobId")
            .post(body.toRequestBody(JSON_TYPE))
            .build()

        val response = try {
            client.newCall(request).execute()
        } catch (e: IOException) {
            return@withContext VerifyResult.NetworkError(e.message ?: "Connection failed")
        }

        response.use { resp ->
            val text = resp.body?.string().orEmpty()
            if (!resp.isSuccessful) {
                return@use if (isRetryable(resp.code)) VerifyResult.Retryable(errorFrom(text))
                else VerifyResult.Rejected(resp.code, errorFrom(text))
            }
            val data = json.parseToJsonElement(text).jsonObject["data"]!!.jsonObject
            VerifyResult.Success(
                passed = data["passed"]!!.jsonPrimitive.content.toBoolean(),
                tier = data["tier"]?.jsonPrimitive?.contentOrNull?.toIntOrNull(),
                sealState = data["sealState"]?.jsonPrimitive?.contentOrNull,
                merkleRoot = data["merkleRoot"]?.jsonPrimitive?.contentOrNull,
                stepCount = data["steps"]?.jsonArray?.size ?: 0,
            )
        }
    }

    // ── Passport ─────────────────────────────────────────────────────────

    suspend fun passport(jobId: String): PassportResult = withContext(Dispatchers.IO) {
        val request = authedRequest("${bridgeUrl()}/passport/$jobId")
            .get()
            .build()

        val response = try {
            client.newCall(request).execute()
        } catch (e: IOException) {
            return@withContext PassportResult.NetworkError(e.message ?: "Connection failed")
        }

        response.use { resp ->
            val text = resp.body?.string().orEmpty()
            if (!resp.isSuccessful) {
                return@use if (isRetryable(resp.code)) PassportResult.Retryable(errorFrom(text))
                else PassportResult.Rejected(resp.code, errorFrom(text))
            }
            val data = json.parseToJsonElement(text).jsonObject["data"]!!.jsonObject
            PassportResult.Success(raw = data)
        }
    }

    // ── Internal ─────────────────────────────────────────────────────────

    private fun bridgeUrl(): String = "${baseUrl.trimEnd('/')}/v1/bridge"

    private fun authedRequest(url: String): Request.Builder {
        val token = deviceToken
            ?: throw IllegalStateException("No device token — call pairDevice first")
        return Request.Builder()
            .url(url)
            .header("Authorization", "Bearer $token")
            .header("Content-Type", "application/json")
    }

    private fun errorFrom(text: String): String = try {
        json.parseToJsonElement(text).jsonObject["error"]?.jsonPrimitive?.contentOrNull
            ?: "Unknown error"
    } catch (_: Exception) {
        text.take(200)
    }

    private fun isRetryable(code: Int): Boolean = code == 408 || code == 429 || code >= 500

    companion object {
        private val JSON_TYPE = "application/json; charset=utf-8".toMediaType()
    }
}
