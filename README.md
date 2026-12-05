# AI Companion App

Die Desktop-App aus Git für Windows x64 und macOS auf Intel oder Apple Silicon.

## Einrichten

1. Installiere Node.js 24 LTS. Für den Git-Checkout brauchst du zusätzlich Git.
   Unter macOS benötigt der lokale Whisper-Build CMake und die Xcode Command
   Line Tools. Unter Windows benötigt Whisper bei Bedarf die Microsoft Visual
   C++ Redistributable für x64.
2. Öffne ein Terminal im Ordner, in dem die App liegen soll, und führe aus:

   ```sh
   git clone https://github.com/Tobias-Oberpaul/aic-app.git
   cd aic-app
   npm run app:setup
   npm run app:launch
   ```

   Das Setup installiert die Abhängigkeiten, baut die Oberfläche und richtet
   die lokale Whisper-Laufzeit ein. Danach kannst du **AI Companion App** auch
   über die Desktop-Verknüpfung unter Windows oder deinen Ordner **Programme**
   unter macOS starten.
3. Verbinde den ESP über Bluetooth oder USB. Für Sprachprompts lade das Modell
   unter **Agents → Sprachbefehle**, sofern es fehlt. Der einmalige Download
   für large-v3 ist rund 3,1 GB groß. Die Transkription läuft lokal.

Mit `npm run app:setup -- --skip-whisper` kannst du die Oberfläche und Verbindung
ohne Sprachlaufzeit einrichten. Ein späterer Setup-Lauf holt Whisper nach.

## Autostart und Updates

Aktiviere **Beim Anmelden starten** unter **Einstellungen → Allgemein**. Das
Setup unterstützt auch `npm run app:setup -- --autostart`. Beim Anmelden startet
die Bridge im Hintergrund. Das Starter-Icon öffnet die Oberfläche.
Der Schalter entfernt die Anmeldung beim Deaktivieren wieder. Schalte bei einer
vorherigen portablen Version deren Autostart aus, damit nur ein Host startet.

Beende den Companion für ein Update über das Symbol im Infobereich oder in der
Menüleiste. Führe dann `git pull --ff-only` und `npm run app:setup` erneut aus.
Das Setup übernimmt beim Wechsel zum neuen App-Namen den Starter und die
vorhandene Autostart-Einstellung.
Wenn du den Ordner verschiebst, wiederhole das
Setup am neuen Ort. App-Einstellungen und das heruntergeladene Modell liegen im
Nutzerprofil. Die App prüft verfügbare Firmware weiterhin unter **Updates**.
