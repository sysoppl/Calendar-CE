package pl.patrykpro.calendar.util;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import org.junit.Test;

import java.io.EOFException;
import java.io.IOException;
import java.io.InputStream;
import java.io.InterruptedIOException;
import java.io.OutputStream;
import java.net.ConnectException;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketException;
import java.net.SocketTimeoutException;
import java.net.UnknownHostException;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicInteger;

import javax.net.ssl.SSLHandshakeException;
import javax.net.ssl.SSLPeerUnverifiedException;

import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Protocol;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;

/**
 * The retry without ML-KEM (ClassicalRetry) against a middlebox on the
 * loopback interface that resets a connection whose first message is larger
 * than it can take, in front of the bundled library's test server
 * (TlsProviderTest.TestServer).
 */
public class ClassicalRetryTest {
    private final List<String> warnings = new CopyOnWriteArrayList<>();

    @Test(timeout = 30000)
    public void aServerThatResetsTheHybridHandshakeGetsTheClassicalGroups() throws Exception {
        ClassicalRetry retry = new ClassicalRetry(host -> false, warnings::add);
        try (TlsProviderTest.TestServer server = new TlsProviderTest.TestServer(null);
             Middlebox box = new Middlebox(server.port(), 1000, false)) {
            OkHttpClient client = client(retry);
            assertEquals("ok", get(client, box.port()));
            assertEquals("X25519", server.group.get());
            assertEquals(1, box.large.get());
            assertEquals(1, box.small.get());
            assertTrue(retry.classical("localhost"));
            // The host keeps the classical groups: the next connection does not offer the hybrid one again.
            client.connectionPool().evictAll();
            assertEquals("ok", get(client, box.port()));
            assertEquals(1, box.large.get());
            assertEquals(2, box.small.get());
        }
        assertEquals(1, warnings.size());
        assertFalse(warnings.get(0), warnings.get(0).contains("localhost"));
        assertTrue(warnings.get(0), warnings.get(0).contains("SocketException"));
    }

    @Test(timeout = 30000)
    public void aTolerantServerKeepsTheHybridGroup() throws Exception {
        ClassicalRetry retry = new ClassicalRetry(host -> false, warnings::add);
        try (TlsProviderTest.TestServer server = new TlsProviderTest.TestServer(null);
             Middlebox box = new Middlebox(server.port(), Integer.MAX_VALUE, false)) {
            assertEquals("ok", get(client(retry), box.port()));
            assertEquals("X25519MLKEM768", server.group.get());
            assertEquals(1, box.small.get());
        }
        assertFalse(retry.classical("localhost"));
        assertEquals(Collections.emptyList(), warnings);
    }

    @Test(timeout = 30000)
    public void aWriteGoesOnceSinceNothingWasSentBeforeTheRetry() throws Exception {
        ClassicalRetry retry = new ClassicalRetry(host -> false, warnings::add);
        try (TlsProviderTest.TestServer server = new TlsProviderTest.TestServer(null);
             Middlebox box = new Middlebox(server.port(), 1000, false)) {
            OkHttpClient writes = client(retry).newBuilder().retryOnConnectionFailure(false).build();
            Request put = new Request.Builder().url("https://localhost:" + box.port() + "/event.ics")
                .put(RequestBody.create("BEGIN:VCALENDAR", MediaType.parse("text/calendar"))).build();
            try (Response response = writes.newCall(put).execute()) {
                assertEquals(200, response.code());
            }
            assertEquals(1, server.requests.get());
            assertEquals(1, box.large.get());
        }
    }

    @Test(timeout = 30000)
    public void hostsThatForbidPlainHttpGetNoRetry() throws Exception {
        ClassicalRetry retry = new ClassicalRetry(host -> host.equals("localhost"), warnings::add);
        try (TlsProviderTest.TestServer server = new TlsProviderTest.TestServer(null);
             Middlebox box = new Middlebox(server.port(), 1000, false)) {
            try {
                get(client(retry), box.port());
                fail("connected");
            } catch (IOException expected) {
                // As it should: a broken-off handshake with a host that may not get the retry is an error.
            }
            assertEquals(1, box.large.get());
            assertEquals(0, box.small.get());
        }
        assertFalse(retry.classical("localhost"));
        assertEquals(Collections.emptyList(), warnings);
    }

    @Test(timeout = 30000)
    public void aCertificateErrorIsNoReasonForARetry() throws Exception {
        ClassicalRetry retry = new ClassicalRetry(host -> false, warnings::add);
        X509Certificate[] blocked = { TlsProviderTest.pem(TlsProviderTest.SERVER_CERT), CertificateBlocklistTest.pem(CertificateBlocklistTest.COMPROMISED_INTERMEDIATE) };
        try (TlsProviderTest.TestServer server = new TlsProviderTest.TestServer(null, blocked);
             Middlebox box = new Middlebox(server.port(), Integer.MAX_VALUE, false)) {
            try {
                get(client(retry), box.port());
                fail("connected");
            } catch (IOException expected) {
                assertTrue(String.valueOf(expected), String.valueOf(expected).contains("blocked certificate"));
            }
            assertEquals(1, box.small.get());
        }
        assertFalse(retry.classical("localhost"));
        assertEquals(Collections.emptyList(), warnings);
    }

    @Test(timeout = 30000)
    public void aFailureAfterTheRequestWasSentIsNoReasonForARetry() throws Exception {
        ClassicalRetry retry = new ClassicalRetry(host -> false, warnings::add);
        try (TlsProviderTest.TestServer server = new TlsProviderTest.TestServer(null);
             Middlebox box = new Middlebox(server.port(), Integer.MAX_VALUE, false)) {
            server.resetAfterRequest = true;
            OkHttpClient writes = client(retry).newBuilder().retryOnConnectionFailure(false).build();
            Request put = new Request.Builder().url("https://localhost:" + box.port() + "/event.ics")
                .put(RequestBody.create("BEGIN:VCALENDAR", MediaType.parse("text/calendar"))).build();
            try (Response response = writes.newCall(put).execute()) {
                fail("answered " + response.code());
            } catch (IOException expected) {
                // The request may have been carried out; it is not sent again.
            }
            assertEquals(1, server.requests.get());
            assertEquals(1, box.small.get());
        }
        assertFalse(retry.classical("localhost"));
        assertEquals(Collections.emptyList(), warnings);
    }

    @Test(timeout = 30000)
    public void whenTheClassicalTryFailsTooTheHostIsForgotten() throws Exception {
        ClassicalRetry retry = new ClassicalRetry(host -> false, warnings::add);
        try (TlsProviderTest.TestServer server = new TlsProviderTest.TestServer(null);
             Middlebox box = new Middlebox(server.port(), 1000, true)) {
            try {
                get(client(retry), box.port());
                fail("connected");
            } catch (IOException expected) {
                // The error of the second try.
            }
            assertEquals(1, box.large.get());
            assertEquals(1, box.small.get());
        }
        assertFalse(retry.classical("localhost"));
    }

    @Test
    public void onlyErrorsOfTheHandshakeItselfLeadToARetry() {
        assertTrue(ClassicalRetry.brokenOff(new SocketException("Connection reset")));
        assertTrue(ClassicalRetry.brokenOff(new EOFException()));
        assertTrue(ClassicalRetry.brokenOff(new SSLHandshakeException("handshake_failure")));
        assertFalse(ClassicalRetry.brokenOff((IOException) new SSLHandshakeException("untrusted").initCause(new CertificateException("Trust anchor for certification path not found."))));
        assertFalse(ClassicalRetry.brokenOff(new SSLPeerUnverifiedException("Hostname localhost not verified")));
        assertFalse(ClassicalRetry.brokenOff(new SocketTimeoutException("Read timed out")));
        assertFalse(ClassicalRetry.brokenOff(new InterruptedIOException("timeout")));
        assertFalse(ClassicalRetry.brokenOff(new ConnectException("Connection refused")));
        assertFalse(ClassicalRetry.brokenOff(new UnknownHostException("example.invalid")));
        assertFalse(ClassicalRetry.brokenOff(new IOException("unexpected end of stream")));
    }

    @Test
    public void theSocketsOfAClassicalHostOfferNoMlKem() throws Exception {
        ClassicalRetry retry = new ClassicalRetry(host -> false, warnings::add);
        TlsProvider.Choice choice = TlsProvider.choose(new TlsProviderTest.HostAware(), TlsProvider::conscrypt, retry);
        assertNotNull(choice.retry);
        assertTrue(choice.factory instanceof ClassicalRetry.Factory);
        assertEquals(java.util.Arrays.asList("X25519", "P-256", "P-384"), java.util.Arrays.asList(ClassicalRetry.CLASSICAL_GROUPS));
    }

    // ------------------------------------------------------------ helpers

    /** A client like the app's: the bundled library with the guard over a host-aware platform stand-in, and the retry. */
    private static OkHttpClient client(ClassicalRetry retry) throws Exception {
        CertificateBlocklist.Guard guard = new CertificateBlocklist.Guard(new TlsProviderTest.HostAware(), CertificateBlocklist.BLOCKED_SPKI_SHA256);
        TlsProvider.Choice choice = TlsProvider.choose(guard, TlsProvider::conscrypt, retry);
        assertTrue(choice.bundled);
        return new OkHttpClient.Builder()
            .sslSocketFactory(choice.factory, guard)
            .addInterceptor(choice.retry)
            .eventListenerFactory(choice.retry)
            .dns(host -> Collections.singletonList(InetAddress.getLoopbackAddress()))
            .protocols(Collections.singletonList(Protocol.HTTP_1_1))
            .build();
    }

    private static String get(OkHttpClient client, int port) throws IOException {
        try (Response response = client.newCall(new Request.Builder().url("https://localhost:" + port + "/").build()).execute()) {
            return response.body().string();
        }
    }

    /**
     * Resets (RST) a connection whose first TLS record is larger than
     * {@code limit} bytes, as an intolerant middlebox does, and passes the
     * others on to the server at {@code target}; {@code resetAll} resets every
     * connection.
     */
    static final class Middlebox implements AutoCloseable {
        final AtomicInteger large = new AtomicInteger();
        final AtomicInteger small = new AtomicInteger();
        private final ServerSocket socket;
        private final Thread thread;

        Middlebox(int target, int limit, boolean resetAll) throws IOException {
            socket = new ServerSocket(0, 8, InetAddress.getLoopbackAddress());
            thread = new Thread(() -> {
                while (!socket.isClosed()) {
                    try {
                        Socket client = socket.accept();
                        byte[] first = firstRecord(client.getInputStream());
                        boolean tooLarge = first.length > limit;
                        (tooLarge ? large : small).incrementAndGet();
                        if (tooLarge || resetAll) {
                            client.setSoLinger(true, 0);
                            client.close();
                            continue;
                        }
                        Socket upstream = new Socket(InetAddress.getLoopbackAddress(), target);
                        upstream.getOutputStream().write(first);
                        pump(client, upstream);
                        pump(upstream, client);
                    } catch (IOException ignored) {
                        // Closed.
                    }
                }
            });
            thread.setDaemon(true);
            thread.start();
        }

        private static byte[] firstRecord(InputStream in) throws IOException {
            byte[] header = readFully(in, 5);
            int length = ((header[3] & 0xff) << 8) | (header[4] & 0xff);
            byte[] body = readFully(in, length);
            byte[] all = new byte[5 + length];
            System.arraycopy(header, 0, all, 0, 5);
            System.arraycopy(body, 0, all, 5, length);
            return all;
        }

        private static byte[] readFully(InputStream in, int n) throws IOException {
            byte[] buffer = new byte[n];
            for (int read = 0; read < n; ) {
                int r = in.read(buffer, read, n - read);
                if (r < 0) throw new EOFException();
                read += r;
            }
            return buffer;
        }

        private static void pump(Socket from, Socket to) {
            Thread t = new Thread(() -> {
                byte[] buffer = new byte[8192];
                try (InputStream in = from.getInputStream(); OutputStream out = to.getOutputStream()) {
                    for (int n; (n = in.read(buffer)) != -1; ) out.write(buffer, 0, n);
                } catch (IOException ignored) {
                    // One side closed.
                } finally {
                    try {
                        to.close();
                        from.close();
                    } catch (IOException ignored) {
                        // Closed already.
                    }
                }
            });
            t.setDaemon(true);
            t.start();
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
}
