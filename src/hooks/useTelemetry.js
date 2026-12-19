// Anonymous telemetry consent + uploader.
// - Consent state is persisted to localStorage; default null = banner shown.
// - Consent is tied to a version of the banner's wording, so a player who
//   accepted an older, narrower wording is asked again.
// - When granted, every game round is POSTed to the telemetry API (best effort).
// - Includes a stable per-browser sessionId (random uuid) so server can group rounds
//   without identifying the user.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { sendRound, telemetryEnabled } from '../api';

const CONSENT_KEY = 'tiny-ml-game-consent';
const CONSENT_VERSION_KEY = 'tiny-ml-game-consent-version';
const SESSION_KEY = 'tiny-ml-game-session-id';

// Which wording of the consent banner is current. Raise it whenever the banner
// starts asking for more, so players who accepted less are asked again.
// Version 2 added that rounds may be published in an open research dataset.
export const CONSENT_VERSION = 2;

const safeGet = (k) => {
  try { return localStorage.getItem(k); } catch { return null; }
};
const safeSet = (k, v) => {
  try { localStorage.setItem(k, v); } catch { /* no-op */ }
};
const safeRemove = (k) => {
  try { localStorage.removeItem(k); } catch { /* no-op */ }
};

const randomId = () => {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  return `s_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
};

// 'granted' | 'denied' | null. Normalize legacy ''/absent values to null
// so the consent banner's `consent === null` mount condition holds.
const readConsent = () => {
  const saved = safeGet(CONSENT_KEY) || null;
  // An acceptance of older wording doesn't cover what the banner asks now.
  // A decline stands: someone who said no to less isn't asked again for more.
  if (saved === 'granted' && safeGet(CONSENT_VERSION_KEY) !== String(CONSENT_VERSION)) return null;
  return saved;
};

export const useTelemetry = () => {
  const [consent, setConsent] = useState(readConsent);
  const sessionIdRef = useRef(null);

  if (sessionIdRef.current === null) {
    let id = safeGet(SESSION_KEY);
    if (!id) {
      id = randomId();
      safeSet(SESSION_KEY, id);
    }
    sessionIdRef.current = id;
  }

  const grant = useCallback(() => {
    safeSet(CONSENT_VERSION_KEY, String(CONSENT_VERSION));
    safeSet(CONSENT_KEY, 'granted');
    setConsent('granted');
  }, []);

  const deny = useCallback(() => {
    safeSet(CONSENT_KEY, 'denied');
    setConsent('denied');
  }, []);

  const reset = useCallback(() => {
    safeRemove(CONSENT_KEY);
    safeRemove(CONSENT_VERSION_KEY);
    setConsent(null);
  }, []);

  const recordRound = useCallback((round) => {
    if (consent !== 'granted' || !telemetryEnabled()) return;
    // Fire-and-forget: never block the UI on telemetry.
    sendRound({
      sessionId: sessionIdRef.current,
      schemaVersion: 1,
      consentVersion: CONSENT_VERSION,
      timestamp: new Date().toISOString(),
      ...round,
    }).catch(() => { /* swallow */ });
  }, [consent]);

  // Re-read consent if another tab updates it.
  useEffect(() => {
    const onStorage = (e) => {
      if (e.key === CONSENT_KEY || e.key === CONSENT_VERSION_KEY) setConsent(readConsent());
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  return useMemo(() => ({
    consent,
    grant,
    deny,
    reset,
    recordRound,
    enabled: telemetryEnabled(),
    sessionId: sessionIdRef.current,
  }), [consent, grant, deny, reset, recordRound]);
};
