import { renderHook, act } from '@testing-library/react';
import { useTelemetry, CONSENT_VERSION } from './useTelemetry';
import { sendRound } from '../api';

// Mock the API module so telemetry is "configured" and sent rounds can be inspected.
vi.mock('../api', () => ({
  sendRound: vi.fn().mockResolvedValue({ ok: true }),
  telemetryEnabled: vi.fn().mockReturnValue(true),
}));

const CONSENT_KEY = 'tiny-ml-game-consent';
const VERSION_KEY = 'tiny-ml-game-consent-version';

const storeAcceptance = (version) => {
  localStorage.setItem(CONSENT_KEY, 'granted');
  if (version !== undefined) localStorage.setItem(VERSION_KEY, String(version));
};

const aRound = { playerMove: 'Rock', aiMove: 'Paper', result: 'loss' };

describe('useTelemetry consent state', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
  });

  test('reset clears stored consent so the banner can return after reload', () => {
    storeAcceptance(CONSENT_VERSION);

    const { result } = renderHook(() => useTelemetry());
    expect(result.current.consent).toBe('granted');

    act(() => {
      result.current.reset();
    });

    expect(result.current.consent).toBeNull();
    // A reload re-reads these keys; anything left behind re-suppresses the banner.
    expect(localStorage.getItem(CONSENT_KEY)).toBeNull();
    expect(localStorage.getItem(VERSION_KEY)).toBeNull();
  });

  test('treats a legacy empty-string consent value as no choice', () => {
    localStorage.setItem(CONSENT_KEY, '');

    const { result } = renderHook(() => useTelemetry());

    expect(result.current.consent).toBeNull();
  });

  test('grant and deny persist their choice', () => {
    const { result } = renderHook(() => useTelemetry());

    act(() => {
      result.current.grant();
    });
    expect(localStorage.getItem(CONSENT_KEY)).toBe('granted');

    act(() => {
      result.current.deny();
    });
    expect(localStorage.getItem(CONSENT_KEY)).toBe('denied');
  });
});

describe('useTelemetry consent wording version', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
  });

  test('asks again, and sends nothing, when the player accepted before versions existed', () => {
    storeAcceptance();

    const { result } = renderHook(() => useTelemetry());

    expect(result.current.consent).toBeNull();
    result.current.recordRound(aRound);
    expect(sendRound).not.toHaveBeenCalled();
  });

  test('asks again when the player accepted an older wording', () => {
    storeAcceptance(CONSENT_VERSION - 1);

    const { result } = renderHook(() => useTelemetry());

    expect(result.current.consent).toBeNull();
  });

  test('does not ask again after a decline of an older wording', () => {
    localStorage.setItem(CONSENT_KEY, 'denied');

    const { result } = renderHook(() => useTelemetry());

    expect(result.current.consent).toBe('denied');
  });

  test('an acceptance of the current wording survives a reload', () => {
    const first = renderHook(() => useTelemetry());
    act(() => {
      first.result.current.grant();
    });
    first.unmount();

    const second = renderHook(() => useTelemetry());

    expect(second.result.current.consent).toBe('granted');
  });

  test('tags each round with the wording the player accepted', () => {
    const { result } = renderHook(() => useTelemetry());
    act(() => {
      result.current.grant();
    });

    result.current.recordRound(aRound);

    expect(sendRound).toHaveBeenCalledTimes(1);
    expect(sendRound.mock.calls[0][0]).toMatchObject({ ...aRound, consentVersion: CONSENT_VERSION });
  });

  test('picks up an acceptance made in another tab', () => {
    storeAcceptance();
    const { result } = renderHook(() => useTelemetry());
    expect(result.current.consent).toBeNull();

    // The other tab re-accepts: the consent value is unchanged ('granted'), so
    // the only storage event is for the version key.
    act(() => {
      localStorage.setItem(VERSION_KEY, String(CONSENT_VERSION));
      window.dispatchEvent(new StorageEvent('storage', { key: VERSION_KEY, newValue: String(CONSENT_VERSION) }));
    });

    expect(result.current.consent).toBe('granted');
  });
});
