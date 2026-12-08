package pl.patrykpro.calendar.util;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import android.os.Build;
import android.os.Bundle;
import android.util.Base64;
import android.util.Log;

import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;

import org.conscrypt.Conscrypt;
import org.junit.Assume;
import org.junit.Test;
import org.junit.runner.RunWith;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.KeyFactory;
import java.security.KeyStore;
import java.security.Principal;
import java.security.PrivateKey;
import java.security.Provider;
import java.security.Security;
import java.security.cert.Certificate;
import java.security.cert.CertificateException;
import java.security.cert.CertificateFactory;
import java.security.cert.X509Certificate;
import java.security.spec.PKCS8EncodedKeySpec;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

import javax.crypto.Cipher;
import javax.net.ssl.KeyManager;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLEngine;
import javax.net.ssl.SSLServerSocket;
import javax.net.ssl.SSLSession;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.SSLSocketFactory;
import javax.net.ssl.TrustManager;
import javax.net.ssl.TrustManagerFactory;
import javax.net.ssl.X509ExtendedKeyManager;
import javax.net.ssl.X509ExtendedTrustManager;
import javax.net.ssl.X509TrustManager;

import okhttp3.ConnectionPool;
import okhttp3.OkHttpClient;
import okhttp3.Protocol;
import okhttp3.Request;
import okhttp3.Response;

/**
 * The bundled TLS library (util/TlsProvider) on a real Android system, which
 * the JVM unit tests can only stand in for: the native library loads, the
 * hybrid group and the classical ones are negotiated, the trust manager is
 * called with the socket and the host, the platform's trust manager (the
 * Network Security Config's) refuses a self-signed server, and nothing is
 * installed as a security provider. Runs on a device or emulator:
 * gradlew :app:connectedDebugAndroidTest
 * -Pandroid.testInstrumentationRunnerArguments.class=pl.patrykpro.calendar.util.TlsDeviceTest
 *
 * Two opt-in parts, never in CI:
 * - the instrumentation argument calendarLiveTls=1 reaches public servers:
 *   one with ML-KEM and HTTP/2 (www.cloudflare.com, or the host named by
 *   calendarLiveTlsPqHost), one without ML-KEM (github.com, or the host named
 *   by calendarLiveTlsClassicalHost), and a set of badssl.com hosts on which
 *   the bundled library and the platform's TLS must come to the same result;
 * - calendarUserCaChain and calendarUserCaKey (base64 of a PEM chain and of a
 *   PEM PKCS#8 EC key; the leaf names localhost) need the chain's CA installed
 *   as a user CA first: localhost must then connect over both libraries, as
 *   the config trusts user CAs for every server.
 */
@RunWith(AndroidJUnit4.class)
public class TlsDeviceTest {
    private static final String TAG = "CalendarTlsDeviceTest";

    /** EC P-256 key of the test server (made for the tests; it guards nothing). Same as TlsProviderTest's. */
    private static final String SERVER_KEY = "-----BEGIN PRIVATE KEY-----\n"
        + "MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgamie5gDLWCbyMkch\n"
        + "y6l/uS4AMFv4ZZWmosXQWiB4jdShRANCAAS9vAWl+4cvfcEeP7Ip/RaeZ63w+Hr6\n"
        + "/8h62hr2iT4rA0DNSAm/XbI5DNrWVbakdMf8juwYRE9bJZLH7MnzLzeC\n"
        + "-----END PRIVATE KEY-----\n";

    /** Self-signed "CN=localhost", subjectAltName DNS:localhost. Same as TlsProviderTest's. */
    private static final String SERVER_CERT = "-----BEGIN CERTIFICATE-----\n"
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

    // ------------------------------------------------------------ the library and the providers

    @Test
    public void theAppsClientsUseTheBundledLibraryOnThisDevice() throws Exception {
        long start = System.nanoTime();
        OkHttpClient client = CertificateBlocklist.guard(new OkHttpClient.Builder()).build();
        long ms = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - start);
        Log.i(TAG, "API " + Build.VERSION.SDK_INT + " " + Build.SUPPORTED_ABIS[0] + ": the app's TLS ready in " + ms + " ms, Conscrypt "
            + Conscrypt.version().major() + "." + Conscrypt.version().minor() + "." + Conscrypt.version().patch());
        assertTrue(bundled(client));
        assertTrue(TlsProvider.choose(CertificateBlocklist.platformTrustManager(), TlsProvider::conscrypt).bundled);
    }

    @Test
    public void nothingIsInstalledAsASecurityProvider() throws Exception {
        CertificateBlocklist.guard(new OkHttpClient.Builder()).build();
        for (Provider provider : Security.getProviders()) {
            assertFalse(provider.getName() + " " + provider.getClass().getName(), provider.getClass().getName().startsWith("org.conscrypt."));
        }
        // What the vault and every other library of the app get.
        assertEquals("AndroidKeyStore", KeyStore.getInstance("AndroidKeyStore").getProvider().getName());
        assertEquals("AndroidOpenSSL", Cipher.getInstance("AES/GCM/NoPadding").getProvider().getName());
        assertEquals("AndroidOpenSSL", SSLContext.getDefault().getProvider().getName());
        assertFalse(Conscrypt.isConscrypt((SSLSocketFactory) SSLSocketFactory.getDefault()));
    }

    // ------------------------------------------------------------ handshakes on the loopback interface

    @Test(timeout = 60000)
    public void theHybridGroupAndTheClassicalOnesOnThisDevice() throws Exception {
        CertificateBlocklist.Guard guard = new CertificateBlocklist.Guard(trusting(pem(SERVER_CERT)), CertificateBlocklist.BLOCKED_SPKI_SHA256);
        TlsProvider.Choice choice = TlsProvider.choose(guard, TlsProvider::conscrypt);
        assertTrue(choice.bundled);
        String[][] cases = { { null, "X25519MLKEM768" }, { "X25519", "X25519" }, { "P-256", "P-256" }, { "P-384", "P-384" } };
        for (String[] c : cases) {
            try (TestServer server = new TestServer(c[0] == null ? null : new String[] { c[0] }, new X509Certificate[] { pem(SERVER_CERT) }, key(SERVER_KEY))) {
                AtomicReference<String> group = new AtomicReference<>();
                OkHttpClient client = loopback(new OkHttpClient.Builder().sslSocketFactory(choice.factory, guard), group);
                assertEquals(200, get(client, "localhost", server.port()));
                assertEquals(String.valueOf(c[0]), c[1], group.get());
            }
        }
    }

    /**
     * The bundled library calls the guard with its socket, whose handshake
     * session names the host, so the platform's check behind it gets the host
     * (a Network Security Config with per-host rules refuses a check without
     * one). This edition's config has no per-host rules and would give the
     * same answer either way, so a recording trust manager stands in for it.
     */
    @Test(timeout = 60000)
    public void theTrustManagerIsCalledWithTheSocketAndTheHost() throws Exception {
        Recording platform = new Recording(trusting(pem(SERVER_CERT)));
        CertificateBlocklist.Guard guard = new CertificateBlocklist.Guard(platform, CertificateBlocklist.BLOCKED_SPKI_SHA256);
        TlsProvider.Choice choice = TlsProvider.choose(guard, TlsProvider::conscrypt);
        assertTrue(choice.bundled);
        try (TestServer server = new TestServer(null, new X509Certificate[] { pem(SERVER_CERT) }, key(SERVER_KEY))) {
            OkHttpClient client = loopback(new OkHttpClient.Builder().sslSocketFactory(choice.factory, guard), null);
            assertEquals(200, get(client, "localhost", server.port()));
        }
        assertEquals(Collections.singletonList("socket localhost"), platform.calls);
    }

    /**
     * The app's own client against a self-signed server: the platform's check
     * (the Network Security Config's) must refuse it for want of a trust
     * anchor, whatever the server's name. The same over the platform's TLS,
     * as before the bundled library.
     */
    @Test(timeout = 60000)
    public void aSelfSignedServerIsRefusedForWantOfATrustAnchor() throws Exception {
        OkHttpClient bundled = CertificateBlocklist.guard(new OkHttpClient.Builder()).build();
        for (String host : new String[] { "localhost", "caldav.example.com" }) {
            for (OkHttpClient client : new OkHttpClient[] { bundled, platform() }) {
                String which = bundled(client) ? "bundled" : "platform";
                try (TestServer server = new TestServer(null, new X509Certificate[] { pem(SERVER_CERT) }, key(SERVER_KEY))) {
                    get(loopback(client.newBuilder(), null), host, server.port());
                    fail(which + ": " + host + " connected");
                } catch (IOException expected) {
                    String chain = String.valueOf(causes(expected));
                    Log.i(TAG, which + ": " + host + " refused: " + chain);
                    assertTrue(chain, chain.contains("Trust anchor for certification path not found"));
                    assertFalse(chain, chain.contains("hostname aware"));
                }
            }
        }
    }

    // ------------------------------------------------------------ opt-in: a user CA installed beforehand

    @Test(timeout = 60000)
    public void aUserCaCountsForACalDavServer() throws Exception {
        Bundle args = InstrumentationRegistry.getArguments();
        String chainArg = args.getString("calendarUserCaChain");
        String keyArg = args.getString("calendarUserCaKey");
        Assume.assumeTrue("needs calendarUserCaChain and calendarUserCaKey, and the CA installed as a user CA", chainArg != null && keyArg != null);
        X509Certificate[] chain = pemChain(new String(Base64.decode(chainArg, Base64.DEFAULT), StandardCharsets.US_ASCII));
        PrivateKey key = key(new String(Base64.decode(keyArg, Base64.DEFAULT), StandardCharsets.US_ASCII));
        for (OkHttpClient client : new OkHttpClient[] { CertificateBlocklist.guard(new OkHttpClient.Builder()).build(), platform() }) {
            String which = bundled(client) ? "bundled" : "platform";
            try (TestServer server = new TestServer(null, chain, key)) {
                assertEquals(which, 200, get(loopback(client.newBuilder(), null), "localhost", server.port()));
                Log.i(TAG, which + ": localhost with a user CA connects");
            }
        }
    }

    // ------------------------------------------------------------ opt-in: public servers

    @Test(timeout = 300000)
    public void live() throws Exception {
        Bundle args = InstrumentationRegistry.getArguments();
        Assume.assumeTrue("set the instrumentation argument calendarLiveTls=1 to run", "1".equals(args.getString("calendarLiveTls")));
        OkHttpClient bundled = CertificateBlocklist.guard(new OkHttpClient.Builder()).build();
        OkHttpClient platform = platform();
        // A server with ML-KEM (hybrid, HTTP/2 through ALPN on the bundled socket) and one without it
        // (github.com did not offer it in December 2026). Their chains may end in roots that old Android
        // versions do not know, so each must come to the platform's result, and the group is checked
        // where they connect.
        String[][] hosts = {
            { "https://" + argOr(args, "calendarLiveTlsPqHost", "www.cloudflare.com") + "/", "X25519MLKEM768" },
            { "https://" + argOr(args, "calendarLiveTlsClassicalHost", "github.com") + "/", "X25519" },
        };
        for (String[] host : hosts) {
            String app = outcome(bundled, host[0]);
            String before = outcome(platform, host[0]);
            Log.i(TAG, host[0] + " bundled=" + app + " platform=" + before);
            assertEquals(host[0], before.startsWith("ok"), app.startsWith("ok"));
            if (app.startsWith("ok")) {
                assertTrue(app, app.endsWith(" " + host[1]));
                assertTrue(app, app.startsWith("ok h2 "));
            }
        }
        // The same result over both libraries for good and bad servers.
        String[] urls = {
            "https://sha256.badssl.com/", "https://ecc256.badssl.com/", "https://ecc384.badssl.com/", "https://rsa2048.badssl.com/",
            "https://rsa4096.badssl.com/", "https://static-rsa.badssl.com/", "https://tls-v1-2.badssl.com:1012/",
            "https://tls-v1-0.badssl.com:1010/", "https://tls-v1-1.badssl.com:1011/", "https://3des.badssl.com/", "https://dh2048.badssl.com/",
            "https://expired.badssl.com/", "https://wrong.host.badssl.com/", "https://self-signed.badssl.com/",
            "https://untrusted-root.badssl.com/", "https://incomplete-chain.badssl.com/", "https://revoked.badssl.com/",
            "https://sha1-intermediate.badssl.com/", "https://cbc.badssl.com/", "https://mozilla-old.badssl.com/",
        };
        ClassicalRetry retry = (ClassicalRetry) bundled.eventListenerFactory();
        List<String> differences = new ArrayList<>();
        for (String url : urls) {
            String a = outcome(bundled, url);
            String b = outcome(platform, url);
            Log.i(TAG, "parity " + url + " bundled=" + a + (retry.classical(okhttp3.HttpUrl.get(url).host()) ? " (after the retry without ML-KEM)" : "") + " platform=" + b);
            if (a.startsWith("ok") != b.startsWith("ok")) differences.add(url + " bundled=" + a + " platform=" + b);
        }
        assertEquals(Collections.emptyList(), differences);
    }

    // ------------------------------------------------------------ helpers

    private static String argOr(Bundle args, String name, String fallback) {
        String value = args.getString(name);
        return value == null || value.isEmpty() ? fallback : value;
    }

    /** The app's client as it was before the bundled library: the platform's TLS with the same guard. */
    private static OkHttpClient platform() throws Exception {
        OkHttpClient app = CertificateBlocklist.guard(new OkHttpClient.Builder()).build();
        TlsProvider.Choice choice = TlsProvider.choose(app.x509TrustManager(), () -> {
            throw new UnsatisfiedLinkError("the platform's TLS, for comparison");
        });
        assertFalse(choice.bundled);
        return new OkHttpClient.Builder().sslSocketFactory(choice.factory, app.x509TrustManager()).build();
    }

    /** True when the client's connections go through the bundled library (with the retry without ML-KEM). */
    private static boolean bundled(OkHttpClient client) {
        return client.sslSocketFactory() instanceof ClassicalRetry.Factory
            && Conscrypt.isConscrypt(((ClassicalRetry.Factory) client.sslSocketFactory()).bundled());
    }

    private static String outcome(OkHttpClient client, String url) {
        AtomicReference<String> group = new AtomicReference<>();
        try (Response response = withGroup(client, group)
                .newCall(new Request.Builder().url(url).head().build()).execute()) {
            return "ok " + response.protocol() + " " + response.handshake().tlsVersion() + " " + response.handshake().cipherSuite() + " " + group.get();
        } catch (IOException e) {
            return "fail " + causes(e);
        }
    }

    private static OkHttpClient loopback(OkHttpClient.Builder builder, AtomicReference<String> group) {
        builder.dns(host -> Collections.singletonList(InetAddress.getLoopbackAddress()))
            .protocols(Collections.singletonList(Protocol.HTTP_1_1))
            .retryOnConnectionFailure(false)
            .connectionPool(new ConnectionPool(0, 1, TimeUnit.SECONDS));
        OkHttpClient client = builder.build();
        return group != null ? withGroup(client, group) : client;
    }

    private static int get(OkHttpClient client, String host, int port) throws IOException {
        try (Response response = client.newCall(new Request.Builder().url("https://" + host + ":" + port + "/").build()).execute()) {
            assertEquals("ok", response.body().string());
            return response.code();
        }
    }

    /** {@code client} noting the key exchange group of each connection it uses (a network interceptor, so the app's event listener stays). */
    private static OkHttpClient withGroup(OkHttpClient client, AtomicReference<String> group) {
        return client.newBuilder().addNetworkInterceptor(chain -> {
            Socket socket = chain.connection().socket();
            boolean bundled = socket instanceof SSLSocket && Conscrypt.isConscrypt((SSLSocket) socket);
            group.set(bundled ? Conscrypt.getGroupName((SSLSocket) socket) : "(platform)");
            return chain.proceed(chain.request());
        }).build();
    }

    private static List<String> causes(Throwable e) {
        List<String> messages = new ArrayList<>();
        for (Throwable t = e; t != null; t = t.getCause()) messages.add(t.getClass().getSimpleName() + ": " + t.getMessage());
        return messages;
    }

    /** The platform's own trust manager over a key store holding only {@code certificate}. */
    private static X509TrustManager trusting(X509Certificate certificate) throws Exception {
        KeyStore store = KeyStore.getInstance(KeyStore.getDefaultType());
        store.load(null, null);
        store.setCertificateEntry("test", certificate);
        TrustManagerFactory factory = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm());
        factory.init(store);
        for (TrustManager manager : factory.getTrustManagers()) {
            if (manager instanceof X509TrustManager) return (X509TrustManager) manager;
        }
        throw new AssertionError("no X509TrustManager");
    }

    private static X509Certificate pem(String text) throws Exception {
        return pemChain(text)[0];
    }

    private static X509Certificate[] pemChain(String text) throws Exception {
        Collection<? extends Certificate> all = CertificateFactory.getInstance("X.509")
            .generateCertificates(new ByteArrayInputStream(text.getBytes(StandardCharsets.US_ASCII)));
        X509Certificate[] chain = all.toArray(new X509Certificate[0]);
        assertTrue(chain.length > 0);
        return chain;
    }

    private static PrivateKey key(String text) throws Exception {
        String body = text.replaceAll("-----[A-Z ]+-----", "").replaceAll("\\s", "");
        return KeyFactory.getInstance("EC").generatePrivate(new PKCS8EncodedKeySpec(Base64.decode(body, Base64.DEFAULT)));
    }

    /**
     * A TLS server on the loopback interface, on the bundled library,
     * answering each request with "ok". {@code groups} limits the key
     * exchange groups it accepts (null: the library's defaults).
     */
    private static final class TestServer implements AutoCloseable {
        private final SSLServerSocket socket;
        private final Thread thread;

        TestServer(String[] groups, X509Certificate[] chain, PrivateKey key) throws Exception {
            SSLContext context = SSLContext.getInstance("TLS", TlsProvider.conscrypt());
            context.init(new KeyManager[] { new OneKey(key, chain) }, null, null);
            socket = (SSLServerSocket) context.getServerSocketFactory().createServerSocket(0, 4, InetAddress.getLoopbackAddress());
            thread = new Thread(() -> {
                while (!socket.isClosed()) {
                    try (SSLSocket client = (SSLSocket) socket.accept()) {
                        if (groups != null) Conscrypt.setNamedGroups(client, groups);
                        client.setSoTimeout(10000);
                        client.startHandshake();
                        InputStream in = client.getInputStream();
                        int matched = 0;
                        byte[] end = "\r\n\r\n".getBytes(StandardCharsets.US_ASCII);
                        for (int b; matched < end.length && (b = in.read()) != -1; ) matched = b == end[matched] ? matched + 1 : (b == end[0] ? 1 : 0);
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

    /** A trust manager noting which of its checks the TLS library called, then asking the one it wraps. */
    private static final class Recording extends X509ExtendedTrustManager {
        final List<String> calls = new CopyOnWriteArrayList<>();
        private final X509TrustManager delegate;

        Recording(X509TrustManager delegate) {
            this.delegate = delegate;
        }

        @Override
        public void checkServerTrusted(X509Certificate[] chain, String authType) throws CertificateException {
            calls.add("without a host");
            delegate.checkServerTrusted(chain, authType);
        }

        @Override
        public void checkServerTrusted(X509Certificate[] chain, String authType, Socket socket) throws CertificateException {
            SSLSession session = socket instanceof SSLSocket ? ((SSLSocket) socket).getHandshakeSession() : null;
            calls.add("socket " + (session == null ? null : session.getPeerHost()));
            delegate.checkServerTrusted(chain, authType);
        }

        @Override
        public void checkServerTrusted(X509Certificate[] chain, String authType, SSLEngine engine) throws CertificateException {
            SSLSession session = engine == null ? null : engine.getHandshakeSession();
            calls.add("engine " + (session == null ? null : session.getPeerHost()));
            delegate.checkServerTrusted(chain, authType);
        }

        @Override public void checkClientTrusted(X509Certificate[] chain, String authType) throws CertificateException { throw new CertificateException("client"); }
        @Override public void checkClientTrusted(X509Certificate[] chain, String authType, Socket socket) throws CertificateException { throw new CertificateException("client"); }
        @Override public void checkClientTrusted(X509Certificate[] chain, String authType, SSLEngine engine) throws CertificateException { throw new CertificateException("client"); }
        @Override public X509Certificate[] getAcceptedIssuers() { return delegate.getAcceptedIssuers(); }
    }

    /** A key manager with one EC key and its chain. */
    private static final class OneKey extends X509ExtendedKeyManager {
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
