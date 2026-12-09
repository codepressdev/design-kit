import { describe, expect, it } from "./helpers/expect.mjs";
import { loadCanvas } from "./helpers/canvas.mjs";

const { isChromium } = await loadCanvas();

/** #11454: the plan canvas's scale nudge runs only where this says. */
describe("isChromium", () => {
  const ua = (userAgent, brands) => ({
    userAgent,
    ...(brands
      ? { userAgentData: { brands: brands.map((brand) => ({ brand })) } }
      : {}),
  });

  it.each([
    [
      "Chrome",
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    ],
    [
      "Edge",
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0",
    ],
    [
      "Android WebView",
      "Mozilla/5.0 (Linux; Android 14; Pixel 8; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36",
    ],
    [
      "Headless Chromium",
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0.0.0 Safari/537.36",
    ],
  ])("%s is Chromium", (_name, userAgent) => {
    expect(isChromium(ua(userAgent))).toBe(true);
  });

  it.each([
    [
      "Safari",
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
    ],
    [
      "Terminal's WKWebView",
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)",
    ],
    [
      "Chrome on iOS (WebKit)",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.0.0 Mobile/15E148 Safari/604.1",
    ],
    [
      "Firefox",
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 14.0; rv:131.0) Gecko/20100101 Firefox/131.0",
    ],
  ])("%s is not", (_name, userAgent) => {
    expect(isChromium(ua(userAgent))).toBe(false);
  });

  it("reads the Chromium brand when the user agent is reduced or frozen", () => {
    expect(isChromium(ua("Mozilla/5.0", ["Not A;Brand", "Chromium"]))).toBe(
      true,
    );
    expect(isChromium(ua("Mozilla/5.0", ["Not A;Brand"]))).toBe(false);
  });

  it("no navigator (a server render) is not Chromium", () => {
    expect(isChromium(undefined)).toBe(false);
  });
});
