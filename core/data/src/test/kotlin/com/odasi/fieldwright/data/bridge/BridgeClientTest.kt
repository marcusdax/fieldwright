package com.odasi.fieldwright.data.bridge

import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue

class BridgeClientTest {

    private lateinit var server: MockWebServer
    private lateinit var bridge: BridgeClient

    @BeforeTest
    fun setUp() {
        server = MockWebServer()
        server.start()
        bridge = BridgeClient(
            baseUrl = server.url("/").toString(),
            client = OkHttpClient(),
        )
    }

    @AfterTest
    fun tearDown() {
        server.shutdown()
    }

    // ── pairDevice ──────────────────────────────────────────────────────

    @Test
    fun `pairDevice posts to auth device and returns credentials on 201`() = runTest {
        server.enqueue(
            MockResponse().setResponseCode(201).setBody(
                """{"data":{"deviceId":"dev-001","deviceToken":"jwt-tok-123","userId":"usr-42","companyId":"co-7"}}""",
            ),
        )

        val result = assertIs<PairResult.Success>(
            bridge.pairDevice("FW-ABCDEF", "p256-pub-key", "1.0.0"),
        )
        assertEquals("dev-001", result.deviceId)
        assertEquals("jwt-tok-123", result.deviceToken)
        assertEquals("usr-42", result.userId)
        assertEquals("co-7", result.companyId)
        assertTrue(bridge.isAuthenticated)

        val req = server.takeRequest()
        assertEquals("POST", req.method)
        assertEquals("/v1/bridge/auth/device", req.path)
        val body = Json.parseToJsonElement(req.body.readUtf8()).jsonObject
        assertEquals("FW-ABCDEF", body["pairingCode"]!!.jsonPrimitive.content)
        assertEquals("p256-pub-key", body["publicKey"]!!.jsonPrimitive.content)
        assertEquals("ANDROID", body["platform"]!!.jsonPrimitive.content)
    }

    @Test
    fun `pairDevice returns Rejected on 400`() = runTest {
        server.enqueue(
            MockResponse().setResponseCode(400).setBody("""{"error":"Invalid pairing code"}"""),
        )
        val result = assertIs<PairResult.Rejected>(
            bridge.pairDevice("FW-WRONG", "key", "1.0.0"),
        )
        assertEquals(400, result.code)
        assertEquals("Invalid pairing code", result.reason)
    }

    @Test
    fun `pairDevice returns NetworkError on connection failure`() = runTest {
        server.shutdown()
        val result = assertIs<PairResult.NetworkError>(
            bridge.pairDevice("FW-ABCDEF", "key", "1.0.0"),
        )
        assertTrue(result.reason.isNotEmpty())
    }

    // ── syncBatch ───────────────────────────────────────────────────────

    @Test
    fun `syncBatch posts events with bearer auth and returns results`() = runTest {
        bridge.setDeviceToken("device-jwt")
        server.enqueue(
            MockResponse().setResponseCode(200).setBody(
                """{"data":{"results":[{"eventKey":"evt-1","status":"APPLIED","entityId":"ent-1"},{"eventKey":"evt-2","status":"DUPLICATE"}],"summary":{"applied":1,"total":2}}}""",
            ),
        )

        val events = listOf(
            SyncEvent("packet.submit", "evt-1", "2026-01-15T12:00:00Z", mapOf("jobId" to "j-1")),
            SyncEvent("arrival.confirm", "evt-2", "2026-01-15T12:01:00Z", mapOf("jobId" to "j-2")),
        )
        val result = assertIs<BatchResult.Success>(bridge.syncBatch(events))
        assertEquals(2, result.results.size)
        assertEquals("APPLIED", result.results[0].status)
        assertTrue(result.results[0].applied)
        assertEquals("ent-1", result.results[0].entityId)
        assertEquals("DUPLICATE", result.results[1].status)
        assertTrue(result.results[1].duplicate)
        assertEquals(1, result.applied)
        assertEquals(2, result.total)

        val req = server.takeRequest()
        assertEquals("POST", req.method)
        assertEquals("/v1/bridge/sync/batch", req.path)
        assertEquals("Bearer device-jwt", req.getHeader("Authorization"))
        val body = Json.parseToJsonElement(req.body.readUtf8()).jsonObject
        assertEquals(2, body["events"]!!.jsonArray.size)
    }

    @Test
    fun `syncBatch returns Retryable on 503`() = runTest {
        bridge.setDeviceToken("tok")
        server.enqueue(MockResponse().setResponseCode(503).setBody("""{"error":"Service unavailable"}"""))
        val result = assertIs<BatchResult.Retryable>(
            bridge.syncBatch(listOf(SyncEvent("packet.submit", "e-1", "ts", mapOf("k" to "v")))),
        )
        assertEquals("Service unavailable", result.reason)
    }

    @Test
    fun `syncBatch returns Retryable on 429`() = runTest {
        bridge.setDeviceToken("tok")
        server.enqueue(MockResponse().setResponseCode(429).setBody("""{"error":"Rate limit"}"""))
        assertIs<BatchResult.Retryable>(
            bridge.syncBatch(listOf(SyncEvent("packet.submit", "e-1", "ts", mapOf("k" to "v")))),
        )
    }

    @Test
    fun `syncBatch returns Rejected on 400`() = runTest {
        bridge.setDeviceToken("tok")
        server.enqueue(MockResponse().setResponseCode(400).setBody("""{"error":"Bad payload"}"""))
        val result = assertIs<BatchResult.Rejected>(
            bridge.syncBatch(listOf(SyncEvent("packet.submit", "e-1", "ts", mapOf("k" to "v")))),
        )
        assertEquals(400, result.code)
    }

    @Test
    fun `syncBatch throws when no device token`() = runTest {
        assertFailsWith<IllegalStateException> {
            bridge.syncBatch(listOf(SyncEvent("packet.submit", "e-1", "ts", mapOf("k" to "v"))))
        }
    }

    // ── uploadMedia ─────────────────────────────────────────────────────

    @Test
    fun `uploadMedia posts binary with metadata headers and returns hash`() = runTest {
        bridge.setDeviceToken("tok")
        server.enqueue(
            MockResponse().setResponseCode(200).setBody(
                """{"data":{"id":"media-99","sha256":"abc123def","url":"https://cdn/media-99","duplicate":false}}""",
            ),
        )

        val bytes = byteArrayOf(0xFF.toByte(), 0xD8.toByte(), 0x01, 0x02)
        val result = assertIs<MediaResult.Success>(
            bridge.uploadMedia(
                packetId = "pkt-7",
                buffer = bytes,
                mimeType = "image/jpeg",
                capturedAt = "2026-01-15T12:00:00Z",
                lat = 30.27,
                lng = -97.73,
                width = 4032,
                height = 3024,
            ),
        )
        assertEquals("media-99", result.id)
        assertEquals("abc123def", result.sha256)
        assertEquals(false, result.duplicate)

        val req = server.takeRequest()
        assertEquals("POST", req.method)
        assertEquals("/v1/bridge/media/upload", req.path)
        assertEquals("Bearer tok", req.getHeader("Authorization"))
        assertEquals("pkt-7", req.getHeader("X-Packet-Id"))
        assertEquals("image/jpeg", req.getHeader("X-Media-Type"))
        assertEquals("30.27", req.getHeader("X-Lat"))
        assertEquals("-97.73", req.getHeader("X-Lng"))
        assertEquals("4032", req.getHeader("X-Width"))
        assertEquals("3024", req.getHeader("X-Height"))
        assertEquals(4, req.bodySize)
    }

    @Test
    fun `uploadMedia returns Retryable on 500`() = runTest {
        bridge.setDeviceToken("tok")
        server.enqueue(MockResponse().setResponseCode(500).setBody("""{"error":"disk full"}"""))
        assertIs<MediaResult.Retryable>(
            bridge.uploadMedia("pkt-1", byteArrayOf(1, 2)),
        )
    }

    @Test
    fun `uploadMedia returns Rejected on 413`() = runTest {
        bridge.setDeviceToken("tok")
        server.enqueue(MockResponse().setResponseCode(413).setBody("""{"error":"Payload too large"}"""))
        val result = assertIs<MediaResult.Rejected>(
            bridge.uploadMedia("pkt-1", byteArrayOf(1, 2)),
        )
        assertEquals(413, result.code)
    }

    // ── verify ──────────────────────────────────────────────────────────

    @Test
    fun `verify posts job id and returns verification result`() = runTest {
        bridge.setDeviceToken("tok")
        server.enqueue(
            MockResponse().setResponseCode(200).setBody(
                """{"data":{"passed":true,"tier":3,"sealState":"SEALED","merkleRoot":"aabb","steps":[{"name":"AUTH_DEVICE","passed":true},{"name":"SCHEMA","passed":true}]}}""",
            ),
        )

        val result = assertIs<VerifyResult.Success>(
            bridge.verify("job-42", listOf("hash-a", "hash-b")),
        )
        assertTrue(result.passed)
        assertEquals(3, result.tier)
        assertEquals("SEALED", result.sealState)
        assertEquals("aabb", result.merkleRoot)
        assertEquals(2, result.stepCount)

        val req = server.takeRequest()
        assertEquals("POST", req.method)
        assertEquals("/v1/bridge/verify/job-42", req.path)
        val body = Json.parseToJsonElement(req.body.readUtf8()).jsonObject
        assertEquals(2, body["mediaHashes"]!!.jsonArray.size)
    }

    @Test
    fun `verify handles failed verification gracefully`() = runTest {
        bridge.setDeviceToken("tok")
        server.enqueue(
            MockResponse().setResponseCode(200).setBody(
                """{"data":{"passed":false,"tier":null,"sealState":"PENDING","merkleRoot":null,"steps":[]}}""",
            ),
        )
        val result = assertIs<VerifyResult.Success>(bridge.verify("job-99"))
        assertEquals(false, result.passed)
        assertNull(result.tier)
        assertEquals(0, result.stepCount)
    }

    @Test
    fun `verify returns Rejected on 404`() = runTest {
        bridge.setDeviceToken("tok")
        server.enqueue(MockResponse().setResponseCode(404).setBody("""{"error":"Job not found"}"""))
        val result = assertIs<VerifyResult.Rejected>(bridge.verify("bad-id"))
        assertEquals(404, result.code)
        assertEquals("Job not found", result.reason)
    }

    // ── passport ────────────────────────────────────────────────────────

    @Test
    fun `passport retrieves decision packet as raw JSON`() = runTest {
        bridge.setDeviceToken("tok")
        server.enqueue(
            MockResponse().setResponseCode(200).setBody(
                """{"data":{"jobId":"job-42","tier":3,"sealed":true,"media":[]}}""",
            ),
        )

        val result = assertIs<PassportResult.Success>(bridge.passport("job-42"))
        assertEquals("job-42", result.raw["jobId"]!!.jsonPrimitive.content)
        assertEquals("3", result.raw["tier"]!!.jsonPrimitive.content)

        val req = server.takeRequest()
        assertEquals("GET", req.method)
        assertEquals("/v1/bridge/passport/job-42", req.path)
        assertEquals("Bearer tok", req.getHeader("Authorization"))
    }

    @Test
    fun `passport returns Retryable on 408`() = runTest {
        bridge.setDeviceToken("tok")
        // OkHttp transparently retries a 408 once, so the server must answer both attempts.
        repeat(2) { server.enqueue(MockResponse().setResponseCode(408).setBody("""{"error":"timeout"}""")) }
        assertIs<PassportResult.Retryable>(bridge.passport("job-42"))
        assertEquals(2, server.requestCount)
    }

    @Test
    fun `passport returns Rejected on 403`() = runTest {
        bridge.setDeviceToken("tok")
        server.enqueue(MockResponse().setResponseCode(403).setBody("""{"error":"Device revoked"}"""))
        val result = assertIs<PassportResult.Rejected>(bridge.passport("job-42"))
        assertEquals(403, result.code)
        assertEquals("Device revoked", result.reason)
    }

    @Test
    fun `passport returns NetworkError on connection failure`() = runTest {
        bridge.setDeviceToken("tok")
        server.shutdown()
        val result = assertIs<PassportResult.NetworkError>(bridge.passport("job-42"))
        assertTrue(result.reason.isNotEmpty())
    }

    // ── Token lifecycle ─────────────────────────────────────────────────

    @Test
    fun `pairDevice stores token so subsequent calls are authenticated`() = runTest {
        server.enqueue(
            MockResponse().setResponseCode(201).setBody(
                """{"data":{"deviceId":"d-1","deviceToken":"fresh-jwt","userId":"u-1","companyId":"c-1"}}""",
            ),
        )
        server.enqueue(
            MockResponse().setResponseCode(200).setBody(
                """{"data":{"jobId":"j-1","tier":2,"sealed":false,"media":[]}}""",
            ),
        )

        bridge.pairDevice("FW-AAAAAA", "key", "1.0.0")
        bridge.passport("j-1")

        server.takeRequest()
        val passportReq = server.takeRequest()
        assertEquals("Bearer fresh-jwt", passportReq.getHeader("Authorization"))
    }
}
