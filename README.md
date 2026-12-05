# AI Companion Git-Kit

Ein Quellpaket für Windows x64 und macOS auf Intel oder Apple Silicon.

## Einrichten

1. Installiere Node.js 24 LTS. Für den Git-Checkout brauchst du zusätzlich Git.
   Unter macOS benötigt der lokale Whisper-Build CMake und die Xcode Command
   Line Tools. Unter Windows benötigt Whisper bei Bedarf die Microsoft Visual
   C++ Redistributable für x64.
2. Entpacke das Kit in einen dauerhaften Ordner oder klone das Kit-Repo. Öffne
   ein Terminal in diesem Ordner.
3. Führe `npm run kit:setup` aus. Das Setup installiert die Abhängigkeiten,
   baut die Oberfläche und richtet die lokale Whisper-Laufzeit ein.
4. Starte **AI Companion Kit** über die Desktop-Verknüpfung unter Windows oder
   über deinen Ordner **Programme** unter macOS. Alternativ geht `npm run kit:launch`.
5. Verbinde den ESP über Bluetooth oder USB. Für Sprachprompts lade das Modell
   unter **Agents → Sprachbefehle**, sofern es fehlt. Der einmalige Download
   für large-v3 ist rund 3,1 GB groß. Die Transkription läuft lokal.

Mit `npm run kit:setup -- --skip-whisper` kannst du die Oberfläche und Verbindung
ohne Sprachlaufzeit einrichten. Ein späterer Setup-Lauf holt Whisper nach.

## Autostart und Updates

Aktiviere **Beim Anmelden starten** unter **Einstellungen → Allgemein**. Das
Setup unterstützt auch `npm run kit:setup -- --autostart`. Beim Anmelden startet
die Bridge im Hintergrund. Das Starter-Icon öffnet die Oberfläche.
Der Schalter entfernt die Anmeldung beim Deaktivieren wieder. Schalte bei einer
vorherigen portablen Version deren Autostart aus, damit nur ein Host startet.

Beende den Companion für ein Update über das Symbol im Infobereich oder in der
Menüleiste. Ziehe dann den neuen Git-Stand oder entpacke ein neueres Kit und
führe `npm run kit:setup` erneut aus. Wenn du den Ordner verschiebst, wiederhole das
Setup am neuen Ort. App-Einstellungen und das heruntergeladene Modell liegen im
Nutzerprofil. Die App prüft verfügbare Firmware weiterhin unter **Updates**.
