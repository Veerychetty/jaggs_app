# JAGGS Clock web control

Netlify hosts this site. Chrome talks to the ESP32-C5 clock over Bluetooth.

## Netlify

1. Import `https://github.com/Veerychetty/jaggs_app`.
2. Publish directory: `netlify-clock-setup`
3. Build command: leave empty, or keep the value in `netlify.toml`
4. Open the `https://….netlify.app` URL in Chrome on Android or Chrome/Edge on a computer.

## Use

1. Stand near the clock.
2. Connect Bluetooth and enter the OLED passkey.
3. Setup Online or Offline mode, location, and the Open-Meteo key.
4. Keep the page open for Offline weather. Online clocks fetch weather themselves every 10 minutes.
