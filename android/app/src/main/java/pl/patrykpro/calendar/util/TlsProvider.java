package pl.patrykpro.calendar.util;

import android.util.Log;

import java.security.GeneralSecurityException;
import java.security.Provider;
import java.util.concurrent.Callable;

import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLSocketFactory;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;

import org.conscrypt.Conscrypt;

/**
 * The TLS library of the app's own HTTP clients: Conscrypt, bundled with the
 * app (org.conscrypt:conscrypt-android, BoringSSL inside), when it loads on the
 * phone, and the platform's otherwise. {@link CertificateBlocklist#guard}, which
 * builds every OkHttp client of the app, takes its socket factory from here.
 *
 * Why: a TLS 1.3 connection's key exchange decides whether what is recorded
 * today can be read once a large quantum computer exists. The bundled library
 * offers the hybrid X25519MLKEM768 (ML-KEM-768 with X25519) first, on every
 * Android version the app runs on, and plain X25519, P-256 and P-384 after it,
 * so a server without ML-KEM (most self-hosted CalDAV servers today) still
 * connects; both key shares go out in the first message, so that costs no
 * extra round trip. The platform's TLS library offers what its Android version
 * offers, which on most phones in use is classical only.
 *
 * What it does not change: certificates and their signatures stay what the
 * server has (classical), and who is trusted stays the platform's decision.
 * The trust manager handed in is the platform's, the Network Security
 * Config's (system and user-installed CAs), wrapped in the blocklist; Conscrypt
 * calls it with its socket, so the platform's check knows the host and its
 * rules apply as before. Nothing is installed as a security provider:
 * the Keystore, AES-GCM and every other JCA lookup of the app and its libraries
 * get the same providers as before, and the WebView keeps its own TLS.
 *
 * If the library cannot be used (its native part missing for the phone's
 * processor, a link error on an old system, anything thrown while setting it
 * up), the platform's TLS is used, as before this class existed; reminders and
 * sync never wait on it. The fallback is logged with the error's class name
 * only.
 *
 * A server that breaks off the handshake when offered the hybrid group (the
 * first message is about 1.5 KB with it, and some servers and middleboxes
 * cannot take that) gets one more try with the classical groups only, unless
 * the Network Security Config forbids plain HTTP for it ({@link ClassicalRetry}).
 */
public final class TlsProvider {
    private TlsProvider() {}

    private static final String TAG = "CalendarTls";

    /**
     * The key exchange groups offered, in this order. Set explicitly rather
     * than left to the library's default, so that an update of it or a
     * {@code jdk.tls.namedGroups} property cannot change what goes out.
     */
    static final String[] NAMED_GROUPS = { "X25519MLKEM768", "X25519", "P-256", "P-384" };

    /** The socket factory chosen, and why. */
    static final class Choice {
        final SSLSocketFactory factory;
        /** True when the factory is the bundled library's. */
        final boolean bundled;
        /** Why the bundled library is not used (an exception's class name), or null. */
        final String fallbackReason;
        /** The retry without ML-KEM, to be added to each client; null with the platform's TLS. */
        final ClassicalRetry retry;

        Choice(SSLSocketFactory factory, boolean bundled, String fallbackReason, ClassicalRetry retry) {
            this.factory = factory;
            this.bundled = bundled;
            this.fallbackReason = fallbackReason;
            this.retry = retry;
        }
    }

    /**
     * The TLS of the app's clients, whose connections check the server with
     * {@code trustManager}: the bundled library's when it loads, the
     * platform's otherwise.
     */
    static Choice choice(X509TrustManager trustManager) throws GeneralSecurityException {
        Choice choice = choose(trustManager, TlsProvider::conscrypt);
        if (!choice.bundled) Log.w(TAG, "Bundled TLS library unavailable, using the platform's: " + choice.fallbackReason);
        return choice;
    }

    /** The bundled provider. In a method of its own, so a missing class is an error of this call only. */
    static Provider conscrypt() {
        return Conscrypt.newProvider();
    }

    /**
     * {@code bundled} gives the bundled provider; whatever it or setting up
     * its context throws, short of the JVM running out of memory, leads to the
     * platform's context. Only the platform's own failure is passed on (every
     * Android and every JVM has a default TLS context).
     */
    static Choice choose(X509TrustManager trustManager, Callable<Provider> bundled) throws GeneralSecurityException {
        return choose(trustManager, bundled, new ClassicalRetry(ClassicalRetry::cleartextForbidden, message -> Log.w(TAG, message)));
    }

    /** As above, with the retry without ML-KEM given (the tests). */
    static Choice choose(X509TrustManager trustManager, Callable<Provider> bundled, ClassicalRetry retry) throws GeneralSecurityException {
        TrustManager[] trust = { trustManager };
        String reason;
        try {
            Provider provider = bundled.call();
            SSLContext context = SSLContext.getInstance("TLS", provider);
            context.init(null, trust, null);
            SSLSocketFactory factory = context.getSocketFactory();
            Conscrypt.setNamedGroups(factory, NAMED_GROUPS);
            return new Choice(retry.wrap(factory), true, null, retry);
        } catch (VirtualMachineError e) {
            throw e;
        } catch (Throwable e) {
            // UnsatisfiedLinkError (no native library for this processor),
            // NoClassDefFoundError, a provider without TLS, a refused group list.
            reason = e.getClass().getSimpleName();
        }
        SSLContext context = SSLContext.getInstance("TLS");
        context.init(null, trust, null);
        return new Choice(context.getSocketFactory(), false, reason, null);
    }
}
