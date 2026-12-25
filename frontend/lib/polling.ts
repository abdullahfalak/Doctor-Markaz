export const DEFAULT_MIN_RETRY_MS = 1000;
export const DEFAULT_MAX_BACKOFF_MS = 5 * 60 * 1000;

export type PollTickOutcome =
  | { status: "ok" }
  | { status: "rate_limited"; retryAfterHeader?: string | null }
  | { status: "error"; retryable?: boolean }
  | { status: "stop" };

export type AdaptivePoller = {
  start: () => void;
  stop: () => void;
  triggerNow: () => void;
  getState: () => {
    stopped: boolean;
    inFlight: boolean;
    rateLimitAttempt: number;
    errorAttempt: number;
    cooldownUntilMs: number;
  };
};

type TimerHandle = ReturnType<typeof setTimeout>;

export type AdaptivePollerOptions = {
  intervalMs: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  minVisibilityGapMs?: number;
  runImmediately?: boolean;
  isVisible?: () => boolean;
  onPoll: (signal: AbortSignal) => Promise<PollTickOutcome>;
  setTimeoutFn?: (fn: () => void, ms: number) => TimerHandle;
  clearTimeoutFn?: (id: TimerHandle) => void;
  nowFn?: () => number;
};

/**
 * Parse an HTTP Retry-After header (integer seconds or HTTP-date) into bounded milliseconds.
 * Returns null if the header is missing, negative, or malformed.
 */
export function parseRetryAfterMs(
  rawHeader: string | null | undefined,
  {
    nowMs = Date.now(),
    minMs = DEFAULT_MIN_RETRY_MS,
    maxMs = DEFAULT_MAX_BACKOFF_MS,
  }: { nowMs?: number; minMs?: number; maxMs?: number } = {}
): number | null {
  if (typeof rawHeader !== "string") return null;
  const trimmed = rawHeader.trim();
  if (!trimmed) return null;

  const boundedMin = Math.max(0, Math.floor(minMs));
  const boundedMax = Math.max(boundedMin, Math.floor(maxMs));

  if (/^\d+$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (!Number.isFinite(seconds) || seconds < 0) return null;
    const rawMs = seconds * 1000;
    return Math.min(boundedMax, Math.max(boundedMin, rawMs));
  }

  // Reject purely numeric strings (e.g. "-5", "1.5") so Date.parse cannot coerce numbers
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
    return null;
  }

  const parsedDateMs = Date.parse(trimmed);
  if (!Number.isFinite(parsedDateMs)) return null;

  const deltaMs = parsedDateMs - nowMs;
  if (deltaMs <= 0) return boundedMin;
  return Math.min(boundedMax, Math.max(boundedMin, Math.ceil(deltaMs)));
}

/**
 * Compute retry delay after HTTP 429, honoring a valid server Retry-After header
 * and falling back to bounded exponential backoff when absent or malformed.
 */
export function computeRateLimitBackoffMs({
  retryAfterHeader = null,
  attempt = 0,
  baseDelayMs = 15000,
  maxDelayMs = DEFAULT_MAX_BACKOFF_MS,
  nowMs = Date.now(),
}: {
  retryAfterHeader?: string | null;
  attempt?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  nowMs?: number;
} = {}): number {
  const safeBase = Math.max(DEFAULT_MIN_RETRY_MS, Math.floor(Number(baseDelayMs) || 15000));
  const safeMax = Math.max(safeBase, Math.floor(Number(maxDelayMs) || DEFAULT_MAX_BACKOFF_MS));
  const safeAttempt = Math.max(0, Math.floor(Number(attempt) || 0));
  const expDelay = Math.min(safeMax, safeBase * Math.pow(2, Math.min(12, safeAttempt)));

  const parsedHeaderMs = parseRetryAfterMs(retryAfterHeader, {
    nowMs,
    minMs: DEFAULT_MIN_RETRY_MS,
    maxMs: safeMax,
  });

  if (parsedHeaderMs !== null) {
    return Math.min(safeMax, Math.max(parsedHeaderMs, safeAttempt > 0 ? expDelay : 0));
  }

  return expDelay;
}

/**
 * Create a lifecycle-safe adaptive HTTP poller with single-flight execution,
 * HTTP 429 Retry-After + exponential backoff, terminal stop handling,
 * AbortController cancellation, and burst-free visibility refreshes.
 */
export function createAdaptivePoller({
  intervalMs,
  baseBackoffMs,
  maxBackoffMs = DEFAULT_MAX_BACKOFF_MS,
  minVisibilityGapMs,
  runImmediately = false,
  isVisible = () =>
    typeof document === "undefined" ? true : document.visibilityState === "visible",
  onPoll,
  setTimeoutFn = (fn, ms) => setTimeout(fn, ms),
  clearTimeoutFn = (id) => clearTimeout(id),
  nowFn = () => Date.now(),
}: AdaptivePollerOptions): AdaptivePoller {
  const safeInterval = Math.max(DEFAULT_MIN_RETRY_MS, Math.floor(intervalMs));
  const safeBaseBackoff = Math.max(DEFAULT_MIN_RETRY_MS, Math.floor(baseBackoffMs ?? safeInterval));
  const safeMaxBackoff = Math.max(safeBaseBackoff, Math.floor(maxBackoffMs));
  const safeVisibilityGap = Math.max(
    0,
    Math.floor(minVisibilityGapMs ?? Math.min(4000, Math.floor(safeInterval / 2)))
  );

  let started = false;
  let stopped = false;
  let inFlight = false;
  let timerId: TimerHandle | null = null;
  let activeController: AbortController | null = null;
  let rateLimitAttempt = 0;
  let errorAttempt = 0;
  let cooldownUntilMs = 0;
  let lastPollStartMs = 0;

  const clearPendingTimer = () => {
    if (timerId !== null) {
      clearTimeoutFn(timerId);
      timerId = null;
    }
  };

  const scheduleNext = (delayMs: number) => {
    clearPendingTimer();
    if (stopped) return;
    timerId = setTimeoutFn(() => {
      timerId = null;
      void executeTick();
    }, Math.max(DEFAULT_MIN_RETRY_MS, Math.floor(delayMs)));
  };

  const executeTick = async () => {
    if (stopped || inFlight) return;

    const currentNow = nowFn();
    if (currentNow < cooldownUntilMs) {
      scheduleNext(cooldownUntilMs - currentNow);
      return;
    }

    if (!isVisible()) {
      scheduleNext(safeInterval);
      return;
    }

    inFlight = true;
    lastPollStartMs = currentNow;
    const controller = new AbortController();
    activeController = controller;

    let outcome: PollTickOutcome;
    try {
      outcome = await onPoll(controller.signal);
    } catch (err) {
      if (
        (err instanceof DOMException && err.name === "AbortError") ||
        (err as { name?: string })?.name === "AbortError" ||
        controller.signal.aborted
      ) {
        return;
      }
      outcome = { status: "error" };
    } finally {
      inFlight = false;
      if (activeController === controller) {
        activeController = null;
      }
    }

    if (stopped || controller.signal.aborted) {
      return;
    }

    if (outcome.status === "stop") {
      stopped = true;
      cooldownUntilMs = 0;
      clearPendingTimer();
      return;
    }

    if (outcome.status === "ok") {
      rateLimitAttempt = 0;
      errorAttempt = 0;
      cooldownUntilMs = 0;
      scheduleNext(safeInterval);
      return;
    }

    if (outcome.status === "rate_limited") {
      const delay = computeRateLimitBackoffMs({
        retryAfterHeader: outcome.retryAfterHeader ?? null,
        attempt: rateLimitAttempt,
        baseDelayMs: safeBaseBackoff,
        maxDelayMs: safeMaxBackoff,
        nowMs: nowFn(),
      });
      rateLimitAttempt += 1;
      cooldownUntilMs = nowFn() + delay;
      scheduleNext(delay);
      return;
    }

    if (outcome.retryable === false) {
      stopped = true;
      cooldownUntilMs = 0;
      clearPendingTimer();
      return;
    }

    const errDelay = Math.min(
      safeMaxBackoff,
      safeInterval * Math.pow(2, Math.min(6, errorAttempt))
    );
    errorAttempt += 1;
    cooldownUntilMs = nowFn() + errDelay;
    scheduleNext(errDelay);
  };

  return {
    start() {
      if (started || stopped) return;
      started = true;
      if (runImmediately) {
        void Promise.resolve().then(() => {
          if (!stopped) {
            void executeTick();
          }
        });
      } else {
        scheduleNext(safeInterval);
      }
    },
    stop() {
      stopped = true;
      cooldownUntilMs = 0;
      clearPendingTimer();
      activeController?.abort();
      activeController = null;
    },
    triggerNow() {
      if (!started || stopped || inFlight) return;
      const currentNow = nowFn();
      if (currentNow < cooldownUntilMs) return;
      if (!isVisible()) return;
      if (lastPollStartMs > 0 && currentNow - lastPollStartMs < safeVisibilityGap) {
        return;
      }
      clearPendingTimer();
      void executeTick();
    },
    getState() {
      return {
        stopped,
        inFlight,
        rateLimitAttempt,
        errorAttempt,
        cooldownUntilMs,
      };
    },
  };
}
