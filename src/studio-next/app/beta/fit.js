// Can this browser run the studio, and is it one the studio has been tried in?
// Tried so far: Chrome on a Mac, in a window at least 1024 wide.
export function fit(scope = window) {
  const { navigator } = scope;
  const missing = [
    ['WebAssembly', scope.WebAssembly],
    ['AudioWorklet', scope.AudioWorkletNode],
    ['saved projects', scope.indexedDB],
    ['the microphone', navigator?.mediaDevices?.getUserMedia],
  ]
    .filter(([, there]) => !there)
    .map(([name]) => name);
  const brands = navigator?.userAgentData?.brands?.map((b) => b.brand);
  const chrome = brands
    ? brands.includes('Google Chrome')
    : /Chrome\//.test(navigator?.userAgent ?? '') &&
      !/Edg|OPR|Mobile/.test(navigator?.userAgent ?? '');
  return { missing, chrome, wide: scope.innerWidth >= 1024 };
}
