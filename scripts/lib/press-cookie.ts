/**
 * The cookie a connect link's press gives its browser (decision OIB6), as that browser sends it
 * back with the vendor's return: `name=value`, or empty when the press gave none. A lane that plays
 * the browser forwards it on its callback, since a callback without it finishes nothing.
 */
export function pressCookieOf(pressed: Response) {
  const [first] = pressed.headers.getSetCookie();
  return first?.split(";")[0] ?? "";
}
