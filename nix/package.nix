{
  lib,
  rustPlatform,
  buildNpmPackage,
  importNpmLock,
  pkg-config,
  wrapGAppsHook3,
  copyDesktopItems,
  makeDesktopItem,
  webkitgtk_4_1,
  gtk3,
  glib-networking,
  libayatana-appindicator,
  alsa-lib,
  libsecret,
  dbus,
  openssl,
  librsvg,
  nodejs_22,
}:

let
  packageJson = builtins.fromJSON (builtins.readFile ../package.json);
  version = packageJson.version;

  src = lib.cleanSourceWith {
    src = ../.;
    filter =
      path: type:
      let
        baseName = baseNameOf (toString path);
      in
      !(lib.elem baseName [
        "node_modules"
        ".next"
        "dist-native"
        "target"
        "android"
        ".git"
        "_archive_v1_sheets"
      ]);
  };

  frontend = buildNpmPackage {
    pname = "mohasba-desktop-frontend";
    inherit version src;

    nodejs = nodejs_22;
    npmDeps = importNpmLock { npmRoot = ../.; };
    npmConfigHook = importNpmLock.npmConfigHook;
    npmBuildScript = "build:native";
    env.PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD = "1";

    installPhase = ''
      runHook preInstall
      mkdir -p $out
      cp -r dist-native/. $out/
      runHook postInstall
    '';
  };
in
rustPlatform.buildRustPackage {
  pname = "mohasba-desktop";
  inherit version src;

  sourceRoot = "${src.name}/src-tauri";

  cargoLock = {
    lockFile = ../src-tauri/Cargo.lock;
  };

  buildFeatures = [ "tauri/custom-protocol" ];

  # Skip Tauri's `beforeBuildCommand` by staging the pre-built Vite bundle directly at ../dist-native
  preBuild = ''
    rm -rf ../dist-native
    cp -r ${frontend} ../dist-native
  '';

  # Run lib unit tests (integration tests require a display/keyring)
  cargoTestFlags = [ "--lib" ];

  nativeBuildInputs = [
    pkg-config
    wrapGAppsHook3
    copyDesktopItems
  ];

  buildInputs = [
    webkitgtk_4_1
    gtk3
    glib-networking
    libayatana-appindicator
    alsa-lib
    libsecret
    dbus
    openssl
    librsvg
  ];

  desktopItems = [
    (makeDesktopItem {
      name = "mohasba-desktop";
      exec = "mohasba-desktop %U";
      icon = "mohasba-desktop";
      desktopName = "Mohasba — جدول المحاسبة";
      genericName = "Islamic Worship & Habit Tracker";
      comment = "Offline-first Arabic RTL worship accountability desktop app";
      categories = [
        "Utility"
        "Office"
      ];
      startupWMClass = "mohasba-desktop";
    })
  ];

  postInstall = ''
    install -Dm644 icons/32x32.png $out/share/icons/hicolor/32x32/apps/mohasba-desktop.png
    install -Dm644 icons/128x128.png $out/share/icons/hicolor/128x128/apps/mohasba-desktop.png
    install -Dm644 icons/128x128@2x.png $out/share/icons/hicolor/256x256/apps/mohasba-desktop.png

    mkdir -p $out/lib/Mohasba/sounds/natural
    cp -r ../public/sounds/natural/. $out/lib/Mohasba/sounds/natural/
  '';

  preFixup = ''
    gappsWrapperArgs+=(
      --prefix LD_LIBRARY_PATH : "${lib.makeLibraryPath [ libayatana-appindicator ]}"
    )
  '';

  meta = with lib; {
    description = "جدول المحاسبة — Offline-first Arabic RTL worship & habit accountability desktop app (Tauri v2)";
    homepage = "https://github.com/AhmedYasser332/Mohasba";
    license = licenses.mit;
    mainProgram = "mohasba-desktop";
    platforms = platforms.linux;
  };
}
