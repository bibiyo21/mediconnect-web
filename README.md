# mediconnect-web

Next.js MediConnect website: the public, SEO-oriented pages, and the signed-in patient pages (booking, HMO cards), which call the API.

```bash
pnpm install
pnpm dev                       # http://localhost:3000
pnpm test && pnpm typecheck && pnpm lint && pnpm build
```

The app is built against `../shared` (mediconnect-shared). `./shared-commit` records the commit it was built and tested with; `typecheck` and `build` refuse any other, and uncommitted changes under `shared/packages`. After building and testing with a newer one: `pnpm -C ../shared build`, then `git -C ../shared rev-parse HEAD > shared-commit`, and commit that file.

Made-up API answers in tests (`tests/`, `e2e/`) are typed from the same contract (`tests/contract.ts`), so a renamed or missing field fails `pnpm typecheck`.

Phase 1 is a shell: layout, home page and draft legal pages. Doctor, clinic and specialty pages arrive with search (Phase 3). Security headers are set in `next.config.ts`. Specification: [mediconnect-docs](https://github.com/bibiyo21/mediconnect-docs).

## Signing in

- **The most recent press wins.** A new press of Sign in, Verify or Create account aborts the one before it (`newAttempt` in `src/lib/api.ts`), so an older answer signs nobody in, also when the newer press is refused. The button is off while its own press waits, so Enter twice sends one request.
- A sign-in that succeeds also drops every other request still open (`announce` in `src/lib/session.tsx`).
- The sign-out of a session that still owes two-step setup is stopped by a newer press, or by a sign-in in another tab. "Try signing out again" first asks who is signed in, and sends nothing unless the server still answers as signed out.
- An aborted sign-in that the server still completes stays open there until it expires: the site has no token to end it.

Two cases are accepted (verify-signin23, orchestrator decision 2026-12-25):

- **Two tabs:** an older press in one tab can still win over a newer one in another. Both tabs then show the same person; nothing is mixed.
- **Older cookie already in the browser, newer press refused:** the page says signed out, and after a reload the older person is signed in. The page starts over for that one account, never a mix.

Also accepted (check-clients26 F-4 and F-5, orchestrator decision 2026-12-25):

- **"Try signing out again" while two-step setup is under way in the console** (opened from this page) ends that setup session, which has to be started again. Nothing is mixed or shown.
- **Another tab signing in, its cookie already here but not yet its answer:** the press can sign that person out; their tab says the browser did not keep them signed in. Narrow, nothing mixed.

## Error reporting (Sentry)

Off unless `NEXT_PUBLIC_SENTRY_DSN` is set when the site is built (see `.env.example`). Without it the SDK is
not loaded in the browser or on the server and nothing is sent. CI and local development set none.

The site holds patient data (booking, HMO cards) and calls the API, so a report is rebuilt from a short list of
safe fields just before it is sent (`src/lib/sentry.ts`, `tests/sentry.test.ts`):

- **Sent:** the error's kind, where in the built code it happened, the route pattern (`/doctors/*`), Next's error
  digest, the method and status of earlier requests, the browser's User-Agent, environment and release.
- **Not sent:** error messages, addresses, query strings, anything typed or clicked, console output, variables,
  cookies, other headers, bodies, account or IP, screenshots, replay, performance traces.

A frame is kept only for a file of the site's build, at a position the message does not mention. If the message was
changed after the error was made, the server sends no frames and the browser sends them without function names.

One gap is accepted (verify-phone20 V-3): if the message is later cut to its own first line, a later line of the old
message that looks like a stack line can still put a word in the report, as a function or file name.

`@sentry/node` installs Sentry's build tools with it (`@sentry/bundler-plugins`, and `sentry`, licence FSL-1.1:
source-available, not open source). The site does not import them and the server build does not carry them.

With a DSN, a `Content-Security-Policy: connect-src` header limits page script to the site, the API and the
Sentry host. Source maps are not uploaded, so stack traces point into the built code.

Before switching it on: choose the DSN and its region, turn on Sentry's "prevent storing of IP addresses",
and say in the privacy notice that error reports go to Sentry.
