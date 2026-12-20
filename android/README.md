# Looptions Android

Kelime pratiği ve etkileşimli ana ekran widget'ı. Eklentiyle aynı Worker'a Google hesabıyla bağlanır.

```powershell
cd android
./gradlew :app:testDebugUnitTest      # Kotlin portunun testleri
./gradlew :app:assembleRelease        # imzalı APK: app/build/outputs/apk/release/
```

İmza için `keystore.properties` gerekir (`storeFile`, `storePassword`, `keyAlias`, `keyPassword`); git'e girmez. Anahtarı yedekle.
Mantığın (`Review.kt`) kaynağı `src/core/review.js` ve `src/core/sync.js`: ikisi birlikte değişmeli.
