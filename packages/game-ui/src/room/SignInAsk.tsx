/*
 * A guest asked to sign in, in one line: a link through the edge's sign-in, which comes back to
 * this very page. `switch=1` keeps a visitor who is already signed in (as the guest is) on its form
 * rather than sending them straight back; the fragment, which never reaches the edge, rides on the
 * sign-in's own address, and the sign-in carries it on when it leaves.
 */

/** The edge's sign-in, returning to this page. */
function signInHref(): string {
  const { pathname, search, hash } = globalThis.location;
  return `/auth?switch=1&return=${encodeURIComponent(pathname + search)}${hash}`;
}

export function SignInAsk() {
  return (
    <p className="lobby__note">
      <a href={signInHref()} data-testid="guest-sign-in">
        Sign in
      </a>{' '}
      to keep your results
    </p>
  );
}
