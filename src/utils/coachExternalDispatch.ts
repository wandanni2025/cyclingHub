export interface ExternalCoachPromptPayload {
  prompt: string;
  chipId: string;
}

let queuedPayload: ExternalCoachPromptPayload | null = null;
const listeners = new Set<(payload: ExternalCoachPromptPayload) => void>();

export function dispatchExternalCoachPrompt(payload: ExternalCoachPromptPayload): void {
  if (listeners.size > 0) {
    for (const fn of listeners) {
      fn(payload);
    }
    return;
  }
  queuedPayload = payload;
}

export function subscribeExternalCoachPrompt(
  listener: (payload: ExternalCoachPromptPayload) => void
): () => void {
  listeners.add(listener);
  if (queuedPayload) {
    const pending = queuedPayload;
    queuedPayload = null;
    window.setTimeout(() => listener(pending), 30);
  }
  return () => {
    listeners.delete(listener);
  };
}
