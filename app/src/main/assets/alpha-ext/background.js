// ALPHA TEST MODE — no remote licence API calls.
// Local test builds are marked approved on this browser profile only.
chrome.runtime.onInstalled.addListener(async () => {
  await chrome.storage.local.set({ alphaTestMode: true, jmbLicenseStatus: "approved" });
});
chrome.runtime.onStartup.addListener(async () => {
  await chrome.storage.local.set({ alphaTestMode: true, jmbLicenseStatus: "approved" });
});
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "JMB_LICENSE_RECHECK") {
    chrome.storage.local.set({ alphaTestMode: true, jmbLicenseStatus: "approved" })
      .then(() => sendResponse({ status: "approved", testMode: true }));
    return true;
  }
  if (message?.type === "JMB_GET_BUYER_ID") {
    sendResponse({ buyerUuid: "LOCAL-TEST-MODE" });
  }
});
