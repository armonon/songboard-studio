// A browser may erase what a site keeps when the disk fills up, unless the site has asked it
// not to. That covers every project, recording and set. Firefox asks the person, so this is
// called when there is work to keep, never as the page opens.
let asked = null;
export function askToKeep(storage = globalThis.navigator?.storage) {
  asked ??= (async () => {
    try {
      return Boolean((await storage?.persisted?.()) || (await storage?.persist?.()));
    } catch {
      return false;
    }
  })();
  return asked;
}
