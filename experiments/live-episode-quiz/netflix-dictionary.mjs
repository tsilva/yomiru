const netflixOrigin = "https://www.netflix.com";

export function fromNetflix(sender, extensionId) {
  if (sender.id !== extensionId || sender.frameId !== 0 || !Number.isInteger(sender.tab?.id)) return false;
  if (sender.origin !== undefined) return sender.origin === netflixOrigin;
  try { return new URL(sender.url).origin === netflixOrigin; } catch { return false; }
}

export function netflixDictionaryListener(extensionId, operations) {
  return (message, sender, reply) => {
    if (message?.channel !== "yomiru-netflix-dictionary" || !Object.hasOwn(operations, message.type)
        || typeof message.watchId !== "string" || !/^\d{1,20}$/u.test(message.watchId)
        || !fromNetflix(sender, extensionId)) return;

    // The content script tracks the current title. Chrome's sender URL can describe
    // the original Netflix document after the player changes routes within that tab.
    void operations[message.type](message.value).then(result => reply({ result }), error => reply({ error: error.message }));
    return true;
  };
}
