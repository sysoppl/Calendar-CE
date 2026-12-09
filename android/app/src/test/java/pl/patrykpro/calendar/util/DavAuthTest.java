package pl.patrykpro.calendar.util;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import org.junit.Before;
import org.junit.Test;

import java.util.List;
import java.util.Map;

import okhttp3.HttpUrl;

/** Digest and Basic for the background refresh: the RFC examples, the parser, the choice, the rules of a session. */
public class DavAuthTest {
    @Before
    public void forget() {
        DavAuth.forget();
    }

    private static DavAuth.Digest digest(String header) {
        DavAuth.Digest d = DavAuth.Digest.of(DavAuth.parse(header).get(0));
        assertNotNull(header, d);
        return d;
    }

    private static Map<String, String> params(String authorization) {
        return DavAuth.parse(authorization).get(0).params;
    }

    // ---------------------------------------------------------------------
    // The examples of the RFCs

    @Test
    public void answersTheRfc2617Example() {
        DavAuth.Digest c = digest("Digest realm=\"testrealm@host.com\", qop=\"auth,auth-int\", nonce=\"dcd98b7102dd2f0e8b11d0f600bfb0c093\", opaque=\"5ccc069c403ebaf9f0171e9517f40e41\"");
        String header = DavAuth.digestAuthorization("Mufasa", "Circle Of Life", "GET", "/dir/index.html", c, 1, "0a4f113b");
        Map<String, String> p = params(header);
        assertEquals("6629fae49393a05397450978507c4ef1", p.get("response"));
        assertEquals("Mufasa", p.get("username"));
        assertEquals("/dir/index.html", p.get("uri"));
        assertEquals("5ccc069c403ebaf9f0171e9517f40e41", p.get("opaque"));
        assertEquals("00000001", p.get("nc"));
        assertEquals("0a4f113b", p.get("cnonce"));
        // Tokens, never quoted (RFC 7616 §3.4).
        assertTrue(header.contains("algorithm=MD5, "));
        assertTrue(header.contains("qop=auth, nc=00000001, "));
    }

    private static final String RFC7616 = "realm=\"http-auth@example.org\", qop=\"auth, auth-int\", nonce=\"7ypf/xlj9XXwfDPEoM4URrv/xwf94BcCAzFZH4GiTo0v\", opaque=\"FQhe/qaU925kfnzjCev0ciny7QMkPqMAFRtzCUYo5tdS\"";
    private static final String CNONCE = "f2/wE4q74E6zIJEtWaHKaf5wv/H5QzzpXusqGemxURZJ";

    @Test
    public void answersTheRfc7616ExampleWithMd5AndSha256() {
        // The password the example's hashes were made with: "of" in lower case (erratum 4495 notwithstanding).
        String md5 = DavAuth.digestAuthorization("Mufasa", "Circle of Life", "GET", "/dir/index.html", digest("Digest " + RFC7616 + ", algorithm=MD5"), 1, CNONCE);
        assertEquals("8ca523f5e9506fed4657c9700eebdbec", params(md5).get("response"));
        String sha = DavAuth.digestAuthorization("Mufasa", "Circle of Life", "GET", "/dir/index.html", digest("Digest " + RFC7616 + ", algorithm=SHA-256"), 1, CNONCE);
        assertEquals("753927fa0e85d155564e2e272a28d1802ca10daf4496794697cf8db5856cb6c1", params(sha).get("response"));
        assertEquals("SHA-256", params(sha).get("algorithm"));
    }

    @Test
    public void answersTheRfc7616Sha512256ExampleWhereTheSystemHasTheHash() {
        DavAuth.Challenge challenge = DavAuth.parse("Digest realm=\"api@example.org\", qop=\"auth\", algorithm=SHA-512-256, nonce=\"5TsQWLVdgBdmrQ0XsxbDODV+57QdFR34I9HAbC/RVvkK\", opaque=\"HRPCssKJSGjCrkzDg8OhwpzCiGPChXYjwrI2QmXDnsOS\", charset=UTF-8, userhash=true").get(0);
        DavAuth.Digest c = DavAuth.Digest.of(challenge);
        if (!DavAuth.available("SHA-512-256")) {
            // Not every Android has it: the challenge is then one the app cannot answer.
            assertNull(c);
            return;
        }
        String header = DavAuth.digestAuthorization("Jäsøn Doe", "Secret, or not?", "GET", "/doe.json", c, 1, "NTg6RKcb9boFIAS3KrFK9BGeh+iDa/sm6jUMp2wds69v");
        // The values of erratum 4897.
        assertEquals("793263caabb707a56211940d90411ea4a575adeccb7e360aeb624ed06ece9b0b", params(header).get("username"));
        assertEquals("3798d4131c277846293534c3edc11bd8a5e4cdcbff78b05db9d95eeb1cec68a5", params(header).get("response"));
        assertEquals("true", params(header).get("userhash"));
    }

    @Test
    public void answersTheRfc2069FormWithoutQop() {
        String header = DavAuth.digestAuthorization("Mufasa", "CircleOfLife", "GET", "/dir/index.html",
            digest("Digest realm=\"testrealm@host.com\", nonce=\"dcd98b7102dd2f0e8b11d0f600bfb0c093\", opaque=\"5ccc069c403ebaf9f0171e9517f40e41\""), 1, "unused");
        assertEquals("1949323746fe6a43ef61f9606e7febea", params(header).get("response"));
        assertFalse(header.contains("qop"));
        assertFalse(header.contains("cnonce"));
    }

    @Test
    public void normalisesToNfcOnlyWithCharsetUtf8() {
        String composed = "Jäsøn";
        String decomposed = "Jäsøn";
        String utf8 = "Digest realm=\"r\", qop=\"auth\", nonce=\"n\", charset=UTF-8";
        String plain = "Digest realm=\"r\", qop=\"auth\", nonce=\"n\"";
        assertEquals(response(utf8, composed), response(utf8, decomposed));
        assertNotEquals(response(plain, composed), response(plain, decomposed));
    }

    private static String response(String challenge, String user) {
        return params(DavAuth.digestAuthorization(user, "p", "GET", "/", digest(challenge), 1, "c")).get("response");
    }

    @Test
    public void quotesUserNamesAndFallsBackToAnExtValueForControlCharacters() {
        DavAuth.Digest c = digest("Digest realm=\"r\", qop=\"auth\", nonce=\"n\"");
        String header = DavAuth.digestAuthorization("a\"b\\cł", "p", "GET", "/", c, 1, "c");
        assertTrue(header, header.contains("username=\"a\\\"b\\\\cł\""));
        assertEquals("a\"b\\cł", params(header).get("username"));
        String control = DavAuth.digestAuthorization("a\nb", "p", "GET", "/", c, 1, "c");
        assertTrue(control.contains("username*=UTF-8''a%0Ab"));
        assertFalse(control.contains("\n"));
        assertEquals("0000001a", params(DavAuth.digestAuthorization("u", "p", "GET", "/", c, 0x1a, "c")).get("nc"));
    }

    @Test
    public void answersEverySessAlgorithmWithFixedVectors() {
        // No published vectors for -sess. These were made outside the code under test, the same with
        // node:crypto and with openssl dgst, as RFC 7616 §3.4.2 says: HA1 = H(H(user:realm:password):nonce:cnonce),
        // HA2 = H("GET:/"), response = H(HA1:nonce:00000001:cnonce:auth:HA2), for the RFC 7616 challenge above,
        // user "Mufasa", password "Circle of Life" and CNONCE.
        String[][] vectors = {
            {"MD5", "baaf4cd20e4141ad5e06c2e622f0a77a"},
            {"SHA-256", "160561537ce03383fb799eaa3035162f579cb3612ab7680b54288aea0bc63d3f"},
            {"SHA-512-256", "ebb6c3573de55cb0926109cd9683580cc54f935ae44dd5bf04738d4d6ccb29d2"},
        };
        for (String[] v : vectors) {
            String sess = DavAuth.digestAuthorization("Mufasa", "Circle of Life", "GET", "/", digest("Digest " + RFC7616 + ", algorithm=" + v[0] + "-sess"), 1, CNONCE);
            Map<String, String> p = params(sess);
            assertEquals(v[0] + "-sess", p.get("algorithm"));
            assertEquals(v[0], v[1], p.get("response"));
            assertEquals("auth", p.get("qop"));
            assertEquals(CNONCE, p.get("cnonce"));
        }
    }

    @Test
    public void signsForThePathAndQueryOkHttpSends() {
        assertEquals("/dav.php/calendars/anna/work/", DavAuth.requestTarget(HttpUrl.parse("https://dav.example.org/dav.php/calendars/anna/work/")));
        assertEquals("/cal/?x=1", DavAuth.requestTarget(HttpUrl.parse("https://dav.example.org/cal/?x=1")));
        assertEquals("/a%20b/", DavAuth.requestTarget(HttpUrl.parse("https://dav.example.org/a b/")));
    }

    // ---------------------------------------------------------------------
    // Reading challenges

    @Test
    public void readsSeveralChallengesWithQuotedCommasAndToken68() {
        List<DavAuth.Challenge> list = DavAuth.parse("Negotiate abc+/==, Digest realm=\"a, b\", nonce=\"n\\\"x\", qop=\"auth,auth-int\", Basic realm=\"r\", NTLM");
        assertEquals(4, list.size());
        assertEquals("negotiate", list.get(0).scheme);
        assertEquals("abc+/==", list.get(0).token68);
        assertEquals("a, b", list.get(1).params.get("realm"));
        assertEquals("n\"x", list.get(1).params.get("nonce"));
        assertEquals("auth,auth-int", list.get(1).params.get("qop"));
        assertEquals("basic", list.get(2).scheme);
        assertEquals("ntlm", list.get(3).scheme);
        // Case of names, token values, white space.
        DavAuth.Challenge c = DavAuth.parse("DIGEST  Realm = r ,NONCE=n,  Algorithm=sha-256").get(0);
        assertEquals("r", c.params.get("realm"));
        assertEquals("n", c.params.get("nonce"));
        assertEquals("SHA-256", DavAuth.Digest.of(c).algorithm);
    }

    @Test
    public void stopsAtWhatDoesNotReadRightAndKeepsWhatCameBefore() {
        assertEquals(1, DavAuth.parse("Basic realm=\"r\", Digest realm=\"unterminated").size());
        assertEquals(1, DavAuth.parse("Basic realm=\"r\", Digest realm=\"a\", realm=\"b\", nonce=\"n\"").size());
        assertEquals(0, DavAuth.parse("Digest realm=\"bad\u0001\", nonce=\"n\"").size());
        assertEquals(0, DavAuth.parse("=").size());
        assertTrue(DavAuth.parse(null).isEmpty());
        assertTrue(DavAuth.parse("").isEmpty());
    }

    @Test(timeout = 2000)
    public void readsInBoundedLinearTime() {
        StringBuilder huge = new StringBuilder("Digest realm=\"");
        while (huge.length() < DavAuth.MAX_CHALLENGE_LENGTH + 1) huge.append('a');
        assertTrue(DavAuth.parse(huge.toString()).isEmpty());
        StringBuilder many = new StringBuilder();
        for (int i = 0; i < 2000; i++) many.append("a, ");
        assertTrue(DavAuth.parse(many.toString()).size() <= 16);
        StringBuilder escapes = new StringBuilder("Digest realm=\"");
        for (int i = 0; i < 4000; i++) escapes.append("\\\"");
        assertTrue(DavAuth.parse(escapes.toString()).isEmpty());
        StringBuilder params = new StringBuilder("Digest ");
        for (int i = 0; i < 400; i++) params.append("p").append(i).append("=x, ");
        assertTrue(DavAuth.parse(params.toString()).isEmpty());
    }

    @Test
    public void takesOnlyChallengesItCanAnswer() {
        assertNull(DavAuth.Digest.of(DavAuth.parse("Digest realm=\"r\"").get(0)));
        assertNull(DavAuth.Digest.of(DavAuth.parse("Digest nonce=\"n\"").get(0)));
        assertNull(DavAuth.Digest.of(DavAuth.parse("Digest realm=\"r\", nonce=\"n\", qop=\"auth-int\"").get(0)));
        assertNull(DavAuth.Digest.of(DavAuth.parse("Digest realm=\"r\", nonce=\"n\", algorithm=SHA3-256").get(0)));
        assertNull(DavAuth.Digest.of(DavAuth.parse("Digest realm=\"r\", nonce=\"n\", algorithm=MD5-sess").get(0)));
        assertTrue(digest("Digest realm=\"r\", nonce=\"n\", stale=TRUE, qop=\"auth\"").stale);
    }

    @Test
    public void choosesTheStrongestAndBasicOnlyFromAHeaderThatReadRight() {
        DavAuth.Choice choice = DavAuth.choose(DavAuth.parse("Basic realm=\"r\", Digest realm=\"r\", nonce=\"a\", qop=\"auth\", Digest realm=\"r\", nonce=\"b\", algorithm=SHA-256, qop=\"auth\", Digest realm=\"r\", nonce=\"c\", algorithm=SHA-256"), true);
        assertEquals(DavAuth.Choice.Kind.DIGEST, choice.kind);
        assertEquals("b", choice.digest.nonce);
        DavAuth.Choice basic = DavAuth.choose(DavAuth.parse("Basic realm=\"Radicale\""), true);
        assertEquals(DavAuth.Choice.Kind.BASIC, basic.kind);
        assertEquals("Radicale", basic.realm);
        assertNull(DavAuth.choose(DavAuth.parse("Negotiate, NTLM"), true));
        assertNull(DavAuth.choose(DavAuth.parse("Digest realm=\"r\", nonce=\"n\", qop=\"auth-int\""), true));
        assertNull(DavAuth.choose(DavAuth.parse(""), true));
        // What did not read might have been Digest: no Basic.
        DavAuth.Parsed broken = DavAuth.read("Basic realm=\"r\", Digest realm=\"unterminated");
        assertFalse(broken.complete);
        assertNull(DavAuth.choose(broken.challenges, broken.complete));
        assertTrue(DavAuth.read("Basic realm=\"r\", Negotiate abc==, ").complete);
        StringBuilder huge = new StringBuilder("Basic realm=\"");
        while (huge.length() <= DavAuth.MAX_CHALLENGE_LENGTH) huge.append('a');
        assertFalse(DavAuth.read(huge.append('"').toString()).complete);
    }

    @Test
    public void takesSha256WhereTheSystemHasNoSha512256() {
        DavAuth.markMissing("SHA-512-256");
        DavAuth.Choice choice = DavAuth.choose(DavAuth.parse("Digest realm=\"r\", nonce=\"a\", qop=\"auth\", algorithm=SHA-512-256, Digest realm=\"r\", nonce=\"b\", qop=\"auth\", algorithm=SHA-256"), true);
        assertEquals("SHA-256", choice.digest.algorithm);
        assertNull(DavAuth.choose(DavAuth.parse("Digest realm=\"r\", nonce=\"a\", qop=\"auth\", algorithm=SHA-512-256"), true));
        DavAuth.forget();
        assertEquals("SHA-512-256", DavAuth.choose(DavAuth.parse("Digest realm=\"r\", nonce=\"a\", qop=\"auth\", algorithm=SHA-512-256"), true).digest.algorithm);
    }

    @Test
    public void refusesARealmOkHttpCouldNotReadAsTheServerSentIt() {
        // OkHttp reads header bytes as UTF-8 and puts U+FFFD where they are not: the realm's bytes are lost.
        assertNull(DavAuth.Digest.of(DavAuth.parse("Digest realm=\"Kalendarz J�zefa\", nonce=\"n\", qop=\"auth\"").get(0)));
        assertNull(DavAuth.Digest.of(DavAuth.parse("Digest realm=\"r\", nonce=\"n�\", qop=\"auth\"").get(0)));
        assertNotNull(DavAuth.Digest.of(DavAuth.parse("Digest realm=\"Kalendarz Józefa\", nonce=\"n\", qop=\"auth\"").get(0)));
        // Nor is Basic offered next to it taken: the server asked for Digest, which did not come through.
        assertNull(DavAuth.choose(DavAuth.parse("Basic realm=\"r\", Digest realm=\"Kalendarz J\uFFFDzefa\", nonce=\"n\", qop=\"auth\""), true));
        assertEquals(DavAuth.Choice.Kind.BASIC, DavAuth.choose(DavAuth.parse("Basic realm=\"r\", Digest realm=\"Kalendarz Józefa\", nonce=\"n\", qop=\"auth-int\""), true).kind);
    }

    // ---------------------------------------------------------------------
    // A session

    private static final HttpUrl HTTPS = HttpUrl.parse("https://dav.example.org/cal/");
    private static final HttpUrl HTTP = HttpUrl.parse("http://192.168.1.10/cal/");
    private static final String CHALLENGE = "Digest realm=\"r\", qop=\"auth\", nonce=\"n1\", opaque=\"o\"";

    private static DavAuth.Session session(String user, boolean digest) {
        return new DavAuth.Session("acc", user, "pw", digest);
    }

    private static void refused(String message, Refusing run) throws Exception {
        try {
            run.run();
            fail("Not refused");
        } catch (DavAuth.Refused expected) {
            assertEquals(message, expected.getMessage());
        }
    }

    private interface Refusing {
        void run() throws Exception;
    }

    @Test
    public void startsWithBasicOverHttpsAndWithoutCredentialsOverHttp() throws Exception {
        assertEquals("basic", session("anna", false).first("REPORT", HTTPS, null).kind);
        assertEquals("none", session("anna", false).first("REPORT", HTTP, null).kind);
        // Known to take Digest, with nothing remembered: without credentials, wherever.
        DavAuth.Attempt known = session("anna", true).first("REPORT", HTTPS, null);
        assertEquals("none", known.kind);
        assertNull(known.header);
    }

    @Test
    public void answersADigestChallengeOnceAndKeepsCountingWithTheNonce() throws Exception {
        DavAuth.Session session = session("anna", false);
        DavAuth.Budget budget = new DavAuth.Budget();
        DavAuth.Attempt basic = session.first("REPORT", HTTPS, null);
        DavAuth.Attempt signed = session.after401(basic, "REPORT", HTTPS, CHALLENGE, budget);
        assertEquals("digest", signed.kind);
        assertEquals("00000001", params(signed.header).get("nc"));
        assertEquals("/cal/", params(signed.header).get("uri"));
        // The same challenge again for the answer made for it: a wrong password.
        assertNull(session.after401(signed, "REPORT", HTTPS, CHALLENGE, budget));
        session.succeeded(signed, HTTPS);
        // A new session for the same account, user and server (one per run) signs at once, with the next count.
        DavAuth.Attempt next = session("anna", false).first("REPORT", HTTPS, null);
        assertEquals("digest", next.kind);
        assertEquals("00000002", params(next.header).get("nc"));
        // Another user, server or account: nothing known.
        assertEquals("basic", session("bert", false).first("REPORT", HTTPS, null).kind);
        assertEquals("basic", session("anna", false).first("REPORT", HttpUrl.parse("https://dav.example.org:8443/cal/"), null).kind);
        assertEquals("basic", new DavAuth.Session("acc-again", "anna", "pw", false).first("REPORT", HTTPS, null).kind);
    }

    @Test
    public void keepsCountingWhenAFreshChallengeRepeatsTheNonce() throws Exception {
        DavAuth.Session session = session("anna", false);
        DavAuth.Attempt signed = session.after401(session.first("REPORT", HTTP, null), "REPORT", HTTP, CHALLENGE, new DavAuth.Budget());
        session.succeeded(signed, HTTP);
        // The server sends the same nonce with a new 401: the count goes on, a replay it would refuse otherwise.
        DavAuth.Attempt again = session.after401(session.first("REPORT", HTTP, null), "REPORT", HTTP, CHALLENGE, new DavAuth.Budget());
        assertEquals("00000003", params(again.header).get("nc"));
    }

    @Test
    public void signsAgainOnceForAStaleNonce() throws Exception {
        DavAuth.Session session = session("anna", false);
        DavAuth.Budget budget = new DavAuth.Budget();
        DavAuth.Attempt signed = session.after401(session.first("REPORT", HTTPS, null), "REPORT", HTTPS, CHALLENGE, budget);
        session.succeeded(signed, HTTPS);
        DavAuth.Budget later = new DavAuth.Budget();
        DavAuth.Attempt old = session.first("REPORT", HTTPS, null);
        String stale = "Digest realm=\"r\", qop=\"auth\", nonce=\"n2\", opaque=\"o\", stale=true";
        DavAuth.Attempt renewed = session.after401(old, "REPORT", HTTPS, stale, later);
        assertEquals("n2", params(renewed.header).get("nonce"));
        assertEquals("00000001", params(renewed.header).get("nc"));
        // Stale again: no more tries.
        assertNull(session.after401(renewed, "REPORT", HTTPS, "Digest realm=\"r\", qop=\"auth\", nonce=\"n3\", stale=true", later));
    }

    @Test
    public void refusesBasicOverHttpWhereDigestIsKnownAndTakesItOverHttps() throws Exception {
        // The account says Digest.
        DavAuth.Session known = session("anna", true);
        refused(DavAuth.Refused.DOWNGRADE, () -> known.after401(known.first("REPORT", HTTP, null), "REPORT", HTTP, "Basic realm=\"r\"", new DavAuth.Budget()));
        // The realm took Digest in this process.
        DavAuth.Session session = session("bert", false);
        session.succeeded(session.after401(session.first("REPORT", HTTP, null), "REPORT", HTTP, CHALLENGE, new DavAuth.Budget()), HTTP);
        DavAuth.Session again = session("bert", false);
        refused(DavAuth.Refused.DOWNGRADE, () -> again.after401(again.first("REPORT", HTTP, null), "REPORT", HTTP, "Basic realm=\"r\"", new DavAuth.Budget()));
        // Also when Basic comes under another realm name (Baïkal: BaikalDAV for Digest, sabre/dav for Basic), deeper down too.
        HttpUrl deeper = HTTP.resolve("work/");
        DavAuth.Session renamed = session("bert", false);
        refused(DavAuth.Refused.DOWNGRADE, () -> renamed.after401(renamed.first("REPORT", deeper, null), "REPORT", deeper, "Basic realm=\"sabre/dav\", charset=\"UTF-8\"", new DavAuth.Budget()));
        // Over https the password is protected: Basic is taken, and goes ahead there from then on.
        DavAuth.Session secure = session("anna", true);
        DavAuth.Attempt basic = secure.after401(secure.first("REPORT", HTTPS, null), "REPORT", HTTPS, "Basic realm=\"r\"", new DavAuth.Budget());
        assertEquals("basic", basic.kind);
        secure.succeeded(basic, HTTPS);
        assertEquals("basic", session("anna", false).first("REPORT", HTTPS, null).kind);
        // The run keeps Digest for the account (only the web layer may make it forget, for an https
        // account): a plain-http address of the same host is still refused Basic.
        refused(DavAuth.Refused.DOWNGRADE, () -> secure.after401(secure.first("REPORT", HttpUrl.parse("http://dav.example.org/cal/"), null), "REPORT", HttpUrl.parse("http://dav.example.org/cal/"), "Basic realm=\"r\"", new DavAuth.Budget()));
    }

    @Test
    public void keepsTwoAccountsOnOneOriginApart() throws Exception {
        HttpUrl baikal = HttpUrl.parse("http://192.168.1.10/baikal/dav.php/calendars/anna/default/");
        HttpUrl nextcloud = HttpUrl.parse("http://192.168.1.10/nc/remote.php/dav/calendars/anna/personal/");
        DavAuth.Session first = new DavAuth.Session("acc-baikal", "anna", "pw", false);
        first.succeeded(first.after401(first.first("REPORT", baikal, null), "REPORT", baikal, "Digest realm=\"BaikalDAV\", qop=\"auth\", nonce=\"b1\"", new DavAuth.Budget()), baikal);
        // The other server's account, same user name: its Basic is no downgrade of Baïkal's Digest.
        DavAuth.Session second = new DavAuth.Session("acc-nc", "anna", "pw", false);
        DavAuth.Attempt none = second.first("REPORT", nextcloud, null);
        assertEquals("none", none.kind);
        DavAuth.Attempt basic = second.after401(none, "REPORT", nextcloud, "Basic realm=\"Nextcloud\"", new DavAuth.Budget());
        assertEquals("basic", basic.kind);
        second.succeeded(basic, nextcloud);
        // Each goes with its own at once.
        assertEquals("basic", new DavAuth.Session("acc-nc", "anna", "pw", false).first("REPORT", nextcloud, null).kind);
        DavAuth.Attempt digest = new DavAuth.Session("acc-baikal", "anna", "pw", false).first("REPORT", baikal, null);
        assertEquals("BaikalDAV", params(digest.header).get("realm"));
        assertEquals("00000002", params(digest.header).get("nc"));
    }

    @Test
    public void refusesBasicOverHttpAnywhereOnTheOriginOnceARealmOfTheAccountTookDigest() throws Exception {
        HttpUrl cal = HttpUrl.parse("http://192.168.1.10/dav.php/calendars/anna/");
        DavAuth.Session learned = session("anna", false);
        learned.succeeded(learned.after401(learned.first("REPORT", cal, null), "REPORT", cal, "Digest realm=\"BaikalDAV\", qop=\"auth\", nonce=\"b1\"", new DavAuth.Budget()), cal);
        // (a) A redirect to a part of the origin nothing is known about, then Basic for another realm: refused.
        HttpUrl elsewhere = HttpUrl.parse("http://192.168.1.10/other/");
        DavAuth.Session redirected = session("anna", false);
        DavAuth.Attempt there = redirected.first("REPORT", elsewhere, redirected.first("REPORT", cal, null));
        refused(DavAuth.Refused.DOWNGRADE, () -> redirected.after401(there, "REPORT", elsewhere, "Basic realm=\"other\"", new DavAuth.Budget()));
        // (b) A made-up Digest realm first (a 401 notes nothing), then Basic: refused.
        DavAuth.Session forged = session("anna", false);
        DavAuth.Budget budget = new DavAuth.Budget();
        DavAuth.Attempt fake = forged.after401(forged.first("REPORT", cal, null), "REPORT", cal, "Digest realm=\"fake\", qop=\"auth\", nonce=\"f1\"", budget);
        assertEquals("fake", params(fake.header).get("realm"));
        DavAuth.Session next = session("anna", false);
        DavAuth.Attempt again = next.first("REPORT", cal, null);
        assertEquals("BaikalDAV", params(again.header).get("realm"));
        refused(DavAuth.Refused.DOWNGRADE, () -> next.after401(again, "REPORT", cal, "Basic realm=\"x\"", new DavAuth.Budget()));
        // Nor do a few made-up realms push out the one that took Digest.
        for (int i = 0; i < 12; i++) {
            DavAuth.Session s = session("anna", false);
            s.after401(s.first("REPORT", cal, null), "REPORT", cal, "Digest realm=\"fake" + i + "\", qop=\"auth\", nonce=\"f\"", new DavAuth.Budget());
        }
        DavAuth.Session last = session("anna", false);
        refused(DavAuth.Refused.DOWNGRADE, () -> last.after401(DavAuth.NONE, "REPORT", elsewhere, "Basic realm=\"x\"", new DavAuth.Budget()));
    }

    @Test
    public void keepsBasicWhereItGotThroughBeforeDigestWasTakenOnTheOrigin() throws Exception {
        // One account, two parts of one origin: Basic got through under /nc/ first, then Digest under /dav.php/.
        HttpUrl nc = HttpUrl.parse("http://192.168.1.10/nc/remote.php/dav/");
        HttpUrl dav = HttpUrl.parse("http://192.168.1.10/dav.php/calendars/anna/");
        DavAuth.Session session = session("anna", false);
        DavAuth.Attempt basic = session.after401(session.first("REPORT", nc, null), "REPORT", nc, "Basic realm=\"Nextcloud\"", new DavAuth.Budget());
        session.succeeded(basic, nc);
        DavAuth.Session other = session("anna", false);
        other.succeeded(other.after401(other.first("REPORT", dav, null), "REPORT", dav, "Digest realm=\"BaikalDAV\", qop=\"auth\", nonce=\"b1\"", new DavAuth.Budget()), dav);
        // Below /nc/ Basic still goes at once, and a new challenge there is answered.
        HttpUrl deeper = nc.resolve("calendars/anna/");
        assertEquals("basic", session("anna", false).first("REPORT", deeper, null).kind);
        DavAuth.Session ncAgain = session("anna", false);
        assertEquals("basic", ncAgain.after401(DavAuth.NONE, "REPORT", deeper, "Basic realm=\"Nextcloud\"", new DavAuth.Budget()).kind);
        // Anywhere else on the origin Basic is refused (what cannot be told apart from a downgrade).
        DavAuth.Session third = session("anna", false);
        HttpUrl unknown = HttpUrl.parse("http://192.168.1.10/radicale/");
        refused(DavAuth.Refused.DOWNGRADE, () -> third.after401(DavAuth.NONE, "REPORT", unknown, "Basic realm=\"Radicale\"", new DavAuth.Budget()));
    }

    @Test
    public void coversWholeSegmentsOnly() throws Exception {
        assertEquals("/dav.php/", DavAuth.directory(HttpUrl.parse("http://h/dav.php")));
        assertEquals("/dav/", DavAuth.directory(HttpUrl.parse("http://h/dav/")));
        assertEquals("/", DavAuth.directory(HttpUrl.parse("http://h:5232")));
        assertEquals("/~anna/%2F/", DavAuth.directory(HttpUrl.parse("http://h/%7eanna/%2f")));
        // Basic got through at /dav: it goes at once below it, not to /dav2 nor to the origin's root.
        HttpUrl dav = HttpUrl.parse("http://192.168.1.10/dav");
        DavAuth.Session session = session("anna", false);
        session.succeeded(session.after401(session.first("REPORT", dav, null), "REPORT", dav, "Basic realm=\"r\"", new DavAuth.Budget()), dav);
        assertEquals("basic", session("anna", false).first("REPORT", HttpUrl.parse("http://192.168.1.10/dav/cal/"), null).kind);
        assertEquals("basic", session("anna", false).first("REPORT", HttpUrl.parse("http://192.168.1.10/%64av/cal/"), null).kind);
        assertEquals("none", session("anna", false).first("REPORT", HttpUrl.parse("http://192.168.1.10/dav2/"), null).kind);
        assertEquals("none", session("anna", false).first("REPORT", HttpUrl.parse("http://192.168.1.10/"), null).kind);
        // Got through at the root: the whole origin.
        HttpUrl root = HttpUrl.parse("http://192.168.1.10:5232");
        DavAuth.Session radicale = session("bert", false);
        radicale.succeeded(radicale.after401(radicale.first("REPORT", root, null), "REPORT", root, "Basic realm=\"Radicale\"", new DavAuth.Budget()), root);
        assertEquals("basic", session("bert", false).first("REPORT", HttpUrl.parse("http://192.168.1.10:5232/bert/cal/"), null).kind);
    }

    @Test
    public void startsWithoutCredentialsAfterADigestTryWasRedirectedToAnotherOrigin() throws Exception {
        DavAuth.Session session = session("anna", false);
        DavAuth.Attempt signed = session.after401(session.first("REPORT", HTTP, null), "REPORT", HTTP, CHALLENGE, new DavAuth.Budget());
        session.succeeded(signed, HTTP);
        DavAuth.Attempt again = session.first("REPORT", HTTP, null);
        assertEquals("digest", again.kind);
        // Within the origin: signed again for the same realm. Elsewhere (http moved to https): nothing, never Basic.
        assertEquals("digest", session.first("REPORT", HTTP.resolve("/cal/work/"), again).kind);
        assertEquals("none", session.first("REPORT", HttpUrl.parse("https://192.168.1.10/cal/"), again).kind);
    }

    @Test
    public void tellsAWayOfSigningInItCannotDoFromAWrongPassword() throws Exception {
        // Nothing sent yet: the server asks for something the app does not do, or does not read right.
        DavAuth.Session session = session("anna", false);
        for (String header : new String[] {"Negotiate", "Digest realm=\"unterminated", "Basic realm=\"r\", Digest realm=\"a\", realm=\"b\", nonce=\"n\""}) {
            refused(DavAuth.Refused.UNSUPPORTED, () -> session.after401(session.first("REPORT", HTTP, null), "REPORT", HTTP, header, new DavAuth.Budget()));
        }
        // Basic sent (https) and turned down: a wrong password as before, whatever else is offered.
        assertNull(session.after401(session.first("REPORT", HTTPS, null), "REPORT", HTTPS, "Negotiate", new DavAuth.Budget()));
        assertNull(session.after401(session.first("REPORT", HTTPS, null), "REPORT", HTTPS, "Basic realm=\"r\"", new DavAuth.Budget()));
        assertNull(session.after401(session.first("REPORT", HTTPS, null), "REPORT", HTTPS, null, new DavAuth.Budget()));
        // No challenge for an account known to take Digest: not a wrong password, and no Basic.
        DavAuth.Session known = session("bert", true);
        refused(DavAuth.Refused.UNREADABLE, () -> known.after401(known.first("REPORT", HTTP, null), "REPORT", HTTP, "", new DavAuth.Budget()));
    }

    @Test
    public void sendsBasicOverHttpOnlyInAnswerToA401ThatAsksForItOrHasNoChallenge() throws Exception {
        DavAuth.Session session = session("anna", false);
        DavAuth.Attempt basic = session.after401(session.first("REPORT", HTTP, null), "REPORT", HTTP, "Basic realm=\"Radicale\"", new DavAuth.Budget());
        assertEquals("basic", basic.kind);
        // Learned from a 2xx answer only: a redirect or an error teaches nothing.
        assertEquals("none", session("anna", false).first("REPORT", HTTP, null).kind);
        session.succeeded(basic, HTTP);
        assertEquals("basic", session("anna", false).first("REPORT", HTTP, null).kind);
        // A 401 without a challenge (a server that sends none): Basic once, as before.
        DavAuth.Session other = session("carl", false);
        DavAuth.Budget budget = new DavAuth.Budget();
        DavAuth.Attempt fallback = other.after401(other.first("REPORT", HTTP, null), "REPORT", HTTP, null, budget);
        assertEquals("basic", fallback.kind);
        assertNull(other.after401(fallback, "REPORT", HTTP, null, budget));
    }

    @Test
    public void keepsTheClientNonceOfASessAlgorithmForItsNonce() throws Exception {
        DavAuth.Session session = session("anna", false);
        DavAuth.Attempt first = session.after401(session.first("REPORT", HTTPS, null), "REPORT", HTTPS, "Digest realm=\"r\", qop=\"auth\", nonce=\"n\", algorithm=MD5-sess", new DavAuth.Budget());
        session.succeeded(first, HTTPS);
        DavAuth.Attempt second = session.first("REPORT", HTTPS, null);
        assertEquals(params(first.header).get("cnonce"), params(second.header).get("cnonce"));
        assertTrue(params(first.header).get("cnonce").matches("[0-9a-f]{32}"));
    }
}
