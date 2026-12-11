import assert from "node:assert/strict";
import test from "node:test";
import { isLandscape, isMobileDisplay } from "../src/mobile-display.mjs";

function mobileBrowser() {
  return {
    navigator: { userAgent: "Android" },
    matchMedia: () => ({ matches: false }), screen: { orientation: { type: "portrait-primary" } },
  };
}

test("mobile orientation follows the device even when the viewport is shortened", () => {
  const browser = mobileBrowser();
  assert.equal(isMobileDisplay(browser), true);
  assert.equal(isLandscape(browser, { matches: true }), false);
  browser.screen.orientation.type = "landscape-secondary";
  assert.equal(isLandscape(browser, { matches: false }), true);
  delete browser.screen.orientation;
  browser.orientation = -90;
  assert.equal(isLandscape(browser, { matches: false }), true);
  delete browser.orientation;
  assert.equal(isLandscape(browser, { matches: true }), true);
  browser.navigator.userAgent = "Desktop";
  assert.equal(isMobileDisplay(browser), false);
  browser.navigator = { userAgent: "Macintosh", maxTouchPoints: 5 };
  assert.equal(isMobileDisplay(browser), true);
});
