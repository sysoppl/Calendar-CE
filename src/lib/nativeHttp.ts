// Bridge to the native DavHttp plugin (android/app/src/main/java/pl/patrykpro/calendar/DavHttpPlugin.java).
import { Capacitor, registerPlugin } from '@capacitor/core';
import { t } from '@/i18n';
import { requestTarget } from './dav/auth';
import { DavNetworkError, type Transport } from './dav/transport';

interface DavHttpPlugin {
  /** `credentials`: from a client that holds a password (`DavRequest.credentials`), checked like an Authorization header. */
  request(options: { method: string; url: string; headers: Record<string, string>; body?: string; credentials?: boolean }): Promise<{
    status: number;
    headers: Record<string, string>;
    body: string;
    location?: string;
  }>;
  /** Android only: the path and query OkHttp puts on the request line for `url`. */
  target(options: { url: string }): Promise<{ target: string }>;
}

const DavHttp = registerPlugin<DavHttpPlugin>('DavHttp');

/**
 * A request target that every HTTP library sends as it is: unreserved
 * characters, sub-delims, ':', '@', '/', '?' and whole %XX escapes. The web
 * view's URL keeps some others ('|', and '^' in some engines) that OkHttp
 * escapes; only for a target with such a character is the plugin asked.
 */
const PLAIN_TARGET = /^(?:[A-Za-z0-9\-._~!$&'()*+,;=:@/?]|%[0-9A-Fa-f]{2})*$/;

export const nativeTransport: Transport = async (req) => {
  try {
    const res = await DavHttp.request({ method: req.method, url: req.url, headers: req.headers ?? {}, body: req.body, credentials: req.credentials });
    // Header values come as fetch() has them, one character per byte (DavHttpPlugin), names in lower case.
    return { status: res.status, headers: new Headers(res.headers), body: res.body, location: res.location, authenticate: res.headers['www-authenticate'] };
  } catch (err) {
    throw new DavNetworkError(t('dav.native.unreachable', { host: new URL(req.url).host, detail: err instanceof Error ? err.message : String(err) }), true);
  }
};

/**
 * The target a Digest answer must name: what OkHttp sends, which strict
 * servers (Apache) compare with the `uri` of the answer. Anywhere but on
 * Android: the browser's form.
 */
nativeTransport.requestTarget = async (url) => {
  const target = requestTarget(url);
  if (PLAIN_TARGET.test(target) || Capacitor.getPlatform() !== 'android') return target;
  return (await DavHttp.target({ url })).target;
};
