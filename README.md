# GPS Camion 🚚

Truck GPS navigation app (web app / PWA): routes adapted to the **height, width, length, weight, axle load and hazardous goods (ADR)** of your truck, with turn-by-turn voice guidance.

Application de navigation GPS pour poids lourds : itinéraires adaptés aux dimensions et au poids du camion, guidage vocal.

## Features

- **Truck profile**: height, width, length, gross weight, axle load, axle count, ADR. Presets for a 40 t semi, 19 t and 12 t rigid trucks, and a 3.5 t van. Saved on the device.
- **Truck routing** with [Valhalla](https://valhalla.github.io/valhalla/) (`truck` costing), which avoids low bridges, weight limits and roads closed to trucks, using OpenStreetMap data.
- **Route options**: up to 3 alternatives with duration, distance, arrival time, and toll / ferry / motorway tags. Options to avoid tolls, motorways and ferries.
- **Address search** with [Photon](https://photon.komoot.io), biased toward your position, or long-press the map to choose a destination or start point.
- **Turn-by-turn navigation**: maneuver banner and the next turn, distance, arrival time, remaining time and distance, current speed.
- **Voice guidance** in French or English (the browser's speech engine).
- **Automatic rerouting** when you leave the route.
- **Driving-time counter** that warns 15 min before, and at, the driving limit (default 4 h 30, EU rule). It resets after a 45 min stop, or when you tap it.
- **Night mode**, a screen kept awake during navigation, and installable on the home screen (works on Android and iPhone).
- **Simulation mode** to test a route without driving.

## Run it

It is a static site with no build step and no API key.

```bash
python3 -m http.server 8000
# open http://localhost:8000
```

On a phone, GPS only works over **HTTPS**. The easiest way is GitHub Pages: *Settings → Pages → Deploy from a branch* and choose the branch. Then open the URL on the phone and use *Add to Home screen*.

## Android app (APK)

The `android/` folder is a [Capacitor](https://capacitorjs.com) project that packages the same web app as an Android app. It uses native plugins for voice guidance (`@capacitor-community/text-to-speech`) and for keeping the screen on (`@capacitor-community/keep-awake`).

Install on a phone: copy `GPS-Camion.apk` to the phone, open it, and allow *Install unknown apps* for your browser or file manager when Android asks. At first launch, allow location access.

Build it yourself (needs Node 24+, JDK 21 and the Android SDK):

```bash
npm install
npm run sync            # copy the web app into www/ and into the Android project
cd android && ./gradlew assembleRelease
# APK: android/app/build/outputs/apk/release/app-release.apk
```

Release signing reads `android/keystore.properties` (not committed):

```
storeFile=gpscamion-release.keystore
storePassword=...
keyAlias=gpscamion
keyPassword=...
```

Without that file the release APK is unsigned. Every update must be signed with the same keystore, or Android refuses to install it over the old version.

## Files

| File | Role |
|---|---|
| `index.html` | Page layout |
| `css/app.css` | Styles (day / night) |
| `js/app.js` | Map, search, routing, navigation, voice, simulation |
| `js/geo.js` | Polyline decoding, distances, snapping to the route |
| `js/i18n.js` | French / English text |
| `sw.js`, `manifest.webmanifest` | Offline app shell, install to home screen |
| `vendor/leaflet/` | Map library (local copy, so the app starts without internet) |
| `android/`, `capacitor.config.json` | Android app project |
| `scripts/build-web.mjs` | Copies the web app into `www/` for the Android build |

## Limits and next steps

- Needs an internet connection (map tiles and routing are online). No offline maps yet.
- The public servers (OpenStreetMap tiles, FOSSGIS Valhalla, Photon) are free but limited, which is fine for personal use and testing. For a fleet or many users, host your own Valhalla server or use a paid tile/routing provider, and change `VALHALLA_URL`, `PHOTON_URL` and the tile URL at the top of `js/app.js`.
- Truck restrictions are only as good as the OpenStreetMap data for the area.
- The map stays north-up. A heading-up view, speed limits, and parking or rest-area search are possible next features.
