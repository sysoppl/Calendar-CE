package pl.patrykpro.calendar.util;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import org.conscrypt.Conscrypt;
import org.junit.Assume;
import org.junit.Test;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;
import java.security.KeyFactory;
import java.security.KeyStore;
import java.security.Principal;
import java.security.PrivateKey;
import java.security.Provider;
import java.security.cert.CertificateException;
import java.security.cert.CertificateFactory;
import java.security.cert.X509Certificate;
import java.security.spec.PKCS8EncodedKeySpec;
import java.util.ArrayList;
import java.util.Base64;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import javax.net.ssl.KeyManager;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLEngine;
import javax.net.ssl.SSLServerSocket;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.TrustManager;
import javax.net.ssl.TrustManagerFactory;
import javax.net.ssl.X509ExtendedKeyManager;
import javax.net.ssl.X509ExtendedTrustManager;
import javax.net.ssl.X509TrustManager;

import okhttp3.Call;
import okhttp3.Connection;
import okhttp3.EventListener;
import okhttp3.OkHttpClient;
import okhttp3.Protocol;
import okhttp3.Request;
import okhttp3.Response;

/**
 * The unit tests run on the JVM, where the bundled library is Conscrypt's
 * OpenJDK build (a test-only dependency, android/app/build.gradle) with the
 * same Java API and the same BoringSSL as the Android one the app ships.
 */
public class TlsProviderTest {
    /** EC P-256 key of the test server below (made for these tests; it guards nothing). */
    static final String SERVER_KEY = "-----BEGIN PRIVATE KEY-----\n"
        + "MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgamie5gDLWCbyMkch\n"
        + "y6l/uS4AMFv4ZZWmosXQWiB4jdShRANCAAS9vAWl+4cvfcEeP7Ip/RaeZ63w+Hr6\n"
        + "/8h62hr2iT4rA0DNSAm/XbI5DNrWVbakdMf8juwYRE9bJZLH7MnzLzeC\n"
        + "-----END PRIVATE KEY-----\n";

    /** Self-signed "CN=localhost", subjectAltName DNS:localhost, valid 2026-12-03 to 2126-11-09. */
    static final String SERVER_CERT = "-----BEGIN CERTIFICATE-----\n"
        + "MIIBljCCATugAwIBAgIUWjmxw31CUHr+geq8Q9azISyZfYUwCgYIKoZIzj0EAwIw\n"
        + "FDESMBAGA1UEAwwJbG9jYWxob3N0MCAXDTI2MTIwMzEwNTYyOFoYDzIxMjYxMTA5\n"
        + "MTA1NjI4WjAUMRIwEAYDVQQDDAlsb2NhbGhvc3QwWTATBgcqhkjOPQIBBggqhkjO\n"
        + "PQMBBwNCAAS9vAWl+4cvfcEeP7Ip/RaeZ63w+Hr6/8h62hr2iT4rA0DNSAm/XbI5\n"
        + "DNrWVbakdMf8juwYRE9bJZLH7MnzLzeCo2kwZzAdBgNVHQ4EFgQUKt0sEtV0NuUj\n"
        + "2uNavQ60asOyCjYwHwYDVR0jBBgwFoAUKt0sEtV0NuUj2uNavQ60asOyCjYwDwYD\n"
        + "VR0TAQH/BAUwAwEB/zAUBgNVHREEDTALgglsb2NhbGhvc3QwCgYIKoZIzj0EAwID\n"
        + "SQAwRgIhANRcwGzNpJFmCoXv/bCDc5ADbJKaclaqEmdzVvOwhsO5AiEA18r2nqu6\n"
        + "YcnawFCvTjRkg7NpwFyZzQT3SjYsYEqvM2U=\n"
        + "-----END CERTIFICATE-----\n";

    // ------------------------------------------------------------ which library

    @Test
    public void theBundledLibraryIsChosenWhenItLoads() throws Exception {
        TlsProvider.Choice choice = TlsProvider.choose(new HostAware(), TlsProvider::conscrypt);
        assertTrue(choice.bundled);
        assertNull(choice.fallbackReason);
        assertNotNull(choice.retry);
        assertTrue(Conscrypt.isConscrypt(((ClassicalRetry.Factory) choice.factory).bundled()));
        try (SSLSocket socket = (SSLSocket) choice.factory.createSocket()) {
            assertTrue(Conscrypt.isConscrypt(socket));
        }
    }

    @Test
    public void thePlatformsTlsIsUsedWhenTheLibraryCannotBeUsed() throws Exception {
        @SuppressWarnings("deprecation")
        Provider withoutTls = new Provider("Empty", 1.0, "no services") {};
        List<Object> failures = new ArrayList<>();
        // No native library for the phone's processor, the classes missing, a static initialiser failing,
        // anything else thrown while loading, a provider that has no TLS.
        failures.add(new UnsatisfiedLinkError("dlopen failed: library \"libconscrypt_jni.so\" not found"));
        failures.add(new NoClassDefFoundError("org/conscrypt/Conscrypt"));
        failures.add(new ExceptionInInitializerError());
        failures.add(new IllegalStateException());
        failures.add(withoutTls);
        for (Object failure : failures) {
            TlsProvider.Choice choice = TlsProvider.choose(new HostAware(), () -> {
                if (failure instanceof Provider) return (Provider) failure;
                if (failure instanceof Error) throw (Error) failure;
                throw (RuntimeException) failure;
            });
            assertFalse(String.valueOf(failure), choice.bundled);
            assertNotNull(choice.factory);
            assertNull(choice.retry);
            assertFalse(Conscrypt.isConscrypt(choice.factory));
            try (SSLSocket socket = (SSLSocket) choice.factory.createSocket()) {
                assertFalse(Conscrypt.isConscrypt(socket));
            }
        }
        assertEquals("UnsatisfiedLinkError", TlsProvider.choose(new HostAware(), () -> {
            throw new UnsatisfiedLinkError("no conscrypt_jni in java.library.path");
        }).fallbackReason);
    }

    @Test
    public void runningOutOfMemoryIsNotTakenForAMissingLibrary() throws Exception {
        try {
            TlsProvider.choose(new HostAware(), () -> {
                throw new OutOfMemoryError();
            });
            fail("passed on");
        } catch (OutOfMemoryError expected) {
            // As it should.
        }
    }

    @Test
    public void theHybridGroupIsOfferedFirstAndTheClassicalOnesAfterIt() {
        assertEquals(java.util.Arrays.asList("X25519MLKEM768", "X25519", "P-256", "P-384"), java.util.Arrays.asList(TlsProvider.NAMED_GROUPS));
    }

    @Test
    public void everyClientOfTheAppUsesTheBundledLibraryWithTheBlocklist() {
        OkHttpClient client = CertificateBlocklist.guard(new OkHttpClient.Builder()).build();
        assertTrue(bundled(client));
        assertTrue(CertificateBlocklistTest.guarded(client));
        // With the retry without ML-KEM, which needs both its parts.
        assertTrue(client.eventListenerFactory() instanceof ClassicalRetry);
        assertTrue(client.interceptors().contains((ClassicalRetry) client.eventListenerFactory()));
        // The guard's own trust manager is the one the bundled library checks with.
        assertSame(client.sslSocketFactory(), CertificateBlocklist.guard(new OkHttpClient.Builder()).build().sslSocketFactory());
    }

    /** For the tests of the clients themselves. */
    public static boolean bundled(OkHttpClient client) {
        return client.sslSocketFactory() instanceof ClassicalRetry.Factory
            && Conscrypt.isConscrypt(((ClassicalRetry.Factory) client.sslSocketFactory()).bundled());
    }

    // ------------------------------------------------------------ real handshakes, on the loopback interface

    @Test(timeout = 20000)
    public void aServerWithMlKemGetsTheHybridKeyExchange() throws Exception {
        try (TestServer server = new TestServer(null)) {
            assertEquals("X25519MLKEM768", get(server, new HostAware()));
            assertEquals("X25519MLKEM768", server.group.get());
        }
    }

    @Test(timeout = 20000)
    public void aServerWithoutMlKemStillConnectsWithX25519() throws Exception {
        try (TestServer server = new TestServer(new String[] { "X25519" })) {
            assertEquals("X25519", get(server, new HostAware()));
        }
    }

    @Test(timeout = 20000)
    public void aServerWithOnlyP256ConnectsAfterARetry() throws Exception {
        // The client sends no P-256 key share up front, so the server asks for one (HelloRetryRequest).
        try (TestServer server = new TestServer(new String[] { "P-256" })) {
            assertEquals("P-256", get(server, new HostAware()));
        }
    }

    @Test(timeout = 20000)
    public void thePlatformsCheckGetsTheSocketAndTheHost() throws Exception {
        // As Android's Network Security Config does with per-host rules: the check without a socket
        // is refused, so a pass proves the bundled library called the one with the socket, and the
        // socket's handshake session names the host.
        HostAware platform = new HostAware();
        try (TestServer server = new TestServer(null)) {
            get(server, platform);
        }
        assertEquals(Collections.singletonList("server+socket:localhost"), platform.calls);
    }

    @Test(timeout = 20000)
    public void aBlockedCertificateIsRefusedOverTheBundledLibrary() throws Exception {
        HostAware platform = new HostAware();
        X509Certificate[] chain = { pem(SERVER_CERT), CertificateBlocklistTest.pem(CertificateBlocklistTest.COMPROMISED_INTERMEDIATE) };
        try (TestServer server = new TestServer(null, chain)) {
            get(server, platform);
            fail("connected");
        } catch (IOException expected) {
            assertTrue(String.valueOf(causes(expected)), causes(expected).stream().anyMatch(m -> m.contains("blocked certificate") && m.contains("EM OV TLS CA - G3C")));
        }
        // Refused before the platform was asked.
        assertEquals(Collections.emptyList(), platform.calls);
    }

    @Test(timeout = 20000)
    public void aServerThatNeverAnswersTheHandshakeTimesOutLikeBefore() throws Exception {
        // A TCP server that takes the connection and never says a word: the bundled library waits for
        // its answer no longer than the client's read timeout, as the platform's did, so a sync or a
        // reminder refresh is never held by a dead server.
        try (ServerSocket silent = new ServerSocket(0, 1, InetAddress.getLoopbackAddress())) {
            CertificateBlocklist.Guard guard = new CertificateBlocklist.Guard(new HostAware(), CertificateBlocklist.BLOCKED_SPKI_SHA256);
            TlsProvider.Choice choice = TlsProvider.choose(guard, TlsProvider::conscrypt);
            assertTrue(choice.bundled);
            OkHttpClient client = new OkHttpClient.Builder()
                .sslSocketFactory(choice.factory, guard)
                .dns(host -> Collections.singletonList(InetAddress.getLoopbackAddress()))
                .readTimeout(1, TimeUnit.SECONDS)
                .retryOnConnectionFailure(false)
                .build();
            long start = System.nanoTime();
            try (Response response = client.newCall(new Request.Builder().url("https://localhost:" + silent.getLocalPort() + "/").build()).execute()) {
                fail("answered " + response.code());
            } catch (SocketTimeoutException expected) {
                long seconds = TimeUnit.NANOSECONDS.toSeconds(System.nanoTime() - start);
                assertTrue(seconds + " s", seconds < 10);
            }
        }
    }

    // ------------------------------------------------------------ opt-in: public servers

    /**
     * Reaches public servers, so it runs only with CALENDAR_LIVE_TLS=1 in the
     * environment (never in CI). It expects X25519MLKEM768 from
     * www.cloudflare.com, a public server that offers it, and X25519 from
     * github.com, which did not when this was written (December 2026);
     * CALENDAR_LIVE_TLS_PQ_HOST and CALENDAR_LIVE_TLS_CLASSICAL_HOST name
     * other hosts for the two checks. The JVM's own trust manager does not know the
     * "GENERIC" auth type the library passes for TLS 1.3 (Android's does), so
     * the library's own trust manager over the JVM's CA list stands in for the
     * platform's here.
     */
    @Test(timeout = 60000)
    public void live() throws Exception {
        Assume.assumeTrue("set CALENDAR_LIVE_TLS=1 to run", "1".equals(System.getenv("CALENDAR_LIVE_TLS")));
        TrustManagerFactory factory = TrustManagerFactory.getInstance("PKIX", TlsProvider.conscrypt());
        factory.init((KeyStore) null);
        X509TrustManager trust = new CertificateBlocklist.Guard((X509TrustManager) factory.getTrustManagers()[0], CertificateBlocklist.BLOCKED_SPKI_SHA256);
        TlsProvider.Choice choice = TlsProvider.choose(trust, TlsProvider::conscrypt);
        assertTrue(choice.bundled);
        String[][] expected = {
            { envOr("CALENDAR_LIVE_TLS_PQ_HOST", "www.cloudflare.com"), "X25519MLKEM768" },
            { envOr("CALENDAR_LIVE_TLS_CLASSICAL_HOST", "github.com"), "X25519" },
        };
        for (String[] host : expected) {
            AtomicReference<String> group = new AtomicReference<>();
            OkHttpClient client = new OkHttpClient.Builder().sslSocketFactory(choice.factory, trust).eventListener(groupOf(group)).build();
            try (Response response = client.newCall(new Request.Builder().url("https://" + host[0] + "/").head().build()).execute()) {
                System.out.println("live TLS: " + host[0] + " " + response.handshake().tlsVersion() + " " + group.get() + " " + response.handshake().cipherSuite() + " HTTP " + response.code());
            }
            assertEquals(host[0], host[1], group.get());
        }
    }

    // ------------------------------------------------------------ helpers

    private static String envOr(String name, String fallback) {
        String value = System.getenv(name);
        return value == null || value.isEmpty() ? fallback : value;
    }

    /** One GET over the app's TLS (the bundled library, the blocklist, then {@code platform}); returns the group used. */
    private static String get(TestServer server, X509ExtendedTrustManager platform) throws Exception {
        CertificateBlocklist.Guard guard = new CertificateBlocklist.Guard(platform, CertificateBlocklist.BLOCKED_SPKI_SHA256);
        TlsProvider.Choice choice = TlsProvider.choose(guard, TlsProvider::conscrypt);
        assertTrue(choice.bundled);
        AtomicReference<String> group = new AtomicReference<>();
        OkHttpClient client = new OkHttpClient.Builder()
            .sslSocketFactory(choice.factory, guard)
            .dns(host -> Collections.singletonList(InetAddress.getLoopbackAddress()))
            .protocols(Collections.singletonList(Protocol.HTTP_1_1))
            .retryOnConnectionFailure(false)
            .eventListener(groupOf(group))
            .build();
        try (Response response = client.newCall(new Request.Builder().url("https://localhost:" + server.port() + "/").build()).execute()) {
            assertEquals(200, response.code());
            assertEquals("ok", response.body().string());
        }
        return group.get();
    }

    private static EventListener groupOf(AtomicReference<String> group) {
        return new EventListener() {
            @Override
            public void connectionAcquired(Call call, Connection connection) {
                group.set(Conscrypt.getGroupName((SSLSocket) connection.socket()));
            }
        };
    }

    private static List<String> causes(Throwable e) {
        List<String> messages = new ArrayList<>();
        for (Throwable t = e; t != null; t = t.getCause()) messages.add(String.valueOf(t.getMessage()));
        return messages;
    }

    static X509Certificate pem(String text) throws Exception {
        return (X509Certificate) CertificateFactory.getInstance("X.509")
            .generateCertificate(new ByteArrayInputStream(text.getBytes(StandardCharsets.US_ASCII)));
    }

    static PrivateKey key(String text) throws Exception {
        String body = text.replaceAll("-----[A-Z ]+-----", "").replaceAll("\\s", "");
        return KeyFactory.getInstance("EC").generatePrivate(new PKCS8EncodedKeySpec(Base64.getDecoder().decode(body)));
    }

    /**
     * A trust manager like Android's Network Security Config with per-host
     * rules: it accepts any chain, but only through the check that brings the
     * socket or engine, from whose handshake session it reads the host; the
     * check without one is refused.
     */
    static final class HostAware extends X509ExtendedTrustManager {
        final List<String> calls = Collections.synchronizedList(new ArrayList<>());

        @Override public void checkServerTrusted(X509Certificate[] chain, String authType) throws CertificateException {
            throw new CertificateException("Domain specific configurations require that hostname aware checkServerTrusted is used");
        }
        @Override public void checkServerTrusted(X509Certificate[] chain, String authType, Socket socket) throws CertificateException {
            if (!(socket instanceof SSLSocket) || ((SSLSocket) socket).getHandshakeSession() == null) throw new CertificateException("Not in handshake; no session available");
            calls.add("server+socket:" + ((SSLSocket) socket).getHandshakeSession().getPeerHost());
        }
        @Override public void checkServerTrusted(X509Certificate[] chain, String authType, SSLEngine engine) throws CertificateException {
            if (engine == null || engine.getHandshakeSession() == null) throw new CertificateException("Not in handshake; no session available");
            calls.add("server+engine:" + engine.getHandshakeSession().getPeerHost());
        }
        @Override public void checkClientTrusted(X509Certificate[] chain, String authType) throws CertificateException { throw new CertificateException("client"); }
        @Override public void checkClientTrusted(X509Certificate[] chain, String authType, Socket socket) throws CertificateException { throw new CertificateException("client"); }
        @Override public void checkClientTrusted(X509Certificate[] chain, String authType, SSLEngine engine) throws CertificateException { throw new CertificateException("client"); }
        @Override public X509Certificate[] getAcceptedIssuers() { return new X509Certificate[0]; }
    }

    /**
     * A TLS 1.3 server on the loopback interface, also on the bundled library,
     * answering one request with "ok". {@code groups} limits the key exchange
     * groups it accepts (null: the library's defaults, ML-KEM included).
     */
    static final class TestServer implements AutoCloseable {
        final AtomicReference<String> group = new AtomicReference<>();
        /** Requests read to their end. */
        final AtomicInteger requests = new AtomicInteger();
        /** Reset the connection after reading a request, instead of answering. */
        volatile boolean resetAfterRequest;
        private final SSLServerSocket socket;
        private final Thread thread;

        TestServer(String[] groups) throws Exception {
            this(groups, new X509Certificate[] { pem(SERVER_CERT) });
        }

        TestServer(String[] groups, X509Certificate[] chain) throws Exception {
            SSLContext context = SSLContext.getInstance("TLS", TlsProvider.conscrypt());
            context.init(new KeyManager[] { new OneKey(key(SERVER_KEY), chain) }, new TrustManager[] { new HostAware() }, null);
            socket = (SSLServerSocket) context.getServerSocketFactory().createServerSocket(0, 8, InetAddress.getLoopbackAddress());
            thread = new Thread(() -> {
                while (!socket.isClosed()) {
                    try (SSLSocket client = (SSLSocket) socket.accept()) {
                        if (groups != null) Conscrypt.setNamedGroups(client, groups);
                        client.startHandshake();
                        group.set(Conscrypt.getGroupName(client));
                        InputStream in = client.getInputStream();
                        StringBuilder head = new StringBuilder();
                        for (int b; head.indexOf("\r\n\r\n") < 0 && (b = in.read()) != -1; ) head.append((char) b);
                        if (head.indexOf("\r\n\r\n") < 0) continue;
                        Matcher length = Pattern.compile("(?i)content-length: *(\\d+)").matcher(head);
                        for (int n = length.find() ? Integer.parseInt(length.group(1)) : 0; n > 0 && in.read() != -1; n--) {
                            // The body, read so that closing does not reset the connection.
                        }
                        requests.incrementAndGet();
                        if (resetAfterRequest) {
                            client.setSoLinger(true, 0);
                            continue;
                        }
                        OutputStream out = client.getOutputStream();
                        out.write("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok".getBytes(StandardCharsets.US_ASCII));
                        out.flush();
                    } catch (IOException ignored) {
                        // The client refused the handshake, or the test is over.
                    }
                }
            });
            thread.setDaemon(true);
            thread.start();
        }

        int port() {
            return socket.getLocalPort();
        }

        @Override
        public void close() throws Exception {
            socket.close();
            thread.join(5000);
        }
    }

    /** A key manager with one EC key and its chain. */
    static final class OneKey extends X509ExtendedKeyManager {
        private final PrivateKey key;
        private final X509Certificate[] chain;

        OneKey(PrivateKey key, X509Certificate[] chain) {
            this.key = key;
            this.chain = chain;
        }

        @Override public String[] getClientAliases(String keyType, Principal[] issuers) { return null; }
        @Override public String chooseClientAlias(String[] keyType, Principal[] issuers, Socket socket) { return null; }
        @Override public String[] getServerAliases(String keyType, Principal[] issuers) { return new String[] { "server" }; }
        @Override public String chooseServerAlias(String keyType, Principal[] issuers, Socket socket) { return "server"; }
        @Override public String chooseEngineServerAlias(String keyType, Principal[] issuers, SSLEngine engine) { return "server"; }
        @Override public X509Certificate[] getCertificateChain(String alias) { return chain.clone(); }
        @Override public PrivateKey getPrivateKey(String alias) { return key; }
    }
}
