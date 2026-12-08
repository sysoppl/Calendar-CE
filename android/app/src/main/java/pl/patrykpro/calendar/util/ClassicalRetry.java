package pl.patrykpro.calendar.util;

import android.security.NetworkSecurityPolicy;

import java.io.EOFException;
import java.io.IOException;
import java.io.InterruptedIOException;
import java.net.ConnectException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.NoRouteToHostException;
import java.net.PortUnreachableException;
import java.net.Proxy;
import java.net.Socket;
import java.net.SocketException;
import java.net.UnknownHostException;
import java.security.cert.CertificateException;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.WeakHashMap;
import java.util.function.Consumer;
import java.util.function.Predicate;

import javax.net.ssl.SSLException;
import javax.net.ssl.SSLPeerUnverifiedException;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.SSLSocketFactory;

import org.conscrypt.Conscrypt;

import okhttp3.Call;
import okhttp3.EventListener;
import okhttp3.Handshake;
import okhttp3.Interceptor;
import okhttp3.Protocol;
import okhttp3.Request;
import okhttp3.Response;

/**
 * One more try without ML-KEM for a server that breaks off the handshake
 * when offered it, so that no server the app reached before the bundled TLS
 * library stops working because of it.
 *
 * The hybrid key share makes the first message about 1.5 KB instead of
 * about 0.3 KB, so it spans two TCP segments; some servers and middleboxes
 * read only the first and reset the connection or answer with an alert
 * (https://tldr.fail; badssl.com did it now and then in the tests of
 * 2026-12-04, never to the classical message from the same library). When a
 * handshake that offered the hybrid group fails that way, before anything of
 * the request was sent, the request goes once more with the classical
 * groups (X25519, P-256, P-384, what the platform offered before), and the
 * host keeps them until the app restarts. If that fails too, the host is
 * forgotten (the hybrid group was not the problem) and the error is the
 * second one.
 *
 * Downgrade: someone on the path can force the retry by breaking off the
 * first handshake, and so get the classical key exchange, which is what
 * every connection had before the bundled library. Hosts for which the
 * Network Security Config forbids plain HTTP never get the retry: there a
 * broken-off handshake is an error. This edition's config allows plain HTTP
 * everywhere (CalDAV servers on a LAN) and has no per-host rules, so every
 * host can get it; a build that adds a domain-config with
 * cleartextTrafficPermitted="false" for a host takes that host out.
 *
 * Not a retry: certificate and host name errors, timeouts (a server that
 * drops the first message is not told from one that is down), a failure to
 * connect at all, a failure after the request was sent, a cancelled call.
 */
final class ClassicalRetry implements Interceptor, EventListener.Factory {
    /** The groups of the retry: the hybrid one left out, the classical ones in the same order. */
    static final String[] CLASSICAL_GROUPS = { "X25519", "P-256", "P-384" };

    /** At most this many hosts are remembered; the oldest goes first. */
    static final int MAX_HOSTS = 256;

    private final Set<String> classical = Collections.newSetFromMap(Collections.synchronizedMap(new LinkedHashMap<String, Boolean>() {
        @Override
        protected boolean removeEldestEntry(Map.Entry<String, Boolean> eldest) {
            return size() > MAX_HOSTS;
        }
    }));

    private final Map<Call, Attempt> attempts = Collections.synchronizedMap(new WeakHashMap<>());
    private final Predicate<String> hybridOnly;
    private final Consumer<String> warn;

    /**
     * {@code hybridOnly} names the hosts that never get the retry;
     * {@code warn} gets one line per retry, without the host.
     */
    ClassicalRetry(Predicate<String> hybridOnly, Consumer<String> warn) {
        this.hybridOnly = hybridOnly;
        this.warn = warn;
    }

    /**
     * The hosts for which the Network Security Config forbids plain HTTP:
     * none with this edition's config. False where there is no such config
     * (the JVM).
     */
    static boolean cleartextForbidden(String host) {
        try {
            return !NetworkSecurityPolicy.getInstance().isCleartextTrafficPermitted(host);
        } catch (RuntimeException e) {
            return false;
        }
    }

    /** True when connections to {@code host} offer the classical groups only. */
    boolean classical(String host) {
        return host != null && classical.contains(host.toLowerCase(Locale.ROOT));
    }

    /** The bundled library's factory, with the classical groups for the hosts that need them. */
    SSLSocketFactory wrap(SSLSocketFactory bundled) {
        return new Factory(bundled);
    }

    @Override
    public EventListener create(Call call) {
        Attempt attempt = new Attempt();
        attempts.put(call, attempt);
        return attempt;
    }

    @Override
    public Response intercept(Chain chain) throws IOException {
        Request request = chain.request();
        String host = request.url().host();
        boolean mayRetry = request.isHttps() && !classical(host) && !hybridOnly.test(host);
        Attempt attempt = attempts.get(chain.call());
        try {
            return chain.proceed(request);
        } catch (IOException e) {
            if (!mayRetry || attempt == null || !attempt.brokenOffBeforeSending() || chain.call().isCanceled()) throw e;
            classical.add(host);
            warn.accept("A server broke off the handshake offering the hybrid key exchange (" + e.getClass().getSimpleName()
                + "); trying it with the classical groups, which it keeps until the app restarts");
            attempt.clear();
            try {
                return chain.proceed(request);
            } catch (IOException again) {
                classical.remove(host);
                throw again;
            }
        }
    }

    /** True for an error of the handshake itself, not of the certificate, the host name, the clock or the connection. */
    static boolean brokenOff(IOException e) {
        if (e instanceof InterruptedIOException || e instanceof ConnectException || e instanceof NoRouteToHostException
            || e instanceof PortUnreachableException || e instanceof UnknownHostException || e instanceof SSLPeerUnverifiedException) {
            return false;
        }
        for (Throwable t = e; t != null; t = t.getCause()) {
            if (t instanceof CertificateException) return false;
        }
        return e instanceof SSLException || e instanceof SocketException || e instanceof EOFException;
    }

    /** What happened on one call's connections. */
    static final class Attempt extends EventListener {
        private volatile boolean handshakeStarted;
        private volatile boolean brokenOff;
        private volatile boolean sent;

        @Override
        public void secureConnectStart(Call call) {
            handshakeStarted = true;
        }

        @Override
        public void secureConnectEnd(Call call, Handshake handshake) {
            // A handshake that ended is no reason for a retry; a later failure has to be one of its own.
        }

        @Override
        public void connectFailed(Call call, InetSocketAddress address, Proxy proxy, Protocol protocol, IOException e) {
            if (handshakeStarted && brokenOff(e)) brokenOff = true;
        }

        @Override
        public void requestHeadersStart(Call call) {
            sent = true;
        }

        boolean brokenOffBeforeSending() {
            return brokenOff && !sent;
        }

        void clear() {
            handshakeStarted = false;
            brokenOff = false;
        }
    }

    /** The bundled library's socket factory, setting the classical groups on a socket for a host that needs them. */
    final class Factory extends SSLSocketFactory {
        private final SSLSocketFactory bundled;

        Factory(SSLSocketFactory bundled) {
            this.bundled = bundled;
        }

        /** The bundled library's own factory. */
        SSLSocketFactory bundled() {
            return bundled;
        }

        private Socket forHost(Socket socket, String host) {
            if (classical(host) && socket instanceof SSLSocket) Conscrypt.setNamedGroups((SSLSocket) socket, CLASSICAL_GROUPS);
            return socket;
        }

        @Override
        public String[] getDefaultCipherSuites() {
            return bundled.getDefaultCipherSuites();
        }

        @Override
        public String[] getSupportedCipherSuites() {
            return bundled.getSupportedCipherSuites();
        }

        @Override
        public Socket createSocket() throws IOException {
            return bundled.createSocket();
        }

        @Override
        public Socket createSocket(Socket socket, String host, int port, boolean autoClose) throws IOException {
            return forHost(bundled.createSocket(socket, host, port, autoClose), host);
        }

        @Override
        public Socket createSocket(String host, int port) throws IOException {
            return forHost(bundled.createSocket(host, port), host);
        }

        @Override
        public Socket createSocket(String host, int port, InetAddress localHost, int localPort) throws IOException {
            return forHost(bundled.createSocket(host, port, localHost, localPort), host);
        }

        @Override
        public Socket createSocket(InetAddress host, int port) throws IOException {
            return bundled.createSocket(host, port);
        }

        @Override
        public Socket createSocket(InetAddress address, int port, InetAddress localAddress, int localPort) throws IOException {
            return bundled.createSocket(address, port, localAddress, localPort);
        }
    }
}
