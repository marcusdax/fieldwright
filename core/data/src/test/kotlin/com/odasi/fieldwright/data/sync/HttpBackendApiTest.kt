package com.odasi.fieldwright.data.sync

import com.odasi.fieldwright.data.db.OutboxKind
import com.odasi.fieldwright.model.ChainRule
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertTrue
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer

/**
 * Contract tests for [HttpBackendApi] against `POST /v1/sync/batch`
 * (docs/api/fieldwright.openapi.yaml, mirrored by backend/mock-server.mjs).
 */
class HttpBackendApiTest {

    private lateinit var server: MockWebServer
    private lateinit var api: HttpBackendApi

    private fun envelope(
        key: String,
        kind: OutboxKind = OutboxKind.PACKET_SEALED,
        path: String = "/packets",
        payload: Map<String, String> = mapOf("packetId" to "FW-0994"),
    ): SyncEnvelope = SyncEnvelope(
        idempotencyKey = key,
        kind = kind,
        method = "POST",
        path = path,
        payload = payload,
        createdAtEpochMs = 1_743_000_000_000L,
        demo = false,
    )

    @BeforeTest
    fun setUp() {
        server = MockWebServer()
        server.start()
        api = HttpBackendApi(
            baseUrl = server.url("/").toString(),
            authTokenProvider = { "test-token" },
            deviceIdProvider = { "device-test" },
            client = OkHttpClient(),
            clock = { 1_743_000_000_000L },
        )
    }

    @AfterTest
    fun tearDown() {
        server.shutdown()
    }

    @Test
    fun `submits a SyncBatchRequest to the v1 sync batch endpoint`() = runTest {
        server.enqueue(
            MockResponse().setResponseCode(200).setBody(
                """{"results":[{"idempotencyKey":"pkt-1","eventId":"evt-pkt-1","status":"APPLIED"}],""" +
                    """"serverTime":"2026-01-15T12:00:00.000Z","nextRetryAfterMs":null}""",
            ),
        )

        val response = api.submit(envelope("pkt-1"))

        assertEquals(BackendResponse.Accepted(serverRef = "evt-pkt-1"), response)
        val recorded = server.takeRequest()
        assertEquals("POST", recorded.method)
        assertEquals("/v1/sync/batch", recorded.path)
        assertEquals("pkt-1", recorded.getHeader("Idempotency-Key"))
        assertEquals("Bearer test-token", recorded.getHeader("Authorization"))
        val body = Json.parseToJsonElement(recorded.body.readUtf8()).jsonObject
        assertEquals("device-test", body["deviceId"]!!.jsonPrimitive.content)
        assertEquals(ChainRule.isoAt(1_743_000_000_000L), body["sentAt"]!!.jsonPrimitive.content)
        val event = body["events"]!!.jsonArray.single().jsonObject
        assertEquals("evt-pkt-1", event["eventId"]!!.jsonPrimitive.content)
        assertEquals("pkt-1", event["idempotencyKey"]!!.jsonPrimitive.content)
        assertEquals("packet.submit", event["type"]!!.jsonPrimitive.content)
        assertEquals(ChainRule.isoAt(1_743_000_000_000L), event["occurredAt"]!!.jsonPrimitive.content)
        assertEquals("FW-0994", event["payload"]!!.jsonObject["packetId"]!!.jsonPrimitive.content)
    }

    @Test
    fun `a DUPLICATE result is treated as accepted (idempotent retry)`() = runTest {
        server.enqueue(
            MockResponse().setResponseCode(200).setBody(
                """{"results":[{"idempotencyKey":"pkt-2","eventId":"evt-pkt-2","status":"DUPLICATE"}],""" +
                    """"serverTime":"2026-01-15T12:00:00.000Z","nextRetryAfterMs":null}""",
            ),
        )
        assertIs<BackendResponse.Accepted>(api.submit(envelope("pkt-2")))
    }

    @Test
    fun `a RETRY event status maps to Retryable`() = runTest {
        server.enqueue(
            MockResponse().setResponseCode(200).setBody(
                """{"results":[{"idempotencyKey":"pkt-3","eventId":"evt-pkt-3","status":"RETRY",""" +
                    """"error":{"code":"INTERNAL","message":"try again","retryable":true}}],""" +
                    """"serverTime":"2026-01-15T12:00:00.000Z","nextRetryAfterMs":null}""",
            ),
        )
        val response = assertIs<BackendResponse.Retryable>(api.submit(envelope("pkt-3")))
        assertEquals("try again", response.reason)
    }

    @Test
    fun `a REJECTED event status maps to Rejected`() = runTest {
        server.enqueue(
            MockResponse().setResponseCode(200).setBody(
                """{"results":[{"idempotencyKey":"pkt-4","eventId":"evt-pkt-4","status":"REJECTED",""" +
                    """"error":{"code":"VALIDATION_FAILED","message":"jobId is required.","retryable":false}}],""" +
                    """"serverTime":"2026-01-15T12:00:00.000Z","nextRetryAfterMs":null}""",
            ),
        )
        val response = assertIs<BackendResponse.Rejected>(api.submit(envelope("pkt-4")))
        assertEquals("jobId is required.", response.reason)
    }

    @Test
    fun `http 5xx maps to Retryable`() = runTest {
        server.enqueue(MockResponse().setResponseCode(503).setBody("""{"error":"down"}"""))
        assertIs<BackendResponse.Retryable>(api.submit(envelope("pkt-5")))
    }

    @Test
    fun `http 429 maps to Retryable`() = runTest {
        server.enqueue(MockResponse().setResponseCode(429).setBody("""{"error":"slow down"}"""))
        assertIs<BackendResponse.Retryable>(api.submit(envelope("pkt-6")))
    }

    @Test
    fun `http 400 maps to Rejected`() = runTest {
        server.enqueue(MockResponse().setResponseCode(400).setBody("""{"error":"bad body"}"""))
        val response = assertIs<BackendResponse.Rejected>(api.submit(envelope("pkt-7")))
        assertTrue(response.reason.contains("HTTP 400"))
    }

    @Test
    fun `offer decline path maps to the offer decline event type`() = runTest {
        server.enqueue(
            MockResponse().setResponseCode(200).setBody(
                """{"results":[{"idempotencyKey":"off-1","eventId":"evt-off-1","status":"APPLIED"}],""" +
                    """"serverTime":"2026-01-15T12:00:00.000Z","nextRetryAfterMs":null}""",
            ),
        )
        api.submit(envelope("off-1", kind = OutboxKind.OFFER, path = "/offers/of-9/decline"))
        val body = Json.parseToJsonElement(server.takeRequest().body.readUtf8()).jsonObject
        assertEquals(
            "offer.decline",
            body["events"]!!.jsonArray.single().jsonObject["type"]!!.jsonPrimitive.content,
        )
    }

    @Test
    fun `an event kind with no contract mapping is rejected locally without a network call`() = runTest {
        val response = assertIs<BackendResponse.Rejected>(api.submit(envelope("led-1", kind = OutboxKind.LEDGER)))
        assertTrue(response.reason.contains("No sync event type"))
        assertEquals(0, server.requestCount)
    }
}
