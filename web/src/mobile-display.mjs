export function isMobileDisplay(browser) {
  const { userAgent, userAgentData, maxTouchPoints } = browser.navigator;
  return Boolean(userAgentData?.mobile || /Android|iPhone|iPad|iPod|Mobile/.test(userAgent)
    || (userAgent.includes("Macintosh") && maxTouchPoints > 1)
    || browser.matchMedia("(pointer: coarse) and (hover: none)").matches);
}

export function isLandscape(browser, viewport) {
  const type = browser.screen.orientation?.type;
  if (type) return type.startsWith("landscape");
  if (typeof browser.orientation === "number") return Math.abs(browser.orientation) % 180 === 90;
  return viewport.matches;
}
