# iPhone app calls: loudspeaker and receiver

## Done means

On the real iPhone, in a native app call, with nothing connected:

1. The call starts on the loudspeaker (bottom of the phone).
2. Tapping Receiver moves Zeus's voice to the earpiece.
3. Tapping Speaker moves it back to the loudspeaker. A volume change alone does not count.
4. The choice holds for later replies, and after the screen is locked and unlocked.
5. Headphones, car and AirPlay behave as before.

Only a listen on the phone proves 1 to 5. Source tests cannot.

## What is known (2027-01-01)

- The report came from the native app (build of `zeus/ios-locked-calls`), not web Zeus: the
  messages sent then carry Swift-style uppercase IDs and no web call was logged.
- The app logged nothing about the route, so which output iOS reported is unknown.

## Suspected causes, not proven

- The session used `voiceChat` mode while the app does no voice processing. That mode is meant
  for phone-style calls, where the earpiece is the normal output.
- Tapping Speaker dropped `defaultToSpeaker` and relied on the port override alone, which iOS
  clears on a later route or category change.

## Proof

Each route change is written to the Zeus voice log as `native-route`, with what was asked for and
what iOS reports. No device names are logged. If the log says `out=Speaker` while the voice comes
from the earpiece, iOS's report cannot be trusted and this fix has failed.
