# JAGGS Clock — Netlify web control

This site replaces the phone app for nearby clock control. Git holds the files. Netlify hosts the HTTPS page. Chrome talks to the ESP32-C5 over Bluetooth.

## What works

| Situation | How the clock is controlled |
|---|---|
| Offline / phone-only | Open this HTTPS page near the clock. Connect Bluetooth. This page fetches Open-Meteo and sends weather while it stays open. |
| Online / clock Wi-Fi | Send Wi-Fi + location + Open-Meteo key once. After that the clock fetches weather every 10 minutes by itself. Use the same page over Bluetooth to change alarms, mode, and display. |
| No Bluetooth | Hold MODE 5 seconds, join the clock setup Wi-Fi, open `http://192.168.4.1`. |

A Netlify page cannot call the clock’s local `http://` address. Browsers block that mixed HTTPS → HTTP request. Bluetooth is the live control path from this site.

Use **Chrome or Edge**. iPhone Safari has no Web Bluetooth.

## Deploy from git to Netlify

1. Create a GitHub repository and push this project.
2. In Netlify: **Add new site → Import from Git**.
3. Build settings:
   - Base directory: leave empty if the repo root has `netlify.toml`
   - Publish directory: `netlify-clock-setup`
   - Build command: empty
4. Deploy. Open the `https://….netlify.app` URL on the phone.

Netlify Drop also works: upload the `netlify-clock-setup` folder.

## First clock session

1. Power the clock. Note the Bluetooth name `JAGGS-` plus six characters.
2. Open the Netlify site in Chrome.
3. **Connect Bluetooth** and enter the OLED passkey.
4. **Setup**: choose Online or Offline, paste the Open-Meteo key, send.
5. Keep the page open for Offline weather. Online weather continues after the page is closed.

The old Arduino demo page is kept as `arduino-demo.html` and is not used for the C5 clock.
