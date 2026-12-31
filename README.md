# Voicemeeter Fast Faders 0.2.2

An independent, community plugin for Modue Slide and Voicemeeter Banana on Windows. Not affiliated with or endorsed by Modue or VB-Audio.

## Requirements

- Windows with Voicemeeter **Banana** installed (the original Voicemeeter and Potato are not supported).
- Modue Desktop with SDK 2.0, local plugin upload and LED color settings.
- A Modue Slide module. No separate Node.js installation or additional Voicemeeter component is required for normal use.

## Installation

1. Start Voicemeeter Banana.
2. Open Modue Desktop > Settings > Plugins > Upload plugin.
3. Select `voicemeeter-fast-faders-0.2.2.tgz` without extracting it.
4. Approve child process and filesystem permissions. If updating, restart Modue if needed.
5. Select Voicemeeter Fast Faders under Control Sets and choose a channel for your Slide.

Do not assign two different plugins to control the same mixer channel simultaneously. Start with low playback volume when testing a motorized fader.

## Available Control Sets

- Hardware Input 1, 2, 3
- Voicemeeter VAIO, Voicemeeter AUX
- Hardware OUT A1, A2, A3
- Virtual OUT B1, B2
- Output Bus Fast Fader: select A1–A3 or B1–B2 via the Output channel dropdown

All channel sets control gain directly, not the routing or mute switches. At the bottom of the fader the gain is -60 dB, not mute (unless using a narrower range).

## LED configuration

The native Modue LED color settings offer By level, By position, or Single color, with Classic, Warm and Custom palettes. Select Custom, then pick green, blue and red for low, middle and high if desired.

**Audio visualizer** is off by default. Enable it per Control Set and choose 5, 10, 15 or 30 seconds. After that idle time, both LED bars follow live audio peaks. Moving the fader or adjusting gain in Banana restores the fader indication and restarts the timer. The motor never follows the audio peaks. Meter reads stop when the visualizer is disabled or not active.

Gain range: -60 to 0 dB (default, no boost), -60 to +12 dB, or -40 to +12 dB.

## Privacy and permissions

The plugin uses a single local Windows PowerShell/C# helper to access the installed Voicemeeter Remote API DLL. It does not transmit audio or settings over a network, require an account beyond the host app, ship the Voicemeeter DLL, or include personal configuration. It requests childProcess and filesystem permissions so the host can start the local helper. PowerShell is invoked with a process-scoped ExecutionPolicy Bypass to run the bundled script; it does not change the system execution policy. The source is included for review.

## Troubleshooting

- If the output sets are not visible, try Output Bus Fast Fader or restart Modue Desktop after updating.
- Check that Banana is running and that VoicemeeterRemote.dll/VoicemeeterRemote64.dll is installed. The helper checks standard Program Files directories and the Windows uninstall registry.
- Check %APPDATA%\modue\pluginLogs\voicemeeter-fast-faders.log if the connection fails.
- The motor feedback filter is timing-based; some manual movements during initial motor positioning can be ignored briefly. Actual performance depends on the host app, device firmware and audio engine.

## Development and distribution

The package includes the JavaScript source, PowerShell/C# bridge, manifest, icon, tests and ISC license. No external npm dependencies. With Node.js 20+:
- Run `npm test` from the extracted package.
- Run `npm pack` to rebuild the installable archive.

This is an independently distributed community build, not a reviewed Marketplace release. It has passed simulated tests and local C# compilation, and earlier versions were tested by a Modue user. The release itself has not been tested on multiple hardware configurations or validated using the official Marketplace checker.

References:
- https://github.com/modue/plugin-sdk
- https://github.com/vburel2018/Voicemeeter-SDK
- https://download.vb-audio.com/Download_CABLE/VoicemeeterRemoteAPI.pdf
