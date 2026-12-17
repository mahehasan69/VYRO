# TiazenTalk Android

The Android app opens directly on the **TiazenTalk login screen**. It must not show the public welcome/marketing landing page first.

After sign-in, the app continues into the same TiazenTalk web client used at https://tiazentalk.cv. The web client remains the single source of truth for branding, navigation, page layouts, accessibility, social interactions, and feature behavior.

## Parity approach

- Starts at the shared web login route: `/login`.
- Uses the same responsive TiazenTalk application as the website after authentication.
- Shares website routes, design tokens, typography, icons, and feature releases.
- Keeps authentication and session cookies in the Android WebView cookie store.
- Supports browser back navigation, file selection for uploads, media permission prompts, and downloads.
- Restricts in-app navigation to the official site and staging preview; external links open in the system browser.
- Uses the same backend as the selected web deployment.

## Build

Requires JDK 17, Android SDK 35 and Gradle 8.9+.

Debug builds use the isolated staging login page by default:

    gradle :app:assembleDebug

To build against the production login page for a release candidate:

    gradle :app:assembleRelease -PTIAZENTALK_WEB_URL=https://tiazentalk.cv/login

Do not publish a production APK until staging behavior is tested on a physical Android device.
