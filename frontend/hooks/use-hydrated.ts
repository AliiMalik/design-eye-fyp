import { useSyncExternalStore } from "react";

const noSubscription = () => () => {};

/**
 * False in the server's HTML and until React has taken the page over.
 *
 * A form is usable before its `onSubmit` exists. Submitting it in that window
 * makes the browser do it natively, as a GET, which put the email and password
 * in the address bar, the history, and the host's access log. Every form that
 * is server-rendered disables its submit button on this; a disabled default
 * button also stops Enter.
 */
export function useHydrated(): boolean {
  return useSyncExternalStore(noSubscription, () => true, () => false);
}
