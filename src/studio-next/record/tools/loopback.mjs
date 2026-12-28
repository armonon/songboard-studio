/* global navigator, AudioNode, AudioDestinationNode, MediaStream -- it runs in the page */
/** In the page, before the app: the speakers are also the microphone, `seconds` later. */
export function loopBack(seconds) {
  const loops = new Map();
  const connect = AudioNode.prototype.connect;
  let context = null;
  AudioNode.prototype.connect = function (target, ...rest) {
    const made = connect.call(this, target, ...rest);
    if (target instanceof AudioDestinationNode) {
      context = target.context;
      if (!loops.has(context)) {
        const delay = context.createDelay(1);
        delay.delayTime.value = seconds;
        const microphone = context.createMediaStreamDestination();
        connect.call(delay, microphone);
        loops.set(context, { delay, microphone });
      }
      connect.call(this, loops.get(context).delay);
    }
    return made;
  };
  navigator.mediaDevices.getUserMedia = async () =>
    new MediaStream(
      loops
        .get(context)
        .microphone.stream.getAudioTracks()
        .map((t) => t.clone())
    );
  navigator.mediaDevices.enumerateDevices = async () => [];
}
