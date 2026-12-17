# TiazenTalk Android

The Android app is a native Android shell around the **same TiazenTalk web client** used at https://tiazentalk.cv.

This is intentional: the web client is the single source of truth for branding, navigation, page layouts, accessibility, social interactions, and feature behavior. The Android app must not become a visually separate or reduced social-network implementation.

## Parity approach

- Loads the same responsive TiazenTalk application used by the website.
- Shares the website's routes, design tokens, typography, icons, and feature releases.
- Keeps authentication and session cookies in the Android WebView cookie store.
- Supports browser back navigation, file selection for uploads, media permission prompts, and downloads.
- Restricts in-app navigation to the official site and staging preview; external links open in the system browser.
- Uses the same backend as the selected web deployment.

## Build

Requires JDK 17, Android SDK 35 and Gradle 8.9+.

Debug builds use the isolated staging preview by default:

    gradle :app:assembleDebug

To build against the production website for a release candidate:

    gradle :app:assembleRelease -PTIAZENTALK_WEB_URL=https://tiazentalk.cv

Do not publish a production APK until staging behavior is tested on a physical Android device.
