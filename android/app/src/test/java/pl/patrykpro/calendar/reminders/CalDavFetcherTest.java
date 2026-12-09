package pl.patrykpro.calendar.reminders;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import org.junit.Before;
import org.junit.Test;

import java.io.Closeable;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;

import okhttp3.HttpUrl;
import okhttp3.OkHttpClient;
import pl.patrykpro.calendar.util.BoundedBody;
import pl.patrykpro.calendar.util.CertificateBlocklistTest;
import pl.patrykpro.calendar.util.CleartextPassword;
import pl.patrykpro.calendar.util.DavAuth;
import pl.patrykpro.calendar.util.RawServer;
import pl.patrykpro.calendar.util.TlsProviderTest;

public class CalDavFetcherTest {
    /** What the background refresh learned about servers stays in the process: every test starts without it. */
    @Before
    public void forget() {
        DavAuth.forget();
    }


    @Test
    public void theClientRefusesTheBlockedCertificates() {
        assertTrue(CertificateBlocklistTest.guarded(CalDavFetcher.CLIENT));
    }

    @Test
    public void theClientUsesTheBundledTlsLibrary() {
        assertTrue(TlsProviderTest.bundled(CalDavFetcher.CLIENT));
    }

    @Test(timeout = 5000)
    public void anAnswerWithADoctypeIsRefusedBeforeItIsParsed() {
        StringBuilder laughs = new StringBuilder("<?xml version=\"1.0\"?>\n<!DOCTYPE lolz [\n <!ENTITY lol \"lol\">\n");
        laughs.append(" <!ENTITY lol1 \"&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;\">\n");
        for (int i = 2; i <= 9; i++) {
            laughs.append(" <!ENTITY lol").append(i).append(" \"");
            for (int j = 0; j < 10; j++) laughs.append("&lol").append(i - 1).append(';');
            laughs.append("\">\n");
        }
        laughs.append("]>\n<d:multistatus xmlns:d=\"DAV:\" xmlns:c=\"urn:ietf:params:xml:ns:caldav\"><d:response><d:propstat><d:prop>"
            + "<c:calendar-data>&lol9;</c:calendar-data></d:prop></d:propstat></d:response></d:multistatus>");
        try {
            CalDavFetcher.parseCalendarData(laughs.toString());
            fail("A billion laughs were parsed");
        } catch (IOException expected) {
            // No text of the answer in the message, as for every other bad answer.
            assertTrue(expected.getMessage().equals("Invalid multistatus"));
        }
    }

    @Test
    public void findsADoctypeOnlyWhereXmlAllowsOne() {
        assertTrue(CalDavFetcher.hasDoctype("<!DOCTYPE x><x/>"));
        assertTrue(CalDavFetcher.hasDoctype("﻿ <?xml version=\"1.0\"?><!-- a -->\n<?pi x?><!doctype x [ ]><x/>"));
        assertTrue(CalDavFetcher.hasDoctype("<?xml version=\"1.0\""));
        assertTrue(CalDavFetcher.hasDoctype("<!-- open"));
        assertFalse(CalDavFetcher.hasDoctype("<?xml version=\"1.0\" encoding=\"utf-8\"?>\n<d:multistatus xmlns:d=\"DAV:\"/>"));
        assertFalse(CalDavFetcher.hasDoctype("<d:multistatus xmlns:d=\"DAV:\"><c:calendar-data><![CDATA[DESCRIPTION:<!DOCTYPE html>]]></c:calendar-data></d:multistatus>"));
        assertFalse(CalDavFetcher.hasDoctype(""));
    }

    private static boolean followed(String from, String location) {
        HttpUrl base = HttpUrl.parse(from);
        return CalDavFetcher.sameOrigin(base, base.resolve(location));
    }

    @Test
    public void followsRedirectsOnlyWithinTheSameServer() {
        String calendar = "https://dav.example.org/calendars/anna/work/";
        // The password goes along with the request, so only the same scheme, host and port will do.
        assertTrue(followed(calendar, "/remote.php/dav/calendars/anna/work/"));
        assertTrue(followed(calendar, "https://dav.example.org/other/"));
        assertTrue(followed(calendar, "https://DAV.example.org:443/other/"));
        assertTrue(followed("http://192.168.1.10:5232/anna/", "/anna/calendar/"));

        assertFalse(followed(calendar, "https://evil.example.com/calendars/anna/work/"));
        assertFalse(followed(calendar, "https://dav.example.org.evil.example.com/"));
        assertFalse(followed(calendar, "https://sub.dav.example.org/"));
        assertFalse(followed(calendar, "//evil.example.com/x"));
        assertFalse(followed(calendar, "http://dav.example.org/calendars/anna/work/"));
        assertFalse(followed(calendar, "https://dav.example.org:8443/"));
        assertFalse(followed(calendar, "https://dav.example.org@evil.example.com/"));
        assertFalse(followed("http://192.168.1.10:5232/anna/", "http://192.168.1.11:5232/anna/"));
        assertFalse(followed("http://192.168.1.10:5232/anna/", "https://192.168.1.10:5232/anna/"));
    }

    @Test
    public void aWholeRequestHasATimeLimit() {
        // A server that sends a byte now and then, each just before the read timeout,
        // would otherwise hold the background refresh for days.
        long limit = CalDavFetcher.CLIENT.callTimeoutMillis();
        assertTrue(limit > 0);
        assertTrue(limit <= TimeUnit.MINUTES.toMillis(5));
    }

    @Test(timeout = 10000)
    public void thePasswordIsNotSentOverHttpToAPublicAddress() {
        // The background refresh would otherwise send it across the internet in clear, again and again.
        try {
            new CalDavFetcher("acc", "anna", "secret", false).events("http://93.184.215.14:9/cal/", 0, 1000);
            fail("Sent the password");
        } catch (IOException expected) {
            assertEquals(CleartextPassword.REFUSED, expected.getMessage());
        }
        // An account that signs in with Digest would first ask without credentials: not there either.
        try {
            new CalDavFetcher("acc", "anna", "secret", true).events("http://93.184.215.14:9/cal/", 0, 1000);
            fail("Asked the server");
        } catch (IOException expected) {
            assertEquals(CleartextPassword.REFUSED, expected.getMessage());
        }
    }

    @Test(timeout = 10000)
    public void anAnswerThatTricklesInIsCutOff() throws Exception {
        try (RawServer server = new RawServer(c -> {
            c.readRequest();
            c.write("HTTP/1.1 207 Multi-Status\r\nContent-Type: application/xml\r\nContent-Length: 100000\r\n\r\n");
            for (int i = 0; i < 100; i++) {
                c.write("<");
                Thread.sleep(100);
            }
        })) {
            // The client of the app with the whole-call limit scaled down to a second.
            OkHttpClient quick = CalDavFetcher.CLIENT.newBuilder().callTimeout(1, TimeUnit.SECONDS).build();
            long start = System.nanoTime();
            try {
                new CalDavFetcher("acc", "anna", "secret", false, quick).events(server.url("/cal/"), 0, 1000);
                fail("Waited for the whole answer");
            } catch (IOException expected) {
            }
            assertTrue(System.nanoTime() - start < TimeUnit.SECONDS.toNanos(3));
        }
    }

    @Test(timeout = 20000)
    public void refusesAnAnswerFarLargerThanTenWeeksOfACalendar() throws Exception {
        byte[] body = new byte[9 * 1024 * 1024];
        Arrays.fill(body, (byte) 'x');
        try (RawServer server = new RawServer(c -> {
            c.readRequest();
            c.write("HTTP/1.1 207 Multi-Status\r\nContent-Type: application/xml\r\nContent-Length: " + body.length + "\r\n\r\n");
            c.write(body);
        })) {
            try {
                new CalDavFetcher("acc", "anna", "secret", false).tasks(server.url("/cal/"));
                fail("Accepted the answer");
            } catch (BoundedBody.TooLargeException expected) {
            }
            // Over plain http the first try goes without the password, and its answer is the answer.
            assertEquals(1, server.count("REPORT"));
        }
    }

    // ---------------------------------------------------------------------
    // Signing in

    private static final String MULTISTATUS = "<d:multistatus xmlns:d=\"DAV:\"/>";
    private static final String QUERY = "<c:calendar-query xmlns:c=\"urn:ietf:params:xml:ns:caldav\"/>";

    private static String md5(String text) throws Exception {
        StringBuilder out = new StringBuilder();
        for (byte b : MessageDigest.getInstance("MD5").digest(text.getBytes(StandardCharsets.UTF_8))) out.append(String.format("%02x", b));
        return out.toString();
    }

    /**
     * A Digest server on the loopback interface, as Baïkal's: MD5, qop=auth,
     * one nonce at a time, stale=true for a right answer to an old one, the
     * uri compared with the request's target. The answer is checked with
     * hashing of its own. {@code basic}: a server that takes Basic only.
     */
    private static final class Server implements Closeable {
        private RawServer raw;
        private final String user;
        private final String password;
        private volatile boolean basic;
        private volatile String nonce = "n1";
        private final Set<String> old = ConcurrentHashMap.newKeySet();
        /** Location of a redirect for this path, if any. */
        private final Map<String, String> moved = new ConcurrentHashMap<>();
        /** Whether a redirect is answered only to a request that signed in right (else to any). */
        private volatile boolean movedAfterSignIn;
        /** An answer to a request without credentials instead of the challenge, if any ("503 Unavailable"). */
        private volatile String anonymous;
        /** The challenge instead of the server's own, if any. */
        private volatile String challengeOverride;

        Server(String user, String password, boolean basic) throws IOException {
            this.user = user;
            this.password = password;
            this.basic = basic;
            RawServer.Script script = c -> {
                String line;
                while ((line = c.readRequest()) != null) c.write(answer(line, this.raw.header(this.raw.heads.size() - 1, "Authorization")));
            };
            this.raw = new RawServer(script, script, script, script, script, script, script, script);
        }

        String url(String path) {
            return raw.url(path);
        }

        /** The Authorization of the i-th request, as its bytes went (one character per byte); null for none. */
        String authorization(int i) {
            return raw.header(i, "Authorization");
        }

        int requests() {
            return raw.requests.size();
        }

        void expire() {
            old.add(nonce);
            nonce = nonce + "x";
        }

        private String challenge(boolean stale) {
            return basic ? "Basic realm=\"BaikalDAV\"" : "Digest realm=\"BaikalDAV\",qop=\"auth\",nonce=\"" + nonce + "\",opaque=\"op\"" + (stale ? ",stale=true" : "");
        }

        private String answer(String line, String auth) throws Exception {
            String method = line.split(" ")[0];
            String target = line.split(" ")[1];
            String to = moved.get(target);
            if (to != null && !movedAfterSignIn) return "HTTP/1.1 301 Moved\r\nLocation: " + to + "\r\nContent-Length: 0\r\n\r\n";
            if (auth == null && anonymous != null) return "HTTP/1.1 " + anonymous + "\r\nContent-Length: 0\r\n\r\n";
            String bytesOfUser = new String(user.getBytes(StandardCharsets.UTF_8), StandardCharsets.ISO_8859_1);
            boolean right;
            boolean stale = false;
            if (basic) {
                String expected = okhttp3.Credentials.basic(user, password, StandardCharsets.UTF_8);
                right = expected.equals(auth);
            } else if (auth != null && auth.startsWith("Digest ")) {
                Map<String, String> p = DavAuth.parse(auth).get(0).params;
                if (!target.equals(p.get("uri"))) return "HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\n\r\n";
                String ha1 = md5(user + ":BaikalDAV:" + password);
                String ha2 = md5(method + ":" + p.get("uri"));
                right = md5(ha1 + ":" + p.get("nonce") + ":" + p.get("nc") + ":" + p.get("cnonce") + ":auth:" + ha2).equals(p.get("response"))
                    && bytesOfUser.equals(p.get("username")) && "op".equals(p.get("opaque")) && "auth".equals(p.get("qop"));
                if (right && !nonce.equals(p.get("nonce"))) {
                    stale = old.contains(p.get("nonce"));
                    right = false;
                }
            } else {
                right = false;
            }
            if (!right) return "HTTP/1.1 401 Unauthorized\r\nWWW-Authenticate: " + (challengeOverride != null ? challengeOverride : challenge(stale)) + "\r\nContent-Length: 0\r\n\r\n";
            if (to != null) return "HTTP/1.1 301 Moved\r\nLocation: " + to + "\r\nContent-Length: 0\r\n\r\n";
            return "HTTP/1.1 207 Multi-Status\r\nContent-Type: application/xml\r\nContent-Length: " + MULTISTATUS.length() + "\r\n\r\n" + MULTISTATUS;
        }

        @Override
        public void close() throws IOException {
            raw.close();
        }
    }

    @Test(timeout = 20000)
    public void signsInToADigestServerWithoutEverSendingItThePasswordInClear() throws Exception {
        try (Server server = new Server("józef", "hasło", false)) {
            assertEquals(MULTISTATUS, new CalDavFetcher("acc", "józef", "hasło", false).fetch(server.url("/cal/"), QUERY));
            // Plain http, nothing known: without credentials, then Digest.
            assertEquals(2, server.requests());
            assertNull(server.authorization(0));
            String signed = server.authorization(1);
            assertTrue(signed, signed.startsWith("Digest "));
            // The user name as its UTF-8 bytes, quoted.
            assertTrue(signed, signed.contains("username=\"jÃ³zef\""));

            // The next run (a new fetcher) signs at once, with the next count.
            new CalDavFetcher("acc", "józef", "hasło", false).fetch(server.url("/cal/"), QUERY);
            assertEquals(3, server.requests());
            assertEquals("00000002", DavAuth.parse(server.authorization(2)).get(0).params.get("nc"));

            // A stale nonce costs one more request, not an error.
            server.expire();
            assertEquals(MULTISTATUS, new CalDavFetcher("acc", "józef", "hasło", false).fetch(server.url("/cal/"), QUERY));
            assertEquals(5, server.requests());
            assertEquals("00000001", DavAuth.parse(server.authorization(4)).get(0).params.get("nc"));
            for (int i = 0; i < server.requests(); i++) assertFalse(String.valueOf(server.authorization(i)).startsWith("Basic "));
        }
    }

    @Test(timeout = 20000)
    public void reportsAWrongPasswordToADigestServerAsBefore() throws Exception {
        try (Server server = new Server("anna", "right", false)) {
            try {
                new CalDavFetcher("acc", "anna", "wrong", false).fetch(server.url("/cal/"), QUERY);
                fail("Signed in");
            } catch (IOException expected) {
                assertEquals("HTTP 401", expected.getMessage());
            }
            assertEquals(2, server.requests());
        }
    }

    @Test(timeout = 20000)
    public void signsInWithDigestForWhereARedirectLeads() throws Exception {
        try (Server server = new Server("anna", "pw", false)) {
            server.moved.put("/.well-known/caldav", "/dav.php/cal/");
            new CalDavFetcher("acc", "anna", "pw", true).fetch(server.url("/.well-known/caldav"), QUERY);
            assertEquals("/dav.php/cal/", DavAuth.parse(server.authorization(server.requests() - 1)).get(0).params.get("uri"));
        }
    }

    @Test(timeout = 20000)
    public void neverSendsBasicForAnAccountKnownToTakeDigest() throws Exception {
        try (Server server = new Server("anna", "pw", true)) {
            try {
                new CalDavFetcher("acc", "anna", "pw", true).fetch(server.url("/cal/"), QUERY);
                fail("Sent Basic");
            } catch (DavAuth.Refused expected) {
                assertEquals(DavAuth.Refused.DOWNGRADE, expected.getMessage());
            }
            assertEquals(1, server.requests());
            assertNull(server.authorization(0));
        }
    }

    @Test(timeout = 20000)
    public void signsInToABasicServerOverHttpAfterOneTryWithoutCredentials() throws Exception {
        try (Server server = new Server("anna", "pw", true)) {
            assertEquals(MULTISTATUS, new CalDavFetcher("acc", "anna", "pw", false).fetch(server.url("/cal/"), QUERY));
            assertEquals(2, server.requests());
            assertNull(server.authorization(0));
            assertTrue(server.authorization(1).startsWith("Basic "));
            // Then at once, as before.
            new CalDavFetcher("acc", "anna", "pw", false).fetch(server.url("/cal/"), QUERY);
            assertEquals(3, server.requests());
            assertTrue(server.authorization(2).startsWith("Basic "));
        }
    }

    @Test(timeout = 20000)
    public void takesAnAnswerToARequestWithoutCredentialsAsTheAnswerAndSendsNoBasic() throws Exception {
        try (Server server = new Server("anna", "pw", false)) {
            server.anonymous = "503 Service Unavailable";
            try {
                new CalDavFetcher("acc", "anna", "pw", false).fetch(server.url("/cal/"), QUERY);
                fail("Signed in");
            } catch (IOException expected) {
                assertEquals("HTTP 503", expected.getMessage());
            }
            assertEquals(1, server.requests());
            // Later the server asks, with Digest: never Basic, before or after.
            server.anonymous = null;
            assertEquals(MULTISTATUS, new CalDavFetcher("acc", "anna", "pw", false).fetch(server.url("/cal/"), QUERY));
            for (int i = 0; i < server.requests(); i++) assertFalse(String.valueOf(server.authorization(i)).startsWith("Basic "));
            assertEquals(3, server.requests());
        }
    }

    @Test(timeout = 20000)
    public void refusesAChallengeThatDoesNotReadRightAndClosesTheAnswer() throws Exception {
        boolean[] closed = {false};
        OkHttpClient watching = CalDavFetcher.CLIENT.newBuilder().addInterceptor(chain -> {
            okhttp3.Response res = chain.proceed(chain.request());
            okhttp3.ResponseBody body = res.body();
            return res.newBuilder().body(new okhttp3.ResponseBody() {
                @Override
                public okhttp3.MediaType contentType() {
                    return body.contentType();
                }

                @Override
                public long contentLength() {
                    return body.contentLength();
                }

                @Override
                public okio.BufferedSource source() {
                    return body.source();
                }

                @Override
                public void close() {
                    closed[0] = true;
                    body.close();
                }
            }).build();
        }).build();
        try (Server server = new Server("anna", "pw", false)) {
            for (String header : new String[] {"Digest realm=\"unterminated", "Basic realm=\"r\", Digest realm=\"a\", realm=\"b\", nonce=\"n\""}) {
                server.challengeOverride = header;
                closed[0] = false;
                try {
                    new CalDavFetcher("acc", "anna", "pw", false, watching).fetch(server.url("/cal/"), QUERY);
                    fail("Signed in");
                } catch (DavAuth.Refused expected) {
                    assertEquals(DavAuth.Refused.UNSUPPORTED, expected.getMessage());
                }
                assertTrue(header, closed[0]);
            }
            // No Basic for what might have been Digest.
            for (int i = 0; i < server.requests(); i++) assertNull(server.authorization(i));
        }
    }

    @Test(timeout = 20000)
    public void keepsBasicAcrossARedirectWithinTheServer() throws Exception {
        // Apache with Basic over plain http: /dav answers 401, then 301 to /dav/ for the signed-in request.
        try (Server server = new Server("anna", "pw", true)) {
            server.movedAfterSignIn = true;
            server.moved.put("/dav", server.url("/dav/"));
            assertEquals(MULTISTATUS, new CalDavFetcher("acc", "anna", "pw", false).fetch(server.url("/dav"), QUERY));
            assertEquals(3, server.requests());
            assertNull(server.authorization(0));
            assertTrue(server.authorization(1).startsWith("Basic "));
            assertTrue(server.authorization(2).startsWith("Basic "));
        }
    }

    @Test(timeout = 20000)
    public void refusesARedirectToAnotherServerAfterSigningInWithDigest() throws Exception {
        try (Server server = new Server("anna", "pw", false); Server other = new Server("anna", "pw", false)) {
            server.movedAfterSignIn = true;
            server.moved.put("/cal/", other.url("/cal/"));
            try {
                new CalDavFetcher("acc", "anna", "pw", false).fetch(server.url("/cal/"), QUERY);
                fail("Followed");
            } catch (IOException expected) {
                assertEquals("Redirect to another server refused", expected.getMessage());
            }
            assertTrue(server.authorization(1).startsWith("Digest "));
            assertEquals(0, other.requests());
        }
    }

    @Test(timeout = 20000)
    public void sendsNothingOverHttpToAPublicName() throws Exception {
        try (Server server = new Server("anna", "pw", false)) {
            int port = HttpUrl.parse(server.url("/")).port();
            // A name that is no local one, resolving to a public address (the connections go to the test server).
            OkHttpClient publicName = CalDavFetcher.CLIENT.newBuilder()
                .dns(host -> java.util.Collections.singletonList(java.net.InetAddress.getByAddress(host, new byte[] {93, (byte) 184, (byte) 215, 14})))
                .socketFactory(new javax.net.SocketFactory() {
                    @Override
                    public java.net.Socket createSocket() {
                        return new java.net.Socket() {
                            @Override
                            public void connect(java.net.SocketAddress address, int timeout) throws IOException {
                                super.connect(new java.net.InetSocketAddress("127.0.0.1", port), timeout);
                            }
                        };
                    }

                    @Override
                    public java.net.Socket createSocket(String host, int p) {
                        throw new UnsupportedOperationException();
                    }

                    @Override
                    public java.net.Socket createSocket(String host, int p, java.net.InetAddress local, int localPort) {
                        throw new UnsupportedOperationException();
                    }

                    @Override
                    public java.net.Socket createSocket(java.net.InetAddress host, int p) {
                        throw new UnsupportedOperationException();
                    }

                    @Override
                    public java.net.Socket createSocket(java.net.InetAddress host, int p, java.net.InetAddress local, int localPort) {
                        throw new UnsupportedOperationException();
                    }
                })
                .build();
            try {
                new CalDavFetcher("acc", "anna", "pw", true, publicName).fetch("http://calendar.example.net:" + port + "/cal/", QUERY);
                fail("Sent the answer");
            } catch (IOException expected) {
                assertEquals(CleartextPassword.REFUSED, expected.getMessage());
            }
            // Not even the try without credentials went out: the fetcher holds a password (CleartextPassword.holdsPassword).
            assertEquals(0, server.requests());
        }
    }

    @Test(timeout = 20000)
    public void aServerThatMovedFromDigestToBasicOverHttpIsRefusedUntilTheAccountIsAddedAgain() throws Exception {
        try (Server server = new Server("anna", "pw", false)) {
            assertEquals(MULTISTATUS, new CalDavFetcher("acc-1", "anna", "pw", false).fetch(server.url("/cal/"), QUERY));
            server.basic = true;
            // Learned in this process, or said by the account: the password does not go as Basic over plain http.
            for (boolean hint : new boolean[] {false, true}) {
                try {
                    new CalDavFetcher("acc-1", "anna", "pw", hint).fetch(server.url("/cal/"), QUERY);
                    fail("Sent Basic");
                } catch (DavAuth.Refused expected) {
                    assertEquals(DavAuth.Refused.DOWNGRADE, expected.getMessage());
                }
            }
            int before = server.requests();
            // Removed and added again: a new account id, without the hint, in the same process.
            assertEquals(MULTISTATUS, new CalDavFetcher("acc-2", "anna", "pw", false).fetch(server.url("/cal/"), QUERY));
            assertNull(server.authorization(before));
            assertTrue(server.authorization(before + 1).startsWith("Basic "));
            for (int i = 0; i < before; i++) assertFalse(String.valueOf(server.authorization(i)).startsWith("Basic "));
        }
    }
}
