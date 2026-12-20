# Redroid Cloud Web Phase 1 shell

The login form and authenticated shell are selectively adapted from shadcn-admin
v1.0.1 commit `5cd6e38d7f467b18e7862475a7227ba426aa2824`. The implementation deliberately
does not import its JWT/Zustand transport, register, OTP, forgot-password, demo
credentials, or demo dashboard. Authentication uses the same-origin Platform API,
an HttpOnly server session cookie, and a CSRF token held only in React memory.

## Develop against a remote Platform API

The development proxy can target an existing HTTPS deployment while keeping
browser requests same-origin. This is required for the `__Host-` session cookie
and for websocket control routes.

Set `REDROID_WEB_API_TARGET` to the remote gateway. When the gateway validates a
different public origin, set `REDROID_WEB_API_ORIGIN` as well. A LAN-accessible
development server must use HTTPS, configured with `REDROID_WEB_HTTPS_KEY` and
`REDROID_WEB_HTTPS_CERT`.

When `REDROID_WEB_API_TARGET` is a loopback SSH tunnel, set
`REDROID_WEB_API_HOST` to the gateway's allowed host so the tunneled HTTP and
websocket requests retain the production gateway identity.
