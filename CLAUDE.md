# CLAUDE.md

Development guide for the Rock Paper Scissors ML game.

## Commands

```bash
npm start       # Vite dev server at localhost:3000 (alias: npm run dev)
npm test        # Vitest, single run (watch mode: npm run test:watch)
npm run build   # Production build to dist/
npm run preview # Serve the production build locally
npm run deploy  # Deploy dist/ to GitHub Pages
```

## Architecture

Single-page React app built with Vite (Vitest for tests). No routing, no backend. UI, ML wiring, and game state live in `src/App.jsx`. Pure logic helpers extracted to `src/gameLogic.js`. JSX-bearing files use the `.jsx` extension; pure-logic modules stay `.js`.

### Key Files

- **App.jsx**: Main component with tabs (Game/Stats/About), model lifecycle (per arch), game state, AI strategies, theme, telemetry wiring, UI rendering
- **models.js**: Model factory with `MODEL_ARCHITECTURES`, `ARCH_LABELS`, `ARCH_DESCRIPTIONS`, `createModel(arch)`, `loadTrainableModel(source)`. Three architectures share the same 15-feature input and 3-class softmax output:
  - `dense`: original 128→64→32→3 MLP with L2+dropout
  - `gru`: reshape to (5,3) → GRU(32) → dense(16) → dense(3)
  - `transformer`: functional-API self-attention (single head, d_model=8): Q/K/V dense → scaled dot-product (`tf.layers.dot` + softmax) → residual+layerNorm → feed-forward → residual+layerNorm → globalAveragePooling1d → dense(3)
- **api.js**: Telemetry HTTP client. `sendRound(payload)`, `fetchStats()`, `telemetryEnabled()`. All no-op when `VITE_TELEMETRY_URL` is unset.
- **components/Tabs.jsx**: Accessible tablist with roving tabindex + arrow-key navigation
- **components/StatsTab.jsx**: Global stats dashboard, fetches from telemetry API; degrades gracefully when no API is configured
- **components/AboutTab.jsx**: Project info, runtime info (TF.js backend), privacy notes, consent reset button
- **components/ConsentBanner.jsx**: Fixed bottom-right opt-in prompt for anonymous telemetry
- **components/StrategyInfoModal.jsx**: Dialog explaining strategies/architectures, with `role="dialog"` + `aria-modal`, focus trap, Escape close, focus restoration to trigger, body scroll lock
- **gameLogic.js**: Pure helpers, including `MOVE_NAMES`, `MOVE_EMOJI`, `getCounterMove`, `getResult`, `encodeGameSequence`, `playerMoveEntropy`, sequence constants
- **hooks/useGameStorage.js**: localStorage persistence for game history (with feature detection)
- **hooks/useModelStorage.js**: IndexedDB persistence for trained TF.js model
- **hooks/useTelemetry.js**: Consent state (`tiny-ml-game-consent`, tied to the banner wording accepted in `tiny-ml-game-consent-version`), stable session id (`tiny-ml-game-session-id`), `recordRound(payload)` fire-and-forget
- **infra/**: Terraform for AWS Lambda Function URL + DynamoDB. See `infra/README.md`.
- **infra/scripts/backup-rounds.mjs**: Copies the rounds table into `infra/backups/rounds.jsonl` (git-ignored) so rounds outlive the 90-day TTL. Rerunnable; it only ever adds rounds. The off-machine copy is the private Hugging Face dataset repo `bshepp/roshambot-rounds-raw`, refreshed with `hf upload` after each run (see `infra/README.md`). Never make that repo public
- **\_\_mocks\_\_/@tensorflow/tfjs.js**: Full TF.js mock for Vitest/jsdom tests, applied via the `test.alias` entry in `vite.config.js` (extended with `tf.input`, `layerNormalization`, `reshape`, `add`, `softmax`, `dot`, `globalAveragePooling1d`, chainable `apply` for the functional API). Tracks live tensors with real `tidy` scope semantics: `tf.memory().numTensors` counts undisposed mock tensors, so tests can assert leak-freedom
- **components/ErrorBoundary.jsx**: Class-based boundary with a recoverable `role="alert"` fallback; wraps the Global Stats tab so malformed API data can't white-screen the app

### Neural Network

```
Input: 15 features (5 recent games × 3 values each)
 - player move (0-1 normalized)
 - AI move (0-1 normalized)
 - result (0-1 normalized)

Hidden: Dense(128, relu, L2, dropout 0.3)
        Dense(64, relu, L2, dropout 0.2)
        Dense(32, relu)

Output: Dense(3, softmax) → probability for Rock/Paper/Scissors
```

Training: In the "learning" strategy, once at least 25 rounds have been played (`TRAINING_BATCH_SIZE = 25`), each round triggers training on the last 25 games (3 epochs, 20% validation split). Each sample uses only the games that preceded it as context, so the label isn't leaked into the input. The displayed "AI Model Accuracy" is the final-epoch **validation** accuracy (falls back to training accuracy if the split is unavailable). `encodeGameSequence` right-aligns short histories (the most recent round is always the last timestep, with zero-padding at the front) so the GRU/transformer never mistake padding for recent moves.

### Prediction Sampling

`predictNextMove` does not use `argmax`. It blends model probabilities with a uniform distribution and samples. The randomness factor anneals from 0.30 down to a 0.05 floor as history grows (`Math.max(0.05, 0.30 - 0.01 * history.length)`), letting the model commit to learned patterns over time. The resulting distribution is exposed via `lastProbabilities` and rendered as live bars in the UI.

### State Flow

1. `initializeModel()` runs on mount: tries to load saved model from IndexedDB, falls back to creating new one
2. `useGameStorage` loads saved game history from localStorage
3. Player clicks move → `handlePlayerMove()`
4. AI strategy calculates response (switch on `aiStrategy`)
5. Result added to `gameHistory` (capped at 50) via a `gameHistoryRef` mirror, so overlapping async rounds build on the latest history instead of a stale closure
6. If "learning" mode: `trainModel()` runs async after 100ms delay (trains on last `TRAINING_BATCH_SIZE = 25` games)
7. Stats recompute via `useMemo` (`winRate`, `lift = winRate − 33`, `predictability` from `playerMoveEntropy`)
8. History auto-saves to localStorage
9. Model auto-saves to IndexedDB on a `AUTO_SAVE_DEBOUNCE_MS = 1500` debounce (timer cleared on unmount)

### Error Handling

If model initialization fails, the app:
- Displays an inline error banner with a Retry button
- Falls back to "random" strategy
- Disables the "learning" strategy option (shows "model unavailable")
- Keeps the game fully playable with non-ML strategies

### Memory Management

TensorFlow.js tensors must be manually disposed. The codebase uses `tf.tidy` wherever practical:

```javascript
const { xs, ys } = tf.tidy(() => ({
  xs: tf.tensor2d(inputs),
  ys: tf.tensor2d(labels),
}));
try {
  await model.fit(xs, ys, { epochs: 3, validationSplit: 0.2 });
} finally {
  xs.dispose();
  ys.dispose();
}
```

The initial warm-up call in `initializeModel()` is wrapped in `tf.tidy` so no intermediate tensors leak.

### Move Data

Moves are defined as two constants:
```javascript
const MOVE_NAMES = ['Rock', 'Paper', 'Scissors'];
const MOVE_EMOJI = { Rock: '🗿', Paper: '📄', Scissors: '✂️' };
```

### Tailwind Note

Dynamic class names like `bg-${color}-50` don't work with Tailwind JIT. Use static class mappings (see `STAT_CARD_STYLES` / `STAT_VALUE_STYLES` in App.jsx) where each map value is a complete literal class string. Tailwind's JIT scans those literals directly, so no `safelist` is needed.

## Tabs

The main UI is split into three tabs (`activeTab` state in `App.jsx`, rendered by `components/Tabs.jsx`):

- **🎮 Game**: the playable interface (existing UI)
- **🌍 Global Stats**: `StatsTab` fetches `${VITE_TELEMETRY_URL}/stats` and renders aggregate counts, outcomes, move distribution, win rate by strategy, and win rate by model architecture. Shows a friendly "telemetry not configured" message when `VITE_TELEMETRY_URL` is empty.
- **ℹ️ About**: `AboutTab` shows project info, the active TF.js backend, telemetry status, and a "Reset consent" button.

Each tab panel is a `role="tabpanel"` with `id="tabpanel-{id}"` matching the `aria-controls` on the tab.

## Model Architecture Selector

A `<select id="model-arch-select">` directly above the strategy radiogroup lets the player switch between `dense`, `gru`, and `transformer`. Switching:

1. Persists the choice to `tiny-ml-game-model-arch` in localStorage
2. Triggers `initializeModel(true)` to rebuild the network with the new factory
3. Disables itself while loading or training to prevent mid-training swaps

`createAdvancedModel` is now a one-line wrapper around `createModel(modelArch)` from `models.js`.

## Telemetry (opt-in)

Disabled by default. Activates only when `VITE_TELEMETRY_URL` is set at build time **and** the user clicks "Accept" on the consent banner.

- `useTelemetry()` exposes `{consent, grant, deny, reset, recordRound, enabled, sessionId}`
- After every round in `handlePlayerMove`, the app calls `telemetry.recordRound({playerMove, aiMove, result, sequence, strategy, modelArch})`. The hook adds `sessionId`, `schemaVersion`, `consentVersion`, and `timestamp` and fires-and-forgets via `fetch(..., {keepalive: true})`. The Lambda requires `playerMove`/`aiMove`/`result` at top level and strictly validates `sequence` entries (`src/App.telemetry.test.jsx` + `infra/lambda/index.test.mjs` pin both sides of the contract)
- `ConsentBanner` is mounted only when `telemetry.enabled && telemetry.consent === null`
- Consent is tied to the banner's wording. `CONSENT_VERSION` (currently 2, which added that rounds may be published in an open research dataset) is stored on Accept and sent with every round as `consentVersion`; the Lambda stores it. A stored acceptance of any other version reads as `null`, so the banner returns and nothing is sent until the player accepts the current wording. A decline is kept as is. **Raise `CONSENT_VERSION` whenever the banner starts asking for more.** Rounds with no `consentVersion` predate this and were only agreed to for the Stats tab
- No IP, no fingerprint, no cookies. Backend stores rounds with a 90-day TTL (DynamoDB auto-deletes)

See `infra/README.md` for the AWS deployment.

## Hosting

Deployed via `npm run deploy` (gh-pages) to `roshambot.briansheppard.com`. The custom domain is set up via:

- `public/CNAME` containing `roshambot.briansheppard.com`
- `package.json` `homepage` field pointing at the same URL
- A DNS CNAME record at `briansheppard.com` zone pointing `roshambot` → `bshepp.github.io`



Class-based dark mode (`darkMode: 'class'` in `tailwind.config.js`). Theme is stored in `tiny-ml-game-theme` (`'light'` | `'dark'`).

- `getInitialTheme()` resolves: saved value → `matchMedia('(prefers-color-scheme: dark)')` → `'light'`
- A `matchMedia` change listener tracks OS theme **only** when no explicit choice is persisted (it bails if `tiny-ml-game-theme` holds a saved value; `userSetThemeRef` gates persistence, not the listener)
- The toggle button (top-right) sets `userSetThemeRef.current = true`, flips `theme`, and persists
- An effect adds/removes the `dark` class on `document.documentElement`

All color-bearing components ship matching `dark:` variants; transitions are gated behind `motion-safe:` to honor `prefers-reduced-motion`.

## Accessibility (Section 508 / WCAG 2.1 AA)

- Skip link to `<main id="main-content" tabIndex={-1}>`
- Sectioning landmarks via `<section aria-labelledby>` with visible `<h2>` headings; emoji prefixes are `aria-hidden`
- Errors use `role="alert"`; the result region uses `role="status"` with `aria-live="polite"` and `aria-atomic="true"`
- Loading spinner exposes `role="status"`
- Strategy picker is a true `role="radiogroup"` with `role="radio"`/`aria-checked` items, roving `tabindex`, and full arrow-key + Home/End navigation (skipping disabled options)
- Move buttons announce their keyboard shortcut: e.g. `aria-label="Play Rock (shortcut R)"`
- R / P / S keyboard shortcuts, scoped to the Game tab with no modal open; ignored while typing in form controls (input/textarea/select/contenteditable), on key auto-repeat, or with modifier keys held; a persisted checkbox toggle (`tiny-ml-game-shortcuts`) can turn them off entirely (WCAG 2.1.4 Character Key Shortcuts)
- StrategyInfoModal traps Tab focus, closes on Escape, restores focus to its trigger, and locks background scroll while open
- All interactive elements have `focus-visible:ring-4` rings tuned for both light and dark themes
- Game history rendered as `<ul><li>` with descriptive `aria-label` per entry; emoji glyphs use `role="img" aria-label={moveName}`
- Color contrast bumped to AA (e.g. move buttons `bg-blue-600`; Save/Delete model buttons `bg-green-700`/`bg-orange-700`, both ≥ 4.5:1 with white text)

## Testing

Tests run under Vitest (`globals: true`, jsdom environment; see the `test` block in `vite.config.js`). TensorFlow.js is mocked in `src/__mocks__/@tensorflow/tfjs.js`, routed to all imports via `test.alias` (Vitest has no Jest-style automocking from `__mocks__` directories). The mock provides stub implementations for all TF.js APIs used in the app. The exception is `src/models.test.js`, which runs in Node against the real library to check that every architecture builds, trains, and still trains after a save and reload.

Key test behaviors:
- Vitest keeps mock implementations between tests by default (no `resetMocks` override needed, unlike CRA's Jest config)
- Model initialization succeeds against the mock; the degraded-fallback path is exercised deliberately via `mockImplementationOnce` forced failures
- Tests use `fireEvent`. `@testing-library/user-event` is not installed (it was removed as unused)
- Console errors for TF.js and model initialization are suppressed in `setupTests.js`
- The Lambda's validation tests are separate: `cd infra/lambda && node --test` (excluded from Vitest via the `include` pattern). The backup script's merge tests are `node --test infra/scripts/backup-rounds.test.mjs`. CI runs both

## Model Persistence

The trained neural network model is saved to IndexedDB using TensorFlow.js's built-in model saving:

- **Auto-save**: Debounced save 1.5 s after each successful training run in the "learning" strategy
- **Manual save**: "Save Model" button in the UI
- **Load on startup**: Automatically loads the saved model if one exists **and** its recorded architecture matches the selected one. All architectures share the single IndexedDB slot, so the metadata tags the slot with `arch` and `loadModel(expectedArch)` refuses a mismatch. `model.save()` doesn't store the optimizer or loss, so loading goes through `loadTrainableModel`, which recompiles the model; without that, `fit()` throws and the AI silently stops learning
- **Reset**: "Reset AI Model" deletes the saved model before rebuilding, so a reload can't resurrect pre-reset weights
- **Storage location**: IndexedDB (`indexeddb://tiny-ml-game-model`)
- **Metadata**: `{exists, lastSaved, arch}` in localStorage (`tiny-ml-game-model-meta`)

### useModelStorage Hook

```javascript
const {
  saveModel,         // (model, arch) => save to IndexedDB; metadata records arch
  loadModel,         // (expectedArch) => saved model, or null if none / arch mismatch
  deleteModel,       // Delete saved model
  checkModelExists,  // Sync hasSavedModel state with IndexedDB contents
  isSaving,          // Boolean: save in progress
  isLoadingModel,    // Boolean: load in progress
  hasSavedModel,     // Boolean: saved model exists
  lastSaved          // ISO timestamp of last save
} = useModelStorage();
```

## Known Limitations

- Training is synchronous and can briefly block UI on slower devices
- App.jsx is still large (~1,000 lines). Pure logic now lives in `gameLogic.js`, but UI/state could benefit from further decomposition
- Full `@tensorflow/tfjs` bundle is shipped (no per-backend split yet)

## Storage Hooks

`useGameStorage` uses a `hasLoadedRef` guard to skip the first save effect. Without it, the save effect would run on mount with the empty default state and overwrite persisted history before the load effect completed.

Both `useGameStorage` and `useModelStorage` feature-detect localStorage availability (private mode, disabled storage, quota errors) and silently no-op when unavailable instead of crashing.

## Test Setup

`src/setupTests.js` polyfills `window.matchMedia` (used by the theme system) with a plain (non-`vi.fn`) implementation so that `vi.clearAllMocks()` calls in test suites don't strip the implementation out.

## Adding Features

**New AI strategy:**
1. Add to `strategyDescriptions` object
2. Add case in `handlePlayerMove()` switch

**Modify network architecture:**
1. Update `createAdvancedModel()`
2. Adjust `encodeGameSequence()` if input shape changes
3. Update input shape constant (currently `[15]`)

## Roadmap / Future Work

Public-facing roadmap lives in `README.md`. Implementation notes for each item:

- **Section 508 / WCAG 2.1 AA conformance statement**: current implementation already covers AA (skip link, radiogroup semantics, keyboard shortcuts, AA contrast, motion-safe transitions). To formalize: add a VPAT-style statement page (likely a new `components/AccessibilityTab.js` or a section inside `AboutTab`), and wire `@axe-core/react` (dev-only) plus `vitest-axe` smoke tests in CI so AA regressions fail the build.
- **AI-agent accessible**: ship `public/llms.txt` describing the game, the 15-feature encoding, telemetry schema (matching `useTelemetry` payload), and the `/stats` endpoint. Add a `public/.well-known/ai-plugin.json`-style manifest for agent discovery. Keep `robots.txt` allowing GPTBot/ClaudeBot/PerplexityBot. Make sure the static HTML still has meaningful `<meta>` and a server-rendered fallback summary so agents that don't run JS get something useful.
- **Claude.ai / MCP accessible**: small MCP server (Node, deployed as a second Lambda Function URL or Cloudflare Worker) exposing tools like `get_aggregate_stats`, `get_winrate_by_arch`, `get_dataset_card`. List it in the Anthropic MCP registry once stable. The MCP server reads the same DynamoDB table the StatsTab hits, so no new data plane.
- **HF dataset export**: DynamoDB → JSONL/Parquet job. Schema already matches what we'd publish: `{sessionId (hashed with random salt at export time), sequence, strategy, modelArch, schemaVersion, timestamp}`. Lambda or one-off script under `infra/scripts/`, reading from the table or from the `infra/backups/rounds.jsonl` backup. Export only rounds with `consentVersion >= 2`: earlier rounds were collected under wording that covered the Stats tab only. Publish to a new public repo, not the private `bshepp/roshambot-rounds-raw` backup. Dataset card needs explicit consent disclosure and a selection-bias caveat (only opt-in users).
- **HF Community blog post**: outline drafted in chat. Hook (humans aren't random) → 15-feature setup → three architectures side-by-side → annealed-randomness sampling rationale → aggregate win rates from telemetry → comparison with `iocaine powder` → dataset/repo links → limitations. Wait until ~500–1000 rounds across all three architectures before drafting.
- **AI vs AI vs `iocaine powder` mode**: needs a tournament harness (probably `src/tournament.js`) that loops N rounds per matchup using each architecture's `predictNextMove` against the others and against a JS port of `iocaine powder`. Render a results matrix in a new tab or a sub-section of the Stats tab.
- **TF.js backend split + WebGPU**: swap `@tensorflow/tfjs` for `@tensorflow/tfjs-core` + per-backend imports (`tfjs-backend-webgl`, `tfjs-backend-webgpu`). Detect WebGPU support and prefer it; fall back to WebGL. Surface the active backend in the About tab (already wired via `tfBackend`).
- **CRA → Vite migration**: ✅ done (Vite 8, now with Vitest 5). `REACT_APP_*` → `VITE_*`, JSX files renamed to `.jsx`, TF.js mock wired via `test.alias`, deploy from `dist/`, dev server pinned to port 3000 for the Lambda CORS allowlist.
- **React 19 polish**: Actions for the Save/Delete model buttons; `use()` for the StatsTab fetch (currently a custom effect). Keep the suspense boundary local so the rest of the tab still renders.
