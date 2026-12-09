package pl.patrykpro.calendar.util;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.text.Normalizer;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

import okhttp3.Credentials;
import okhttp3.HttpUrl;

/**
 * How the background refresh of CalDAV reminders signs in: HTTP Basic
 * (RFC 7617) and Digest (RFC 7616, with the RFC 2617 and RFC 2069 forms
 * servers still send), by the rules of the web app's client
 * (src/lib/dav/auth.ts), which signs in for everything else the app does:
 *
 * <ul>
 * <li>Of several challenges the strongest one is taken: Digest with
 * SHA-512-256 (where the system has it), SHA-256, MD5 (qop=auth, then the
 * form without qop), then Basic.</li>
 * <li>Nothing known: Basic at once over https, as before; over plain http the
 * REPORT goes without credentials first (unless its directory took Basic), so
 * that a Digest server on the LAN never gets the password in clear. Basic goes
 * only in answer to a 401 that offers Basic and no Digest the app can answer,
 * or to one without any challenge; any other answer is the answer.</li>
 * <li>A scheme counts as learned only from a 2xx answer to a request that
 * carried it, and only then is the part of the origin noted ("/dav.php" and
 * "/dav.php/" cover what lies below them, only "/" the whole origin). What is
 * learned is kept per account (the sync configuration's {@code account}),
 * origin, user name and realm, for the life of the process.</li>
 * <li>Over plain http a challenge that offers only Basic is refused
 * ({@link Refused#DOWNGRADE}) for an account known to take Digest
 * ({@code auth: "digest"} in the sync configuration), for a realm that took
 * Digest, and wherever on the origin a realm took Digest unless Basic got
 * through there before; over https it is taken.</li>
 * <li>A challenge that is there but does not read right is
 * {@link Refused#UNSUPPORTED}, never a reason to send Basic; a 401 without
 * one where Digest is known is {@link Refused#UNREADABLE}. After Basic was
 * turned down, a 401 is a wrong password (HTTP 401) whatever else is
 * offered, except Digest.</li>
 * <li>Per address (a redirect leads to another), one more try after a fresh
 * challenge, one after {@code stale=true}; a 401 to an answer made for the
 * request's own challenge is a wrong password.</li>
 * </ul>
 *
 * Nothing here is logged; the password and HA1 stay in the {@link Session}
 * and the stack.
 */
public final class DavAuth {
    private DavAuth() {}

    /** A longer {@code WWW-Authenticate} is not read; real ones are a few hundred bytes. */
    public static final int MAX_CHALLENGE_LENGTH = 8192;
    private static final int MAX_CHALLENGES = 16;
    private static final int MAX_PARAMS = 32;
    private static final int MAX_VALUE_LENGTH = 1024;

    // ---------------------------------------------------------------------
    // Challenges

    /** One challenge of {@code WWW-Authenticate} (RFC 9110 §11.6.1); scheme and parameter names in lower case. */
    public static final class Challenge {
        public final String scheme;
        public final Map<String, String> params = new LinkedHashMap<>();
        public String token68;

        Challenge(String scheme) {
            this.scheme = scheme;
        }
    }

    private static boolean tchar(char c) {
        return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || "!#$%&'*+-.^_`|~".indexOf(c) >= 0;
    }

    private static boolean t68(char c) {
        return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || "-._~+/".indexOf(c) >= 0;
    }

    /** HTAB, SP, VCHAR, obs-text: what a quoted-string may hold. */
    private static boolean quotable(char c) {
        return c == '\t' || (c >= 0x20 && c != 0x7f);
    }

    private static final class Reader {
        final String s;
        int i;

        Reader(String s) {
            this.s = s;
        }

        boolean end() {
            return i >= s.length();
        }

        char at() {
            return s.charAt(i);
        }

        int spaces() {
            int from = i;
            while (!end() && (at() == ' ' || at() == '\t')) i++;
            return i - from;
        }

        void separators() {
            while (!end() && (at() == ',' || at() == ' ' || at() == '\t')) i++;
        }

        String token() {
            int from = i;
            while (!end() && tchar(at())) i++;
            return s.substring(from, i);
        }

        /** At '"': the unescaped value, or null when it does not read right. */
        String quoted() {
            i++;
            StringBuilder out = new StringBuilder();
            while (!end()) {
                char c = at();
                if (c == '"') {
                    i++;
                    return out.toString();
                }
                if (c == '\\') {
                    if (i + 1 >= s.length() || !quotable(s.charAt(i + 1))) return null;
                    out.append(s.charAt(i + 1));
                    i += 2;
                } else if (!quotable(c)) {
                    return null;
                } else {
                    out.append(c);
                    i++;
                }
                if (out.length() > MAX_VALUE_LENGTH) return null;
            }
            return null;
        }
    }

    /** The challenges read from a header, and whether all of it read right. */
    public static final class Parsed {
        public final List<Challenge> challenges;
        /** False when the header is too long or a challenge in it did not read right: what was read is not all the server offers. */
        public final boolean complete;

        Parsed(List<Challenge> challenges, boolean complete) {
            this.challenges = challenges;
            this.complete = complete;
        }
    }

    /** The challenges of a {@code WWW-Authenticate} value (see {@link #read}). */
    public static List<Challenge> parse(String header) {
        return read(header).challenges;
    }

    /**
     * The challenges of a {@code WWW-Authenticate} value (several header lines
     * joined with ", "). One pass, bounded: a challenge that does not read
     * right (or names a parameter twice) ends the list, what came before
     * stands, and {@code complete} is false.
     */
    public static Parsed read(String header) {
        List<Challenge> out = new ArrayList<>();
        if (header == null || header.isEmpty()) return new Parsed(out, true);
        if (header.length() > MAX_CHALLENGE_LENGTH) return new Parsed(out, false);
        boolean complete = false;
        Reader r = new Reader(header);
        outer:
        while (out.size() < MAX_CHALLENGES) {
            r.separators();
            if (r.end()) {
                complete = true;
                break;
            }
            String scheme = r.token();
            if (scheme.isEmpty()) break;
            Challenge challenge = new Challenge(scheme.toLowerCase(Locale.ROOT));
            int gap = r.spaces();
            if (r.end() || r.at() == ',') {
                out.add(challenge);
                continue;
            }
            if (gap == 0) break;
            int start = r.i;
            while (!r.end() && t68(r.at())) r.i++;
            int run = r.i - start;
            while (!r.end() && r.at() == '=') r.i++;
            int end = r.i;
            r.spaces();
            if (run > 0 && (r.end() || r.at() == ',')) {
                challenge.token68 = header.substring(start, end);
                out.add(challenge);
                continue;
            }
            r.i = start;
            while (true) {
                String name = r.token().toLowerCase(Locale.ROOT);
                r.spaces();
                if (name.isEmpty() || r.end() || r.at() != '=') break outer;
                r.i++;
                r.spaces();
                String value;
                if (!r.end() && r.at() == '"') {
                    value = r.quoted();
                } else {
                    value = r.token();
                    if (value.isEmpty()) value = null;
                }
                if (value == null || value.length() > MAX_VALUE_LENGTH) break outer;
                if (challenge.params.containsKey(name) || challenge.params.size() >= MAX_PARAMS) break outer;
                challenge.params.put(name, value);
                r.spaces();
                if (r.end()) {
                    out.add(challenge);
                    complete = true;
                    break outer;
                }
                if (r.at() != ',') break outer;
                r.separators();
                if (r.end()) {
                    out.add(challenge);
                    complete = true;
                    break outer;
                }
                // Another parameter ("name=") or the next challenge ("Scheme ...").
                int mark = r.i;
                String next = r.token();
                r.spaces();
                boolean param = !next.isEmpty() && !r.end() && r.at() == '=' && !(r.i + 1 < header.length() && header.charAt(r.i + 1) == '=');
                r.i = mark;
                if (!param) {
                    out.add(challenge);
                    continue outer;
                }
            }
        }
        if (!complete && out.size() >= MAX_CHALLENGES) {
            // Stopped at the count: complete only when nothing but separators is left.
            r.separators();
            complete = r.end();
        }
        return new Parsed(out, complete);
    }

    /** A Digest challenge this client can answer. */
    public static final class Digest {
        public final String realm;
        public final String nonce;
        public final String opaque;
        /** "MD5", "SHA-256" or "SHA-512-256". */
        public final String algorithm;
        public final boolean sess;
        /** "auth", or null for the RFC 2069 form. */
        public final String qop;
        public final boolean stale;
        public final boolean utf8;
        public final boolean userhash;

        private Digest(Map<String, String> p, String algorithm, boolean sess, String qop) {
            realm = p.get("realm");
            nonce = p.get("nonce");
            opaque = p.get("opaque");
            this.algorithm = algorithm;
            this.sess = sess;
            this.qop = qop;
            stale = "true".equalsIgnoreCase(p.get("stale"));
            utf8 = "utf-8".equalsIgnoreCase(p.get("charset"));
            userhash = "true".equalsIgnoreCase(p.get("userhash"));
        }

        /**
         * {@code challenge} as a Digest challenge, or null: another scheme, no
         * realm or nonce, an algorithm unknown here (or missing from the
         * system), qop without {@code auth} (auth-int alone), -sess without qop,
         * or a realm, nonce or opaque value with U+FFFD in it: OkHttp reads
         * header bytes as UTF-8 and puts U+FFFD where they are not, so the
         * server's bytes are lost and no answer could match them.
         */
        public static Digest of(Challenge challenge) {
            if (!"digest".equals(challenge.scheme)) return null;
            Map<String, String> p = challenge.params;
            String realm = p.get("realm");
            String nonce = p.get("nonce");
            String opaque = p.get("opaque");
            if (realm == null || nonce == null || nonce.isEmpty()) return null;
            if (realm.indexOf('\uFFFD') >= 0 || nonce.indexOf('\uFFFD') >= 0 || (opaque != null && opaque.indexOf('\uFFFD') >= 0)) return null;
            String name = p.get("algorithm");
            String algorithm = (name == null ? "md5" : name).toLowerCase(Locale.ROOT);
            boolean sess = algorithm.endsWith("-sess");
            if (sess) algorithm = algorithm.substring(0, algorithm.length() - 5);
            switch (algorithm) {
                case "md5": algorithm = "MD5"; break;
                case "sha-256": algorithm = "SHA-256"; break;
                case "sha-512-256": algorithm = "SHA-512-256"; break;
                default: return null;
            }
            if (!available(algorithm)) return null;
            String qop = null;
            String qops = p.get("qop");
            if (qops != null) {
                for (String q : qops.split(",")) {
                    if (q.trim().equalsIgnoreCase("auth")) qop = "auth";
                }
                if (qop == null) return null;
            } else if (sess) {
                return null;
            }
            return new Digest(p, algorithm, sess, qop);
        }

        int strength() {
            int hash = "SHA-512-256".equals(algorithm) ? 3 : "SHA-256".equals(algorithm) ? 2 : 1;
            return hash * 2 + (qop != null ? 1 : 0);
        }
    }

    /** What to answer a 401 with. */
    public static final class Choice {
        public enum Kind { DIGEST, BASIC }

        public final Kind kind;
        public final Digest digest;
        /** The Basic challenge's realm ("" without one). */
        public final String realm;

        Choice(Kind kind, Digest digest, String realm) {
            this.kind = kind;
            this.digest = digest;
            this.realm = realm;
        }
    }

    /**
     * The strongest answer to {@code challenges}: Digest, else Basic, else
     * null (nothing the app can answer). Basic only when the header read right
     * to its end ({@code complete}) and no Digest challenge in it has U+FFFD
     * (bytes OkHttp could not read): what did not read might have been Digest.
     */
    public static Choice choose(List<Challenge> challenges, boolean complete) {
        Digest best = null;
        Challenge basic = null;
        for (Challenge c : challenges) {
            if (basic == null && "basic".equals(c.scheme)) basic = c;
            if ("digest".equals(c.scheme)) {
                for (String v : c.params.values()) if (v.indexOf('\uFFFD') >= 0) complete = false;
            }
            Digest d = Digest.of(c);
            if (d != null && (best == null || d.strength() > best.strength())) best = d;
        }
        if (best != null) return new Choice(Choice.Kind.DIGEST, best, best.realm);
        if (basic != null && complete) {
            String realm = basic.params.get("realm");
            return new Choice(Choice.Kind.BASIC, null, realm == null ? "" : realm);
        }
        return null;
    }

    /** The server asks for a way of signing in this app does not do, or will not do. Its message is shown to the user and names no server. */
    public static final class Refused extends IOException {
        public static final String UNSUPPORTED = "The server asks for a sign-in method that the app does not support.";
        public static final String DOWNGRADE = "The server asked for the password in a less secure way than before (Basic instead of Digest). The password was not sent. Someone on the network may be interfering, or the server's sign-in setting was changed. If it was changed on purpose, remove the account and add it again.";
        /** A 401 without a challenge, where Digest is known: the app cannot answer it, and sends no Basic. */
        public static final String UNREADABLE = "The server asked the app to sign in, but the part of its answer that says how did not arrive. The password was not sent, and entering it again will not help. A proxy on the way or the server's settings may be holding that part back.";

        Refused(String message) {
            super(message);
        }
    }

    // ---------------------------------------------------------------------
    // Answers

    private static final Set<String> MISSING = Collections.synchronizedSet(new HashSet<>());

    private static String javaName(String algorithm) {
        return "SHA-512-256".equals(algorithm) ? "SHA-512/256" : algorithm;
    }

    /** Tests: as on a system without {@code algorithm} ("SHA-512-256"); {@link #forget} undoes it. */
    static void markMissing(String algorithm) {
        MISSING.add(algorithm);
    }

    /** Whether the system has the hash (Android lists no SHA-512/256 among the algorithms it guarantees). */
    static boolean available(String algorithm) {
        if (MISSING.contains(algorithm)) return false;
        try {
            MessageDigest.getInstance(javaName(algorithm));
            return true;
        } catch (NoSuchAlgorithmException e) {
            MISSING.add(algorithm);
            return false;
        }
    }

    private static final char[] HEX = "0123456789abcdef".toCharArray();

    private static String hex(byte[] bytes) {
        char[] out = new char[bytes.length * 2];
        for (int i = 0; i < bytes.length; i++) {
            out[i * 2] = HEX[(bytes[i] >> 4) & 15];
            out[i * 2 + 1] = HEX[bytes[i] & 15];
        }
        return new String(out);
    }

    /** H(parts joined with ':'), in hex; the parts as UTF-8 (header text OkHttp read as UTF-8 goes back to its bytes). */
    private static String h(String algorithm, String... parts) {
        try {
            MessageDigest md = MessageDigest.getInstance(javaName(algorithm));
            for (int i = 0; i < parts.length; i++) {
                if (i > 0) md.update((byte) ':');
                md.update(parts[i].getBytes(StandardCharsets.UTF_8));
            }
            return hex(md.digest());
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    /** A quoted-string; null when the value has a character none can carry (a control character). */
    static String quote(String value) {
        StringBuilder out = new StringBuilder(value.length() + 2).append('"');
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            if ((c < 0x20 && c != '\t') || c == 0x7f) return null;
            if (c == '"' || c == '\\') out.append('\\');
            out.append(c);
        }
        return out.append('"').toString();
    }

    /** RFC 8187 ext-value, for {@code username*}. */
    private static String extValue(String value) {
        StringBuilder out = new StringBuilder("UTF-8''");
        for (byte b : value.getBytes(StandardCharsets.UTF_8)) {
            char c = (char) (b & 0xff);
            if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || "!#$&+-.^_`|~".indexOf(c) >= 0) out.append(c);
            else out.append('%').append(Character.toUpperCase(HEX[(b >> 4) & 15])).append(Character.toUpperCase(HEX[b & 15]));
        }
        return out.toString();
    }

    /**
     * The Authorization value answering {@code c} (RFC 7616 §3.4). A user name
     * beyond ASCII goes as text, which OkHttp writes as UTF-8 when the header
     * is added with {@code Headers.Builder.addUnsafeNonAscii}.
     */
    public static String digestAuthorization(String username, String password, String method, String uri, Digest c, int nc, String cnonce) {
        String user = c.utf8 ? Normalizer.normalize(username, Normalizer.Form.NFC) : username;
        String pass = c.utf8 ? Normalizer.normalize(password, Normalizer.Form.NFC) : password;
        String a = c.algorithm;
        String ha1 = h(a, user, c.realm, pass);
        if (c.sess) ha1 = h(a, ha1, c.nonce, cnonce);
        String ha2 = h(a, method, uri);
        String count = String.format(Locale.ROOT, "%08x", nc);
        String response = c.qop != null ? h(a, ha1, c.nonce, count, cnonce, c.qop, ha2) : h(a, ha1, c.nonce, ha2);

        List<String> parts = new ArrayList<>();
        String name = quote(c.userhash ? h(a, user, c.realm) : user);
        parts.add(name != null ? "username=" + name : "username*=" + extValue(user));
        parts.add("realm=" + quote(c.realm));
        parts.add("nonce=" + quote(c.nonce));
        parts.add("uri=" + quote(uri));
        parts.add("algorithm=" + a + (c.sess ? "-sess" : ""));
        parts.add("response=\"" + response + "\"");
        if (c.opaque != null) parts.add("opaque=" + quote(c.opaque));
        if (c.qop != null) {
            parts.add("qop=" + c.qop);
            parts.add("nc=" + count);
            parts.add("cnonce=\"" + cnonce + "\"");
        }
        if (c.userhash) parts.add("userhash=true");
        return "Digest " + String.join(", ", parts);
    }

    private static final SecureRandom RANDOM = new SecureRandom();

    static String newCnonce() {
        byte[] bytes = new byte[16];
        RANDOM.nextBytes(bytes);
        return hex(bytes);
    }

    /** The request target OkHttp puts on the request line for {@code url}: path and query. */
    public static String requestTarget(HttpUrl url) {
        String query = url.encodedQuery();
        return query == null ? url.encodedPath() : url.encodedPath() + "?" + query;
    }

    // ---------------------------------------------------------------------
    // What is known about a server

    /** What is known about one realm (protection space). */
    private static final class RealmState {
        /** How a request in this realm got a 2xx answer; null until one did. */
        String scheme;
        /** The realm's last Digest challenge (answered with success or not yet). */
        Digest digest;
        int nc;
        String sessCnonce;
    }

    /** An access-ordered map that drops the least recently used entries past {@code limit}. */
    private static <V> Map<String, V> bounded(final int limit) {
        return new LinkedHashMap<String, V>(16, 0.75f, true) {
            @Override
            protected boolean removeEldestEntry(Map.Entry<String, V> eldest) {
                return size() > limit;
            }
        };
    }

    /**
     * {@code path} with the %XX escapes of unreserved characters decoded and the others in upper
     * case (RFC 3986 §6.2.2), so that two spellings of one path compare equal; nothing else
     * changes (a path is case-sensitive). As src/lib/dav/auth.ts normalPath.
     */
    static String normalPath(String path) {
        StringBuilder out = new StringBuilder(path.length());
        for (int i = 0; i < path.length(); i++) {
            char c = path.charAt(i);
            if (c == '%' && i + 2 < path.length() && hexDigit(path.charAt(i + 1)) && hexDigit(path.charAt(i + 2))) {
                char decoded = (char) Integer.parseInt(path.substring(i + 1, i + 3), 16);
                if ((decoded >= 'A' && decoded <= 'Z') || (decoded >= 'a' && decoded <= 'z') || (decoded >= '0' && decoded <= '9') || "-._~".indexOf(decoded) >= 0) {
                    out.append(decoded);
                } else {
                    out.append('%').append(path.substring(i + 1, i + 3).toUpperCase(Locale.ROOT));
                }
                i += 2;
            } else {
                out.append(c);
            }
        }
        return out.toString();
    }

    private static boolean hexDigit(char c) {
        return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F');
    }

    /**
     * The part of its origin {@code url} stands for, as a prefix ending in '/': a collection
     * ("/dav/") covers itself and what lies below it, so does a last segment without a slash
     * ("/dav.php" as "/dav.php/"), and only the root the whole origin. Prefixes ending in '/'
     * compare on whole segments: "/dav/" does not cover "/dav2/".
     */
    static String directory(HttpUrl url) {
        String path = normalPath(url.encodedPath());
        return path.endsWith("/") ? path : path + "/";
    }

    /** What one origin said to one user name of one account. */
    private static final class Server {
        /** Per realm: each with its own nonce. Bounded in {@link #realm}. */
        final Map<String, RealmState> realms = new LinkedHashMap<>(16, 0.75f, true);
        /** Where a request got a 2xx answer, and in which realm: prefixes from {@link #directory}. Only a 2xx notes one. */
        final Map<String, String> paths = bounded(32);

        /**
         * {@code name}'s state, made newest. Past 8 realms one nothing got through with goes
         * first, so that challenges with made-up realms cannot push out one that took Digest.
         */
        RealmState realm(String name) {
            RealmState state = realms.get(name);
            if (state == null) {
                state = new RealmState();
                realms.put(name, state);
            }
            while (realms.size() > 8) {
                String gone = null;
                for (Map.Entry<String, RealmState> e : realms.entrySet()) {
                    if (e.getValue().scheme == null && !e.getKey().equals(name)) {
                        gone = e.getKey();
                        break;
                    }
                }
                realms.remove(gone != null ? gone : realms.keySet().iterator().next());
            }
            return state;
        }

        /** The longest noted prefix that covers {@code dir}, or null. */
        String covering(String dir) {
            String at = null;
            for (String prefix : paths.keySet()) {
                if (dir.startsWith(prefix) && (at == null || prefix.length() > at.length())) at = prefix;
            }
            return at;
        }

        /** A request at {@code url} got through in {@code realm}: its part of the origin, or the prefix of that realm covering it. */
        void note(HttpUrl url, String realm) {
            String dir = directory(url);
            String at = covering(dir);
            paths.put(at != null && realm.equals(paths.get(at)) ? at : dir, realm);
        }

        /** The realm of the longest noted prefix covering {@code url}; else the only realm shown; else null. Sets {@code matched[0]}. */
        String realmOf(HttpUrl url, boolean[] matched) {
            String at = covering(directory(url));
            matched[0] = at != null;
            if (at != null) return paths.get(at);
            return realms.size() == 1 ? realms.keySet().iterator().next() : null;
        }
    }

    private static final int MEMORY_LIMIT = 64;

    /** Per account, origin and user name, for the life of the process; no secret in it. Guarded by itself. */
    private static final Map<String, Server> MEMORY = bounded(MEMORY_LIMIT);

    /** Forgets every server, and which hashes were found missing (tests). */
    public static void forget() {
        synchronized (MEMORY) {
            MEMORY.clear();
        }
        MISSING.clear();
    }

    /** What one try of a request carried. */
    public static final class Attempt {
        public final String kind;
        /** The Authorization value; null for a try without one. */
        public final String header;
        final boolean fresh;
        /** The realm it was made for; null when not known. */
        final String realm;

        Attempt(String kind, String header, boolean fresh, String realm) {
            this.kind = kind;
            this.header = header;
            this.fresh = fresh;
            this.realm = realm;
        }
    }

    /** A try without credentials (package-visible for the tests). */
    static final Attempt NONE = new Attempt("none", null, false, null);

    /** One address's tries beyond the first. */
    public static final class Budget {
        boolean fresh;
        boolean stale;
    }

    /** The sign-in side of one client: one account, user name and password. */
    public static final class Session {
        private final String account;
        private final String username;
        private final String password;
        private volatile boolean digestOnly;

        /**
         * {@code account}: whose memory this session uses (an account added
         * again has a new id, and starts afresh). {@code digest}: the account
         * is known to take Digest; Basic is not sent first, nor over http.
         */
        public Session(String account, String username, String password, boolean digest) {
            this.account = account == null ? "" : account;
            this.username = username == null ? "" : username;
            this.password = password == null ? "" : password;
            this.digestOnly = digest;
        }

        private Server server(HttpUrl url) {
            String key = account + "\u0000" + url.scheme() + "://" + url.host() + ":" + url.port() + "\u0000" + username;
            Server server = MEMORY.get(key);
            if (server == null) {
                server = new Server();
                MEMORY.put(key, server);
            }
            return server;
        }

        /** What the first try at {@code url} carries; {@code carried}: what the try a redirect led here from carried, or null. */
        public Attempt first(String method, HttpUrl url, Attempt carried) {
            synchronized (MEMORY) {
                Server server = server(url);
                if (carried != null && "basic".equals(carried.kind)) return basic(false, carried.realm);
                if (carried != null && "digest".equals(carried.kind)) {
                    // Signed again for the same realm here; anywhere else nothing: after Digest never Basic unasked.
                    RealmState same = carried.realm == null ? null : server.realms.get(carried.realm);
                    return same != null && same.digest != null ? sign(same, carried.realm, method, url, false) : NONE;
                }
                boolean[] matched = {false};
                String realm = server.realmOf(url, matched);
                RealmState state = realm == null ? null : server.realms.get(realm);
                if (state != null && state.digest != null) return sign(state, realm, method, url, false);
                if (digestOnly || (state != null && "digest".equals(state.scheme))) return NONE;
                boolean basicKnown = state != null && "basic".equals(state.scheme);
                if (url.isHttps()) return basic(false, basicKnown ? realm : null);
                if (basicKnown && matched[0]) return basic(false, realm);
                return NONE;
            }
        }

        /** The next try after a 401 with {@code authenticate}, or null for a wrong password. */
        public Attempt after401(Attempt previous, String method, HttpUrl url, String authenticate, Budget budget) throws Refused {
            synchronized (MEMORY) {
                Server server = server(url);
                Parsed parsed = read(authenticate);
                Choice choice = choose(parsed.challenges, parsed.complete);
                boolean digest = choice != null && choice.kind == Choice.Kind.DIGEST;
                // A Digest answer made for this address's own challenge: a wrong password, unless only the nonce aged.
                if ("digest".equals(previous.kind) && previous.fresh) {
                    if (!digest || !choice.digest.stale || budget.stale) return null;
                    budget.stale = true;
                    return answer(server, choice.digest, method, url);
                }
                // Basic turned down: a wrong password, whatever else is offered, Digest aside.
                if ("basic".equals(previous.kind)) {
                    if (!digest || budget.fresh) return null;
                    budget.fresh = true;
                    return answer(server, choice.digest, method, url);
                }
                if (authenticate == null || authenticate.trim().isEmpty()) {
                    // No challenge: Basic once, as before Digest, where Digest is not known.
                    if ("none".equals(previous.kind) && !budget.fresh && !digestKnown(server, url)) {
                        budget.fresh = true;
                        return basic(true, "");
                    }
                    throw new Refused(Refused.UNREADABLE);
                }
                if (choice == null) throw new Refused(Refused.UNSUPPORTED);
                if (digest) {
                    if (choice.digest.stale && "digest".equals(previous.kind) && !budget.stale) {
                        budget.stale = true;
                    } else {
                        if (budget.fresh) return null;
                        budget.fresh = true;
                    }
                    return answer(server, choice.digest, method, url);
                }
                if (budget.fresh) return null;
                if (!url.isHttps() && (digestOnly || digestTaken(server, url, choice.realm))) throw new Refused(Refused.DOWNGRADE);
                budget.fresh = true;
                return basic(true, choice.realm);
            }
        }

        /** A request that carried {@code attempt} got a 2xx answer: only that counts. */
        public void succeeded(Attempt attempt, HttpUrl url) {
            if ("none".equals(attempt.kind) || attempt.realm == null) return;
            synchronized (MEMORY) {
                Server server = server(url);
                server.note(url, attempt.realm);
                RealmState state = server.realm(attempt.realm);
                if ("basic".equals(attempt.kind)) {
                    // Only this realm learns Basic. An account known to take Digest stays so for
                    // the run, whatever got through over https: whether it may forget Digest (an
                    // account added with an https address, not led there from http) is the web
                    // layer's decision (src/lib/dav/auth.ts), which hands it over as "auth".
                    state.scheme = "basic";
                    state.digest = null;
                    return;
                }
                state.scheme = "digest";
                digestOnly = true;
            }
        }

        /**
         * Whether Basic at {@code url} would take the place of Digest, as far as this account's
         * memory of the origin goes: the challenge names a realm that took Digest, or any realm
         * took Digest and {@code url} is not below a prefix where Basic got through (a 2xx).
         * What only a challenge said never counts.
         */
        private boolean digestTaken(Server server, HttpUrl url, String realm) {
            RealmState named = realm == null ? null : server.realms.get(realm);
            if (named != null && "digest".equals(named.scheme)) return true;
            boolean any = false;
            for (RealmState state : server.realms.values()) any |= "digest".equals(state.scheme);
            if (!any) return false;
            boolean[] matched = new boolean[1];
            String here = server.realmOf(url, matched);
            RealmState state = here == null ? null : server.realms.get(here);
            return !(matched[0] && state != null && "basic".equals(state.scheme));
        }

        private boolean digestKnown(Server server, HttpUrl url) {
            if (digestOnly || digestTaken(server, url, null)) return true;
            String realm = server.realmOf(url, new boolean[1]);
            RealmState state = realm == null ? null : server.realms.get(realm);
            return state != null && state.digest != null;
        }

        private Attempt answer(Server server, Digest c, String method, HttpUrl url) {
            RealmState state = server.realm(c.realm);
            Digest known = state.digest;
            state.digest = c;
            if (known == null || !known.nonce.equals(c.nonce) || !known.algorithm.equals(c.algorithm) || known.sess != c.sess) {
                state.nc = 0;
                state.sessCnonce = c.sess ? newCnonce() : null;
            }
            // The same nonce again: its count goes on and -sess keeps its client nonce. Where url
            // belongs is noted only once a request gets through.
            return sign(state, c.realm, method, url, true);
        }

        private Attempt basic(boolean fresh, String realm) {
            return new Attempt("basic", Credentials.basic(username, password, StandardCharsets.UTF_8), fresh, realm);
        }

        private Attempt sign(RealmState state, String realm, String method, HttpUrl url, boolean fresh) {
            int nc = ++state.nc;
            String cnonce = state.sessCnonce != null ? state.sessCnonce : newCnonce();
            return new Attempt("digest", digestAuthorization(username, password, method, requestTarget(url), state.digest, nc, cnonce), fresh, realm);
        }
    }
}
