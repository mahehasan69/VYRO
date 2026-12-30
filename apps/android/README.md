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

## Automatic updates

- The app checks GitHub Releases when it opens and every six hours while it remains open.
- Android releases are built and published automatically when Android files change on the production branch.
- The app downloads the APK privately, checks its SHA-256 digest against the release manifest, and opens Android's package installer.
- Android still requires the user to approve the installation. Ordinary apps cannot silently replace themselves.
- The release workflow is deliberately restricted to `upgrade/complete-platform-3-7-2026-12-09`; staging and pull-request builds do not publish releases.

### One-time signing setup

A permanent signing key is required so Android accepts each new APK as an update to the previous one. Generate it once on a trusted computer and keep a secure offline backup. **Never commit the keystore or share its passwords in chat.**

On Windows PowerShell (change the folder if desired):

```powershell
New-Item -ItemType Directory -Force J:\TiazenTalkSigning | Out-Null
keytool -genkeypair -v -keystore J:\TiazenTalkSigning\tiazentalk-release.jks -alias tiazentalk -keyalg RSA -keysize 2048 -validity 10000
$b64 = [Convert]::ToBase64String([IO.File]::ReadAllBytes("J:\TiazenTalkSigning\tiazentalk-release.jks"))
Set-Clipboard $b64
```

Add these four repository Actions secrets in GitHub:
**Settings → Secrets and variables → Actions → New repository secret**

| Secret name | Value |
|---|---|
| `TIAZENTALK_KEYSTORE_BASE64` | Clipboard content from the PowerShell command |
| `TIAZENTALK_KEYSTORE_PASSWORD` | Keystore password chosen during key generation |
| `TIAZENTALK_KEY_ALIAS` | `tiazentalk` |
| `TIAZENTALK_KEY_PASSWORD` | Key password chosen during key generation |

Keep the keystore backup and passwords safe. Losing the signing key prevents future in-place updates.

### First signed installation

If the phone currently has a debug-signed build, Android may reject the first release APK as an update because its signing certificate differs. Back up anything important, uninstall that debug build if Android reports a signature mismatch, and install the first signed release once. Later releases use the same key and can update that installation.

## Build

Requires JDK 17, Android SDK 35 and Gradle 8.9+.

Debug builds use the isolated staging login page by default:

    gradle :app:assembleDebug

To build against the production login page for a release candidate:

    gradle :app:assembleRelease -PTIAZENTALK_WEB_URL=https://tiazentalk.cv/login

Do not publish a production APK until staging behavior is tested on a physical Android device.
