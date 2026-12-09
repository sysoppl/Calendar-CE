package pl.patrykpro.calendar;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.fail;

import org.junit.Test;

import java.io.IOException;
import java.net.SocketTimeoutException;

import okhttp3.Headers;
import okhttp3.HttpUrl;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import pl.patrykpro.calendar.util.NoCredentials;
import pl.patrykpro.calendar.util.RawServer;

/** What the web layer is told of a failed request (src/lib/nativeHttp.ts shows it). */
public class DavHttpPluginTest {
    @Test
    public void passesTheFailuresOwnMessageOn() {
        assertEquals("timeout", DavHttpPlugin.messageOf(new SocketTimeoutException("timeout")));
    }

    @Test
    public void handsARedirectBackWithoutTheCredentialsAServerPutInIt() {
        HttpUrl base = HttpUrl.parse("https://dav.example.org/cal/");
        assertEquals("https://other.example.org/x/", DavHttpPlugin.locationOf(base, "https://ada:secret@other.example.org/x/"));
        assertEquals("https://dav.example.org/home/", DavHttpPlugin.locationOf(base, "/home/"));
        assertNull(DavHttpPlugin.locationOf(base, null));
        assertNull(DavHttpPlugin.locationOf(base, "mailto:ada@example.org"));
    }

    @Test
    public void saysAFixedTextWhereTheFailureHasNoMessageNeverItsClassName() {
        // R8 renames the app's classes in a release build ("a", "c4.a"): no use to anybody.
        assertEquals(DavHttpPlugin.NO_MESSAGE, DavHttpPlugin.messageOf(new IOException()));
        assertEquals(DavHttpPlugin.NO_MESSAGE, DavHttpPlugin.messageOf(new IllegalStateException("")));
        assertEquals("request failed", DavHttpPlugin.NO_MESSAGE);
    }

    @Test
    public void readsHeaderValuesOneCharacterPerByteAsFetchDoes() {
        // "józef" as its UTF-8 bytes, as a Digest answer from the web layer names the user.
        String bytes = "Digest username=\"jÃ³zef\", realm=\"r\"";
        assertEquals("Digest username=\"józef\", realm=\"r\"", DavHttpPlugin.headerText(bytes));
        assertEquals(bytes, DavHttpPlugin.headerBytes(DavHttpPlugin.headerText(bytes)));
        // ASCII as it is; text that is no byte string, or bytes that are no UTF-8, too.
        assertEquals("Basic YTpi", DavHttpPlugin.headerText("Basic YTpi"));
        assertEquals("Ł", DavHttpPlugin.headerText("Ł"));
        assertEquals("ó", DavHttpPlugin.headerText("ó"));
        // A challenge OkHttp read as UTF-8, as the bytes it came as.
        assertEquals("Digest realm=\"Kalendarz JÃ³zefa\"", DavHttpPlugin.headerBytes("Digest realm=\"Kalendarz Józefa\""));
    }

    @Test
    public void writesAUserNameBeyondAsciiAsItsBytesAndRefusesLineBreaks() {
        Headers.Builder headers = new Headers.Builder();
        DavHttpPlugin.addHeader(headers, "Authorization", "Digest username=\"jÃ³zef\"");
        DavHttpPlugin.addHeader(headers, "Depth", "1");
        Headers built = headers.build();
        assertEquals("Digest username=\"józef\"", built.get("Authorization"));
        assertEquals("1", built.get("Depth"));
        for (String bad : new String[] {"a\r\nX-Evil: 1", "a\nb", "jÃ³\r\nX: y", "\u0000"}) {
            try {
                DavHttpPlugin.addHeader(new Headers.Builder(), "Authorization", bad);
                fail("Took " + bad);
            } catch (IllegalArgumentException expected) {
            }
        }
    }

    @Test(timeout = 10000)
    public void tellsTheWebLayerTheRequestTargetOkHttpSends() throws Exception {
        // The web view's URL keeps '|' (and, in some engines, '^'); OkHttp escapes them. A Digest answer must name what is sent.
        assertEquals("/cal/a%7Cb%5E%zz.ics?x=1", DavHttpPlugin.targetOf("https://dav.example.org/cal/a|b^%zz.ics?x=1"));
        assertEquals("/cal/", DavHttpPlugin.targetOf("https://ada:secret@dav.example.org/cal/"));
        assertNull(DavHttpPlugin.targetOf("mailto:ada@example.org"));
        RawServer.Script answer = c -> {
            c.readRequest();
            c.write("HTTP/1.1 204 No Content\r\nContent-Length: 0\r\n\r\n");
        };
        try (RawServer raw = new RawServer(answer)) {
            String url = raw.url("/cal/a|b%zz^.ics?q=x|y");
            try (Response res = new OkHttpClient().newCall(new Request.Builder().url(NoCredentials.parse(url)).build()).execute()) {
                assertEquals(204, res.code());
            }
            assertEquals("GET " + DavHttpPlugin.targetOf(url) + " HTTP/1.1", raw.requests.get(0));
        }
    }
}
