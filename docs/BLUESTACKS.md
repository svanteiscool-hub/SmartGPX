# SmartGPX — bygg APK och testa i BlueStacks

## Kort

- **Android Studio / Android SDK** behövs för att **bygga** APK:n.
- **BlueStacks** används för att **installera och köra** den färdiga `.apk`.

## 1. Förutsättningar

- Node.js + npm (för `npm run build:android`)
- **JDK 21** (krävs av Capacitor/Android Gradle Plugin)
- Android SDK med:
  - `platforms;android-36`
  - `build-tools` (35/36.x)
  - `platform-tools`

Sätt miljövariabler (PowerShell, aktuell session):

```powershell
$env:JAVA_HOME = "C:\Program Files\Microsoft\jdk-21.0.13.102-hotspot"  # justera version vid behov
$env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
$env:Path = "$env:JAVA_HOME\bin;$env:ANDROID_HOME\platform-tools;$env:ANDROID_HOME\cmdline-tools\latest\bin;$env:Path"
```

## 2. Bygg web + synka Capacitor

```powershell
cd C:\Users\svant\gpx-route-player
npm run build:android
```

## 3. Bygg debug-APK

```powershell
cd android
.\gradlew.bat assembleDebug
```

APK:n landar här:

`android\app\build\outputs\apk\debug\app-debug.apk`

Alternativt: öppna mappen `android` i Android Studio → **Build → Build Bundle(s) / APK(s) → Build APK(s)**.

## 4. Installera i BlueStacks

1. Starta BlueStacks.
2. Dra-och-släpp `app-debug.apk` in i BlueStacks-fönstret, **eller**
   använd BlueStacks’ APK-installer / Media Manager.
3. Öppna **SmartGPX** från app-lådan.

## 5. Snabb verifiering

- [ ] Hem: presets **Måndag** / **Tisdag** syns under Saved Routes
- [ ] Ingen **Route Editor**-knapp, ingen **Edit** på rutter
- [ ] Öppna preset → gul “kört förbi”-linje syns (starta sim eller time-travel i Settings)
- [ ] Settings: simulation, ljud, cache
- [ ] Stjärnpaket / resume fungerar som på webben

## GPX-filer i BlueStacks

1. Kopiera `.gpx` till BlueStacks (Media Manager / Shared folders / dra in filen).
2. I SmartGPX: **Load GPX File** → välj filen i Android-filväljaren.

**Måndag / Tisdag** behöver du inte importera — de ligger under **Saved Routes** som presets.

## GPS-notis

BlueStacks-GPS är begränsad. För UI-test: använd **Simulation** i Settings.
Riktig bil-GPS testas senare på en fysisk telefon.

## Ruttredigeraren på PC

1. Kör `npm run dev` i projektmappen och öppna adressen som visas (t.ex. http://localhost:5173) i webbläsaren.
2. Klicka **Route Editor** på hemskärmen (knappen finns bara i webbläsaren, aldrig i Android-appen).
3. Vänta tills Nackas gator laddats. Klicka gator för att välja dem (blå), dubbelklicka för att välja hela gatan. Röda gator är enkelriktade och kan inte väljas.
4. **Pen**: dra en linje för en gata som saknas på kartan (börja eller sluta på en gata). **Eraser**: dra över den del av en vald gata som inte ska köras. Håll mellanslag och dra för att flytta kartan, Ctrl+Z ångrar.
5. **Set start** och klicka där rutten ska börja, sedan **Build route**. Varje vald gata körs två gånger, en gång åt varje håll, och rutten slutar där den började. Orange streckade gator har lagts till för att binda ihop separata grupper. Starten kan flyttas när som helst: dra den gröna markören eller tryck **Set start** igen. En redan byggd rutt byggs om direkt.
6. **Play preview** visar körningen: blå = inte körd, grön = körd en gång, gul = körd två gånger. **Download GPX** sparar filen som du skickar till din kompis; han öppnar den med **Load GPX File** i appen.

`npm run check-tour` kontrollerar ruttbyggaren mot riktiga Nacka-gator.
