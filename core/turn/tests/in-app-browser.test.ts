/**
 * Which browsers are inside another app (decision OIB1), by the vendors' own published user-agent
 * strings: Telegram's own browser on Android and iOS, the other common apps' and a bare iOS or
 * Android web view are; Safari, Chrome, Firefox, Edge, Samsung's, Chrome's Custom Tabs and the
 * desktop browsers are not, so a sign-in in them goes on as before.
 */
import { describe, expect, it } from "vitest";
import { inAppBrowserOf, openInBrowserOf } from "../in-app-browser";

const inApp = {
  telegramAndroid:
    "Mozilla/5.0 (Linux; Android 14; SM-S918B Build/UP1A.231005.007; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.6778.135 Mobile Safari/537.36 Telegram-Android/11.5.3 (Samsung SM-S918B; Android 14; SDK 34; HIGH)",
  telegramIos:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148",
  instagram:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 334.0.4.32.98 (iPhone15,3; iOS 17_5; en_US; en; scale=3.00; 1290x2796; 609409394)",
  facebook:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/470.0.0.43.109;FBBV/615254561;FBDV/iPhone15,3;FBMD/iPhone;FBSN/iOS;FBSV/17.5;FBSS/3;FBCR/;FBID/phone;FBLC/en_US;FBOP/80]",
  line: "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36 Line/13.21.0",
  wechat:
    "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36 MicroMessenger/8.0.47.2560(0x28002F35) NetType/WIFI Language/en",
  androidWebView:
    "Mozilla/5.0 (Linux; Android 13; Pixel 7 Build/TQ3A.230805.001; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0.6099.230 Mobile Safari/537.36",
} as const;

const realBrowsers = {
  safariIos:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
  chromeIos:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.103 Mobile/15E148 Safari/604.1",
  firefoxIos:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/133.0 Mobile/15E148 Safari/605.1.15",
  edgeIos:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 EdgiOS/131.2903.68 Mobile/15E148 Safari/605.1.15",
  ipadDesktop:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15",
  chromeAndroid:
    "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
  samsungInternet:
    "Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36",
  chromeMac:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  firefoxWindows:
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0",
} as const;

describe("a browser inside another app (OIB1)", () => {
  it("reads Telegram's own browser on Android and iOS, the other common apps', and a bare web view", () => {
    expect(inAppBrowserOf(inApp.telegramAndroid)).toBe("android");
    expect(inAppBrowserOf(inApp.telegramIos)).toBe("ios");
    expect(inAppBrowserOf(inApp.instagram)).toBe("ios");
    expect(inAppBrowserOf(inApp.facebook)).toBe("ios");
    expect(inAppBrowserOf(inApp.line)).toBe("android");
    expect(inAppBrowserOf(inApp.wechat)).toBe("android");
    expect(inAppBrowserOf(inApp.androidWebView)).toBe("android");
  });

  it("leaves every real browser, and no agent at all, to sign in as before", () => {
    for (const [name, agent] of Object.entries(realBrowsers)) {
      expect([name, inAppBrowserOf(agent)]).toEqual([name, undefined]);
    }
    expect(inAppBrowserOf(undefined)).toBeUndefined();
    expect(inAppBrowserOf(null)).toBeUndefined();
    expect(inAppBrowserOf("  ")).toBeUndefined();
  });

  it("opens the same https link in Chrome on Android and Safari on iOS, and in nothing else", () => {
    const link = "https://connect.example.test/connect/link/abc";
    expect(openInBrowserOf(link, "android")).toBe(
      "intent://connect.example.test/connect/link/abc#Intent;scheme=https;package=com.android.chrome;end"
    );
    expect(openInBrowserOf(link, "ios")).toBe(
      "x-safari-https://connect.example.test/connect/link/abc"
    );
    expect(openInBrowserOf(link, "other")).toBeUndefined();
    expect(
      openInBrowserOf("http://localhost:3000/connect/link/abc", "ios")
    ).toBeUndefined();
  });
});
