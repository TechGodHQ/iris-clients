/**
 * Unit tests for scripts/configure-android-release.js (IRISC-3 / COD-519).
 *
 * The script rewrites the Expo-generated android/app/build.gradle in CI so the
 * release build is signed with the real keystore and versionCode increases per
 * build. These tests pin the transformation and its fail-closed guards without
 * needing an Android toolchain.
 */
const {
  configureBuildGradle,
} = require("../../scripts/configure-android-release.js");

const TEMPLATE = `android {
    namespace 'com.techgodhq.iris'
    defaultConfig {
        applicationId 'com.techgodhq.iris'
        minSdkVersion rootProject.ext.minSdkVersion
        targetSdkVersion rootProject.ext.targetSdkVersion
        versionCode 1
        versionName "0.1.0"
    }
    signingConfigs {
        debug {
            storeFile file('debug.keystore')
            storePassword 'android'
            keyAlias 'androiddebugkey'
            keyPassword 'android'
        }
    }
    buildTypes {
        debug {
            signingConfig signingConfigs.debug
        }
        release {
            // Caution! In production, you need to generate your own keystore file.
            signingConfig signingConfigs.debug
            minifyEnabled enableMinifyInReleaseBuilds
        }
    }
}`;

describe("configure-android-release", () => {
  it("adds a release signingConfig fed from the keystore environment", () => {
    const out = configureBuildGradle(TEMPLATE, { versionCode: 42 });
    expect(out).toContain('storeFile file(System.getenv("ANDROID_KEYSTORE_PATH"))');
    expect(out).toContain('storePassword System.getenv("ANDROID_KEYSTORE_PASSWORD")');
    expect(out).toContain('keyAlias System.getenv("ANDROID_KEY_ALIAS")');
    expect(out).toContain('keyPassword System.getenv("ANDROID_KEY_PASSWORD")');
    const signing = out.slice(out.indexOf("signingConfigs {"), out.indexOf("buildTypes {"));
    expect(signing).toContain("release {");
    // The debug keystore config remains available and untouched.
    expect(signing).toContain("keyAlias 'androiddebugkey'");
  });

  it("signs the release build type with the release config and leaves debug alone", () => {
    const out = configureBuildGradle(TEMPLATE, { versionCode: 42 });
    const buildTypes = out.slice(out.indexOf("buildTypes {"));
    const debugBlock = buildTypes.slice(
      buildTypes.indexOf("debug {"),
      buildTypes.indexOf("release {")
    );
    const releaseBlock = buildTypes.slice(buildTypes.indexOf("release {"));
    expect(debugBlock).toContain("signingConfig signingConfigs.debug");
    expect(releaseBlock).toContain("signingConfig signingConfigs.release");
    expect(releaseBlock).not.toContain("signingConfig signingConfigs.debug");
  });

  it("sets versionCode from the supplied value", () => {
    const out = configureBuildGradle(TEMPLATE, { versionCode: 1234 });
    expect(out).toMatch(/versionCode 1234\n/);
  });

  it("is idempotent when run twice", () => {
    const once = configureBuildGradle(TEMPLATE, { versionCode: 7 });
    const twice = configureBuildGradle(once, { versionCode: 8 });
    expect(twice.match(/storeFile file\(System\.getenv/g)).toHaveLength(1);
    expect(twice.match(/signingConfig signingConfigs\.release/g)).toHaveLength(1);
    expect(twice).toMatch(/versionCode 8\n/);
  });

  it("rejects a non-positive versionCode", () => {
    expect(() => configureBuildGradle(TEMPLATE, { versionCode: 0 })).toThrow(
      "positive integer"
    );
  });

  it("fails closed when the release build type is missing", () => {
    const broken = TEMPLATE.replace(/release \{[^}]*\}/s, "");
    expect(() => configureBuildGradle(broken, { versionCode: 1 })).toThrow(
      "release build type"
    );
  });
});
