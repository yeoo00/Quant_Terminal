#!/usr/bin/env python3
"""Patch Capacitor Android project for maximum Android & HarmonyOS 2/3/4 compatibility (zero GMS)."""

from __future__ import annotations

import os
import re
import shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ANDROID_DIR = ROOT / "android"
APP_DIR = ANDROID_DIR / "app"
RES_DIR = APP_DIR / "src" / "main" / "res"


def patch_variables_gradle() -> None:
    var_file = ANDROID_DIR / "variables.gradle"
    if not var_file.exists():
        return
    txt = var_file.read_text(encoding="utf-8")
    txt = re.sub(r"minSdkVersion\s*=\s*\d+", "minSdkVersion = 24", txt)
    txt = re.sub(r"compileSdkVersion\s*=\s*\d+", "compileSdkVersion = 34", txt)
    txt = re.sub(r"targetSdkVersion\s*=\s*\d+", "targetSdkVersion = 34", txt)
    var_file.write_text(txt, encoding="utf-8")
    print("[OK] Patched android/variables.gradle (minSdk=24, targetSdk=34)")


def patch_manifest() -> None:
    manifest = APP_DIR / "src" / "main" / "AndroidManifest.xml"
    if not manifest.exists():
        return
    txt = manifest.read_text(encoding="utf-8")

    if "android:usesCleartextTraffic" not in txt:
        txt = txt.replace(
            "<application",
            '<application\n        android:usesCleartextTraffic="true"\n        android:hardwareAccelerated="true"\n        android:networkSecurityConfig="@xml/network_security_config"',
            1,
        )

    if "android:configChanges=" in txt and "screenLayout" not in txt:
        txt = re.sub(
            r'android:configChanges="[^"]*"',
            'android:configChanges="orientation|keyboardHidden|keyboard|screenSize|locale|smallestScreenSize|screenLayout|uiMode"',
            txt,
        )

    manifest.write_text(txt, encoding="utf-8")

    xml_dir = RES_DIR / "xml"
    xml_dir.mkdir(parents=True, exist_ok=True)
    (xml_dir / "network_security_config.xml").write_text(
        '<?xml version="1.0" encoding="utf-8"?>\n'
        "<network-security-config>\n"
        '    <base-config cleartextTrafficPermitted="true">\n'
        "        <trust-anchors>\n"
        '            <certificates src="system" />\n'
        "        </trust-anchors>\n"
        "    </base-config>\n"
        "</network-security-config>\n",
        encoding="utf-8",
    )
    print("[OK] Patched AndroidManifest.xml and network_security_config.xml")


def patch_dark_launch_theme() -> None:
    """Prevent white splash flash on cold start in Android & HarmonyOS."""
    styles_file = RES_DIR / "values" / "styles.xml"
    if not styles_file.exists():
        return
    txt = styles_file.read_text(encoding="utf-8")
    if "qt_bg_dark" not in txt:
        colors_file = RES_DIR / "values" / "colors.xml"
        colors_file.parent.mkdir(parents=True, exist_ok=True)
        if colors_file.exists():
            ctxt = colors_file.read_text(encoding="utf-8")
            if "qt_bg_dark" not in ctxt:
                ctxt = ctxt.replace("</resources>", '    <color name="qt_bg_dark">#0b0e14</color>\n</resources>', 1)
                colors_file.write_text(ctxt, encoding="utf-8")
        else:
            colors_file.write_text(
                '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="qt_bg_dark">#0b0e14</color>\n</resources>\n',
                encoding="utf-8",
            )
        dark_items = (
            '        <item name="android:windowBackground">@color/qt_bg_dark</item>\n'
            '        <item name="android:statusBarColor">@color/qt_bg_dark</item>\n'
            '        <item name="android:navigationBarColor">@color/qt_bg_dark</item>\n'
        )
        txt = txt.replace('</style>', dark_items + '    </style>', 1)
        styles_file.write_text(txt, encoding="utf-8")
        print("[OK] Patched styles.xml for zero-flash dark startup (#0b0e14)")


def patch_app_gradle() -> None:
    """Set monotonic versionCode and inject optional release signingConfig."""
    build_gradle = APP_DIR / "build.gradle"
    if not build_gradle.exists():
        return
    txt = build_gradle.read_text(encoding="utf-8")

    # Monotonic versionCode so subsequent APK builds cleanly upgrade existing installs
    run_num = int(os.environ.get("GITHUB_RUN_NUMBER", "1") or "1")
    ver_code = 50400 + run_num
    ver_name = f"5.4.{run_num}"
    txt = re.sub(r"versionCode\s+\d+", f"versionCode {ver_code}", txt)
    txt = re.sub(r'versionName\s+"[^"]*"', f'versionName "{ver_name}"', txt)

    if "QT_KEYSTORE_PATH" not in txt:
        signing_block = (
            '    signingConfigs {\n'
            '        release {\n'
            '            if (System.getenv("QT_KEYSTORE_PATH")) {\n'
            '                storeFile file(System.getenv("QT_KEYSTORE_PATH"))\n'
            '                storePassword System.getenv("QT_KEYSTORE_PASSWORD")\n'
            '                keyAlias System.getenv("QT_KEY_ALIAS")\n'
            '                keyPassword System.getenv("QT_KEY_PASSWORD")\n'
            '            }\n'
            '        }\n'
            '    }\n'
            '    buildTypes {\n'
            '        release {\n'
            '            if (System.getenv("QT_KEYSTORE_PATH")) {\n'
            '                signingConfig signingConfigs.release\n'
            '            }'
        )
        txt = txt.replace("    buildTypes {\n        release {", signing_block, 1)

    build_gradle.write_text(txt, encoding="utf-8")
    print(f"[OK] Patched android/app/build.gradle (versionCode={ver_code}, versionName={ver_name})")


def install_icons() -> None:
    icons_src = ROOT / "www" / "icons"
    if not icons_src.exists():
        return
    mapping = {
        "mipmap-mdpi": "icon-48.png",
        "mipmap-hdpi": "icon-72.png",
        "mipmap-xhdpi": "icon-96.png",
        "mipmap-xxhdpi": "icon-144.png",
        "mipmap-xxxhdpi": "icon-192.png",
    }
    for folder, src_name in mapping.items():
        src_file = icons_src / src_name
        dst_dir = RES_DIR / folder
        if src_file.exists() and dst_dir.exists():
            for target_name in ["ic_launcher.png", "ic_launcher_round.png", "ic_launcher_foreground.png"]:
                shutil.copy2(src_file, dst_dir / target_name)
    print("[OK] Installed adaptive-safe launcher icons across mipmap-* densities")


def main() -> None:
    if not ANDROID_DIR.exists():
        raise SystemExit("android/ directory not found. Run `npx cap add android` first.")
    patch_variables_gradle()
    patch_manifest()
    patch_dark_launch_theme()
    patch_app_gradle()
    install_icons()


if __name__ == "__main__":
    main()
