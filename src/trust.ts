/**
 * The certificates of the computer. Node.js only knows the authorities it was built with, so the
 * server of a company that signs its certificates itself, which the browsers of its people open, is
 * refused by it. When a server is refused for that reason alone, the authorities that this computer
 * trusts are added, and the request is made once more.
 */
import tls from 'node:tls';
import { t } from './i18n.js';

/** The certificate is well formed, but its authority is unknown here. */
const UNKNOWN_AUTHORITY = new Set([
  'SELF_SIGNED_CERT_IN_CHAIN',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
]);

const causeOf = (e: unknown): { code?: unknown; message?: unknown } | undefined =>
  e instanceof Error && typeof e.cause === 'object' && e.cause !== null ? e.cause : undefined;

export const unknownAuthority = (e: unknown): boolean =>
  UNKNOWN_AUTHORITY.has(String(causeOf(e)?.code ?? ''));

/** No computer has this name: a mistake in the address, no connection, or a name known inside a company only. */
export const unknownName = (e: unknown): boolean =>
  ['ENOTFOUND', 'EAI_AGAIN'].includes(String(causeOf(e)?.code ?? ''));

/** Why a request failed: `fetch` only says "fetch failed", and keeps the reason apart. */
export function whyFailed(e: unknown): string {
  const cause = causeOf(e);
  if (cause?.message) return String(cause.message);
  if (cause?.code) return String(cause.code);
  return e instanceof Error ? e.message : String(e);
}

/** Adds the authorities of the computer to those of Node.js; false if this Node.js cannot (before 22.19). */
export function trustComputer(): boolean {
  if (typeof tls.setDefaultCACertificates !== 'function') return false;
  const known = tls.getCACertificates('default');
  const all = new Set([...known, ...tls.getCACertificates('system')]);
  if (all.size === new Set(known).size) return false;
  tls.setDefaultCACertificates([...all]);
  return true;
}

/** The same failure, that says why: its message is what every command shows. */
const told = (e: unknown): unknown =>
  e instanceof Error && causeOf(e) ? new TypeError(whyFailed(e), { cause: e.cause }) : e;

/** `fetch`, with the authorities of the computer as soon as one is missing, and failures that say why. */
export function trustingFetch(base: typeof fetch, trust: () => boolean = trustComputer): typeof fetch {
  let tried = false;
  return (async (input: string | URL | Request, init?: RequestInit) => {
    try {
      return await base(input, init);
    } catch (e) {
      if (tried || !unknownAuthority(e)) throw told(e);
      tried = true;
      if (!trust()) throw told(e);
      return base(input, init).catch((again: unknown) => {
        throw told(again);
      });
    }
  }) as typeof fetch;
}

/**
 * `fetch` that gives up on a server that takes the request and then says nothing, as an overloaded one
 * does: Node.js alone would wait five minutes. The body, which a slow line brings little by little, has longer.
 */
export function patientFetch(base: typeof fetch, answerMs = 15_000, bodyMs = 60_000): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const late = new AbortController();
    const giveUp = (ms: number) =>
      setTimeout(
        () => late.abort(new Error(t('no complete answer after {0} seconds', [Math.ceil(ms / 1000)]))),
        ms,
      ).unref();
    const answer = giveUp(answerMs);
    try {
      const signal = init?.signal ? AbortSignal.any([init.signal, late.signal]) : late.signal;
      const res = await base(input, { ...init, signal });
      giveUp(bodyMs);
      return res;
    } finally {
      clearTimeout(answer);
    }
  }) as typeof fetch;
}
