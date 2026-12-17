# TiazenTalk Android

Native Android client built with Kotlin and Jetpack Compose, sharing the same versioned API and account system as the TiazenTalk web platform.

## Current implementation

- Native dark interface with mint accents.
- Email/password sign-in against the shared API.
- App-private persistent session-cookie handling.
- Session restore through the authentication endpoint.
- For You feed loading and refresh.
- Creator discovery and follow actions.
- Communities and join requests.
- Direct-message inbox and text messaging.
- Notifications and read state.
- Profile and creator analytics overview.
- Post publishing, likes and bookmarks.
- Sign-out and local session clearing.

The Android client targets the staging API by default. Override it with a Gradle property when needed:

    gradle :app:assembleDebug -PVYRO_API_BASE_URL=https://your-api-origin

Do not point test builds at production.

## Next integration batches

The native client still needs parity work for media upload/playback, full profile editing, comments, search, richer messaging, voice/video calls, push notifications, moderation flows, settings and the remaining web platform surfaces. These must be connected to the same backend contracts rather than simulated locally.

## Build

Requires JDK 17, Android SDK 35 and Gradle 8.9+.

    gradle :app:assembleDebug
