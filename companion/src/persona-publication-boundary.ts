/**
 * Private prompt text and public generation share a model/session today.
 * No content filter can prove non-disclosure (including paraphrases).
 * Mark the whole runtime before exposing private context. The mark is sticky
 * and weakly held; there is deliberately no reset or declassification API.
 */
const privateRuntimes = new WeakSet<object>();

export function markPrivatePersonaExposure(runtime: object): void {
  privateRuntimes.add(runtime);
}

export function permitsPublicPersonaOutput(runtime: object): boolean {
  return !privateRuntimes.has(runtime);
}
