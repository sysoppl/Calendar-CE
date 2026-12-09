package pl.patrykpro.calendar.reminders;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import org.junit.Assume;
import org.junit.Before;
import org.junit.Test;

import java.io.IOException;

import pl.patrykpro.calendar.util.DavAuth;

/**
 * The background refresh against a real CalDAV server. Skipped unless
 * configured, with a calendar that holds at least one event:
 * <pre>
 *   CALDAV_TEST_CALENDAR=http://127.0.0.1:5232/alice/work/ CALDAV_TEST_USER=alice CALDAV_TEST_PASS=secret
 *   CALDAV_TEST_AUTH=digest|basic                          how the server takes the password
 *   CALDAV_TEST_CALENDAR2, CALDAV_TEST_USER2, CALDAV_TEST_PASS2   a second account, e.g. a user name beyond ASCII
 *   CALDAV_TEST_SWITCH=1     with CALDAV_TEST_AUTH=digest: waits (up to 3 minutes) for the server to be
 *                            switched to Basic by hand, as the refresh in one running process would meet it
 * </pre>
 */
public class CalDavLiveTest {
    private static final String QUERY = "<?xml version=\"1.0\" encoding=\"utf-8\"?>"
        + "<c:calendar-query xmlns:d=\"DAV:\" xmlns:c=\"urn:ietf:params:xml:ns:caldav\"><d:prop><c:calendar-data/></d:prop>"
        + "<c:filter><c:comp-filter name=\"VCALENDAR\"><c:comp-filter name=\"VEVENT\"/></c:comp-filter></c:filter></c:calendar-query>";

    private final String calendar = System.getenv("CALDAV_TEST_CALENDAR");
    private final String user = System.getenv("CALDAV_TEST_USER");
    private final String pass = System.getenv("CALDAV_TEST_PASS");
    private final boolean digest = "digest".equals(System.getenv("CALDAV_TEST_AUTH"));

    @Before
    public void configured() {
        Assume.assumeTrue(calendar != null);
        DavAuth.forget();
    }

    @Test
    public void readsTheCalendarWhateverTheServerAsks() throws Exception {
        assertTrue(new CalDavFetcher("live", user, pass, false).fetch(calendar, QUERY).contains("BEGIN:VEVENT"));
        // The next run of the same process, and one that knows from the configuration.
        assertTrue(new CalDavFetcher("live", user, pass, false).fetch(calendar, QUERY).contains("BEGIN:VEVENT"));
        DavAuth.forget();
        if (digest) {
            assertTrue(new CalDavFetcher("live", user, pass, true).fetch(calendar, QUERY).contains("BEGIN:VEVENT"));
        } else if (calendar.startsWith("http:")) {
            try {
                new CalDavFetcher("live", user, pass, true).fetch(calendar, QUERY);
                fail("Sent Basic over plain http for a Digest account");
            } catch (DavAuth.Refused expected) {
                assertEquals(DavAuth.Refused.DOWNGRADE, expected.getMessage());
            }
        } else {
            // Over https a server that moved to Basic is signed in to.
            assertTrue(new CalDavFetcher("live", user, pass, true).fetch(calendar, QUERY).contains("BEGIN:VEVENT"));
        }
    }

    @Test
    public void meetsAServerSwitchedFromDigestToBasic() throws Exception {
        Assume.assumeTrue(digest && "1".equals(System.getenv("CALDAV_TEST_SWITCH")));
        assertTrue(new CalDavFetcher("acc-1", user, pass, true).fetch(calendar, QUERY).contains("BEGIN:VEVENT"));
        System.out.println("CALDAV_TEST_SWITCH: switch the server to Basic now");
        okhttp3.OkHttpClient plain = new okhttp3.OkHttpClient();
        for (int i = 0; ; i++) {
            okhttp3.Request probe = new okhttp3.Request.Builder().url(calendar).method("PROPFIND", okhttp3.RequestBody.create(new byte[0])).header("Depth", "0").build();
            try (okhttp3.Response res = plain.newCall(probe).execute()) {
                String offered = String.join(",", res.headers("WWW-Authenticate")).toLowerCase(java.util.Locale.ROOT);
                if (res.code() == 401 && offered.startsWith("basic") && !offered.contains("digest")) break;
            }
            if (i > 180) fail("The server was not switched to Basic");
            Thread.sleep(1000);
        }
        if (calendar.startsWith("http:")) {
            // The same account, as the worker meets it: with the stored hint and without it.
            for (boolean hint : new boolean[] {true, false}) {
                try {
                    new CalDavFetcher("acc-1", user, pass, hint).fetch(calendar, QUERY);
                    fail("Sent Basic over plain http for an account that took Digest");
                } catch (DavAuth.Refused expected) {
                    assertEquals(DavAuth.Refused.DOWNGRADE, expected.getMessage());
                }
            }
            // Removed and added again: a new account id, no hint in the configuration.
            assertTrue(new CalDavFetcher("acc-2", user, pass, false).fetch(calendar, QUERY).contains("BEGIN:VEVENT"));
        } else {
            assertTrue(new CalDavFetcher("acc-1", user, pass, true).fetch(calendar, QUERY).contains("BEGIN:VEVENT"));
        }
    }

    @Test
    public void saysAWrongPasswordIsWrong() {
        try {
            new CalDavFetcher("live", user, "wrong", false).fetch(calendar, QUERY);
            fail("Signed in");
        } catch (IOException expected) {
            assertEquals("HTTP 401", expected.getMessage());
        }
    }

    @Test
    public void signsInASecondAccount() throws Exception {
        String other = System.getenv("CALDAV_TEST_CALENDAR2");
        Assume.assumeTrue(other != null);
        assertTrue(new CalDavFetcher("live-2", System.getenv("CALDAV_TEST_USER2"), System.getenv("CALDAV_TEST_PASS2"), digest).fetch(other, QUERY).contains("BEGIN:VEVENT"));
    }
}
