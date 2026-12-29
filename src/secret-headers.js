// Headers that open an account or a session for whoever has them.
export const SECRET_HEADER =
  /^(?:cookie|set-cookie|(?:proxy-)?authorization)$|(?:^|[-_])(?:auth|token|secret|session|csrf|xsrf|jwt|bearer|api-?key)(?:[-_]|$)|session-?id$/i;
