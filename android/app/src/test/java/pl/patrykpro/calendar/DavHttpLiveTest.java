package pl.patrykpro.calendar;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import org.junit.Assume;
import org.junit.Test;

import okhttp3.Headers;
import okhttp3.HttpUrl;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import pl.patrykpro.calendar.util.DavAuth;

/**
 * The DavHttp plugin's side of a Digest sign-in against a real CalDAV server
 * (see CalDavLiveTest for the configuration): the challenge goes to the web
 * layer as bytes, and the answer the web layer makes, a user name beyond ASCII
 * as its UTF-8 bytes, reaches the server as those bytes.
 */
public class DavHttpLiveTest {
    @Test
    public void carriesADigestAnswerAsTheWebLayerMakesIt() throws Exception {
        String calendar = System.getenv("CALDAV_TEST_CALENDAR2");
        Assume.assumeTrue(calendar != null && "digest".equals(System.getenv("CALDAV_TEST_AUTH")));
        String user = System.getenv("CALDAV_TEST_USER2");
        String pass = System.getenv("CALDAV_TEST_PASS2");
        HttpUrl url = HttpUrl.parse(calendar);

        String challenge;
        try (Response res = DavHttpClient.execute(propfind(url, null))) {
            assertEquals(401, res.code());
            // What src/lib/nativeHttp.ts gets.
            challenge = DavHttpPlugin.headerBytes(String.join(", ", res.headers("WWW-Authenticate")));
        }
        // What src/lib/dav/auth.ts sends back: the same text as DavAuth's, one character per byte.
        DavAuth.Digest digest = DavAuth.Digest.of(DavAuth.parse(DavHttpPlugin.headerText(challenge)).get(0));
        String answer = DavHttpPlugin.headerBytes(DavAuth.digestAuthorization(user, pass, "PROPFIND", DavAuth.requestTarget(url), digest, 1, "0123456789abcdef"));
        assertTrue(answer.chars().anyMatch(c -> c > 0x7f) || user.chars().allMatch(c -> c < 0x80));
        try (Response res = DavHttpClient.execute(propfind(url, answer))) {
            assertEquals(207, res.code());
        }
    }

    private static Request propfind(HttpUrl url, String authorization) {
        Headers.Builder headers = new Headers.Builder();
        DavHttpPlugin.addHeader(headers, "Depth", "0");
        if (authorization != null) DavHttpPlugin.addHeader(headers, "Authorization", authorization);
        return new Request.Builder().url(url).headers(headers.build())
            .method("PROPFIND", RequestBody.create("<d:propfind xmlns:d=\"DAV:\"><d:prop><d:displayname/></d:prop></d:propfind>".getBytes(), null))
            .build();
    }
}
