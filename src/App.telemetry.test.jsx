import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import App from './App';
import { sendRound } from './api';
import { CONSENT_VERSION } from './hooks/useTelemetry';

// Mock the API module so telemetry is "configured" and we can inspect the
// exact payload the app would POST to the Lambda.
vi.mock('./api', () => ({
  sendRound: vi.fn().mockResolvedValue({ ok: true }),
  fetchStats: vi.fn().mockResolvedValue({}),
  telemetryEnabled: vi.fn().mockReturnValue(true),
}));

describe('Telemetry payload contract', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
  });

  test('posts rounds matching the Lambda schema (top-level move fields)', async () => {
    localStorage.setItem('tiny-ml-game-consent', 'granted');
    localStorage.setItem('tiny-ml-game-consent-version', String(CONSENT_VERSION));

    render(<App />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /rock/i })).toBeEnabled();
    });

    fireEvent.click(screen.getByRole('button', { name: /rock/i }));

    await waitFor(() => {
      expect(sendRound).toHaveBeenCalledTimes(1);
    });

    const payload = sendRound.mock.calls[0][0];

    // The Lambda's validateRound hard-requires these three at top level.
    expect(payload.playerMove).toBe('Rock');
    expect(['Rock', 'Paper', 'Scissors']).toContain(payload.aiMove);
    expect(['win', 'loss', 'tie']).toContain(payload.result);

    expect(payload.strategy).toBe('learning');
    expect(payload.modelArch).toBe('dense');
    expect(payload.sessionId).toEqual(expect.any(String));
    expect(payload.schemaVersion).toBe(1);
    // Which wording of the consent banner this player accepted.
    expect(payload.consentVersion).toBe(CONSENT_VERSION);

    // Sequence: at most 6 recent rounds, each with exactly the three keys
    // the Lambda accepts, the last entry being this round.
    expect(Array.isArray(payload.sequence)).toBe(true);
    expect(payload.sequence.length).toBeLessThanOrEqual(6);
    payload.sequence.forEach((entry) => {
      expect(Object.keys(entry).sort()).toEqual(['aiMove', 'playerMove', 'result']);
    });
    expect(payload.sequence[payload.sequence.length - 1]).toEqual({
      playerMove: payload.playerMove,
      aiMove: payload.aiMove,
      result: payload.result,
    });
  });

  test('does not post when consent has not been granted', async () => {
    render(<App />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /rock/i })).toBeEnabled();
    });

    fireEvent.click(screen.getByRole('button', { name: /rock/i }));

    await waitFor(() => {
      expect(screen.getByText(/You win!|AI wins!|It's a tie!/i)).toBeInTheDocument();
    });
    expect(sendRound).not.toHaveBeenCalled();
  });

  test('asks again, and posts nothing, when consent was given to the older wording', async () => {
    // Accepted before the banner mentioned the open dataset: no version stored.
    localStorage.setItem('tiny-ml-game-consent', 'granted');

    render(<App />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /rock/i })).toBeEnabled();
    });
    expect(screen.getByRole('status', { name: /anonymous data collection/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /rock/i }));

    await waitFor(() => {
      expect(screen.getByText(/You win!|AI wins!|It's a tie!/i)).toBeInTheDocument();
    });
    expect(sendRound).not.toHaveBeenCalled();
  });
});
