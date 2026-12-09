// @vitest-environment jsdom
import { createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { forgetDavAuth } from '@/lib/dav/auth';
import type { DavRequest, DavResponseRaw, Transport } from '@/lib/dav/transport';
import type { Account } from '@/store/data';
import { useSettings } from '@/store/settings';
import { AccountPasswordDialog } from './AccountPasswordDialog';

const { server } = vi.hoisted(() => ({ server: { answer: (_req: DavRequest): { status: number; authenticate?: string } => ({ status: 500 }) } }));

vi.mock('@/lib/platform', async (importOriginal) => {
  const transport: Transport = async (req): Promise<DavResponseRaw> => {
    const { status, authenticate } = server.answer(req);
    return { status, headers: new Headers(), body: '', authenticate };
  };
  return { ...(await importOriginal<typeof import('@/lib/platform')>()), transportFor: () => transport };
});

let root: Root | null = null;

beforeEach(() => {
  useSettings.setState({ language: 'en' });
  forgetDavAuth();
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  root?.unmount();
  root = null;
  document.body.innerHTML = '';
});

/** An account on a plain-http server that took Digest. */
const account: Account = { id: 'acc', kind: 'caldav', name: 'Home', serverUrl: 'http://192.168.1.10/', username: 'alice', useProxy: false, davAuth: 'digest' };

async function submit(password: string): Promise<HTMLElement> {
  const host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  root.render(h(AccountPasswordDialog, { account, onClose: () => {}, onSaved: () => {} }));
  await vi.waitFor(() => expect(document.getElementById('acc-password-again')).not.toBeNull());
  const field = document.getElementById('acc-password-again') as HTMLInputElement;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, password);
  field.dispatchEvent(new Event('input', { bubbles: true }));
  [...document.querySelectorAll('button')].find((b) => b.textContent === 'Check and save')!.click();
  return document.body;
}

describe('AccountPasswordDialog', () => {
  it('shows a refused sign-in as an error, not as a wrong password', async () => {
    // The server now offers only Basic: over plain http the password is not sent.
    const seen: DavRequest[] = [];
    server.answer = (req) => {
      seen.push(req);
      return { status: 401, authenticate: 'Basic realm="BaikalDAV"' };
    };
    const body = await submit('secret');
    // Under the field, as a failure that is not about the password; the field itself is not marked.
    await vi.waitFor(() => expect(body.textContent).toContain('Basic instead of Digest'));
    // The message takes the focus once it is shown (an effect after the render).
    await vi.waitFor(() => expect(document.activeElement?.textContent).toContain('Basic instead of Digest'));
    expect(body.textContent).not.toContain('The server did not accept this password.');
    expect((document.getElementById('acc-password-again') as HTMLInputElement).getAttribute('aria-invalid')).not.toBe('true');
    expect(seen.some((r) => r.headers?.Authorization)).toBe(false);
  });

  it('still says a password the server turned down is wrong', async () => {
    server.answer = () => ({ status: 401, authenticate: 'Digest realm="BaikalDAV", qop="auth", nonce="n"' });
    const body = await submit('wrong');
    await vi.waitFor(() => expect(body.textContent).toContain('The server did not accept this password.'));
    expect(body.textContent).not.toContain('Basic instead of Digest');
  });
});
