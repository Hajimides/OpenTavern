# OpenTavern Android

This directory contains the Capacitor 6 Android wrapper for OpenTavern.

## Build

The build script locates JDK 17 and the Android SDK automatically on Windows.

```powershell
npm run android:debug
npm run android:release
```

The release signing material is local-only:

- `keystore/opentavern-release.jks`
- `keystore.properties`

Both paths are ignored by Git. Keep a secure backup of both files. Losing the
keystore prevents future APK updates from being installed over an existing app.
