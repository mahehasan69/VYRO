# VYRO Android

Native Android client built with Kotlin and Jetpack Compose, sharing the versioned V1 API with the web app.

## Current implementation

- Native dark/mint VYRO shell.
- Email/password sign-in against the shared API.
- Persistent app-private session-cookie handling through OkHttp.
- Session restore through the auth/me endpoint.
- Organic For You feed loading and refresh.
- Sign-out and local cookie clearing.

The Android client targets the staging API by default. Override it with a Gradle property when needed:

    gradle :app:assembleDebug -PVYRO_API_BASE_URL=https://your-api-origin

Do not point test builds at production. Creator discovery, Shorts, messaging, communities, notifications, profile and Creator Studio will be integrated in subsequent VYRO 2.0 batches.

## Build

Requires JDK 17, Android SDK 35 and Gradle 8.9+.

    gradle :app:assembleDebug
